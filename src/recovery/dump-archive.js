import { zipArchive } from '../archive.js';
import { RAM_SIZE, NEO_RAM_SIZE } from './capture.js';

// Capture archive only: no parsing, recovery scan, or third-party dependencies.
export async function dumpArchive(bytes, source = {}) {
  const expectedBytes = source.ramSize ?? RAM_SIZE;
  if (expectedBytes !== RAM_SIZE && expectedBytes !== NEO_RAM_SIZE)
    throw new Error('Invalid RAM size.');
  if (bytes.length > expectedBytes) throw new Error('RAM image exceeds expected size.');
  const image = bytes.slice(),
    digest = new Uint8Array(await crypto.subtle.digest('SHA-256', image));
  const manifest = {
    format: 'betasync-ram-dump',
    version: 1,
    source,
    capturedAt: new Date().toISOString(),
    image: {
      path: 'ram.bin',
      bytes: image.length,
      expectedBytes,
      complete: image.length === expectedBytes,
      sha256: [...digest].map((b) => b.toString(16).padStart(2, '0')).join(''),
    },
    note: 'Exact received bytes, never padded. Live RAM stream, not an atomic snapshot. Open in recovery.html for analysis.',
  };
  return zipArchive([
    { name: 'ram.bin', bytes: image },
    {
      name: 'manifest.json',
      bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n'),
    },
  ]);
}
