// SmartApplet container facts are documented in research/protocol/transfers.md.
export const APPLET_RECORD = 0x84;
export const MAX_APPLET = 0x200000;
export const MAX_APPLETS = 32;
export const APPLET_PAGE = 7;
const ascii = (bytes) => {
  const end = bytes.indexOf(0);
  return [...bytes.subarray(0, end < 0 ? bytes.length : end)]
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '�'))
    .join('');
};

export function appletMetadata(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== APPLET_RECORD)
    throw new Error('Expected a 132-byte applet record.');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0) !== 0xc0ffeead) throw new Error('Invalid SmartApplet signature.');
  const size = v.getUint32(4),
    id = v.getUint16(0x14);
  if (size < APPLET_RECORD || size > MAX_APPLET || id === 0xffff)
    throw new Error('Unsupported SmartApplet metadata.');
  return Object.freeze({
    id,
    size,
    ram: v.getUint32(8),
    extraRam: v.getUint32(0x80),
    infoOffset: v.getUint32(0x0c),
    flags: v.getUint32(0x10),
    headerVersion: bytes[0x16],
    fileCount: bytes[0x17],
    name: ascii(bytes.subarray(0x18, 0x3c)) || `Applet ${id.toString(16)}`,
    version: `${bytes[0x3c].toString(16)}.${bytes[0x3d].toString(16).padStart(2, '0')}`,
    fingerprint: [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''),
  });
}

export function inspectAppletImage(bytes) {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length < 0x9c ||
    bytes.length > MAX_APPLET ||
    bytes.length % 4
  ) {
    throw new Error(
      'A regular SmartApplet image must be aligned to four bytes and fit within 2 MiB.',
    );
  }
  const meta = appletMetadata(bytes.subarray(0, APPLET_RECORD));
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (meta.id === 0) throw new Error('System/firmware installation is not supported.');
  if (meta.size !== bytes.length)
    throw new Error('SmartApplet declared size differs from its file length.');
  if (meta.headerVersion !== 1) throw new Error('Unsupported SmartApplet header version.');
  if (v.getUint32(bytes.length - 4) !== 0xcafefeed) throw new Error('Missing SmartApplet footer.');
  const entry = v.getUint32(0x84);
  if (
    entry < 0x94 ||
    entry >= bytes.length - 4 ||
    entry % 2 ||
    v.getUint32(0x88) !== 0 ||
    v.getUint32(0x8c) !== 1 ||
    v.getUint32(0x90) !== 2
  ) {
    throw new Error('Invalid regular SmartApplet entry/ABI markers.');
  }
  if (
    meta.infoOffset &&
    (meta.infoOffset < 0x94 || meta.infoOffset >= bytes.length - 4 || meta.infoOffset % 2)
  ) {
    throw new Error('Invalid SmartApplet information-table offset.');
  }
  const memory = meta.ram + meta.extraRam;
  if (memory > 0xffffff)
    throw new Error('SmartApplet memory request does not fit the 24-bit install fields.');
  return Object.freeze({ ...meta, memory, entry });
}

export function appletDownloadName(applet) {
  const name = applet.name
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 80);
  return `neo-applet-${applet.id.toString(16).padStart(4, '0')}-${name || 'applet'}.${applet.id === 0 ? 'os3kos' : 'os3kapp'}`;
}
