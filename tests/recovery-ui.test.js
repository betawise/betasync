import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';
import { readRecoveryZIP } from '../src/recovery/archive.js';

globalThis.crypto ??= webcrypto;
class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.disabled = false; this.hidden = false; this.checked = false; this.files = []; this.value = ''; this.attributes = {}; this.scrollTop = 0; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  setAttribute(name, value) { this.attributes[name] = value; }
  click() { if (!this.disabled) return this.onclick?.(); }
  remove() {}
}
let serial = 0;
async function environment({ usb = false } = {}) {
  const old = { document: globalThis.document, navigator: globalThis.navigator, window: globalThis.window, URL: globalThis.URL };
  const html = fs.readFileSync(new URL('../recovery.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], new Element()]));
  const get = id => nodes.get(id);
  get('damage').value = 'auto'; get('filter').value = 'all'; get('include-hidden').checked = true;
  const downloads = [], urls = new Map(); let chooserCalls = 0;
  Object.assign(globalThis, {
    window: { isSecureContext: true, location: { hash: '' } }, navigator: usb ? { usb: { async requestDevice() { chooserCalls++; throw new Error('Chooser cancelled'); } } } : {},
    document: { getElementById: get, body: new Element('body'), createElement(tag) {
      const el = new Element(tag);
      if (tag === 'a') el.onclick = () => downloads.push({ name: el.download, blob: urls.get(el.href) });
      return el;
    } },
    URL: { createObjectURL(blob) { const key = `fixture:${urls.size}`; urls.set(key, blob); return key; }, revokeObjectURL() {} },
  });
  await import(`../src/recovery/app.js?test=${++serial}`);
  return { get, downloads, chooserCalls: () => chooserCalls,
    async load(name, bytes) { get('image-input').files = [{ name, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer }]; await get('image-input').onchange(); },
    async click(id) { return get(id).click(); },
    close() { Object.assign(globalThis, old); } };
}

test('offline recovery UI carves text, offers independent downloads, manual ranges and a reopenable ZIP', async () => {
  const env = await environment();
  try {
    assert.equal(env.get('capture'), undefined, 'image browser does not own WebUSB capture');
    const bytes = new Uint8Array(0x5000);
    bytes.set(new TextEncoder().encode('A surviving document without any usable file header.\r'), 0x4558);
    await env.load('partial.bin', bytes);
    assert.match(env.get('status').textContent, /partial RAM image/);
    assert.equal(env.get('capture-progress').value, bytes.length);
    assert.equal(env.get('save-zip').disabled, false);
    await env.get('candidates').children[0].click();
    assert.match(env.get('candidate-preview').textContent, /surviving document/);
    await env.click('download-text'); await env.click('download-raw'); await env.click('download-native');
    assert.equal(env.downloads.length, 3);
    assert.match(await env.downloads[0].blob.text(), /surviving document/);
    assert.match(env.downloads[1].name, /\.raw$/);
    assert.match(env.downloads[2].name, /\.text8$/);
    env.get('range-start').value = '4558'; env.get('range-end').value = '4570';
    await env.click('inspect-range'); assert.match(env.get('candidate-title').textContent, /Custom range/);
    await env.click('save-zip');
    const zip = new Uint8Array(await env.downloads.at(-1).blob.arrayBuffer());
    assert.deepEqual(readRecoveryZIP(zip), bytes);
    await env.load('recovery.zip', zip);
    assert.match(env.get('status').textContent, /partial RAM image/);
    assert.equal(env.get('capture-progress').value, bytes.length);
  } finally { env.close(); }
});

test('manual range validation never exports uncaptured bytes', async () => {
  const env = await environment();
  try {
    await env.load('partial.bin', new Uint8Array(512));
    env.get('range-start').value = '100'; env.get('range-end').value = '300';
    await env.click('inspect-range'); assert.match(env.get('status').textContent, /out of range/);
    assert.equal(env.downloads.length, 0);
    await env.load('oversized.bin', new Uint8Array(0x40001));
    assert.match(env.get('status').textContent, /262,144/);
    assert.equal(env.get('capture-progress').value, 512);
  } finally { env.close(); }
});
