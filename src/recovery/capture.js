export const RAM_SIZE = 0x40000;
export const NEO_RAM_SIZE = 0x80000;

export function captureSize(packet) {
  if (
    packet.length < 8 ||
    packet[4] !== 0x52 ||
    packet[5] !== 0x41 ||
    packet[6] !== 0x4d ||
    packet[7] !== 0x44
  ) {
    throw new Error('Missing RAM capture size marker. Received bytes have been retained.');
  }
  const size = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint32(0);
  if (size !== RAM_SIZE && size !== NEO_RAM_SIZE)
    throw new Error('Unsupported RAM capture size. Received bytes have been retained.');
  return size;
}

// Preparation is supplied by the caller; this loop sends no commands itself.
// No automatic bootstrap/reset/retry or framed-reply consumption.
// The caller retains every received byte even on cancellation/disconnect.
export async function captureRAM(
  transport,
  {
    prepare = null,
    onPhase = () => {},
    ramSize = RAM_SIZE,
    onSize = () => {},
    signal,
    onChunk = () => {},
    deadlineMs = 10 * 60 * 1000,
  } = {},
) {
  if (ramSize !== 'auto' && ramSize !== RAM_SIZE && ramSize !== NEO_RAM_SIZE)
    throw new Error('Invalid RAM size.');
  let expected = ramSize === 'auto' ? 8 : ramSize;
  const sizePacket = ramSize === 'auto' ? new Uint8Array(8) : null;
  if (!(deadlineMs > 0)) throw new Error('Invalid capture deadline.');
  const abort = () => {
    void transport.close().catch(() => {});
  };
  const check = () => {
    if (signal?.aborted) throw new Error('Capture stopped. Received bytes have been retained.');
    if (Date.now() >= deadline)
      throw new Error('Capture deadline exceeded. Received bytes have been retained.');
  };
  const deadline = Date.now() + deadlineMs;
  signal?.addEventListener('abort', abort, { once: true });
  try {
    check();
    if (prepare) await prepare(transport, { signal, onPhase });
    check();
    onPhase('Receiving RAM…');
    let received = 0;
    while (received < expected) {
      check();
      // One actual endpoint packet at a time, like usb_repl.py. No dependency
      // on a ZLP, short-packet terminator, or checksum on this raw stream.
      const result = await transport.bounded(
        transport.device.transferIn(
          transport.input.endpointNumber,
          Math.min(transport.input.packetSize, expected - received),
        ),
        'RAM stream',
      );
      if (result.status !== 'ok' || !result.data?.byteLength)
        throw new Error('Empty or failed RAM stream read.');
      const bytes = new Uint8Array(
        result.data.buffer,
        result.data.byteOffset,
        result.data.byteLength,
      ).slice();
      if (bytes.length > expected - received)
        throw new Error('RAM stream exceeds the expected size.');
      if (sizePacket && received < 8) sizePacket.set(bytes, received);
      onChunk(bytes, received);
      received += bytes.length;
      if (ramSize === 'auto' && received === 8) {
        expected = captureSize(sizePacket);
        onSize(expected);
      }
      check();
    }
    return received;
  } finally {
    signal?.removeEventListener('abort', abort);
    await transport.close().catch(() => {});
  }
}
