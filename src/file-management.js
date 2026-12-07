export const FILE_TAGS = Object.freeze([0xff, 0x2d, 0x2c, 4, 15, 14, 10, 1, 39]);
export function fileName(name) {
  if (typeof name !== 'string' || name !== name.trim() || !/^[\x20-\x7e]{1,15}$/.test(name))
    throw new Error('Use a name of 1–15 printable ASCII characters with no surrounding spaces.');
  return name;
}
export function fileSlot(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot > 8)
    throw new Error('Choose Unbound or File 1–8.');
  return slot;
}
export function validAttributeStrings(bytes) {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length !== 40 ||
    !bytes.subarray(0, 16).includes(0) ||
    !bytes.subarray(16, 23).includes(0)
  )
    throw new Error('Unterminated native file attributes cannot be edited safely.');
}
export function attributeIdentity(bytes) {
  validAttributeStrings(bytes);
  const terminated = (b) => [...b.subarray(0, b.indexOf(0))];
  // Ignore unstable padding, but include secret bytes privately for preservation checks.
  return JSON.stringify([
    terminated(bytes.subarray(0, 16)),
    terminated(bytes.subarray(16, 23)),
    [...bytes.subarray(24, 38)],
  ]);
}
export function patchFileAttributes(original, { name, slot }) {
  validAttributeStrings(original);
  fileName(name);
  fileSlot(slot);
  const bytes = original.slice();
  bytes.fill(0, 0, 16);
  bytes.set(new TextEncoder().encode(name), 0);
  new DataView(bytes.buffer).setUint16(36, FILE_TAGS[slot]);
  return bytes;
}
export function emptyFileAttributes(name, slot) {
  fileName(name);
  fileSlot(slot);
  const bytes = new Uint8Array(40),
    v = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(name));
  v.setUint32(24, 512);
  v.setUint32(32, 4);
  v.setUint16(36, FILE_TAGS[slot]);
  return bytes;
}
export function checkDestination(catalog, name, slot, index = null) {
  if (catalog.some((f) => f.index !== index && f.name.toLowerCase() === name.toLowerCase()))
    throw new Error('Another file already uses that name.');
  if (slot && catalog.some((f) => f.index !== index && f.slot === slot))
    throw new Error(
      `File ${slot} is already assigned. Unbind that document first; assignments are never silently replaced.`,
    );
}
