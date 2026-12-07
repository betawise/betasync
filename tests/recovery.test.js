import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { scanRAM, decodeText, PROFILE } from '../src/recovery/scan.js';
import { captureRAM, RAM_SIZE } from '../src/recovery/capture.js';
import { recoveryArchive, readRecoveryZIP } from '../src/recovery/archive.js';
import { zipArchive } from '../src/archive.js';
import fs from 'node:fs';
import {
  prepareCapture,
  command02,
  command17,
  RAM_DUMP_PAYLOAD,
  RAM_DUMP_TRIGGER,
  CAPTURE_RESET,
  CAPTURE_SWITCH,
} from '../src/recovery/capture-commands.js';
import { frame, sum16 } from '../src/protocol.js';
import { dumpArchive } from '../src/recovery/dump-archive.js';

globalThis.crypto ??= webcrypto;
const enc = new TextEncoder();
function put(b, a, n, value) {
  const v = new DataView(b.buffer, b.byteOffset + a, n);
  if (n === 2) v.setUint16(0, value);
  else v.setUint32(0, value);
}
function record(b, slot, start, capacity, text, length = text.length) {
  const a = PROFILE.table + slot * 0x48;
  put(b, a, 4, start);
  put(b, a + 4, 4, length);
  put(b, a + 8, 4, length);
  put(b, a + 12, 4, capacity);
  put(b, a + 0x20, 4, 4);
  b.set(enc.encode(`File ${slot}\0`), a + 0x34);
  put(b, a + 0x44, 2, slot + 1);
  b.set(text, start);
}
function fixture() {
  const b = new Uint8Array(RAM_SIZE);
  put(b, PROFILE.floor, 4, PROFILE.top);
  return b;
}

test('text parser preserves writing around gaps, escaped gap glyphs, hidden text and opaque payloads', () => {
  const b = Uint8Array.from([
    65, 0xa7, 0xa7, 66, 0xb0, 0xa7, 0xb0, 0xb1, 1, 0xb1, 67, 0xb2, 1, 0xb2, 0xb8, 7, 0xa7, 0, 65, 7,
    0xb8, 13,
  ]);
  const result = decodeText(b);
  assert.equal(result.text, 'AB[a7]C\n');
  assert.deepEqual(result.gaps, [{ start: 1, end: 3 }]);
  assert.equal(result.issues, 1);
  assert.equal(decodeText(Uint8Array.of(0xb1, 1)).malformed, 1);
});

test('AS3000 native text conversion matches independent expectations, including non-Neo controls', () => {
  const rows = JSON.parse(
    fs.readFileSync(new URL('./fixtures/recovery-text.json', import.meta.url)),
  );
  for (const row of rows) {
    const decoded = decodeText(new Uint8Array(Buffer.from(row.raw, 'hex')), {
      skipHidden: !!row.skipHidden,
    });
    assert.equal(Buffer.from(decoded.plainBytes).toString('hex'), row.plain, row.name);
    assert.equal(decoded.malformed, 0, row.name);
  }
  assert.equal(
    decodeText(Uint8Array.of(0xa1, 0xa3, 0xad, 0x81, 0x8d, 0x0a)).text,
    ' \t-[81][8d][0a]',
  );
});

test('stored length includes gap padding; decoded length and NUL diagnostics remain separate', () => {
  const empty = decodeText(new Uint8Array(512).fill(0xa7));
  assert.equal(empty.storedBytes, 512);
  assert.equal(empty.gapBytes, 512);
  assert.equal(empty.decodedBytes, 0);
  assert.equal(empty.text, '');
  assert.deepEqual(empty.contentWarnings, []);
  const padded = decodeText(Uint8Array.from([65, 0xa7, 0xa7, 66]));
  assert.equal(padded.decodedBytes, 2);
  assert.equal(padded.gapBytes, 2);
  assert.equal(padded.text, 'AB');
  const brokenImport = decodeText(Uint8Array.from([0xa7, 0xa7, 0, 0, 0x8f, 0xa4, 0, 0x80]));
  assert.equal(brokenImport.decodedBytes, 5);
  assert.equal(brokenImport.nulBytes, 3);
  assert.deepEqual([...brokenImport.plainBytes], [0, 0, 0x8f, 0, 0x80]);
  assert.match(brokenImport.contentWarnings.join(' '), /present in RAM/);
  assert.match(brokenImport.text, /\[00\].*\[8f\].*\[80\]/);
});

