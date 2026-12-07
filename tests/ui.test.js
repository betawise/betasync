import { mockGlobals } from './fixtures/globals.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Firmware, image, put } from './fixtures/firmware.js';
import { configureSettings } from './fixtures/settings.js';

// Minimal event/DOM fixture executes production app.js and both protocol/USB
// layers. It tests behavior, not layout, and never creates a browser or USB grant.
class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.disabled = false;
    this.hidden = false;
    this.checked = false;
    this.files = [];
    this.className = '';
    this.textContent = '';
    this.attributes = {};
    this.classList = { toggle: () => {} };
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = [...children];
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
async function environment({
  settings = false,
  text = false,
  management = false,
  remembered = false,
} = {}) {
  const nodes = new Map(
    [
      ...fs
        .readFileSync(new URL('../index.html', import.meta.url), 'utf8')
        .matchAll(/id="([^"]+)"/g),
    ].map((m) => [m[1], new Element()]),
  );
  const doc = {
    body: new Element('body'),
    getElementById: (id) => nodes.get(id),
    createElement: (tag) => new Element(tag),
    querySelectorAll(selector) {
      const found = new Set(),
        classes = selector.split(',').map((s) => s.trim().slice(1));
      const visit = (node) => {
        if (classes.some((c) => node.className.split(' ').includes(c))) found.add(node);
        node.children.forEach(visit);
      };
      for (const node of nodes.values()) visit(node);
      return [...found];
    },
  };
  const fw = new Firmware();
  fw.files[0].index = 1;
  if (settings) configureSettings(fw);
  if (text) {
    const app = image(0xa000);
    put(app, 16, 4, 0x40);
    fw.applets.push(app);
    fw.files[0].tag = 0x2d;
    fw.files[0].data = Uint8Array.of(65, 0xb1, 4, 0xb1, 66, 0xb2, 4, 0xb2, 13);
    fw.files[0].plain = Uint8Array.of(65, 66, 13, 0x80);
  }

  if (management && !text) {
    const app = image(0xa000);
    put(app, 16, 4, 0x40);
    fw.applets.push(app);
  }
  const listeners = new Map();
  const configuration = {
    configurationValue: 1,
    interfaces: [
      {
        interfaceNumber: 0,
        alternates: [
          {
            alternateSetting: 0,
            interfaceClass: 2,
            interfaceSubclass: 1,
            interfaceProtocol: 0,
            endpoints: [
              { type: 'bulk', direction: 'in', endpointNumber: 2, packetSize: 64 },
              { type: 'bulk', direction: 'out', endpointNumber: 1, packetSize: 64 },
            ],
          },
        ],
      },
    ],
  };
  let wire = [];
  const device = {
    vendorId: 0x081e,
    productId: 0xbd01,
    productName: 'Synthetic Neo',
    configuration,
    opened: false,
    async open() {
      this.opened = true;
    },
    async close() {
      this.opened = false;
    },
    async claimInterface() {},
    async selectAlternateInterface() {},
    async transferOut(_endpoint, bytes) {
      if (bytes.length === 1 && bytes[0] === 1 && !wire.length && !fw.pending) {
        fw.queue.push(2, 0x20);
        return { status: 'ok', bytesWritten: 1 };
      }
      wire.push(...bytes);
      while (wire.length >= (fw.pending?.length || 8)) {
        const length = fw.pending?.length || 8,
          part = Uint8Array.from(wire.splice(0, length));
        if (part[0] === 0x3f && part[1] === 0xff) continue;
        if (part[0] === 0x3f && part[1] === 0x53) {
          fw.queue.push(...new TextEncoder().encode('Switched'));
          continue;
        }
        await fw.write(part);
        if (part[0] === 0x1f && this.disconnectOnWrite) {
          this.unplugged = true;
          listeners.get('disconnect')?.({ device: this });
        }
      }
      return { status: 'ok', bytesWritten: bytes.length };
    },
    async transferIn() {
      if (this.unplugged) throw new Error('USB disconnected');
      const chunk = Uint8Array.from(fw.queue.splice(0, 8));
      return { status: 'ok', data: new DataView(chunk.buffer) };
    },
  };
  const downloads = [],
    urlStore = new Map();
  let urlCount = 0;
  const create = doc.createElement;
  doc.createElement = (tag) => {
    const node = create(tag);
    if (tag === 'a')
      node.onclick = () => downloads.push({ name: node.download, blob: urlStore.get(node.href) });
    return node;
  };
  const restoreGlobals = mockGlobals({
    document: doc,
    window: { isSecureContext: true },
    navigator: {
      usb: {
        getDevices: async () => (remembered ? [device] : []),
        requestDevice: async () => {
          if (remembered) throw new Error('Redundant device chooser');
          return device;
        },
        addEventListener: (name, fn) => listeners.set(name, fn),
      },
    },
    URL: {
      createObjectURL: (blob) => {
        const id = `fixture:${++urlCount}`;
        urlStore.set(id, blob);
        return id;
      },
      revokeObjectURL: () => {},
    },
  });
  await import(`../src/app.js?ui=${++serial}`);
  const get = (id) => nodes.get(id),
    change = (id) => get(id).onchange?.(),
    click = (id) => get(id).click();
  const file = (id, name, bytes) => {
    get(id).files = [
      { name, size: bytes.length, arrayBuffer: async () => Uint8Array.from(bytes).buffer },
    ];
    change(id);
  };
  return {
    fw,
    device,
    doc,
    get,
    change,
    click,
    file,
    downloads,
    async connect() {
      await click('connect');
    },
    async select() {
      await doc.querySelectorAll('.file')[0].click();
    },
    close() {
      restoreGlobals();
    },
  };
}
const isMutating = (fw) => fw.trace.some((t) => [0x1f, 6, 2, 0x0b, 7, 0x15].includes(t[0]));

