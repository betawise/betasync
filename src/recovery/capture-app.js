import { ramFilename } from './filename.js';
import { WebUSBTransport } from '../usb.js';
import { RAM_SIZE, NEO_RAM_SIZE, captureRAM } from './capture.js';
import { prepareCapture } from './capture-commands.js';
import { offerImage } from './handoff.js';

const $ = (id) => document.getElementById(id);
const supported = !!navigator.usb && window.isSecureContext;
let acknowledged = false;
let ramSize = RAM_SIZE;
let image = new Uint8Array(NEO_RAM_SIZE),
  received = 0,
  source = {},
  busy = false;
let capturedAt = new Date();
let controller = null,
  started = 0,
  lastPaint = 0;
const status = (message, error = false) => {
  $('status').textContent = message;
  $('status').className = error ? 'error' : '';
  if (error) $('recovery-help').open = true;
};
function controls() {
  $('capture').disabled = busy || !supported || !acknowledged;
  $('stop').disabled = !controller || controller.signal.aborted;
  $('browse-capture').disabled = !received || busy;
}
function download(bytes, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type })),
    link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function progress(force = false) {
  const now = performance.now();
  if (!force && now - lastPaint < 200) return;
  lastPaint = now;
  $('capture-progress').max = ramSize;
  $('capture-progress').value = received;
  $('byte-count').textContent =
    `${received.toLocaleString()} / ${ramSize.toLocaleString()} bytes · ${((received / ramSize) * 100).toFixed(1)}%`;
  const rate = received / Math.max(0.001, (now - started) / 1000);
  $('rate').textContent =
    busy && received
      ? `${Math.round(rate).toLocaleString()} bytes/s · about ${Math.ceil((ramSize - received) / rate)}s remaining`
      : received === ramSize
        ? 'Complete image'
        : received
          ? 'Partial image'
          : 'Waiting for RAM';
  controls();
}
function save() {
  if (!received) return;
  const name = ramFilename(ramSize, received, capturedAt);
  download(image.slice(0, received), name);
  $('download-status').textContent =
    `Download offered: ${name}. Your original RAM bytes are preserved in the BIN file.`;
}
$('capture').onclick = async () => {
  if (busy || !acknowledged) return;
  let transport,
    captureStarted = false;
  try {
    busy = true;
    $('capture-results').hidden = false;
    controls();
    status('Choose the AlphaSmart 3000 or Neo in the USB device chooser.');
    const device = await navigator.usb.requestDevice({
      filters: [{ vendorId: 0x081e, productId: 0xbd01 }],
    });
    transport = new WebUSBTransport(device, { timeout: 15000 });
    await transport.open();
    if (transport.input.packetSize !== 8)
      throw new Error('Expected an eight-byte IN endpoint. No capture command was sent.');
    capturedAt = new Date();
    ramSize = RAM_SIZE;
    image = new Uint8Array(NEO_RAM_SIZE);
    received = 0;
    captureStarted = true;
    source = {
      kind: 'usb',
      productName: device.productName || 'AlphaSmart',
      vendorId: device.vendorId,
      productId: device.productId,
      sequence: ['02', '17'],
    };
    controller = new AbortController();
    started = performance.now();
    lastPaint = 0;
    progress(true);
    await captureRAM(transport, {
      prepare: prepareCapture,
      signal: controller.signal,
      ramSize: 'auto',
      // The payload establishes RAM size/model; USB/updater identity alone
      // does not establish the original MainROM text format. No extra query.
      onSize(size) {
        ramSize = size;
        source.ramSize = size;
        progress(true);
      },
      onPhase: (message) => status(message),
      onChunk(bytes, offset) {
        image.set(bytes, offset);
        received = offset + bytes.length;
        progress();
      },
    });
    status(
      ramSize === RAM_SIZE
        ? 'RAM capture complete. Your download is ready. You can browse this image next.'
        : 'Neo RAM capture complete. Your 512 KiB download is ready. Continue to the image walker for automatic device and format detection.',
    );
  } catch (error) {
    if (transport) await transport.close().catch(() => {});
    status(
      `${error.message}${received ? ` ${received.toLocaleString()} bytes remain available to save.` : ''}`,
      true,
    );
  } finally {
    busy = false;
    controller = null;
    progress(true);
    if (captureStarted && received) save();
    if (received === ramSize) {
      for (let i = 1; i <= 3; i++) $('prepare-' + i).hidden = true;
      $('prepare-navigation').hidden = true;
      $('step-count').textContent = 'Step 4 of 4 · RAM captured';
      $('prepare-title').textContent = 'Your RAM capture is complete';
    }
    controls();
  }
};
$('stop').onclick = () => {
  controller?.abort();
  status('Stopping capture and keeping received bytes…');
  controls();
};
$('browse-capture').onclick = () => {
  try {
    offerImage(image.subarray(0, received), source);
  } catch (error) {
    status(error.message, true);
  }
};
$('usb-support').textContent = supported
  ? 'WebUSB is available. Choose the AlphaSmart when prompted.'
  : 'WebUSB capture is unavailable here. Use Chrome/Chromium on HTTPS or localhost, or open an existing dump in the image browser.';
status(
  supported
    ? 'Ready. Follow the Small ROM steps, then click Connect & capture RAM.'
    : 'This browser does not provide WebUSB capture. Open this localhost/HTTPS page in a WebUSB-capable browser.',
  !supported,
);
controls();

let preparation = 1;
function showPreparation() {
  for (let i = 1; i <= 3; i++) $('prepare-' + i).hidden = i !== preparation;
  $('prepare-title').textContent = ['Enter Small ROM', 'Enter the password', 'Connect and capture'][
    preparation - 1
  ];
  $('step-count').textContent = `Step ${preparation} of 4`;
  $('prepare-back').hidden = preparation === 1;
  $('prepare-next').hidden = preparation === 3;
  $('prepare-next').textContent =
    preparation === 1 ? 'I see the password prompt →' : 'I see “Waiting for USB” →';
  $('connect-options').hidden = preparation !== 3;
  $('capture-results').hidden = preparation !== 3 && !received;
}
$('prepare-next').onclick = () => {
  preparation = Math.min(3, preparation + 1);
  showPreparation();
};
$('prepare-back').onclick = () => {
  if (!busy) {
    preparation = Math.max(1, preparation - 1);
    showPreparation();
  }
};
showPreparation();

$('risk-ack').onchange = () => {
  $('begin-recovery').disabled = !$('risk-ack').checked;
  if (!$('risk-ack').checked && !busy) {
    acknowledged = false;
    $('smallrom-steps').hidden = true;
    $('begin-recovery').hidden = false;
    controls();
  }
};
$('begin-recovery').onclick = () => {
  if (!$('risk-ack').checked) return;
  acknowledged = true;
  $('smallrom-steps').hidden = false;
  $('begin-recovery').hidden = true;
  controls();
};
