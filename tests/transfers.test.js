import test from 'node:test';
import assert from 'node:assert/strict';
import { NeoSession, attributes, WriteFailure, frame } from '../src/protocol.js';
import { appletMetadata, inspectAppletImage, appletDownloadName } from '../src/images.js';
import { Firmware, image, put } from './fixtures/firmware.js';
const enc = new TextEncoder();
const current = (fw) => attributes(fw.attrs(fw.files[0]), fw.files[0].index);
const ops = (fw) => fw.trace.map((t) => t[0]);
const mutating = (fw) =>
  fw.trace.filter((t) => [0x1f, 0x06, 0x02, 0x0b, 0x07, 0x15].includes(t[0]));

test('applet list paginates seven at a time and includes the final partial page', async () => {
  const fw = new Firmware();
  for (let n = 1; n < 16; n++) fw.applets.push(image(0xa100 + n));
  const list = await new NeoSession(fw).listApplets();
  assert.equal(list.length, 16);
  assert.deepEqual(fw.trace, [
    [4, 0, 7],
    [4, 7, 7],
    [4, 14, 7],
  ]);
  assert.equal(list[15].id, 0xa10f);
});
test('applet catalog stops correctly on an exact full page and an empty following page', async () => {
  const fw = new Firmware();
  for (let n = 1; n < 7; n++) fw.applets.push(image(0xa100 + n));
  assert.equal((await new NeoSession(fw).listApplets()).length, 7);
  assert.deepEqual(fw.trace, [
    [4, 0, 7],
    [4, 7, 7],
  ]);
});
test('duplicate IDs and excessive pages fail rather than producing an ambiguous install target', async () => {
  const fw = new Firmware();
  fw.applets.push(image(0));
  await assert.rejects(new NeoSession(fw).listApplets(), /Duplicate/);
  assert.equal(fw.closed, true);
});
test('full applet catalog supports all 32 slots', async () => {
  const fw = new Firmware();
  for (let n = 1; n < 32; n++) fw.applets.push(image(0xa100 + n));
  assert.equal((await new NeoSession(fw).listApplets()).length, 32);
});
test('applet binary and System downloads are exact, including native bytes', async () => {
  const fw = new Firmware();
  fw.applets.push(image(0xa160, 2200));
  const neo = new NeoSession(fw);
  const list = await neo.listApplets();
  for (const entry of list)
    assert.deepEqual(
      await neo.readApplet(entry),
      fw.applets.find((b) => b[0x14] * 256 + b[0x15] === entry.id),
    );
  assert.match(appletDownloadName(list[0]), /\.os3kos$/);
  assert.match(appletDownloadName(list[1]), /\.os3kapp$/);
});
test('stale applet selection cannot read a replacement silently', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    selected = (await neo.listApplets())[0];
  fw.applets[0][0x3e] = 1;
  await assert.rejects(neo.readApplet(selected), /catalog changed/);
  assert.equal(ops(fw).includes(0x0f), false);
});
test('regular image validation checks framing, length, entry, header version and memory overflow', () => {
  const bytes = image();
  assert.equal(inspectAppletImage(bytes).id, 0xa160);
  for (const change of [
    (b) => (b[0] ^= 1),
    (b) => (b[b.length - 1] ^= 1),
    (b) => put(b, 4, 4, b.length + 4),
    (b) => put(b, 0x84, 4, 0x95),
    (b) => put(b, 0x8c, 4, 0),
    (b) => (b[0x16] = 2),
    (b) => put(b, 0x0c, 4, b.length),
    (b) => put(b, 8, 4, 0xffffffff),
  ]) {
    const bad = bytes.slice();
    change(bad);
    assert.throws(() => inspectAppletImage(bad));
  }
  assert.throws(() => inspectAppletImage(image(0)), /System/);
  assert.throws(() => inspectAppletImage(bytes.subarray(1)));
});
test('install begin packs both high and low memory parts without signed bitwise truncation', () => {
  // 06 + memory 0x012345, image size 0x200: request argument 0x01000200.
  assert.deepEqual([...frame(6, 0x01000200, 0x2345)], [6, 1, 0, 2, 0, 0x23, 0x45, 0x71]);
});
test('file preparation only reads; snapshots payload and provides an independent recovery copy', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    payload = enc.encode('after');
  const plan = await neo.prepareFileWrite(current(fw), payload);
  payload.fill(0);
  const recovery = neo.fileBackup(plan);
  recovery.fill(0);
  assert.equal(new TextDecoder().decode(neo.fileBackup(plan)), 'before');
  assert.deepEqual(mutating(fw), []);
  const result = await neo.writeFile(plan);
  assert.equal(result.verified, true);
  assert.equal(new TextDecoder().decode(fw.files[0].data), 'after');
  await assert.rejects(neo.writeFile(plan), /consumed/);
});
test('file writes address catalog index nine, split 1024-byte blocks, commit and read back all bytes', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    data = Uint8Array.from({ length: 2051 }, (_, n) => n % 256),
    progress = [];
  const plan = await neo.prepareFileWrite(current(fw), data),
    result = await neo.writeFile(plan, (n, t) => progress.push([n, t]));
  assert.deepEqual(result.bytes, data);
  assert.deepEqual(
    fw.trace.find((t) => t[0] === 0x1f),
    [0x1f, 0x09000803, 0xa000],
  );
  assert.deepEqual(
    fw.events.filter((e) => e[0] === 'payload').map((e) => e[1]),
    [1024, 1024, 3],
  );
  assert.deepEqual(progress.at(-1), [2051, 2051]);
  assert.equal(ops(fw).includes(0x0b), false);
  assert.equal(ops(fw).includes(0xff), false);
});
test('empty replacement truncates/commits and verifies without sending an empty upload block', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), new Uint8Array());
  await neo.writeFile(plan);
  assert.equal(fw.files[0].data.length, 0);
  assert.equal(ops(fw).includes(2), false);
  assert.equal(ops(fw).includes(0x15), true);
});
test('same-size content edits after review are rejected before any truncate', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), enc.encode('after'));
  fw.files[0].data[0] ^= 1;
  await assert.rejects(neo.writeFile(plan), /content changed/);
  assert.deepEqual(mutating(fw), []);
});
test('file plans are session-bound and invalid inputs issue no traffic', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), enc.encode('after'));
  const otherFw = new Firmware(),
    other = new NeoSession(otherFw);
  await assert.rejects(other.writeFile(plan), /Unknown/);
  assert.deepEqual(otherFw.trace, []);
  await assert.rejects(other.prepareFileWrite(current(otherFw), new Uint8Array(0x80001)), /size/);
  assert.deepEqual(otherFw.trace, []);
});
test('block completion errors leave uncertain file state and never commit/retry', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), enc.encode('after'));
  fw.completionStatus = 0x8e;
  await assert.rejects(
    neo.writeFile(plan),
    (e) => e instanceof WriteFailure && e.mayHaveChanged && e.phase === 'upload',
  );
  assert.equal(ops(fw).includes(0x15), false);
  assert.equal(fw.files[0].data.length, 0);
  assert.equal(fw.closed, true);
  await assert.rejects(neo.listFiles(), /Reconnect/);
});
test('disconnect after write begin preserves uncertainty and does not silently rollback', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), enc.encode('after'));
  fw.faults.push({ op: 2, error: 'unplugged' });
  await assert.rejects(neo.writeFile(plan), /partial write/);
  assert.equal(fw.files[0].data.length, 0);
  assert.equal(fw.trace.filter((t) => t[0] === 0x1f).length, 1);
});
test('file ACKs do not prove success when readback differs', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), enc.encode('after'));
  fw.corruptFileAfterCommit = true;
  await assert.rejects(
    neo.writeFile(plan),
    (e) => e instanceof WriteFailure && e.phase === 'readback verification',
  );
  assert.equal(fw.closed, true);
});
test('new applet install programs each block after 43 and verifies final catalog and full image', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    bytes = image(0xa160, 2200),
    plan = await neo.prepareAppletInstall(bytes);
  bytes[0x94] ^= 1;
  assert.deepEqual(mutating(fw), []);
  const result = await neo.installApplet(plan);
  assert.equal(result.verified, true);
  assert.deepEqual(fw.events, [
    ['payload', 1024],
    ['program', 1024],
    ['payload', 1024],
    ['program', 1024],
    ['payload', 152],
    ['program', 152],
  ]);
  assert.deepEqual(fw.applets[1], image(0xa160, 2200));
  assert.equal(fw.trace.filter((t) => t[0] === 7).length, 1);
  for (const forbidden of [0xff, 5, 0x11, 8]) assert.equal(ops(fw).includes(forbidden), false);
  await assert.rejects(neo.installApplet(plan), /consumed/);
});
test('existing IDs, full inventory, and insufficient space are rejected before install begin', async () => {
  for (const mode of ['duplicate', 'slots', 'flash', 'ram']) {
    const fw = new Firmware();
    if (mode === 'duplicate') fw.applets.push(image());
    if (mode === 'slots') for (let n = 1; n < 32; n++) fw.applets.push(image(0xa100 + n));
    if (mode === 'flash') fw.flash = 128;
    if (mode === 'ram') fw.ram = 0;
    await assert.rejects(new NeoSession(fw).prepareAppletInstall(image()));
    assert.deepEqual(mutating(fw), []);
  }
});
test('new install rechecks inventory and capacity after review', async () => {
  for (const mode of ['inventory', 'space']) {
    const fw = new Firmware(),
      neo = new NeoSession(fw),
      plan = await neo.prepareAppletInstall(image());
    if (mode === 'inventory') fw.applets.push(image(0xa170));
    else fw.flash = 1;
    await assert.rejects(neo.installApplet(plan));
    assert.deepEqual(mutating(fw), []);
  }
});
test('applet program errors stop before finalize; no automatic erase or retry', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareAppletInstall(image(0xa160, 2200));
  fw.faults.push({ op: 0x0b, status: 0x8c });
  await assert.rejects(
    neo.installApplet(plan),
    (e) => e instanceof WriteFailure && e.phase === 'upload/program',
  );
  assert.equal(ops(fw).includes(7), false);
  assert.equal(fw.events.filter((e) => e[0] === 'payload').length, 1);
});
test('valid program/finalize ACKs are not success if installed bytes differ', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareAppletInstall(image());
  fw.corruptAppletAfterCommit = true;
  await assert.rejects(neo.installApplet(plan), /readback differs/);
  assert.equal(fw.closed, true);
});
test('malformed applet uploads and forged plans cannot issue commands', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw);
  await assert.rejects(neo.prepareAppletInstall(image(0)), /System/);
  await assert.rejects(neo.installApplet({ id: 0xa160 }));
  assert.deepEqual(fw.trace, []);
});