test('explicit US glyph profile changes Unicode rendering, not AS3000 parsing or native bytes', () => {
  const raw = Uint8Array.of(0, 0x1d, 0x9d, 0xc9, 0xb0, 0xbd, 0xb0, 0x11, 0xa1, 13);
  const conservative = decodeText(raw),
    us = decodeText(raw, { glyphProfile: 'us' });
  assert.equal(us.text, '■ΩπÉ½⅓ \n');
  assert.equal(us.unmapped, 0);
  assert.deepEqual(us.plainBytes, conservative.plainBytes);
  assert.equal(
    decodeText(Uint8Array.of(6, 0x16, 0x17, 0x1b, 0x81, 0x90), { glyphProfile: 'us' }).text,
    '❏↩□θ¬‵',
  );
  assert.match(conservative.text, /\[00\]/);
  assert.throws(() => decodeText(raw, { glyphProfile: 'unknown' }), /Unknown text glyph profile/);
});

test('recovery can preserve form markup that native plain export intentionally omits', () => {
  const raw = Uint8Array.from([
    65,
    0xa8,
    ...enc.encode('<form>Prompt<BR></form><FORMDATA></FORMDATA>'),
    0xa9,
    66,
  ]);
  assert.equal(decodeText(raw).text, 'AB');
  const preserved = decodeText(raw, { includeForms: true });
  assert.equal(preserved.text, 'A<form>Prompt<BR></form><FORMDATA></FORMDATA>B');
  assert.equal(preserved.formBytes, raw.length - 2);
  assert.equal(preserved.malformed, 0);
});

test('measured SmallROM overwrite reconstructs slot 14 from 13/15 and retains length low word', () => {
  const b = fixture(),
    base = PROFILE.arena;
  record(b, 13, base, 512, enc.encode('Previous file.'));
  const content = Uint8Array.from([
    ...enc.encode('Last hope writing'),
    ...new Uint8Array(80).fill(0xa7),
  ]);
  record(b, 14, base + 512, 1024, content);
  record(b, 15, base + 1536, 512, enc.encode('Following file.'));
  // The measured overwrite destroys slot 14 start and upper half of length,
  // but not its low word. It also destroys saved length and capacity.
  b.fill(0x90, 0x1432, 0x1438);
  b.fill(0x80, 0x143a, 0x144a);
  const before = b.slice();
  const report = scanRAM(b, { damage: 'yes' });
  const c = report.candidates.find((c) => c.slot === 14);
  assert.equal(c.start, base + 512);
  assert.equal(c.allocationEnd, base + 1536);
  assert.equal(c.end, base + 512 + content.length);
  assert.equal(c.text, 'Last hope writing');
  assert.equal(c.confidence, 'Inferred');
  assert.match(c.evidence.join(' '), /Endpoint agrees/);
  assert.deepEqual(b, before, 'analysis must never repair the original image');
});

test('upper-word bit flip is recoverable; ambiguous length alternatives stay explicit', () => {
  const b = fixture(),
    start = PROFILE.arena;
  record(b, 0, start, 512, enc.encode('First file'));
  record(b, 1, start + 512, 0x12000, enc.encode('Damaged header but intact writing'));
  record(b, 2, start + 512 + 0x12000, 512, enc.encode('Last file'));
  put(b, PROFILE.table + 0x48, 4, (start + 512) ^ 0x80000000);
  put(b, PROFILE.table + 0x48 + 4, 4, 0x80000020);
  const c = scanRAM(b).candidates.find((c) => c.slot === 1);
  assert.equal(c.start, start + 512);
  assert.deepEqual(
    c.lengths.map((v) => v.length),
    [32, 65568],
  );
  assert.equal(c.confidence, 'Inferred');
});

