import { zipArchive, crc32, ARCHIVE_LIMIT } from '../archive.js';
import { scanRAM, decodeText, hex, PROFILE } from './scan.js';

const enc = new TextEncoder();
export const candidateStem = (c) =>
  `${c.kind === 'fragment' ? 'fragment' : `slot-${c.slot ?? 'manual'}`}-${hex(c.start)}-${hex(c.end)}`;

export async function recoveryArchive(
  bytes,
  {
    source = {},
    damage = 'auto',
    manual = [],
    skipHidden = false,
    glyphProfile = 'annotate',
    includeForms = false,
  } = {},
) {
  const image = bytes.slice();
  const report = scanRAM(image, { damage, skipHidden, glyphProfile, includeForms });
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', image));
  const manifest = {
    format: 'betasync-ram-recovery',
    version: 1,
    source,
    capturedAt: new Date().toISOString(),
    image: {
      path: 'ram.bin',
      bytes: image.length,
      expectedBytes: PROFILE.size,
      complete: report.complete,
      sha256: [...digest].map((b) => b.toString(16).padStart(2, '0')).join(''),
    },
    analysis: report,
    damage,
    skipHidden,
    glyphProfile,
    includeForms,
    manual,
  };
  const entries = [{ name: 'ram.bin', bytes: image }];
  for (const original of [...report.candidates, ...manual]) {
    const choice = source.selectedExtents?.find((v) => v.key === original.key);
    const c =
      choice &&
      Number.isInteger(choice.start) &&
      Number.isInteger(choice.end) &&
      choice.start >= 0 &&
      choice.end > choice.start &&
      choice.end <= image.length
        ? { ...original, start: choice.start, end: choice.end }
        : original;
    if (
      !Number.isInteger(c.start) ||
      !Number.isInteger(c.end) ||
      c.start < 0 ||
      c.end > image.length ||
      c.end < c.start
    )
      continue;
    const stem = candidateStem(c),
      raw = image.slice(c.start, c.end);
    const decoded = decodeText(raw, { skipHidden, glyphProfile, includeForms });
    entries.push(
      { name: `recovered/${stem}.raw`, bytes: raw },
      { name: `recovered/${stem}.txt`, bytes: enc.encode(decoded.text) },
      { name: `recovered/${stem}.text8`, bytes: decoded.plainBytes },
    );
    if (c.kind === 'file' && c.allocationEnd > c.end) {
      entries.push({
        name: `allocations/${stem}.raw`,
        bytes: image.slice(c.start, Math.min(c.allocationEnd, image.length)),
      });
    }
  }
  // Preview strings can be regenerated; omit them from JSON to avoid duplicating
  // documents in the manifest. Raw and readable files are separate ZIP entries.
  entries.push({
    name: 'manifest.json',
    bytes: enc.encode(
      JSON.stringify(manifest, (k, v) => (['text', 'plainBytes'].includes(k) ? undefined : v), 2) +
        '\n',
    ),
  });
  entries.push({
    name: 'README.txt',
    bytes: enc.encode(
      'BetaSync AS3000 RAM recovery\n\nram.bin is the exact received prefix, never padded. See manifest.json for completeness and SHA-256.\nRecovered files are candidates, not verified originals. Allocation exports may contain stale tails.\n.text8 files hold native plain bytes using AS3000 conversion rules; .txt files turn CR into LF and annotate glyphs without a verified Unicode mapping. Raw files preserve everything.\nStored extents include gaps and formatting, so they are not text character counts. Glyph selection and hidden-writing policy are recorded as glyphProfile and skipHidden in the manifest. The optional US repertoire matches the neotools default map; custom-font glyphs may differ. NUL/no-ASCII diagnostics indicate bytes actually present in RAM, not characters recoverable by stripping gaps. includeForms records whether stored form markup is retained or omitted; it is never evaluated.\nOpen this ZIP in recovery.html to repeat analysis locally. No credentials or network service are required.\n',
    ),
  });
  return zipArchive(entries);
}

// Reopen this application's stored ZIPs. Reject ambiguity, CRC errors, oversized
// input, encrypted/deflated entries and path traversal; never execute ZIP content.
export function readRecoveryZIP(zip) {
  if (!(zip instanceof Uint8Array) || zip.length > ARCHIVE_LIMIT)
    throw new Error('ZIP exceeds 32 MiB.');
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50 && i + 22 + v.getUint16(i + 20, true) === zip.length) {
      end = i;
      break;
    }
  }
  if (end < 0 || v.getUint16(end + 4, true) || v.getUint16(end + 6, true))
    throw new Error('Unsupported ZIP directory.');
  const count = v.getUint16(end + 10, true),
    size = v.getUint32(end + 12, true),
    offset = v.getUint32(end + 16, true);
  if (count > 4096 || offset + size !== end || v.getUint16(end + 8, true) !== count)
    throw new Error('Invalid ZIP directory size.');
  let pos = offset,
    ram = null;
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || v.getUint32(pos, true) !== 0x02014b50)
      throw new Error('Invalid ZIP entry.');
    const flags = v.getUint16(pos + 8, true),
      method = v.getUint16(pos + 10, true);
    const crc = v.getUint32(pos + 16, true),
      compressed = v.getUint32(pos + 20, true),
      length = v.getUint32(pos + 24, true);
    const nameLength = v.getUint16(pos + 28, true),
      extra = v.getUint16(pos + 30, true),
      comment = v.getUint16(pos + 32, true),
      local = v.getUint32(pos + 42, true);
    if (pos + 46 + nameLength + extra + comment > end) throw new Error('Truncated ZIP directory.');
    const nameBytes = zip.subarray(pos + 46, pos + 46 + nameLength);
    const name = new TextDecoder().decode(nameBytes);
    if (
      seen.has(name) ||
      name.startsWith('/') ||
      name.includes('\\') ||
      name.split('/').some((s) => s === '..' || s === '.')
    )
      throw new Error('Unsafe or duplicate ZIP path.');
    seen.add(name);
    if (name === 'ram.bin') {
      if (flags & 9 || method || compressed !== length || length > PROFILE.size)
        throw new Error(
          'ram.bin must be an unencrypted stored entry of up to 256 KiB (as exported by this page).',
        );
      if (local + 30 > offset || v.getUint32(local, true) !== 0x04034b50)
        throw new Error('Invalid RAM local header.');
      const ln = v.getUint16(local + 26, true),
        le = v.getUint16(local + 28, true),
        start = local + 30 + ln + le;
      if (
        start + length > offset ||
        new TextDecoder().decode(zip.subarray(local + 30, local + 30 + ln)) !== name
      )
        throw new Error('Invalid RAM entry bounds.');
      ram = zip.slice(start, start + length);
      if (crc32(ram) !== crc) throw new Error('RAM image ZIP checksum mismatch.');
    }
    pos += 46 + nameLength + extra + comment;
  }
  if (pos !== end || ram === null) throw new Error('ZIP must contain exactly one ram.bin.');
  return ram;
}
