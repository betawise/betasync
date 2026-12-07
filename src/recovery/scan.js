// Explicit AS3000/Neo layouts; never infer text encoding from model alone.
// See profiles.js and research/usb/neo-recovery.md. Input bytes are unchanged.
import { decodeText, FIXED as fixed, VARIABLE as variable } from './decode.js';
export { decodeText } from './decode.js';
import { PROFILES, resolveProfile } from './profiles.js';
export const PROFILE = PROFILES.as3000;
export const hex = (n) => n.toString(16).toUpperCase().padStart(6, '0');
const u32 = (b, a) =>
  a + 4 <= b.length ? new DataView(b.buffer, b.byteOffset + a, 4).getUint32(0) : null;
const u16 = (b, a) => (a + 2 <= b.length ? b[a] * 256 + b[a + 1] : null);
const ascii = (b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126);

function smallromPresent(b) {
  const signature = [0x48, 0xe7, 0x1d, 0x1a, 0x76, 0xff, 0x22, 0x6f, 0, 0x20];
  return (
    b.length >= 0xe8a &&
    signature.every((v, i) => b[0xc1c + i] === v) &&
    u32(b, 0xd82) === 0x0aaa47eb
  );
}

export function scanRAM(
  bytes,
  {
    damage = 'auto',
    carve = true,
    skipHidden = false,
    glyphProfile = 'annotate',
    includeForms = false,
    profile = 'auto',
  } = {},
) {
  const PROFILE = resolveProfile(bytes, profile);
  const decoding = { skipHidden, glyphProfile, includeForms, encoding: PROFILE.encoding };
  const smallrom =
    PROFILE.key === 'as3000' && (damage === 'yes' || (damage === 'auto' && smallromPresent(bytes)));
  // Conservative envelopes: marker-equal bytes inside these writes are not proof
  // of preservation. In particular 1438..1439 is an observed untouched low word.
  // Neo writes different headers. Conservatively exclude the entire known
  // protocol workspace, not the AS3000-only erase-worker footprint.
  const damaged =
    PROFILE.size === 0x80000 && damage !== 'no'
      ? [
          [0xc1c, 0xc28],
          [0x141c, 0x1432],
          [0x1c32, 0x1c36],
          [0x1c5a, 0x1c60],
          [0x1c70, 0x1c9c],
          [0x1cdc, 0x1ce0],
          [0x1d0a, 0x1d0e],
        ]
      : smallrom
        ? [
            [0x141c, 0x1438],
            [0x143a, 0x144a],
            [0x1456, 0x146c],
            [0x1c6c, 0x1c70],
            [0x1c96, 0x1c99],
            [0x1c9a, 0x1c9e],
            [0x1fe8, 0x1fec],
            [0x1ff8, 0x1ffc],
          ]
        : [];
  const tainted = (a, n) => damaged.some(([s, e]) => a < e && a + n > s);
  const floor = u32(bytes, PROFILE.floor);
  const top = floor >= PROFILE.arena && floor <= PROFILE.top ? floor : PROFILE.top;
  const pointer = (n) => Number.isInteger(n) && n >= PROFILE.arena && n < top;
  const capacity = (n) => Number.isInteger(n) && n > 0 && n <= top - PROFILE.arena;
  const last = u32(bytes, PROFILE.last);
  const lastSlot =
    last >= PROFILE.table &&
    last < PROFILE.table + PROFILE.stride * PROFILE.slots &&
    (last - PROFILE.table) % PROFILE.stride === 0
      ? (last - PROFILE.table) / PROFILE.stride
      : null;
  const slots = [];
  for (let slot = 0; slot < PROFILE.slots; slot++) {
    const a = PROFILE.table + slot * PROFILE.stride;
    if (a + PROFILE.stride > bytes.length) break;
    const rawStart = u32(bytes, a),
      rawCapacity = u32(bytes, a + 12);
    const nameData = bytes.subarray(a + 0x34, a + 0x44);
    const terminator = nameData.indexOf(0);
    const name =
      !tainted(a + 0x34, 16) &&
      terminator >= 0 &&
      nameData.subarray(0, terminator).every((v) => v >= 32 && v <= 126)
        ? new TextDecoder().decode(nameData.subarray(0, terminator))
        : '';
    slots.push({
      slot,
      address: a,
      rawStart,
      rawCapacity,
      rawLength: u32(bytes, a + 4),
      savedLength: u32(bytes, a + 8),
      fileId: tainted(a + 0x44, 2) ? null : u16(bytes, a + 0x44),
      name,
      start: !tainted(a, 4) && pointer(rawStart) ? rawStart : null,
      capacity: !tainted(a + 12, 4) && capacity(rawCapacity) ? rawCapacity : null,
      evidence: [],
      inferred: false,
    });
  }
  // Slot order is physical allocation order. Repair only from adjacent records,
  // never by replacing the RAM image or treating marker fill as a valid record.
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < slots.length; i++) {
      const r = slots[i],
        prev = slots[i - 1],
        next = slots[i + 1];
      if (prev?.start != null && prev.capacity !== null) {
        const start = prev.start + prev.capacity;
        const repairable =
          r.start === null || (r.start !== start && (r.rawStart & 0xffff) === (start & 0xffff));
        if (repairable && pointer(start) && next?.start != null && start < next.start) {
          r.start = start;
          r.inferred = true;
          r.evidence.push('Start reconstructed from previous slot start + capacity.');
        }
      }
      if (r.start === null && r.capacity !== null && next?.start != null) {
        const start = next.start - r.capacity;
        if (pointer(start) && (r.rawStart & 0xffff) === (start & 0xffff)) {
          r.start = start;
          r.inferred = true;
          r.evidence.push(
            'Start reconstructed backward from next slot and retained capacity; low word agrees.',
          );
        }
      }
    }
    for (let i = 0; i < slots.length; i++) {
      const r = slots[i],
        next = slots[i + 1];
      if (r.start !== null && next?.start != null && next.start > r.start) {
        const adjacent = next.start - r.start;
        if (r.capacity === null || r.capacity !== adjacent) {
          r.evidence.push(
            `Capacity reconstructed from next slot: ${adjacent} bytes (record said ${r.rawCapacity}).`,
          );
          r.capacity = adjacent;
          r.inferred = true;
        } else if (!r.evidence.includes('Next slot confirms allocation end.'))
          r.evidence.push('Next slot confirms allocation end.');
      }
    }
  }
  const candidates = [];
  for (const r of slots) {
    if (r.start === null || r.capacity === null || r.start + r.capacity > top) continue;
    // A plausible last-header pointer is supporting evidence, not a hard cutoff.
    const allocationEnd = r.start + r.capacity;
    const evidence = [...r.evidence];
    if (lastSlot !== null && r.slot <= lastSlot) evidence.push('Within recorded active table.');
    const a = r.address;
    const lengths = [];
    if (!tainted(a + 4, 4) && r.rawLength <= r.capacity)
      lengths.push({ length: r.rawLength, reason: 'Recorded logical length fits allocation.' });
    if (!tainted(a + 6, 2)) {
      const low = r.rawLength & 0xffff;
      for (let n = low; n <= r.capacity; n += 0x10000) {
        if (!lengths.some((v) => v.length === n))
          lengths.push({
            length: n,
            reason: 'Candidate from surviving length low word; upper word may be corrupt.',
          });
      }
    }
    const availableEnd = Math.min(allocationEnd, bytes.length);
    if (availableEnd <= r.start) continue;
    const allocation = bytes.subarray(r.start, availableEnd);
    const decodedAllocation = decodeText(allocation, decoding);
    for (const option of lengths) {
      if (option.length <= allocation.length) {
        const gap = decodedAllocation.gaps.find((g) => g.end === option.length);
        if (gap) option.reason += ' Endpoint agrees with end of an A7 gap.';
      }
    }
    if (!lengths.length)
      evidence.push(
        'No reliable logical length; exporting allocation including possible stale tail.',
      );
    const primary = lengths[0]?.length ?? r.capacity;
    const end = Math.min(r.start + primary, bytes.length);
    const complete = allocationEnd <= bytes.length;
    const analysis = decodeText(bytes.subarray(r.start, end), decoding);
    evidence.push(...lengths.map((v) => `${v.length} bytes: ${v.reason}`));
    if (r.fileId === null)
      evidence.push(
        'File ID damaged; numbering can be reconstructed within the owning applet/user group.',
      );
    if (!complete) evidence.push('Allocation has not been fully received.');
    if (analysis.issues)
      evidence.push(
        `${analysis.issues} unmapped or malformed bytes; readable export uses hex annotations.`,
      );
    candidates.push({
      key: `slot-${r.slot}`,
      kind: 'file',
      slot: r.slot,
      name: r.name || `Recovered slot ${r.slot}`,
      fileId: r.fileId,
      start: r.start,
      end,
      allocationEnd,
      lengths,
      complete,
      confidence: !complete
        ? 'Receiving'
        : r.inferred || lengths.length !== 1 || tainted(a + 4, 4)
          ? 'Inferred'
          : 'Header consistent',
      evidence,
      ...analysis,
    });
  }
  let omittedFragments = 0;
  if (carve) {
    // Content scan is independent of the table. Even a plausible-but-wrong
    // header must not hide writing in its allocation or presumed stale tail.
    const files = [...candidates];
    let start = null,
      letters = 0,
      meaningful = 0;
    const finish = (end) => {
      if (start !== null && end - start >= 24 && letters >= 12 && meaningful >= 24) {
        if (files.some((c) => c.start === start && c.end === end)) {
          start = null;
          letters = 0;
          meaningful = 0;
          return;
        }
        if (candidates.filter((c) => c.kind === 'fragment').length >= 512) {
          omittedFragments++;
          start = null;
          letters = 0;
          meaningful = 0;
          return;
        }
        const analysis = decodeText(bytes.subarray(start, end), decoding);
        const overlaps = files
          .filter((c) => start < c.allocationEnd && end > c.start)
          .map((c) => c.slot);
        candidates.push({
          key: `fragment-${start}`,
          kind: 'fragment',
          name: `Text fragment at ${hex(start)}`,
          start,
          end,
          allocationEnd: end,
          lengths: [],
          confidence: 'Fragment',
          complete: end < Math.min(bytes.length, top),
          evidence: [
            'Independent content scan; file ownership and exact boundaries are unknown.',
            'May be a deleted copy, allocation slack, or a non-document string.',
            ...(overlaps.length
              ? [
                  `Overlaps candidate allocation slot(s) ${overlaps.join(', ')}; a header has not suppressed this fragment.`,
                ]
              : []),
          ],
          ...analysis,
        });
      }
      start = null;
      letters = 0;
      meaningful = 0;
    };
    for (let i = PROFILE.arena; i < Math.min(bytes.length, top);) {
      const b = bytes[i];
      let n = 0;
      if (ascii(b)) {
        n = 1;
        meaningful++;
        if ((b >= 65 && b <= 90) || (b >= 97 && b <= 122)) letters++;
      } else if (
        (PROFILE.encoding === 'neo'
          ? [0x81, 0x8d, 0x8f, 0xa7, 0xad]
          : [0xa1, 0xa3, 0xa4, 0xa7, 0xad]
        ).includes(b)
      )
        n = 1;
      else if (fixed.has(b) && bytes[i + 2] === b) n = 3;
      else if (
        variable.has(b) &&
        bytes[i + 1] >= 4 &&
        bytes[i + bytes[i + 1] - 2] === bytes[i + 1] &&
        bytes[i + bytes[i + 1] - 1] === b
      )
        n = bytes[i + 1];
      if (n && i + n <= Math.min(bytes.length, top)) {
        if (start === null) start = i;
        i += n;
      } else {
        finish(i);
        i++;
      }
    }
    finish(Math.min(bytes.length, top));
  }
  return {
    profile: PROFILE.name,
    profileKey: PROFILE.key,
    damageApplied: damaged.length > 0,
    received: bytes.length,
    expected: PROFILE.size,
    complete: bytes.length === PROFILE.size,
    smallrom,
    arenaEnd: top,
    lastSlot,
    candidates,
    omittedFragments,
    scannedBytes: Math.max(0, Math.min(bytes.length, top) - PROFILE.arena),
    notes: [
      'Raw image is unchanged. A USB dump is a live stream, not an atomic snapshot.',
      'Header consistent does not certify original contents or boundaries. Alternatives and allocation tails remain available.',
      `Selected ${PROFILE.name} control conversion omits gap/layout records. Hidden writing is ${skipHidden ? 'excluded' : 'included'}; stored form markup is ${includeForms ? 'retained without evaluation' : 'omitted'}. Unicode glyph profile: ${glyphProfile}; native text bytes are also retained.`,
      'Content carving runs independently of headers, but is conservative and may miss damaged, non-ASCII, binary, or applet-specific documents. Manual ranges remain available.',
    ],
  };
}