test('an in-range upper-word start corruption is corrected before it poisons the previous capacity', () => {
  const b = fixture(),
    start = PROFILE.arena;
  record(b, 0, start, 512, enc.encode('First file'));
  record(b, 1, start + 512, 512, enc.encode('Second file'));
  record(b, 2, start + 1024, 512, enc.encode('Third file'));
  put(b, PROFILE.table + 0x48, 4, (start + 512) ^ 0x10000);
  const report = scanRAM(b);
  assert.equal(report.candidates.find((c) => c.slot === 0).allocationEnd, start + 512);
  assert.equal(report.candidates.find((c) => c.slot === 1).start, start + 512);
});

test('content scan recovers orphaned text with no usable headers and does not call it a verified file', () => {
  const b = fixture();
  const text = enc.encode('A document without a file header. More writing survives here.');
  b.set(text, 0x8000);
  b.set(
    Uint8Array.from([
      ...enc.encode('Before the editing gap '),
      ...new Uint8Array(512).fill(0xa7),
      ...enc.encode('and after the gap.\r'),
    ]),
    0x9000,
  );
  const report = scanRAM(b);
  assert.equal(report.candidates.length, 2);
  assert.equal(report.candidates[0].kind, 'fragment');
  assert.equal(report.candidates[0].text, new TextDecoder().decode(text));
  assert.equal(report.candidates[1].text, 'Before the editing gap and after the gap.\n');
  assert.equal(report.candidates[1].gaps.length, 1);
});

test('a plausible but wrong logical length cannot hide writing inside an allocation', () => {
  const b = fixture(),
    text = enc.encode('This writing continues well past the plausible but wrong header length.');
  record(b, 0, PROFILE.arena, 512, text, 4);
  const report = scanRAM(b);
  assert.equal(report.candidates.find((c) => c.kind === 'file').text, 'This');
  const carved = report.candidates.find((c) => c.kind === 'fragment');
  assert.equal(carved.text, new TextDecoder().decode(text));
  assert.match(carved.evidence.join(' '), /header has not suppressed/);
});

test('partial stream neither zero-pads candidates nor labels the image complete', () => {
  const b = fixture();
  record(b, 0, PROFILE.arena, 512, enc.encode('A file arriving in pieces.'));
  const report = scanRAM(b.subarray(0, PROFILE.arena + 12));
  const c = report.candidates[0];
  assert.equal(report.complete, false);
  assert.equal(c.complete, false);
  assert.equal(c.confidence, 'Receiving');
  assert.equal(c.end, PROFILE.arena + 12);
  assert.equal(c.text, 'A file arriv');
  assert.throws(() => scanRAM(new Uint8Array(RAM_SIZE + 1)));
});

