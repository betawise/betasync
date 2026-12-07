import { mockGlobals } from './fixtures/globals.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;
class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.disabled = false;
    this.hidden = false;
    this.checked = false;
    this.files = [];
    this.value = '';
    this.attributes = {};
    this.scrollTop = 0;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = [...nodes];
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  click() {
    if (!this.disabled) return this.onclick?.();
  }
  remove() {}
}
let serial = 0;
async function environment({ usb = false } = {}) {
  const html = fs.readFileSync(new URL('../recovery.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map((m) => [m[1], new Element()]));
  const get = (id) => nodes.get(id);
  get('damage').value = 'auto';
  get('filter').value = 'all';
  get('include-hidden').checked = true;
  get('include-forms').checked = true;
  const downloads = [],
    urls = new Map();
  let chooserCalls = 0;
  const restoreGlobals = mockGlobals({
    window: { isSecureContext: true, location: { hash: '' } },
    navigator: usb
      ? {
          usb: {
            async requestDevice() {
              chooserCalls++;
              throw new Error('Chooser cancelled');
            },
          },
        }
      : {},
    document: {
      getElementById: get,
      body: new Element('body'),
      createElement(tag) {
        const el = new Element(tag);
        if (tag === 'a')
          el.onclick = () => downloads.push({ name: el.download, blob: urls.get(el.href) });
        return el;
      },
    },
    URL: {
      createObjectURL(blob) {
        const key = `fixture:${urls.size}`;
        urls.set(key, blob);
        return key;
      },
      revokeObjectURL() {},
    },
  });
  await import(`../src/recovery/app.js?test=${++serial}`);
  return {
    get,
    downloads,
    chooserCalls: () => chooserCalls,
    async load(name, bytes) {
      get('image-input').files = [
        { name, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer },
      ];
      await get('image-input').onchange();
    },
    async click(id) {
      return get(id).click();
    },
    close() {
      restoreGlobals();
    },
  };
}

test('offline recovery UI carves text, offers independent downloads, manual ranges and a BIN backup', async () => {
  const env = await environment();
  try {
    assert.equal(env.get('capture'), undefined, 'image browser does not own WebUSB capture');
    const bytes = new Uint8Array(0x5000);
    bytes.set(
      new TextEncoder().encode('A surviving document without any usable file header.\r'),
      0x4558,
    );
    await env.load('partial.bin', bytes);
    assert.match(env.get('status').textContent, /partial RAM image/);
    assert.equal(env.get('capture-progress').value, bytes.length);
    assert.equal(env.get('save-zip'), undefined);
    await env.get('candidates').children[0].click();
    assert.match(env.get('candidate-preview').textContent, /surviving document/);
    await env.click('download-text');
    await env.click('download-raw');
    await env.click('download-native');
    assert.equal(env.downloads.length, 3);
    assert.match(await env.downloads[0].blob.text(), /surviving document/);
    assert.match(env.downloads[1].name, /\.raw$/);
    assert.match(env.downloads[2].name, /\.text8$/);
    env.get('range-start').value = '4558';
    env.get('range-end').value = '4570';
    await env.click('inspect-range');
    assert.match(env.get('candidate-title').textContent, /Custom range/);
    await env.click('save-raw');
    const backup = new Uint8Array(await env.downloads.at(-1).blob.arrayBuffer());
    assert.deepEqual(backup, bytes);
    await env.load('backup.bin', backup);
    assert.match(env.get('status').textContent, /partial RAM image/);
    assert.equal(env.get('capture-progress').value, bytes.length);
  } finally {
    env.close();
  }
});

test('manual range validation never exports uncaptured bytes', async () => {
  const env = await environment();
  try {
    await env.load('partial.bin', new Uint8Array(512));
    env.get('range-start').value = '100';
    env.get('range-end').value = '300';
    await env.click('inspect-range');
    assert.match(env.get('status').textContent, /out of range/);
    assert.equal(env.get('recovery-help').open, true);
    assert.equal(env.downloads.length, 0);
    await env.load('oversized.bin', new Uint8Array(0x80001));
    assert.match(env.get('status').textContent, /524,288/);
    assert.equal(env.get('capture-progress').value, 512);
  } finally {
    env.close();
  }
});

test('UI distinguishes an empty padded file from stored NUL glyphs', async () => {
  const env = await environment();
  try {
    const bytes = new Uint8Array(0x5000),
      v = new DataView(bytes.buffer);
    v.setUint32(0x1042, 0x4558);
    v.setUint32(0x1046, 512);
    v.setUint32(0x104e, 512);
    bytes.fill(0xa7, 0x4558, 0x4758);
    await env.load('gap-only.bin', bytes);
    await env.get('candidates').children[0].click();
    assert.match(
      env.get('candidate-meta').textContent,
      /512 stored bytes · 0 decoded native text bytes · 512 gap bytes excluded/,
    );
    assert.equal(env.get('candidate-preview').textContent, '');
    bytes.fill(0, 0x4558, 0x4758);
    await env.load('nul-data.bin', bytes);
    await env.get('candidates').children[0].click();
    assert.match(env.get('analysis-status').textContent, /verify the original load/);
    assert.match(env.get('evidence').children[0].textContent, /present in RAM/);
    env.get('glyph-profile').value = 'us';
    env.get('glyph-profile').onchange();
    assert.equal(env.get('candidate-preview').textContent, '■'.repeat(512));
    assert.match(env.get('evidence').children[0].textContent, /present in RAM/);
    await env.click('download-raw');
    assert.equal(env.downloads[0].blob.size, 512);
  } finally {
    env.close();
  }
});

test('walker reviews files in order, carries an explicit boundary forward and preserves review decisions', async () => {
  const env = await environment();
  try {
    const bytes = new Uint8Array(0x5000),
      v = new DataView(bytes.buffer);
    for (const [slot, start, text] of [
      [0, 0x4558, 'The first document.'],
      [1, 0x4758, 'The second document.'],
    ]) {
      const table = 0x1042 + slot * 0x48;
      v.setUint32(table, start);
      v.setUint32(table + 4, 512);
      v.setUint32(table + 12, text.length);
      bytes.set(new TextEncoder().encode(text), start);
    }
    await env.load('review.bin', bytes);
    assert.equal(env.get('open-image').hidden, true);
    assert.equal(env.get('walker').hidden, false);
    assert.match(env.get('candidate-preview').textContent, /first document/);
    assert.match(env.get('boundary-after').textContent, /second document/);
    env.get('review-end').value = '4759';
    await env.click('apply-boundary');
    await env.click('share-boundary');
    await env.click('review-confirm');
    assert.match(env.get('candidate-preview').textContent, /second document/);
    assert.equal(env.get('review-start').value, '4759');
    await env.click('review-back');
    assert.match(env.get('review-state').textContent, /confirmed/);
    assert.equal(env.get('review-end').value, '4759');
    await env.click('review-confirm');
    // Complete the remaining queue, which can include independently carved fragments.
    for (let i = 0; i < 100 && env.get('review-complete').hidden; i++)
      await env.click('review-skip');
    assert.equal(env.get('review-complete').hidden, false);
    assert.equal(env.get('detail').hidden, true);
    await env.click('review-restart');
    assert.equal(env.get('detail').hidden, false);
    env.get('review-end').value = '5001';
    await env.click('apply-boundary');
    assert.match(env.get('status').textContent, /out of range/);
  } finally {
    env.close();
  }
});

test('Neo image waits for an explicit firmware choice, then opens without selecting the file again', async () => {
  const env = await environment();
  try {
    const bytes = new Uint8Array(0x80000),
      v = new DataView(bytes.buffer);
    v.setUint32(0x10d2, 0x1509c);
    v.setUint32(0x10d6, 5);
    v.setUint32(0x10de, 512);
    bytes.set([65, 0x81, 66, 0x8f, 67], 0x1509c);
    await env.load('neo.bin', bytes);
    assert.match(env.get('status').textContent, /original MainROM format/);
    env.get('image-profile').value = 'neo315';
    env.get('image-profile').onchange();
    assert.equal(env.get('walker').hidden, false);
    assert.equal(env.get('capture-progress').max, 0x80000);
    assert.equal(env.get('candidate-preview').textContent, 'A BC');
    await env.click('save-raw');
    assert.deepEqual(new Uint8Array(await env.downloads.at(-1).blob.arrayBuffer()), bytes);
    assert.match(env.downloads.at(-1).name, /alphasmart-neo-ram/);
  } finally {
    env.close();
  }
});

test('a recognized Neo image opens directly while keeping the advanced override optional', async () => {
  const env = await environment();
  try {
    const bytes = new Uint8Array(0x80000),
      v = new DataView(bytes.buffer);
    v.setUint32(0x489a, 0x424906);
    v.setUint32(0x5c68, 0x44af8e);
    v.setUint32(0x10d2, 0x1509c);
    v.setUint32(0x10d6, 3);
    v.setUint32(0x10de, 512);
    bytes.set([65, 0x81, 66], 0x1509c);
    await env.load('neo-auto.bin', bytes);
    assert.equal(env.get('walker').hidden, false);
    assert.match(env.get('profile-status').textContent, /Detected Neo.*3.15/);
    assert.equal(env.get('candidate-preview').textContent, 'A B');
    assert.notEqual(env.get('profile-options').open, true);
  } finally {
    env.close();
  }
});