test('file UI prepares without writing, requires recovery download, then verifies indexed replacement', async () => {
  const env = await environment();
  try {
    assert.equal(env.get('enable-writes').checked, false);
    assert.equal(env.get('prepare-file').disabled, true);
    await env.connect();
    await env.select();
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    const bytes = new TextEncoder().encode('uploaded');
    env.file('file-upload', 'backup.raw', bytes);
    await env.click('prepare-file');
    assert.equal(isMutating(env.fw), false);
    assert.equal(env.get('write-review').hidden, false);
    assert.equal(env.get('commit-write').disabled, true);
    await env.click('commit-write');
    assert.equal(isMutating(env.fw), false);
    env.click('download-recovery');
    assert.equal(env.downloads.length, 1);
    assert.equal(await env.downloads[0].blob.text(), 'before');
    assert.equal(env.get('commit-write').disabled, false);
    await env.click('commit-write');
    assert.deepEqual(env.fw.files[0].data, bytes);
    assert.match(env.get('status').textContent, /replacement verified/);
    assert.equal(env.get('write-review').hidden, true);
    assert.equal(env.get('recovery').hidden, false);
  } finally {
    env.close();
  }
});
test('disabling write controls invalidates a prepared operation', async () => {
  const env = await environment();
  try {
    await env.connect();
    await env.select();
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    env.file('file-upload', 'backup.raw', new Uint8Array());
    await env.click('prepare-file');
    env.get('enable-writes').checked = false;
    env.change('enable-writes');
    await env.click('commit-write');
    assert.equal(env.get('write-review').hidden, true);
    assert.equal(isMutating(env.fw), false);
  } finally {
    env.close();
  }
});
test('physical-disconnect event during write keeps partial-write warning and recovery access', async () => {
  const env = await environment();
  try {
    await env.connect();
    await env.select();
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    env.file('file-upload', 'backup.raw', new TextEncoder().encode('uploaded'));
    await env.click('prepare-file');
    env.click('download-recovery');
    env.device.disconnectOnWrite = true;
    await env.click('commit-write');
    assert.match(env.get('status').textContent, /may contain partial data/);
    assert.equal(env.get('recovery').hidden, false);
    assert.equal(env.get('download-recovery').disabled, false);
    assert.equal(env.get('commit-write').disabled, true);
    assert.equal(env.fw.files[0].data.length, 0);
  } finally {
    env.close();
  }
});
test('applet UI prepares without programming, installs a new ID, and displays full verified inventory', async () => {
  const env = await environment();
  try {
    await env.connect();
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    env.file('applet-upload', 'fixture.os3kapp', image());
    await env.click('prepare-applet');
    assert.equal(isMutating(env.fw), false);
    assert.equal(env.get('commit-write').disabled, false);
    await env.click('commit-write');
    assert.match(env.get('status').textContent, /verified by exact image readback/);
    assert.equal(env.doc.querySelectorAll('.applet-download').length, 0);
    assert.equal(env.get('write-review').hidden, true);
  } finally {
    env.close();
  }
});