function transport(chunks, { fail = false, signal } = {}) {
  let i = 0;
  return {
    input: { endpointNumber: 1, packetSize: 8 },
    writes: [],
    reads: [],
    closed: false,
    async bounded(promise) {
      return promise;
    },
    async write(b) {
      this.writes.push(b);
    },
    async close() {
      this.closed = true;
    },
    device: {
      async transferIn(endpoint, size) {
        assert.equal(endpoint, 1);
        assert.equal(size, 8);
        if (fail && i === chunks.length) throw new Error('USB unplugged');
        const bytes = chunks[i++] || new Uint8Array(8);
        if (signal && i === 2) signal.abort();
        return { status: 'ok', data: new DataView(bytes.buffer, bytes.byteOffset, bytes.length) };
      },
    },
  };
}
test('USB receive-only streams 256 KiB without any command or reset and closes at exact length', async () => {
  const t = transport([Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7)]);
  let received = 0;
  await captureRAM(t, {
    onChunk(bytes, offset) {
      assert.equal(offset, received);
      received += bytes.length;
    },
  });
  assert.equal(received, RAM_SIZE);
  assert.equal(t.writes.length, 0);
  assert.equal(t.closed, true);
});
test('configured hooks run 02 then 17 once without retrying an interrupted stream', async () => {
  const t = transport([Uint8Array.of(0, 0, 0, 0, 0, 0, 2, 0)], { fail: true });
  const commands = {
    command02: async (usb) => usb.write(Uint8Array.of(2)),
    command17: async (usb) => usb.write(Uint8Array.of(0x17)),
  };
  let retained = 0;
  await assert.rejects(
    captureRAM(t, {
      prepare: (usb, options) => prepareCapture(usb, { ...options, commands }),
      onChunk(b) {
        retained += b.length;
      },
    }),
    /unplugged/,
  );
  assert.deepEqual(
    t.writes.map((b) => [...b]),
    [[2], [0x17]],
  );
  assert.equal(retained, 8);
  assert.equal(t.closed, true);
});
test('capture cancellation retains the last returned packet and closes the session', async () => {
  const controller = new AbortController(),
    t = transport([], { signal: controller });
  let retained = 0;
  await assert.rejects(
    captureRAM(t, {
      signal: controller.signal,
      onChunk(b) {
        retained += b.length;
      },
    }),
    /stopped/,
  );
  assert.equal(retained, 16);
  assert.equal(t.closed, true);
});
test('all 17 response bytes are raw RAM even when the first packet resembles a checksummed status', async () => {
  const t = transport([Uint8Array.of(0x55, 0, 0, 0, 0, 0, 0, 0x55)]);
  let retained = 0;
  let first;
  await captureRAM(t, {
    prepare: async (usb) => usb.write(Uint8Array.of(0x17)),
    onChunk(b) {
      first ??= b.slice();
      retained += b.length;
    },
  });
  assert.deepEqual([...first], [0x55, 0, 0, 0, 0, 0, 0, 0x55]);
  assert.equal(retained, RAM_SIZE);
  assert.equal(t.writes.length, 1);
});

test('capture-only ZIP opens in the independent image browser without analysis dependencies', async () => {
  const bytes = Uint8Array.of(1, 2, 3, 4, 5);
  assert.deepEqual(readRecoveryZIP(await dumpArchive(bytes, { kind: 'usb' })), bytes);
});
test('recovery ZIP round-trips exact partial RAM; corrupted CRC and ambiguous RAM entries fail', async () => {
  const b = fixture();
  b.set(enc.encode('This orphaned writing should survive ZIP export.'), PROFILE.arena);
  const partial = b.slice(0, PROFILE.arena + 80);
  const zip = await recoveryArchive(partial, { source: { name: 'partial.bin' } });
  assert.deepEqual(readRecoveryZIP(zip), partial);
  const corrupt = zip.slice();
  corrupt[30 + 'ram.bin'.length + 10] ^= 1;
  assert.throws(() => readRecoveryZIP(corrupt), /checksum/);
  assert.throws(
    () => readRecoveryZIP(zipArchive([{ name: 'other.bin', bytes: partial }])),
    /ram.bin/,
  );
});

