import { mockGlobals } from './fixtures/globals.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { webcrypto } from 'node:crypto';
import { captureCommands, RAM_DUMP_PAYLOAD } from '../src/recovery/capture-commands.js';
import { offerImage, receiveImage } from '../src/recovery/handoff.js';

globalThis.crypto ??= webcrypto;
class Element {
  constructor() {
    this.children = [];
    this.value = '';
    this.disabled = false;
    this.textContent = '';
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  click() {
    if (!this.disabled) return this.onclick?.();
  }
  remove() {}
}
let serial = 0;
async function environment({
  configured = false,
  failAfter = null,
  ramSize = 0x40000,
  acknowledged = true,
} = {}) {
  const html = fs.readFileSync(new URL('../capture.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map((m) => [m[1], new Element()]));
  const commands = { ...captureCommands },
    trace = [],
    downloads = [],
    blobs = new Map();
  let reads = 0,
    uploadRemaining = 0;
  const acknowledgements = [];
  const alt = {
    alternateSetting: 0,
    interfaceClass: 2,
    interfaceSubclass: 1,
    interfaceProtocol: 0,
    endpoints: [
      { direction: 'in', endpointNumber: 1, type: 'bulk', packetSize: 8 },
      { direction: 'out', endpointNumber: 1, type: 'bulk', packetSize: 8 },
    ],
  };
  const device = {
    vendorId: 0x081e,
    productId: 0xbd01,
    opened: false,
    configuration: { interfaces: [{ interfaceNumber: 0, alternates: [alt], alternate: alt }] },
    async open() {
      this.opened = true;
      trace.push('open');
    },
    async close() {
      this.opened = false;
      trace.push('close');
    },
    async claimInterface() {
      trace.push('claim');
    },
    async transferOut(endpoint, bytes) {
      trace.push(bytes[0]);
      if (!configured) {
        let status;
        if (bytes[0] === 0x3f) {
          if (bytes[1] === 0x53) acknowledgements.push(new TextEncoder().encode('Switched'));
        } else if (uploadRemaining) {
          uploadRemaining -= bytes.length;
          if (!uploadRemaining) status = 0x43;
        } else if (bytes[0] === 2 && bytes.length === 8) {
          uploadRemaining = new DataView(
            bytes.buffer,
            bytes.byteOffset,
            bytes.byteLength,
          ).getUint32(1);
          status = 0x42;
        }
        if (status) acknowledgements.push(Uint8Array.of(status, 0, 0, 0, 0, 0, 0, status));
      }
      return { status: 'ok', bytesWritten: bytes.length };
    },
    async transferIn(endpoint, size) {
      assert.equal(endpoint, 1);
      assert.equal(size, 8);
      if (acknowledgements.length)
        return { status: 'ok', data: new DataView(acknowledgements.shift().buffer) };
      if (failAfter !== null && reads === failAfter) throw new Error('Cable disconnected');
      const bytes =
        reads++ === 0
          ? Uint8Array.of(0, ramSize >>> 16, 0, 0, 0x52, 0x41, 0x4d, 0x44)
          : new Uint8Array(8);
      return { status: 'ok', data: new DataView(bytes.buffer) };
    },
  };
  if (configured) {
    captureCommands.initialize = async () => {};
    captureCommands.command02 = async (usb) => usb.write(Uint8Array.of(2));
    captureCommands.command17 = async (usb) => usb.write(Uint8Array.of(0x17));
  }
  const restoreGlobals = mockGlobals({
    window: { isSecureContext: true },
    navigator: {
      usb: {
        async requestDevice() {
          return device;
        },
      },
    },
    document: {
      body: new Element(),
      getElementById: (id) => nodes.get(id),
      createElement(tag) {
        const el = new Element();
        if (tag === 'a')
          el.onclick = () => downloads.push({ name: el.download, blob: blobs.get(el.href) });
        return el;
      },
    },
    URL: {
      createObjectURL(blob) {
        const key = String(blobs.size);
        blobs.set(key, blob);
        return key;
      },
      revokeObjectURL() {},
    },
  });
  await import(`../src/recovery/capture-app.js?test=${++serial}`);
  if (acknowledged) {
    nodes.get('risk-ack').checked = true;
    nodes.get('risk-ack').onchange();
    nodes.get('begin-recovery').click();
  }
  return {
    get: (id) => nodes.get(id),
    trace,
    downloads,
    reads: () => reads,
    close() {
      restoreGlobals();
      Object.assign(captureCommands, commands);
    },
  };
}
test('capture page uploads configured payload then treats 17 response as raw RAM', async () => {
  const env = await environment();
  try {
    await env.get('capture').click();
    assert.match(env.get('status').textContent, /capture complete/);
    const chunks = Array.from(
      { length: Math.ceil(RAM_DUMP_PAYLOAD.length / 8) },
      (_, i) => RAM_DUMP_PAYLOAD[i * 8],
    );
    assert.deepEqual(env.trace, ['open', 'claim', 0x3f, 0x3f, 2, ...chunks, 0x17, 'close']);
    assert.equal(env.reads(), 32768);
    assert.equal(env.downloads.length, 1);
  } finally {
    env.close();
  }
});
test('configured capture runs both hooks in order and automatically downloads exact complete raw RAM', async () => {
  const env = await environment({ configured: true });
  try {
    await env.get('prepare-next').click();
    await env.get('prepare-next').click();
    await env.get('capture').click();
    assert.deepEqual(env.trace, ['open', 'claim', 2, 0x17, 'close']);
    assert.equal(env.get('capture-results').hidden, false);
    assert.equal(
      env.get('connect-options').hidden,
      false,
      'progress remains visible after completion',
    );
    assert.equal(env.get('save-zip'), undefined);
    assert.equal(env.get('save-raw'), undefined);
    assert.equal(env.get('download-format'), undefined);
    assert.equal(env.reads(), 32768);
    assert.equal(env.downloads.length, 1);
    assert.match(env.downloads[0].name, /^alphasmart-3000-ram-\d{14}\.bin$/);
    assert.equal(env.downloads[0].blob.size, 0x40000);
    assert.equal(env.get('capture-progress').value, 0x40000);
    assert.equal(env.get('browse-capture').disabled, false);
  } finally {
    env.close();
  }
});
test('interrupted capture automatically downloads a partial BIN without zero padding', async () => {
  const env = await environment({ configured: true, failAfter: 3 });
  try {
    await env.get('capture').click();
    assert.match(env.get('status').textContent, /Cable disconnected/);
    assert.equal(env.get('recovery-help').open, true);
    assert.equal(env.downloads.length, 1);
    assert.match(env.downloads[0].name, /^alphasmart-3000-ram-\d{14}-partial-24\.bin$/);
    const bytes = new Uint8Array(await env.downloads[0].blob.arrayBuffer());
    assert.equal(bytes.length, 24);
    assert.deepEqual([...bytes.subarray(0, 8)], [0, 4, 0, 0, 0x52, 0x41, 0x4d, 0x44]);
  } finally {
    env.close();
  }
});
test('capture handoff validates origin, source and token, transfers a copy and removes listeners', () => {
  let listener, message;
  const child = {
    postMessage(data, origin) {
      message = { data, origin };
    },
  };
  const host = {
    location: { origin: 'https://local.test' },
    addEventListener(_type, fn) {
      listener = fn;
    },
    removeEventListener() {
      listener = null;
    },
    open(url) {
      child.url = url;
      return child;
    },
  };
  const bytes = Uint8Array.of(1, 2, 3);
  offerImage(bytes, {}, { host });
  const token = new URL(child.url, 'https://local.test').hash.slice('#capture='.length);
  listener({
    origin: 'https://attacker.test',
    source: child,
    data: { type: 'betasync-image-ready', token },
  });
  assert.equal(message, undefined);
  listener({
    origin: host.location.origin,
    source: child,
    data: { type: 'betasync-image-ready', token },
  });
  assert.deepEqual(new Uint8Array(message.data.image), bytes);
  assert.notEqual(message.data.image, bytes.buffer);
  assert.equal(listener, null);
});
test('image browser accepts only the requesting opener and keeps manual file browsing independent', () => {
  let listener, ready, delivered;
  const opener = {
    postMessage(data) {
      ready = data;
    },
  };
  const host = {
    opener,
    location: { hash: '#capture=token', origin: 'https://local.test' },
    addEventListener(_type, fn) {
      listener = fn;
    },
    removeEventListener() {
      listener = null;
    },
  };
  receiveImage(
    (bytes) => {
      delivered = bytes;
    },
    { host },
  );
  assert.equal(ready.type, 'betasync-image-ready');
  const data = { type: 'betasync-ram-image', token: 'token', image: Uint8Array.of(1, 2).buffer };
  listener({ origin: host.location.origin, source: {}, data });
  assert.equal(delivered, undefined);
  listener({ origin: host.location.origin, source: opener, data });
  assert.deepEqual([...delivered], [1, 2]);
  assert.equal(listener, null);
});

test('Neo capture receives all 512 KiB, labels downloads and enables profile-aware analysis', async () => {
  const env = await environment({ ramSize: 0x80000 });
  try {
    await env.get('capture').click();
    assert.match(env.get('status').textContent, /Neo RAM capture complete/);
    assert.equal(env.reads(), 65536);
    assert.equal(env.get('capture-progress').max, 0x80000);
    assert.equal(env.get('capture-progress').value, 0x80000);
    assert.equal(env.get('browse-capture').disabled, false);
    assert.match(env.downloads[0].name, /^alphasmart-neo-ram-\d{14}\.bin$/);
    assert.equal(env.downloads[0].blob.size, 0x80000);
  } finally {
    env.close();
  }
});

test('capture preparation shows one instruction at a time and allows going back', async () => {
  const env = await environment();
  try {
    assert.equal(env.get('prepare-1').hidden, false);
    assert.equal(env.get('prepare-2').hidden, true);
    assert.equal(env.get('connect-options').hidden, true);
    await env.get('prepare-next').click();
    assert.equal(env.get('prepare-1').hidden, true);
    assert.equal(env.get('prepare-2').hidden, false);
    await env.get('prepare-next').click();
    assert.equal(env.get('connect-options').hidden, false);
    assert.equal(env.get('capture-results').hidden, false);
    assert.equal(env.get('prepare-next').hidden, true);
    await env.get('prepare-back').click();
    assert.equal(env.get('prepare-2').hidden, false);
    assert.equal(env.get('connect-options').hidden, true);
  } finally {
    env.close();
  }
});

test('destructive capture requires acknowledgment while existing BIN links stay available', async () => {
  const env = await environment({ acknowledged: false });
  try {
    assert.equal(env.get('capture').disabled, true);
    // Even a direct handler call cannot reach USB before acceptance.
    await env.get('capture').onclick();
    assert.deepEqual(env.trace, []);
    env.get('risk-ack').checked = true;
    env.get('risk-ack').onchange();
    assert.equal(env.get('begin-recovery').disabled, false);
    await env.get('begin-recovery').click();
    assert.equal(env.get('smallrom-steps').hidden, false);
    assert.equal(env.get('capture').disabled, false);
    env.get('risk-ack').checked = false;
    env.get('risk-ack').onchange();
    assert.equal(env.get('smallrom-steps').hidden, true);
    assert.equal(env.get('capture').disabled, true);
    const html = fs.readFileSync(new NodeURL('../capture.html', import.meta.url), 'utf8');
    assert.match(html, /Last-resort recovery: this can destroy data/);
    assert.match(html.slice(0, html.indexOf('id="smallrom-steps"')), /href="recovery.html"/);
    assert.match(html, /id="smallrom-steps" hidden/);
  } finally {
    env.close();
  }
});

test('Neo handoff accepts 512 KiB but rejects oversized data without changing the image', () => {
  let listener, delivered, metadata;
  const opener = { postMessage() {} };
  const host = {
    opener,
    location: { hash: '#capture=neo', origin: 'https://local.test' },
    addEventListener(_type, fn) {
      listener = fn;
    },
    removeEventListener() {
      listener = null;
    },
  };
  receiveImage(
    (bytes, source) => {
      delivered = bytes;
      metadata = source;
    },
    { host },
  );
  const event = (buffer) => ({
    origin: host.location.origin,
    source: opener,
    data: {
      type: 'betasync-ram-image',
      token: 'neo',
      image: buffer,
      source: { ramSize: 0x80000, firmware: 'untrusted', productName: 'untrusted' },
    },
  });
  listener(event(new ArrayBuffer(0x80001)));
  assert.equal(delivered, undefined);
  listener(event(new ArrayBuffer(0x80000)));
  assert.equal(delivered.length, 0x80000);
  assert.equal(listener, null);
  assert.deepEqual(metadata, { kind: 'capture-handoff', ramSize: 0x80000 });
});
