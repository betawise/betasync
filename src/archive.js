// Minimal independent ZIP writer: stored entries, UTF-8 names, CRC-32, no ZIP64.
const enc = new TextEncoder();
export const ARCHIVE_LIMIT = 32 * 1024 * 1024;
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function zipArchive(entries) {
  if (!Array.isArray(entries) || entries.length > 4096)
    throw new Error('Unsupported archive entry count.');
  const local = [],
    central = [],
    seen = new Set();
  let offset = 0,
    centralSize = 0;
  for (const entry of entries) {
    if (
      typeof entry.name !== 'string' ||
      !/^[a-zA-Z0-9_./-]+$/.test(entry.name) ||
      entry.name.startsWith('/') ||
      entry.name.split('/').some((p) => p === '..' || p === '.' || !p) ||
      seen.has(entry.name)
    )
      throw new Error('Invalid or duplicate archive path.');
    seen.add(entry.name);
    const name = enc.encode(entry.name),
      data = entry.bytes;
    if (
      !(data instanceof Uint8Array) ||
      data.length > ARCHIVE_LIMIT ||
      offset + data.length + name.length + 30 > ARCHIVE_LIMIT
    )
      throw new Error('Archive exceeds 32 MiB limit.');
    const crc = crc32(data),
      header = new Uint8Array(30 + name.length),
      v = new DataView(header.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 0x800, true);
    v.setUint16(12, 0x21, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, data.length, true);
    v.setUint32(22, data.length, true);
    v.setUint16(26, name.length, true);
    header.set(name, 30);
    const dir = new Uint8Array(46 + name.length),
      d = new DataView(dir.buffer);
    d.setUint32(0, 0x02014b50, true);
    d.setUint16(4, 20, true);
    d.setUint16(6, 20, true);
    d.setUint16(8, 0x800, true);
    d.setUint16(14, 0x21, true);
    d.setUint32(16, crc, true);
    d.setUint32(20, data.length, true);
    d.setUint32(24, data.length, true);
    d.setUint16(28, name.length, true);
    d.setUint32(42, offset, true);
    dir.set(name, 46);
    local.push(header, data);
    central.push(dir);
    centralSize += dir.length;
    offset += header.length + data.length;
  }
  const end = new Uint8Array(22),
    e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, entries.length, true);
  e.setUint16(10, entries.length, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  const size = offset + centralSize + 22;
  if (size > ARCHIVE_LIMIT) throw new Error('Archive exceeds 32 MiB limit.');
  const result = new Uint8Array(size);
  let at = 0;
  for (const part of [...local, ...central, end]) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}
export function backupArchive(kind, items, inventory = [], unavailableNamespaces = []) {
  const entries = [],
    manifest = {
      format: 'betasync-backup',
      version: 1,
      kind,
      scope:
        kind === 'rom'
          ? 'Installed non-System applet images only; excludes System, SmallROM, removed images and unused flash.'
          : 'Current-profile indexed raw files; not a physical RAM image. Passwords/settings are not included.',
      sourceInventory: inventory,
      unavailableNamespaces,
      files: [],
    };
  for (const item of items) {
    const id = item.appletId.toString(16).padStart(4, '0');
    const path =
      kind === 'rom'
        ? `applets/${id}.${item.appletId === 0 ? 'os3kos' : 'os3kapp'}`
        : `files/${id}/${item.file.index}.raw`;
    entries.push({ name: path, bytes: item.bytes });
    manifest.files.push({
      path,
      appletId: item.appletId,
      ...(item.file ? { file: item.file } : {}),
      size: item.bytes.length,
      crc32: crc32(item.bytes).toString(16).padStart(8, '0'),
    });
  }
  entries.unshift({
    name: 'manifest.json',
    bytes: enc.encode(JSON.stringify(manifest, null, 2) + '\n'),
  });
  return zipArchive(entries);
}
