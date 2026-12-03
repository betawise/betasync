import { WebUSBTransport } from '../usb.js';
import { RAM_SIZE, NEO_RAM_SIZE, captureRAM } from './capture.js';
import { prepareCapture } from './capture-commands.js';
import { dumpArchive } from './dump-archive.js';
import { offerImage } from './handoff.js';

const $ = id => document.getElementById(id);
const supported = !!navigator.usb && window.isSecureContext;
let ramSize = RAM_SIZE;
let image = new Uint8Array(NEO_RAM_SIZE), received = 0, source = {}, busy = false;
let controller = null, started = 0, lastPaint = 0, saves = 0, saveQueue = Promise.resolve();
const status = (message, error = false) => { $('status').textContent = message; $('status').className = error ? 'error' : ''; };
function controls() {
  $('capture').disabled = busy || !!saves || !supported;
  $('stop').disabled = !controller || controller.signal.aborted;
  $('download-format').disabled = busy;
  $('save-raw').disabled = !received;
  $('save-zip').disabled = !received || !!saves;
  $('browse-capture').disabled = !received || busy || ramSize !== RAM_SIZE;
}
function download(bytes, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type })), link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function progress(force = false) {
  const now = performance.now(); if (!force && now - lastPaint < 200) return;
  lastPaint = now; $('capture-progress').max = ramSize; $('capture-progress').value = received;
  $('byte-count').textContent = `${received.toLocaleString()} / ${ramSize.toLocaleString()} bytes · ${(received / ramSize * 100).toFixed(1)}%`;
  const rate = received / Math.max(0.001, (now - started) / 1000);
  $('rate').textContent = busy && received ? `${Math.round(rate).toLocaleString()} bytes/s · about ${Math.ceil((ramSize - received) / rate)}s remaining` : received === ramSize ? 'Complete image' : received ? 'Partial image' : 'Waiting for RAM';
  controls();
}
function save(format) {
  if (!received) return Promise.resolve();
  const bytes = image.slice(0, received), metadata = { ...source, ramSize };
  const model = ramSize === NEO_RAM_SIZE ? 'neo' : 'as3000';
  const stem = bytes.length === ramSize ? `${model}-ram` : `${model}-ram-partial-${bytes.length}`;
  saves++; controls();
  const task = saveQueue.then(async () => { try {
    if (format === 'zip') download(await dumpArchive(bytes, metadata), `${stem}.zip`, 'application/zip');
    else download(bytes, `${stem}.bin`);
    $('download-status').textContent = `Download offered: ${stem}.${format === 'zip' ? 'zip' : 'bin'}. If your browser blocked it, use the download buttons above.`;
  } catch (error) {
    // Archive failure must not prevent preserving the original bytes.
    download(bytes, `${stem}.bin`);
    $('download-status').textContent = `ZIP could not be created (${error.message}); a raw RAM download was offered instead.`;
  } finally { saves--; controls(); } });
  saveQueue = task.catch(() => {});
  return task;
}
$('capture').onclick = async () => {
  if (busy) return;
  let transport, captureStarted = false;
  try {
    busy = true; controls(); status('Choose the AlphaSmart 3000 or Neo in the USB device chooser.');
    const device = await navigator.usb.requestDevice({ filters: [{ vendorId: 0x081e, productId: 0xbd01 }] });
    transport = new WebUSBTransport(device, { timeout: 15000 });
    await transport.open();
    if (transport.input.packetSize !== 8) throw new Error('Expected an eight-byte IN endpoint. No capture command was sent.');
    ramSize = RAM_SIZE; image = new Uint8Array(NEO_RAM_SIZE); received = 0; captureStarted = true;
    source = { kind: 'usb', productName: device.productName || 'AlphaSmart', vendorId: device.vendorId, productId: device.productId, sequence: ['02', '17'] };
    controller = new AbortController(); started = performance.now(); lastPaint = 0; progress(true);
    await captureRAM(transport, { prepare: prepareCapture, signal: controller.signal, ramSize: 'auto',
      onSize(size) { ramSize = size; source.ramSize = size; progress(true); },
      onPhase: message => status(message),
      onChunk(bytes, offset) { image.set(bytes, offset); received = offset + bytes.length; progress(); } });
    status(ramSize === RAM_SIZE ? 'RAM capture complete. Your download is ready. You can browse this image next.' : 'Neo RAM capture complete. Your 512 KiB download is ready. The image browser currently supports AS3000 images only.');
  } catch (error) {
    if (transport) await transport.close().catch(() => {});
    status(`${error.message}${received ? ` ${received.toLocaleString()} bytes remain available to save.` : ''}`, true);
  } finally {
    busy = false; controller = null; progress(true);
    if (captureStarted && received) await save($('download-format').value);
    controls();
  }
};
$('stop').onclick = () => { controller?.abort(); status('Stopping capture and keeping received bytes…'); controls(); };
$('save-raw').onclick = () => save('raw');
$('save-zip').onclick = () => save('zip');
$('browse-capture').onclick = () => {
  try { offerImage(image.subarray(0, received), source); }
  catch (error) { status(error.message, true); }
};
$('usb-support').textContent = supported ? 'WebUSB is available. Choose the AlphaSmart when prompted.' : 'WebUSB capture is unavailable here. Use Chrome/Chromium on HTTPS or localhost, or open an existing dump in the image browser.';
status(supported ? 'Ready. Follow the Small ROM steps, then click Connect & capture RAM.' : 'This browser does not provide WebUSB capture. Open this localhost/HTTPS page in a WebUSB-capable browser.', !supported);
controls();
