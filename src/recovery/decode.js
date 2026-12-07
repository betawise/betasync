// AS3000 System 3.01 TextScanRead facts, not the Neo encoding:
// class table 4EA8FE, plain dispatch 4D5786, walker 4D7A46.
// Native byte equivalents: A1 -> space, A3 -> tab, AD -> hyphen.
// A4 layout marker, A7 gap, A8..A9 form, B0 literal, B1/B2 flags,
// B3/B4/B7 fixed records, B8/B9/BA/BB/BE/BF length-framed records.
import { NEO_US } from '../neo-us.js';
// Explicit neotools default character-map conventions. Seven Unicode labels
// differ from the human-reviewed display repertoire; selecting this profile
// reproduces that interchange map, not a claim about custom-font rendering.
const interchangeGlyphs = new Map([
  [0, '■'],
  [6, '❏'],
  [0x16, '↩'],
  [0x17, '□'],
  [0x1b, 'θ'],
  [0x81, '¬'],
  [0x90, '‵'],
]);
const US_GLYPHS = NEO_US.map((glyph, code) => interchangeGlyphs.get(code) ?? glyph);
export const FIXED = new Set([0xb0, 0xb1, 0xb2, 0xb3, 0xb4, 0xb7]);
export const VARIABLE = new Set([0xb8, 0xb9, 0xba, 0xbb, 0xbe, 0xbf]);
const hostASCII = (b) => b === 9 || b === 13 || (b >= 32 && b <= 126);

// Framing validation is stricter than the ROM's forward walker: damaged tokens
// are surfaced and scanning resumes, rather than trusting an out-of-bounds size.
// Default recovery policy includes hidden writing; skipHidden:true follows the
// native plain export's hidden-region policy. Forms are not expanded/evaluated.
export function decodeText(
  bytes,
  { skipHidden = false, glyphProfile = 'annotate', includeForms = false, encoding = 'as3000' } = {},
) {
  if (!['as3000', 'neo'].includes(encoding)) throw new Error('Unknown text storage encoding.');
  const equivalents =
    encoding === 'neo'
      ? new Map([
          [0x81, 32],
          [0x8d, 9],
          [0xad, 45],
        ])
      : new Map([
          [0xa1, 32],
          [0xa3, 9],
          [0xad, 45],
        ]);
  const layout = encoding === 'neo' ? 0x8f : 0xa4,
    formEnd = encoding === 'neo' ? 0x9d : 0xa9;
  if (!['annotate', 'us'].includes(glyphProfile)) throw new Error('Unknown text glyph profile.');
  const plain = [],
    gaps = [],
    warnings = [];
  let issues = 0,
    records = 0,
    printable = 0,
    flags = 0,
    formBytes = 0;
  const emit = (b) => {
    if (!skipHidden || !(flags & 1)) {
      plain.push(b);
      if (hostASCII(b)) printable++;
    }
  };
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    if (b === 0xa7) {
      const start = i;
      while (i < bytes.length && bytes[i] === 0xa7) i++;
      gaps.push({ start, end: i });
      continue;
    }
    if (equivalents.has(b)) {
      emit(equivalents.get(b));
      i++;
      continue;
    }
    if (b === layout) {
      records++;
      i++;
      continue;
    }
    if (FIXED.has(b)) {
      if (i + 2 < bytes.length && bytes[i + 2] === b) {
        const p = bytes[i + 1];
        records++;
        if (b === 0xb0)
          emit(p); // escaped A7 is a literal, never a gap
        else if (b === 0xb1) flags |= p;
        else if (b === 0xb2) flags &= ~p;
        i += 3;
        continue;
      }
      warnings.push({ offset: i, kind: 'malformed-fixed-record' });
      issues++;
    } else if (VARIABLE.has(b)) {
      const n = bytes[i + 1];
      if (n >= 4 && i + n <= bytes.length && bytes[i + n - 2] === n && bytes[i + n - 1] === b) {
        records++;
        i += n;
        continue;
      }
      warnings.push({ offset: i, kind: 'malformed-variable-record' });
      issues++;
    } else if (b === 0xa8) {
      const end = bytes.indexOf(formEnd, i + 1);
      if (end >= 0) {
        records++;
        formBytes += end + 1 - i;
        // Recovery may retain stored markup, without interpreting/evaluating it.
        // Native plain export omits this envelope; keep that policy selectable.
        if (includeForms) for (let j = i + 1; j < end; j++) emit(bytes[j]);
        i = end + 1;
        continue;
      }
      warnings.push({ offset: i, kind: 'unterminated-form' });
      issues++;
    } else if (b === formEnd) {
      warnings.push({ offset: i, kind: 'unmatched-form-end' });
      issues++;
    }
    emit(b);
    i++;
  }
  let text = '',
    unmapped = 0;
  for (const b of plain) {
    if (b === 13) text += '\n';
    else if (hostASCII(b)) text += String.fromCharCode(b);
    else if (glyphProfile === 'us') text += US_GLYPHS[b];
    else {
      text += `[${b.toString(16).padStart(2, '0')}]`;
      unmapped++;
    }
  }
  const gapBytes = gaps.reduce((sum, gap) => sum + gap.end - gap.start, 0);
  const nulBytes = plain.reduce((sum, b) => sum + Number(b === 0), 0);
  const contentWarnings = [];
  if (nulBytes && !printable)
    contentWarnings.push(
      `The decoded stream contains ${nulBytes.toLocaleString()} NUL glyph byte(s) and no readable ASCII. ` +
        'These bytes are present in RAM. If letters were expected, removing gaps will not recover them. Check the source encoding and a normal-mode readback before repeating capture.',
    );
  return {
    text,
    plainBytes: Uint8Array.from(plain),
    gaps,
    gapBytes,
    storedBytes: bytes.length,
    decodedBytes: plain.length,
    formBytes,
    nulBytes,
    contentWarnings,
    issues: issues + unmapped,
    malformed: issues,
    unmapped,
    warnings,
    records,
    printable,
    hiddenRegionAtEnd: !!(flags & 1),
  };
}
