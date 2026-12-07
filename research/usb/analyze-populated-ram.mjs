// Local diagnosis against independent source files; never substitutes them into RAM.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { scanRAM } from '../../src/recovery/scan.js';
const [imagePath, referenceDirectory, reportPath] = process.argv.slice(2);
if (!imagePath || !referenceDirectory)
  throw new Error('Usage: node analyze-populated-ram.mjs RAM.bin SOURCE_DIRECTORY [report.json]');
const ram = new Uint8Array(fs.readFileSync(imagePath));
const references = fs
  .readdirSync(referenceDirectory)
  .filter((n) => n.endsWith('.txt'))
  .map((name) => {
    const bytes = fs.readFileSync(path.join(referenceDirectory, name));
    // Independent signature of the observed installed neotools bytes/str bug:
    // every input byte becomes NUL, with one 8F before each 24th byte.
    const bad = [];
    for (let i = 0; i < bytes.length; i++) {
      if ((i + 1) % 24 === 0) bad.push(0x8f);
      bad.push(0);
    }
    return {
      name,
      stem: path.basename(name, '.txt'),
      bytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      bad: Buffer.from(bad),
    };
  });
const report = scanRAM(ram, { carve: false });
const used = new Set();
const rows = report.candidates.map((c) => {
  const plain = Buffer.from(c.plainBytes),
    known = references.find((r) => r.stem === c.name);
  let signature = 'not-matched',
    matches = [];
  if (known) {
    used.add(known.name);
    if (plain.equals(known.bad)) {
      signature = 'exact-installed-bytes-input-bug';
      matches = [known.name];
    } else if (plain.length && known.bad.subarray(0, plain.length).equals(plain)) {
      signature = 'truncated-installed-bytes-input-bug';
      matches = [known.name];
    }
  } else if (plain.length) {
    matches = references.filter((r) => plain.equals(r.bad)).map((r) => r.name);
    if (matches.length) {
      signature = 'unnamed-exact-bug-signature; filename-unverified';
      if (matches.length === 1) used.add(matches[0]);
    }
  }
  return {
    slot: c.slot,
    name: c.name,
    start: c.start,
    end: c.end,
    allocationEnd: c.allocationEnd,
    storedBytes: c.storedBytes,
    gapBytes: c.gapBytes,
    decodedBytes: c.decodedBytes,
    nulBytes: c.nulBytes,
    readableASCII: c.printable,
    confidence: c.confidence,
    warning: c.contentWarnings,
    signature,
    referenceCandidates: matches,
    referenceBytes: known?.bytes ?? null,
  };
});
const summary = {
  imageSHA256: crypto.createHash('sha256').update(ram).digest('hex'),
  imageBytes: ram.length,
  smallrom: report.smallrom,
  referenceFiles: references.length,
  files: rows,
  referencesNotAccountedFor: references.filter((r) => !used.has(r.name)).map((r) => r.name),
  note: 'Signature matches diagnose bytes already in the dump, not recovered letters. Inferred reference candidates do not establish damaged filenames. Source text is never copied into recovery output.',
};
const output = JSON.stringify(summary, null, 2) + '\n';
if (reportPath) fs.writeFileSync(reportPath, output);
else process.stdout.write(output);
console.error(
  `Analyzed ${rows.length} allocations; ${rows.filter((r) => r.warning.length).length} have NUL/no-ASCII warnings; source files and RAM unchanged.`,
);
