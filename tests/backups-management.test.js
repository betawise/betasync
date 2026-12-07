import test from 'node:test';
import assert from 'node:assert/strict';
import { NeoSession } from '../src/protocol.js';
import { Firmware, image, put } from './fixtures/firmware.js';
import { crc32, zipArchive } from '../src/archive.js';
import { patchFileAttributes, attributeIdentity } from '../src/file-management.js';
const enc = new TextEncoder();
function setup() {
  const fw = new Firmware();
  fw.files[0].index = 1;
  fw.files[0].password = 'secret';
  fw.files[0].padding = 0x93;
  fw.files[0].tail = 0xaabb;
  const aw = image(0xa000);
  put(aw, 16, 4, 0x40);
  fw.applets.push(aw);
  return { fw, neo: new NeoSession(fw) };
}
function unzip(bytes) {
  const out = new Map();
  let at = 0;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (v.getUint32(at, true) === 0x04034b50) {
    assert.equal(v.getUint16(at + 8, true), 0);
    const size = v.getUint32(at + 18, true),
      n = v.getUint16(at + 26, true),
      extra = v.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + n)),
      start = at + 30 + n + extra,
      data = bytes.subarray(start, start + size);
    assert.equal(crc32(data), v.getUint32(at + 14, true));
    out.set(name, data);
    at = start + size;
  }
  assert.equal(v.getUint32(at, true), 0x02014b50);
  return out;
}
const writes = (fw) =>
  fw.trace.filter((t) =>
    [2, 5, 6, 7, 8, 0xb, 0xd, 0xe, 0x11, 0x14, 0x15, 0x18, 0x1d, 0x1e, 0x1f].includes(t[0]),
  );
