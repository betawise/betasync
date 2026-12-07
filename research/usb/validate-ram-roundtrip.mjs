import fs from 'node:fs';
import assert from 'node:assert/strict';
import { scanRAM, decodeText } from '../../src/recovery/scan.js';
const [dumpPath, beforePath, expectedPath] = process.argv.slice(2);
const ram = new Uint8Array(fs.readFileSync(dumpPath));
const before = new Uint8Array(fs.readFileSync(beforePath));
const rows = JSON.parse(fs.readFileSync(expectedPath));
const report = scanRAM(ram, { carve: false, includeForms: true });
assert.equal(ram.length, 0x40000);
assert.equal(report.smallrom, true);
const results = [];
for (const row of rows) {
  const c = report.candidates.find((c) => c.slot === row.slot);
  assert.ok(c, `missing slot ${row.slot}`);
  const original = new DataView(before.buffer, before.byteOffset + 0x1042 + row.slot * 72, 72);
  assert.equal(c.start, original.getUint32(0), `start: ${row.source}`);
  assert.equal(c.end - c.start, original.getUint32(4), `stored length: ${row.source}`);
  assert.ok(
    Buffer.from(c.plainBytes).equals(Buffer.from(row.plain, 'hex')),
    `native plaintext mismatch: ${row.source}; actual ${c.plainBytes.length}, expected ${row.plain.length / 2} bytes`,
  );
  const decoded = decodeText(ram.subarray(c.start, c.end), {
    glyphProfile: 'us',
    includeForms: true,
  });
  assert.equal(decoded.text, row.text, `US UTF-8 text: ${row.source}`);
  assert.equal(c.malformed, 0, `token framing: ${row.source}`);
  assert.equal(c.contentWarnings.length, 0, `content health: ${row.source}`);
  results.push({
    source: row.source,
    sourceSHA256: row.sourceSHA256,
    slot: row.slot,
    storedBytes: c.end - c.start,
    gapBytes: c.gapBytes,
    nativeTextBytes: c.plainBytes.length,
    nativeExact: true,
    utf8Exact: true,
    conservativeUTF8Exact: row.ascii,
    unicodeAnnotations: decoded.unmapped,
    conservativeAnnotations: c.unmapped,
    confidence: c.confidence,
  });
}
process.stdout.write(
  JSON.stringify({
    files: results.length,
    nativeExact: results.length,
    utf8Exact: results.filter((r) => r.utf8Exact).length,
    results,
  }),
);
