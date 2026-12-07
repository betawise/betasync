const shared = { stride: 0x48, slots: 128 };
export const PROFILES = Object.freeze({
  as3000: Object.freeze({
    ...shared,
    key: 'as3000',
    name: 'AS3000 · System 3.01',
    size: 0x40000,
    table: 0x1042,
    arena: 0x4558,
    top: 0x3d800,
    floor: 0x354e,
    last: 0x3446,
    encoding: 'as3000',
  }),
  neo301: Object.freeze({
    ...shared,
    key: 'neo301',
    name: 'Neo · System 3.01',
    size: 0x80000,
    table: 0x109a,
    arena: 0x69c0,
    top: 0x7d800,
    floor: 0x35a6,
    last: 0x349e,
    encoding: 'as3000',
  }),
  neo315: Object.freeze({
    ...shared,
    key: 'neo315',
    name: 'Neo · System 3.15',
    size: 0x80000,
    table: 0x10d2,
    arena: 0x1509c,
    top: 0x7b800,
    floor: 0x35de,
    last: 0x34d6,
    encoding: 'neo',
  }),
});
// These paired MainROM pointers survived the original-ROM RAM probes. They
// identify a verified format, not the USB updater's own version string.
export const FIRMWARE_SIGNATURES = Object.freeze({
  as3000: [
    [0x4222, 0x4cf7f2],
    [0x4226, 0x4d0a26],
  ],
  neo301: [
    [0x4344, 0x5d38f0],
    [0x5712, 0x5efa50],
  ],
  neo315: [
    [0x489a, 0x424906],
    [0x5c68, 0x44af8e],
  ],
});
const u32 = (bytes, a) =>
  a + 4 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset + a, 4).getUint32(0) : null;
function validate(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 0x80000)
    throw new Error('Choose a RAM image of at most 524,288 bytes starting at address zero.');
}
export function detectProfile(bytes, { ramSizeHint } = {}) {
  validate(bytes);
  const marker =
    bytes.length >= 8 &&
    bytes[4] === 0x52 &&
    bytes[5] === 0x41 &&
    bytes[6] === 0x4d &&
    bytes[7] === 0x44
      ? u32(bytes, 0)
      : null;
  const markerSize = [0x40000, 0x80000].includes(marker) ? marker : null;
  const liveSize = [0x40000, 0x80000].includes(ramSizeHint) ? ramSizeHint : null;
  if (liveSize && markerSize && liveSize !== markerSize)
    throw new Error(
      'Capture size metadata conflicts with the RAM marker. Keep the BIN and review the image type manually.',
    );
  const size = markerSize || liveSize;
  if (size && bytes.length > size)
    throw new Error(
      'Image is longer than its declared RAM size. Choose a device override to inspect it.',
    );
  const matches = Object.entries(FIRMWARE_SIGNATURES).filter(([, pairs]) =>
    pairs.every(([a, v]) => u32(bytes, a) === v),
  );
  if (matches.length > 1)
    throw new Error(
      'Conflicting MainROM signatures. Choose a device / firmware override to inspect this image.',
    );
  if (matches.length === 1) {
    const profile = PROFILES[matches[0][0]];
    if ((size && size !== profile.size) || bytes.length > profile.size)
      throw new Error(
        'MainROM signature conflicts with the image size. Choose a device / firmware override to inspect it.',
      );
    return {
      profile,
      confidence: 'signature',
      evidence: `Detected ${profile.name} from matching retained MainROM pointers${size ? ' and capture size' : ''}.`,
    };
  }
  // Size establishes the model only. Never call a Neo updater version the
  // MainROM version, or choose between Neo encodings from file size alone.
  if (size === 0x80000 || bytes.length > 0x40000)
    throw new Error(
      'Neo capture detected, but its original MainROM format could not be identified. Open the device / firmware override and choose a known profile.',
    );
  if (
    Object.values(PROFILES)
      .filter((p) => p.size === 0x80000)
      .some((p) => {
        for (let i = 0; i < 2; i++) {
          const a = p.table + i * p.stride,
            start = u32(bytes, a),
            length = u32(bytes, a + 4),
            capacity = u32(bytes, a + 12);
          if (!(
            start >= p.arena &&
            capacity > 0 &&
            start + capacity <= p.top &&
            length <= capacity
          ))
            return false;
        }
        return true;
      })
  )
    throw new Error(
      'A possible partial Neo table was found without a recognized MainROM signature. Choose a device / firmware override.',
    );
  return {
    profile: PROFILES.as3000,
    confidence: 'size',
    evidence:
      size === 0x40000
        ? 'AS3000 capture size detected; using its supported recovery layout. MainROM version could not be confirmed.'
        : 'Using the AS3000 layout for this image size; MainROM version could not be confirmed. Override if this is a partial Neo image.',
  };
}
export function resolveProfile(bytes, key = 'auto', options = {}) {
  validate(bytes);
  if (key === 'auto') return detectProfile(bytes, options).profile;
  const profile = PROFILES[key];
  if (!profile) throw new Error('Unknown recovery profile.');
  if (bytes.length > profile.size)
    throw new Error(
      `Image exceeds ${profile.name} RAM size (${profile.size.toLocaleString()} bytes).`,
    );
  return profile;
}