test('ZIP has known CRC, safe unique paths and standard local/central records', () => {
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
  const zip = zipArchive([
    { name: 'one.raw', bytes: enc.encode('one') },
    { name: 'empty.raw', bytes: new Uint8Array() },
  ]);
  assert.equal(new TextDecoder().decode(unzip(zip).get('one.raw')), 'one');
  for (const name of ['../x', '/x', 'a//b', 'a/./b'])
    assert.throws(() => zipArchive([{ name, bytes: new Uint8Array() }]));
  assert.throws(() =>
    zipArchive([
      { name: 'a', bytes: new Uint8Array() },
      { name: 'a', bytes: new Uint8Array() },
    ]),
  );
});
test('RAM archive includes every namespace, duplicate names separately, excludes passwords and performs no writes', async () => {
  const { fw, neo } = setup();
  fw.applets.push(image(0xa004));
  fw.extraFiles = new Map([
    [
      0xa004,
      [
        {
          index: 1,
          name: 'Named fixture',
          tag: 255,
          flags: 0,
          reserve: 0,
          data: enc.encode('student'),
        },
      ],
    ],
  ]);
  const zip = unzip(await neo.backupRam()),
    manifest = JSON.parse(new TextDecoder().decode(zip.get('manifest.json')));
  assert.equal(manifest.kind, 'ram');
  assert.equal(manifest.files.length, 2);
  assert.equal(
    manifest.files.some((f) => f.file.password),
    false,
  );
  assert.deepEqual(zip.get('files/a000/1.raw'), fw.files[0].data);
  assert.equal(new TextDecoder().decode(zip.get('files/a004/1.raw')), 'student');
  assert.equal(new TextDecoder().decode(zip.get('manifest.json')).includes('secret'), false);
  assert.equal(writes(fw).length, 0);
});
test('ROM archive excludes System while separate System download remains available', async () => {
  const { fw, neo } = setup();
  const entries = unzip(await neo.backupRom());
  assert.equal(entries.has('applets/0000.os3kos'), false);
  assert.deepEqual(entries.get('applets/a000.os3kapp'), fw.applets[1]);
  assert.equal(
    fw.trace.some((t) => t[0] === 0xf && t[2] === 0),
    false,
  );
  const system = (await neo.listApplets()).find((a) => a.id === 0);
  assert.deepEqual(await neo.readApplet(system), fw.applets[0]);
  assert.equal(writes(fw).length, 0);
});
test('bulk archive refuses changed inventory and late namespace changes', async () => {
  for (const kind of ['ram', 'rom']) {
    const { fw, neo } = setup(),
      write = fw.write.bind(fw);
    let mutated = false;
    fw.write = async (b) => {
      await write(b);
      if (!mutated && ((kind === 'rom' && b[0] === 0xf) || (kind === 'ram' && b[0] === 0x1c))) {
        mutated = true;
        fw.applets.push(image(0xa123));
      }
    };
    await assert.rejects(kind === 'ram' ? neo.backupRam() : neo.backupRom(), /inventory/);
    assert.equal(fw.closed, true);
    assert.equal(writes(fw).length, 0);
  }
});
test('rename and binding preserve content, password, reservation, flags and opaque attributes', async () => {
  const { fw, neo } = setup();
  const [file] = await neo.listFiles(),
    before = fw.attrs(fw.files[0]);
  const plan = await neo.prepareFileManagement(file, { name: 'Renamed', slot: 3 });
  assert.equal(writes(fw).length, 0);
  const backup = unzip(neo.fileManagementBackup(plan));
  assert.deepEqual(backup.get('files/a000/1.raw'), fw.files[0].data);
  const result = await neo.applyFileManagement(plan);
  assert.equal(result.file.name, 'Renamed');
  assert.equal(result.file.slot, 3);
  assert.equal(fw.files[0].password, 'secret');
  const after = fw.attrs(fw.files[0]);
  assert.deepEqual(after.subarray(16, 36), before.subarray(16, 36));
  assert.deepEqual(after.subarray(38), before.subarray(38));
  assert.deepEqual(
    writes(fw).map((t) => t[0]),
    [0x1d, 2, 0x1e],
  );
  await assert.rejects(neo.applyFileManagement(plan), /consumed/);
});
test('creation appends empty unbound/bound files without uploading text or changing existing bytes', async () => {
  for (const slot of [0, 8]) {
    const { fw, neo } = setup();
    const before = fw.files[0].data.slice();
    const plan = await neo.prepareFileManagement(null, { name: 'New', slot });
    assert.equal(writes(fw).length, 0);
    const result = await neo.applyFileManagement(plan);
    assert.equal(result.file.index, 2);
    assert.equal(result.file.slot, slot || null);
    assert.equal(result.file.length, 0);
    assert.equal(result.file.storedLength, 512);
    assert.equal(result.file.flags, 4);
    assert.deepEqual(fw.files[0].data, before);
    assert.deepEqual(
      writes(fw).map((t) => t[0]),
      [0x1d, 2, 0x1e],
    );
  }
});
test('occupied keys and duplicate names refuse instead of silently displacing files', async () => {
  for (const proposed of [
    { name: 'Named fixture', slot: 0 },
    { name: 'New', slot: 1 },
  ]) {
    const { fw, neo } = setup();
    fw.files[0].tag = 0x2d;
    await assert.rejects(neo.prepareFileManagement(null, proposed), /already/);
    assert.equal(writes(fw).length, 0);
  }
});
test('stale content/password, unsupported names, forged plans and no-op edits never write', async () => {
  for (const mutate of [
    (fw) => (fw.files[0].data[0] ^= 1),
    (fw) => (fw.files[0].password = 'other'),
  ]) {
    const { fw, neo } = setup(),
      [file] = await neo.listFiles();
    const plan = await neo.prepareFileManagement(file, { name: 'Renamed', slot: 0 });
    mutate(fw);
    await assert.rejects(neo.applyFileManagement(plan), /changed/);
    assert.equal(writes(fw).length, 0);
  }
  const { fw, neo } = setup();
  for (const name of ['', '1234567890123456', 'Unicode €', ' padded'])
    await assert.rejects(neo.prepareFileManagement(null, { name, slot: 0 }));
  await assert.rejects(neo.applyFileManagement({ kind: 'metadata' }), /Unknown/);
  assert.equal(writes(fw).length, 0);
});
test('ignored apply, collateral edits and staging failure never report success or retry', async () => {
  for (const fault of ['ignore', 'other', 'stage']) {
    const { fw, neo } = setup();
    fw.files.push({
      index: 2,
      name: 'Other',
      tag: 255,
      flags: 4,
      reserve: 512,
      data: enc.encode('other'),
    });
    const [file] = await neo.listFiles(),
      plan = await neo.prepareFileManagement(file, { name: 'Renamed', slot: 1 });
    if (fault === 'ignore') fw.ignoreAttributesApply = true;
    if (fault === 'other') fw.corruptOtherOnAttributes = true;
    if (fault === 'stage') fw.completionStatus = 0x8e;
    await assert.rejects(neo.applyFileManagement(plan), (error) => error.mayHaveChanged === true);
    assert.equal(fw.closed, true);
    assert.equal(fw.trace.filter((t) => t[0] === 0x1e).length, fault === 'stage' ? 0 : 1);
  }
});
test('private attribute comparison ignores export padding, refuses unterminated strings, and never edits secret fields', () => {
  const { fw } = setup(),
    a = fw.attrs(fw.files[0]),
    b = a.slice();
  b[23] ^= 1;
  b[38] ^= 1;
  assert.equal(attributeIdentity(a), attributeIdentity(b));
  const patched = patchFileAttributes(a, { name: 'Renamed', slot: 2 });
  assert.deepEqual(patched.subarray(16, 36), a.subarray(16, 36));
  a.fill(65, 16, 23);
  assert.throws(() => patchFileAttributes(a, { name: 'Renamed', slot: 0 }), /Unterminated/);
});
test('late changes to an earlier RAM namespace prevent offering a completed archive', async () => {
  const { fw, neo } = setup();
  fw.applets.push(image(0xa004));
  const write = fw.write.bind(fw);
  let changed = false;
  fw.write = async (b) => {
    await write(b);
    if (!changed && b[0] === 0x1b && b[5] === 0xa0 && b[6] === 4) {
      changed = true;
      fw.files[0].name = 'Changed';
    }
  };
  await assert.rejects(neo.backupRam(), /catalog changed/);
  assert.equal(writes(fw).length, 0);
});
test('non-file applet namespace refusal is recorded and rechecked; AlphaWord remains mandatory', async () => {
  const { fw, neo } = setup();
  fw.missingNamespaces = new Set([0]);
  const archive = unzip(await neo.backupRam()),
    manifest = JSON.parse(new TextDecoder().decode(archive.get('manifest.json')));
  assert.equal(manifest.unavailableNamespaces.length, 1);
  assert.equal(manifest.unavailableNamespaces[0].appletId, 0);
  assert.equal(manifest.files.length, 1);
  assert.equal(writes(fw).length, 0);
  const second = setup();
  second.fw.missingNamespaces = new Set([0xa000]);
  await assert.rejects(second.neo.backupRam(), /0x90/);
});
test('an unavailable namespace becoming available during a bulk backup aborts rather than omitting it', async () => {
  const { fw, neo } = setup();
  fw.missingNamespaces = new Set([0]);
  const write = fw.write.bind(fw);
  fw.write = async (b) => {
    await write(b);
    if (b[0] === 0x1c) fw.missingNamespaces.delete(0);
  };
  await assert.rejects(neo.backupRam(), /appeared/);
  assert.equal(writes(fw).length, 0);
});