async function openSettings(env) {
  await env.connect();
  await env.click('load-applets');
  env.get('applet-picker').value = '0';
  await env.change('applet-picker');
  await env.doc.querySelectorAll('.applet-settings')[0].click();
}
const repeatInput = (env) =>
  env.doc
    .querySelectorAll('.setting-input')
    .find((input) => input.attributes['data-setting-key'] === '0103.4001');
test('settings UI reads with writes disabled, omits passwords in INI, reviews and verifies preference changes', async () => {
  const env = await environment({ settings: true });
  try {
    await openSettings(env);
    assert.equal(env.get('settings-panel').hidden, false);
    assert.equal(repeatInput(env).disabled, true);
    env.click('export-settings');
    const ini = await env.downloads[0].blob.text();
    assert.equal(ini.includes('secret'), false);
    assert.match(env.downloads[0].name, /\.ini$/);
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    repeatInput(env).value = '4098';
    repeatInput(env).onchange();
    await env.click('prepare-settings');
    assert.equal(
      env.fw.trace.some((t) => t[0] === 13 || t[0] === 14),
      false,
    );
    assert.equal(env.get('commit-write').disabled, true);
    env.click('download-recovery');
    await env.click('commit-write');
    assert.match(env.get('status').textContent, /Settings applied and verified/);
    assert.equal(repeatInput(env).value, '4098');
    assert.equal(env.get('recovery').hidden, false);
  } finally {
    env.close();
  }
});
test('INI import only loads proposed changes and requires write enablement plus preparation', async () => {
  const env = await environment({ settings: true });
  try {
    await openSettings(env);
    env.click('export-settings');
    const ini = (await env.downloads[0].blob.text()).replace('value=4097', 'value=4098');
    env.file('settings-upload', 'backup.ini', new TextEncoder().encode(ini));
    await env.click('import-settings');
    assert.equal(repeatInput(env).value, '4098');
    assert.equal(env.get('prepare-settings').disabled, true);
    assert.match(env.get('status').textContent, /No settings have been written/);
    assert.equal(
      env.fw.trace.some((t) => t[0] === 13 || t[0] === 14),
      false,
    );
  } finally {
    env.close();
  }
});
test('INI identity mismatch leaves editor and device unchanged', async () => {
  const env = await environment({ settings: true });
  try {
    await openSettings(env);
    env.click('export-settings');
    const ini = (await env.downloads[0].blob.text()).replace(
      'applet_id=0x0000',
      'applet_id=0xa000',
    );
    env.file('settings-upload', 'wrong.ini', new TextEncoder().encode(ini));
    await env.click('import-settings');
    assert.match(env.get('status').textContent, /identity does not match/);
    assert.equal(repeatInput(env).value, '4097');
    assert.equal(
      env.fw.trace.some((t) => t[0] === 13 || t[0] === 14),
      false,
    );
  } finally {
    env.close();
  }
});

