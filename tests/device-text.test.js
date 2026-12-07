import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceInformation } from '../src/device-info.js';
import { decodeNeoText, textDownloadName } from '../src/text.js';
import { NeoSession } from '../src/protocol.js';
import { Firmware, image, put } from './fixtures/firmware.js';
const enc = new TextEncoder();
function setup() {
  const fw = new Firmware();
  const app = image(0xa000);
  put(app, 16, 4, 0x40);
  fw.applets.push(app);
  fw.files[0].index = 1;
  fw.files[0].tag = 0x2d;
  fw.files[0].plain = enc.encode('converted\rtext');
  return { fw, neo: new NeoSession(fw) };
}
const mutating = (fw) =>
  fw.trace.some((t) =>
    [2, 5, 6, 7, 8, 0xb, 0xd, 0xe, 0x11, 0x14, 0x15, 0x18, 0x1d, 0x1e, 0x1f, 0x20].includes(t[0]),
  );
test('device information decodes bounded fields and retains uninterpreted hardware bytes', () => {
  const fw = new Firmware();
  fw.version.fill(0xff, 0, 4);
  fw.version.set([3, 0x11], 4);
  fw.version.fill(0xab, 50);
  const info = deviceInformation(fw.version);
  assert.equal(info.revision, '3.11');
  assert.equal(info.revisionBytes, '03 11');
  fw.version[5] = 0x15;
  assert.equal(deviceInformation(fw.version).revision, '3.15');
  fw.version[5] = 1;
  assert.equal(deviceInformation(fw.version).revision, '3.01');
  assert.equal(info.name, 'Synthetic Neo');
  assert.equal(info.build, 'Dec 02 2026');
  assert.equal(info.hardwareBytes, 'ab '.repeat(14).trim());
  assert.equal(Object.hasOwn(info, 'serialNumber'), false);
  assert.equal(Object.hasOwn(info, 'protocolVersion'), false);
  assert.throws(() => deviceInformation(fw.version.subarray(0, 63)), /64-byte/);
  fw.version[6] = 0x80;
  assert.throws(() => deviceInformation(fw.version), /encoding/);
});
test('00 reads exactly the checksummed 64-byte record and separately obtains System metadata', async () => {
  const { fw, neo } = setup();
  const info = await neo.getDeviceInformation();
  assert.deepEqual(fw.trace[0], [0, 0, 0]);
  assert.equal(info.system.id, 0);
  assert.equal(info.system.version, '1.00');
  assert.equal(info.revision, '3.15');
  assert.equal(mutating(fw), false);
});
test('wrong information size, bad checksum and missing System fail closed', async () => {
  for (const fault of ['size', 'checksum', 'system']) {
    const { fw, neo } = setup();
    if (fault === 'size') fw.version = new Uint8Array(63);
    if (fault === 'system') fw.applets = fw.applets.filter((b) => b[20] !== 0);
    if (fault === 'checksum') {
      const reply = fw.dataReply.bind(fw);
      fw.dataReply = (op, data) => {
        reply(op, data);
        if (op === 0x40) fw.queue[8] ^= 1;
      };
    }
    await assert.rejects(neo.getDeviceInformation());
    assert.equal(fw.closed, true);
    assert.equal(mutating(fw), false);
  }
});
test('native text export uses File key rather than catalog index and permits a different converted length', async () => {
  const { fw, neo } = setup();
  fw.files[0].index = 9;
  fw.files.unshift(
    ...Array.from({ length: 8 }, (_, i) => ({
      index: i + 1,
      name: 'Unbound',
      tag: 255,
      flags: 4,
      reserve: 512,
      data: enc.encode('other'),
    })),
  );
  const file = (await neo.listFiles()).find((f) => f.index === 9);
  const bytes = await neo.readTextFile(file);
  assert.equal(decodeNeoText(bytes), 'converted\ntext');
  assert.deepEqual(
    fw.trace.find((t) => t[0] === 0x12),
    [0x12, 0x08000001, 0xa000],
  );
  assert.equal(mutating(fw), false);
  assert.equal(new TextDecoder().decode(await neo.readFile(file)), 'before');
});
test('empty and multi-chunk converted text are complete and bounds checked', async () => {
  for (const size of [0, 2041]) {
    const { fw, neo } = setup();
    fw.files[0].plain = new Uint8Array(size).fill(65);
    const [file] = await neo.listFiles();
    assert.deepEqual(await neo.readTextFile(file), fw.files[0].plain);
    assert.equal(fw.trace.filter((t) => t[0] === 0x10).length, Math.ceil(size / 1016));
  }
  const { fw, neo } = setup();
  fw.files[0].plain = new Uint8Array(0x80001);
  const [file] = await neo.listFiles();
  await assert.rejects(neo.readTextFile(file), /limit/);
  assert.equal(fw.closed, true);
});
test('unbound and non-text files reject export locally without losing raw access', async () => {
  for (const change of [{ tag: 255 }, { flags: 0 }]) {
    const { fw, neo } = setup();
    Object.assign(fw.files[0], change);
    const [file] = await neo.listFiles();
    await assert.rejects(neo.readTextFile(file), /requires/);
    assert.equal(fw.closed, false);
    assert.equal(
      fw.trace.some((t) => t[0] === 0x12),
      false,
    );
    assert.equal((await neo.readFile(file)).length, 6);
  }
});
test('ambiguous, stale and changed-after-export File-key bindings fail without returning wrong text', async () => {
  for (const fault of ['duplicate', 'stale', 'after']) {
    const { fw, neo } = setup();
    const [file] = await neo.listFiles();
    if (fault === 'duplicate') fw.files.push({ ...fw.files[0], index: 2, name: 'Duplicate' });
    if (fault === 'stale') fw.files[0].tag = 0x2c;
    if (fault === 'after') {
      const write = fw.write.bind(fw);
      fw.write = async (b) => {
        await write(b);
        if (b[0] === 0x12) fw.files[0].tag = 0x2c;
      };
    }
    await assert.rejects(neo.readTextFile(file), /binding|metadata/);
    assert.equal(fw.closed, true);
    assert.equal(mutating(fw), false);
    if (fault !== 'after')
      assert.equal(
        fw.trace.some((t) => t[0] === 0x12),
        false,
      );
  }
});
test('unsupported applet semantics and corrupt converted payload are refused', async () => {
  for (const fault of ['applet', 'checksum']) {
    const { fw, neo } = setup();
    const [file] = await neo.listFiles();
    if (fault === 'applet') put(fw.applets[1], 16, 4, 0);
    else {
      const dataReply = fw.dataReply.bind(fw);
      fw.dataReply = (op, data) => {
        dataReply(op, data);
        if (op === 0x4d) fw.queue[8] ^= 1;
      };
    }
    await assert.rejects(neo.readTextFile(file));
    assert.equal(fw.closed, true);
    assert.equal(mutating(fw), false);
  }
});
test('converted Neo US bytes become Unicode without treating native glyph LF as a host newline', () => {
  assert.equal(decodeNeoText(Uint8Array.of(65, 13, 9, 0x0a, 0x80, 0x84)), 'A\n\t↓€„');
  assert.equal(decodeNeoText(Uint8Array.of(0x81, 0x8d, 0xad)), '⌐Φ\u00ad'); // Already converted input; do not strip tokens twice.
  assert.equal(textDownloadName({ index: 9, name: '<>draft.' }), 'neo-file-9-__draft.txt');
  assert.throws(() => decodeNeoText(null));
});
