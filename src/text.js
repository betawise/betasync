import { NEO_US } from './neo-us.js';
// Input is the ROM's converted byte stream, never raw editor storage.
export function decodeNeoText(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('Invalid Neo text bytes.');
  const chars = [];
  for (const b of bytes) {
    const character = b === 13 ? '\n' : b === 9 ? '\t' : NEO_US[b];
    if (character == null)
      throw new Error(
        `Unmapped Neo US character 0x${b.toString(16).padStart(2, '0')}; keep the raw backup.`,
      );
    chars.push(character);
  }
  return chars.join('');
}
export function textDownloadName(file) {
  const name = file.name
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 80);
  return `neo-file-${file.index}-${name || 'file'}.txt`;
}