test('malformed applet pages reject overlength, partial records, and corrupt checksums', async () => {
  for (const mode of ['overlength', 'partial', 'checksum']) {
    const fw = new Firmware(),
      original = fw.dataReply.bind(fw);
    fw.dataReply = (op, data) => {
      if (op !== 0x44) return original(op, data);
      if (mode === 'overlength') fw.reply(0x44, 925, 0);
      else if (mode === 'partial') fw.reply(0x44, 131, 0);
      else {
        original(op, data);
        fw.queue[fw.queue.length - 1] ^= 1;
      }
    };
    await assert.rejects(new NeoSession(fw).listApplets());
    assert.equal(fw.closed, true);
  }
});
test('applet download refuses wrong total or a different header even with valid payload checksums', async () => {
  for (const mode of ['length', 'header']) {
    const fw = new Firmware(),
      neo = new NeoSession(fw),
      selected = (await neo.listApplets())[0],
      original = fw.write.bind(fw);
    fw.write = async (bytes) => {
      await original(bytes);
      if (bytes.length === 8 && bytes[0] === 0x0f) {
        if (mode === 'length') {
          fw.queue = [];
          fw.reply(0x53, selected.size + 4);
        } else fw.reader.data[0x3e] ^= 1;
      }
    };
    await assert.rejects(neo.readApplet(selected), mode === 'length' ? /length/ : /header differs/);
  }
});
test('corrupt block-completion header prevents file commit', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), enc.encode('after'));
  const original = fw.write.bind(fw);
  fw.write = async (bytes) => {
    const payload = !!fw.pending;
    await original(bytes);
    if (payload) fw.queue[7] ^= 1;
  };
  await assert.rejects(neo.writeFile(plan), /checksum/);
  assert.equal(ops(fw).includes(0x15), false);
});
test('file commit rejection cannot become a verified result', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    plan = await neo.prepareFileWrite(current(fw), enc.encode('after'));
  fw.faults.push({ op: 0x15, status: 0x90 });
  await assert.rejects(
    neo.writeFile(plan),
    (e) => e instanceof WriteFailure && e.phase === 'commit',
  );
});
test('install begin and finalization rejections never trigger erase/compaction or retry', async () => {
  for (const op of [6, 7]) {
    const fw = new Firmware(),
      neo = new NeoSession(fw),
      plan = await neo.prepareAppletInstall(image());
    fw.faults.push({ op, status: 0x81 });
    await assert.rejects(neo.installApplet(plan), /partial write/);
    assert.equal(fw.trace.filter((t) => t[0] === op).length, 1);
    assert.equal(ops(fw).includes(0x11), false);
    assert.equal(ops(fw).includes(5), false);
  }
});
test('large progressing uploads use a size-aware guard rather than the former two-minute cutoff', async () => {
  const fw = new Firmware(),
    neo = new NeoSession(fw),
    data = new Uint8Array(160 * 1024).fill(65);
  const plan = await neo.prepareFileWrite(current(fw), data),
    write = fw.write.bind(fw),
    original = Date.now;
  let now = 0;
  fw.write = async (bytes) => {
    await write(bytes);
    if (bytes.length === 8 && bytes[0] === 2) now += 1000;
  };
  Date.now = () => now;
  try {
    const result = await neo.writeFile(plan);
    assert.ok(now > 120000);
    assert.equal(result.verified, true);
    assert.deepEqual(result.bytes, data);
  } finally {
    Date.now = original;
  }
});
