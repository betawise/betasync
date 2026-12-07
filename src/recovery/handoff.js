// Transfer a copy directly between same-origin pages; no browser storage/server.
export function offerImage(bytes, source, { host = window, timeout = 30000 } = {}) {
  const token = crypto.randomUUID(),
    origin = host.location.origin;
  let child, timer;
  const cleanup = () => {
    host.removeEventListener('message', receive);
    clearTimeout(timer);
  };
  function receive(event) {
    if (
      event.origin !== origin ||
      event.source !== child ||
      event.data?.type !== 'betasync-image-ready' ||
      event.data.token !== token
    )
      return;
    const image = bytes.slice();
    child.postMessage({ type: 'betasync-ram-image', token, image: image.buffer, source }, origin, [
      image.buffer,
    ]);
    cleanup();
  }
  host.addEventListener('message', receive);
  try {
    child = host.open(`recovery.html#capture=${encodeURIComponent(token)}`, '_blank');
  } catch (error) {
    cleanup();
    throw error;
  }
  if (!child) {
    cleanup();
    throw new Error(
      'The image browser was blocked. Allow the new tab or save the dump and open it in RAM recovery.',
    );
  }
  timer = setTimeout(cleanup, timeout);
  return cleanup;
}

export function receiveImage(onImage, { host = window, timeout = 30000 } = {}) {
  const params = new URLSearchParams(host.location.hash.slice(1)),
    token = params.get('capture');
  if (!token || !host.opener) return () => {};
  const origin = host.location.origin;
  let timer;
  const cleanup = () => {
    host.removeEventListener('message', receive);
    clearTimeout(timer);
  };
  function receive(event) {
    if (
      event.origin !== origin ||
      event.source !== host.opener ||
      event.data?.type !== 'betasync-ram-image' ||
      event.data.token !== token
    )
      return;
    const buffer = event.data.image;
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 1 || buffer.byteLength > 0x80000)
      return;
    // Do not trust incoming names/HTML. Consumers display metadata via textContent.
    const ramSize = event.data.source?.ramSize;
    onImage(new Uint8Array(buffer), {
      kind: 'capture-handoff',
      ...([0x40000, 0x80000].includes(ramSize) ? { ramSize } : {}),
    });
    cleanup();
  }
  host.addEventListener('message', receive);
  timer = setTimeout(cleanup, timeout);
  host.opener.postMessage({ type: 'betasync-image-ready', token }, origin);
  return cleanup;
}