test('connection shows independent firmware records and text export keeps exact raw backup available', async () => {
  const env = await environment({ text: true });
  try {
    assert.equal(env.get('download-text').disabled, true);
    await env.connect();
    assert.equal(env.get('device-info').hidden, false);
    assert.match(
      env
        .get('device-info')
        .children.map((n) => n.textContent)
        .join(' '),
      /reported revision 3.15.*Installed System: Synthetic System 1.00/,
    );
    await env.select();
    assert.equal(env.get('download-text').disabled, false);
    env.click('download');
    const original = new Uint8Array(await env.downloads[0].blob.arrayBuffer());
    assert.deepEqual(original, env.fw.files[0].data);
    await env.click('download-text');
    assert.equal(env.downloads[1].name.endsWith('.txt'), true);
    assert.equal(env.downloads[1].blob.type, 'text/plain;charset=utf-8');
    assert.equal(await env.downloads[1].blob.text(), 'AB\n€');
    assert.equal(env.get('preview').textContent, 'AB\n€');
    assert.match(env.get('encoding-note').textContent, /native plain text/);
    assert.equal(env.get('download').disabled, false);
    env.click('download');
    assert.deepEqual(new Uint8Array(await env.downloads[2].blob.arrayBuffer()), original);
    assert.equal(isMutating(env.fw), false);
    await env.click('disconnect');
    assert.equal(env.get('device-info').hidden, true);
  } finally {
    env.close();
  }
});
test('unbound files keep raw download and cannot issue a wrong File-key text request', async () => {
  const env = await environment();
  try {
    await env.connect();
    await env.select();
    assert.equal(env.get('download-text').disabled, true);
    await env.click('download-text');
    assert.equal(
      env.fw.trace.some((t) => t[0] === 0x12),
      false,
    );
    env.click('download');
    assert.equal(await env.downloads[0].blob.text(), 'before');
  } finally {
    env.close();
  }
});
test('invalid device-information record aborts connection before listing files', async () => {
  const env = await environment();
  try {
    env.fw.version = new Uint8Array(63);
    await env.connect();
    assert.match(env.get('status').textContent, /information.*size/);
    assert.equal(env.device.opened, false);
    assert.equal(
      env.fw.trace.some((t) => t[0] === 0x1b),
      false,
    );
  } finally {
    env.close();
  }
});

test('bulk download UI offers separate ZIP archives and ROM never reads System', async () => {
  const env = await environment({ text: true });
  try {
    await env.connect();
    await env.click('backup-ram');
    assert.equal(env.downloads[0].name, 'betasync-ram-backup.zip');
    assert.equal(env.downloads[0].blob.type, 'application/zip');
    const before = env.fw.trace.length;
    await env.click('backup-rom');
    assert.equal(env.downloads[1].name, 'betasync-rom-backup.zip');
    assert.equal(
      env.fw.trace.slice(before).some((t) => t[0] === 0xf && t[2] === 0),
      false,
    );
    assert.equal(isMutating(env.fw), false);
    assert.match(env.get('status').textContent, /archive complete/);
  } finally {
    env.close();
  }
});
test('rename/binding UI requires recovery ZIP then preserves document bytes', async () => {
  const env = await environment({ management: true });
  try {
    await env.connect();
    await env.select();
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    const before = env.fw.files[0].data.slice();
    env.get('metadata-name').value = 'Renamed';
    env.get('metadata-slot').value = '2';
    env.change('metadata-name');
    await env.click('prepare-metadata');
    assert.equal(env.get('commit-write').disabled, true);
    assert.equal(
      env.fw.trace.some((t) => t[0] === 0x1d),
      false,
    );
    env.click('download-recovery');
    assert.equal(env.downloads[0].name, 'before-file-changes.zip');
    await env.click('commit-write');
    assert.equal(env.fw.files[0].name, 'Renamed');
    assert.equal(env.fw.files[0].tag, 0x2c);
    assert.deepEqual(env.fw.files[0].data, before);
    assert.match(env.get('status').textContent, /File changes verified/);
  } finally {
    env.close();
  }
});
test('empty file creation UI is separately reviewed and updates the catalog', async () => {
  const env = await environment({ management: true });
  try {
    await env.connect();
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    env.get('create-name').value = 'New';
    env.get('create-slot').value = '0';
    await env.click('prepare-create');
    assert.equal(env.fw.files.length, 1);
    assert.equal(env.get('commit-write').disabled, true);
    env.click('download-recovery');
    await env.click('commit-write');
    assert.equal(env.fw.files.length, 2);
    assert.equal(env.fw.files[1].data.length, 0);
    assert.equal(env.fw.files[1].name, 'New');
    assert.equal(env.doc.querySelectorAll('.file').length, 2);
  } finally {
    env.close();
  }
});
test('occupied key is refused locally without disconnecting or displacing its document', async () => {
  const env = await environment({ management: true });
  try {
    env.fw.files[0].tag = 0x2d;
    await env.connect();
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    env.get('create-name').value = 'New';
    env.get('create-slot').value = '1';
    await env.click('prepare-create');
    assert.match(env.get('status').textContent, /already assigned/);
    assert.equal(env.device.opened, true);
    assert.equal(
      env.fw.trace.some((t) => t[0] === 0x1d),
      false,
    );
    assert.equal(env.fw.files[0].tag, 0x2d);
    await env.select();
    assert.equal(env.get('download').disabled, false);
  } finally {
    env.close();
  }
});
test('reconnect reuses a single already-authorized direct device without a redundant chooser', async () => {
  const env = await environment({ remembered: true });
  try {
    await env.connect();
    assert.match(env.get('status').textContent, /Connected/);
    assert.equal(env.device.opened, true);
  } finally {
    env.close();
  }
});

