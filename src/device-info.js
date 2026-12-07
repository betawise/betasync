// Independent decoding of the fixed 64-byte main-ROM version reply.
const ascii = (bytes) => {
  const end = bytes.indexOf(0);
  const field = bytes.subarray(0, end < 0 ? bytes.length : end);
  if ([...field].some((b) => b < 32 || b > 126))
    throw new Error('Unsupported device-information text encoding.');
  return String.fromCharCode(...field).trim();
};
export function deviceInformation(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 64)
    throw new Error('Expected a 64-byte device-information record.');
  const name = ascii(bytes.subarray(6, 25)),
    build = ascii(bytes.subarray(25, 50));
  if (!name) throw new Error('Missing firmware name.');
  // Version components follow the firmware's hexadecimal display convention.
  return Object.freeze({
    name,
    build,
    major: bytes[4],
    minor: bytes[5],
    revision: `${bytes[4].toString(16)}.${bytes[5].toString(16).padStart(2, '0')}`,
    // Retained as diagnostics, not guessed model, serial number or protocol version.
    revisionBytes: [...bytes.subarray(4, 6)].map((b) => b.toString(16).padStart(2, '0')).join(' '),
    hardwareBytes: [...bytes.subarray(50)].map((b) => b.toString(16).padStart(2, '0')).join(' '),
  });
}