test('configured payload and segment complete 02 upload then 17 with valid command checksums', async () => {
  const writes = [],
    replies = [new TextEncoder().encode('Switched'), frame(0x42), frame(0x43)];
  const usb = {
    async write(bytes) {
      writes.push(bytes.slice());
    },
    async read(n) {
      assert.equal(n, 8);
      return replies.shift();
    },
  };
  await prepareCapture(usb);
  assert.deepEqual(writes, [
    CAPTURE_RESET,
    CAPTURE_SWITCH,
    frame(2, RAM_DUMP_PAYLOAD.length, sum16(RAM_DUMP_PAYLOAD)),
    RAM_DUMP_PAYLOAD,
    frame(0x17, RAM_DUMP_TRIGGER.value, RAM_DUMP_TRIGGER.argument),
  ]);
  assert.equal(replies.length, 0);
});
test('recovery upload fails on rejected ACKs and cancellation prevents 17', async () => {
  for (const status of [0x90, 0x8e]) {
    const writes = [];
    const usb = {
      async write(b) {
        writes.push(b);
      },
      async read() {
        return frame(status);
      },
    };
    await assert.rejects(command02(usb), /expected status/);
    assert.equal(writes.length, 1);
  }
  const controller = new AbortController();
  controller.abort();
  const usb = {
    async write() {
      assert.fail('must not write after abort');
    },
  };
  await assert.rejects(command02(usb, { signal: controller.signal }), /stopped/);
  await assert.rejects(command17(usb, { signal: controller.signal }), /stopped/);
});

test('02 checksum errors identify the ACK phase and received bytes, never masquerade as RAM validation', async () => {
  const usb = {
    async write() {},
    async read() {
      return Uint8Array.of(0, 0, 0, 0, 0, 0, 2, 0);
    },
  };
  await assert.rejects(
    command02(usb),
    /Command 0x02 acknowledgment \(expected 0x42\).*Received: 00 00 00 00 00 00 02 00/,
  );
});

test('bootstrap rejects an unselected endpoint before sending 02 or 17', async () => {
  const writes = [];
  const usb = {
    async write(b) {
      writes.push(b.slice());
    },
    async read() {
      return new Uint8Array(8);
    },
  };
  await assert.rejects(prepareCapture(usb), /System\/updater selection failed/);
  assert.deepEqual(writes, [CAPTURE_RESET, CAPTURE_SWITCH]);
});

for (const size of [0x40000, 0x80000])
  test(`auto capture reads exactly ${size} bytes from the raw RAM size marker`, async () => {
    const first = Uint8Array.of(0, size >>> 16, 0, 0, 0x52, 0x41, 0x4d, 0x44);
    const t = transport([first]);
    let received = 0,
      detected;
    await captureRAM(t, {
      ramSize: 'auto',
      onSize(size) {
        detected = size;
      },
      onChunk(bytes, offset) {
        assert.equal(offset, received);
        received += bytes.length;
      },
    });
    assert.equal(detected, size);
    assert.equal(received, size);
    assert.equal(t.closed, true);
  });
test('auto capture rejects unknown size or missing marker and retains the first raw packet', async () => {
  for (const first of [new Uint8Array(8), Uint8Array.of(0, 6, 0, 0, 0x52, 0x41, 0x4d, 0x44)]) {
    const t = transport([first]);
    let retained;
    await assert.rejects(
      captureRAM(t, {
        ramSize: 'auto',
        onChunk(bytes) {
          retained = bytes;
        },
      }),
      /capture size/,
    );
    assert.deepEqual(retained, first);
    assert.equal(t.closed, true);
  }
});

test('auto capture accumulates a split first packet without dropping raw bytes', async () => {
  const first = Uint8Array.of(0, 8, 0, 0, 0x52, 0x41, 0x4d, 0x44);
  let received = 0,
    reads = 0;
  const usb = {
    input: { endpointNumber: 1, packetSize: 8 },
    async bounded(promise) {
      return promise;
    },
    async close() {},
    device: {
      async transferIn(endpoint, size) {
        assert.equal(size, reads === 1 ? 6 : 8);
        const bytes =
          reads === 0 ? first.slice(0, 2) : reads === 1 ? first.slice(2) : new Uint8Array(8);
        reads++;
        return { status: 'ok', data: new DataView(bytes.buffer) };
      },
    },
  };
  await captureRAM(usb, {
    ramSize: 'auto',
    onChunk(bytes, offset) {
      assert.equal(offset, received);
      received += bytes.length;
    },
  });
  assert.equal(received, 0x80000);
  assert.equal(reads, 65537);
});