test('applet picker routes raw reads to its namespace and disables AlphaWord writes', async () => {
  const env = await environment();
  try {
    env.fw.applets.push(image(0xa004));
    env.fw.extraFiles = new Map([
      [
        0xa004,
        [
          {
            index: 1,
            name: 'Other data',
            tag: 255,
            flags: 4,
            reserve: 512,
            data: new TextEncoder().encode('other applet bytes'),
          },
        ],
      ],
    ]);
    await env.connect();
    assert.equal(env.get('applet-picker').value, String(0xa000));
    await env.select();
    assert.equal(env.get('file-detail').hidden, false);
    env.get('applet-picker').value = String(0xa004);
    await env.change('applet-picker');
    assert.equal(env.get('file-detail').hidden, true);
    await env.select();
    assert.equal(env.get('preview').textContent, 'other applet bytes');
    env.click('download');
    assert.equal(await env.downloads[0].blob.text(), 'other applet bytes');
    env.get('enable-writes').checked = true;
    env.change('enable-writes');
    for (const id of [
      'download-text',
      'edit-file',
      'prepare-metadata',
      'prepare-create',
      'prepare-file',
    ])
      assert.equal(env.get(id).disabled, true, id);
    assert.equal(isMutating(env.fw), false);
    env.get('applet-picker').value = String(0xa000);
    await env.change('applet-picker');
    await env.select();
    assert.equal(env.get('preview').textContent, 'before');
    assert.equal(env.get('edit-file').disabled, false);
  } finally {
    env.close();
  }
});
test('applet without a file namespace keeps session usable and clears selected file', async () => {
  const env = await environment();
  try {
    env.fw.missingNamespaces = new Set([0]);
    await env.connect();
    await env.select();
    env.get('applet-picker').value = '0';
    await env.change('applet-picker');
    assert.equal(env.get('file-detail').hidden, true);
    assert.equal(env.get('download').disabled, true);
    assert.match(env.get('files').children[0].textContent, /does not expose a file catalog/);
    assert.equal(env.device.opened, true);
    env.get('applet-picker').value = String(0xa000);
    await env.change('applet-picker');
    await env.select();
    assert.equal(env.get('preview').textContent, 'before');
  } finally {
    env.close();
  }
});
