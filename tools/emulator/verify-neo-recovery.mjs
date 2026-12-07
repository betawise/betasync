import fs from 'node:fs';
import assert from 'node:assert/strict';
import { scanRAM } from '../../src/recovery/scan.js';
import { resolveProfile } from '../../src/recovery/profiles.js';
import { decodeText } from '../../src/recovery/decode.js';
const folder = process.argv[2],
  profile = process.argv[3],
  legacy = profile === 'neo301';
for (const r of JSON.parse(fs.readFileSync(`${folder}/cases.json`))) {
  const d = decodeText(new Uint8Array(Buffer.from(r.raw, 'hex')), {
    encoding: legacy ? 'as3000' : 'neo',
    skipHidden: !!r.skipHidden,
  });
  assert.equal(Buffer.from(d.plainBytes).toString('hex'), r.plain, r.name);
}
for (const phase of legacy ? ['before'] : ['before', 'entry']) {
  const bytes = new Uint8Array(fs.readFileSync(`${folder}/${phase}.ram`));
  assert.equal(resolveProfile(bytes).key, profile, `${phase}: retained MainROM identification`);
  const report = scanRAM(bytes, {
    profile: 'auto',
    carve: false,
    damage: phase === 'before' ? 'no' : 'auto',
  });
  for (let slot = 0; slot < 60; slot++) {
    const c = report.candidates.find((c) => c.slot === slot);
    assert.ok(c, `${phase}: missing slot ${slot}`);
    const text = `Recovery ${String(slot).padStart(2, '0')} still here.\n`;
    assert.equal(c.text, text, `${phase}: text slot ${slot}`);
    assert.equal(c.start, (legacy ? 0x69c0 : 0x1509c) + slot * 1024);
    assert.equal(c.gapBytes, 512);
  }
  assert.equal(report.candidates.length, 60);
}
console.log(
  legacy
    ? 'PASS Neo 3.01 recovery: 60 independently known allocations'
    : 'PASS Neo 3.15 recovery: 60 known files before/after original SmallROM entry, including damaged headers',
);
