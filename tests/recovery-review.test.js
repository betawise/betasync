import test from 'node:test';
import assert from 'node:assert/strict';
import { boundaryClue } from '../src/recovery/review.js';
import { ramFilename } from '../src/recovery/filename.js';

test('boundary cues flag touching word fragments without inventing continuity across gaps', () => {
  assert.match(boundaryClue({ end: 100 }, { start: 100 }, 'Th', 'ere once'), /Th \| ere/);
  assert.equal(boundaryClue({ end: 99 }, { start: 100 }, 'Th', 'ere once'), '');
  assert.equal(boundaryClue({ end: 100 }, { start: 100 }, 'End.', 'Next'), '');
  assert.match(boundaryClue({ end: 101 }, { start: 100 }, 'End', 'Next'), /overlap/);
});
test('RAM filenames include capture time, model and unmistakable partial size', () => {
  const date = new Date(2026, 11, 3, 12, 34, 56);
  assert.equal(ramFilename(0x40000, 0x40000, date), 'alphasmart-3000-ram-20261203123456.bin');
  assert.equal(ramFilename(0x40000, 24, date), 'alphasmart-3000-ram-20261203123456-partial-24.bin');
  assert.equal(ramFilename(0x80000, 0x80000, date), 'alphasmart-neo-ram-20261203123456.bin');
});
