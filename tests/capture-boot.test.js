import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('file URL reports module-loading limitation instead of leaving a dead connect button', () => {
  const nodes = new Map(
    ['capture', 'status', 'usb-support', 'startup-help', 'capture-results', 'connect-options'].map(
      (id) => [id, { disabled: true, hidden: true, textContent: '' }],
    ),
  );
  const source = fs.readFileSync(
    new URL('../src/recovery/capture-boot.js', import.meta.url),
    'utf8',
  );
  vm.runInNewContext(source, {
    window: { location: { protocol: 'file:' } },
    document: { getElementById: (id) => nodes.get(id) },
  });
  assert.equal(nodes.get('capture').disabled, true);
  assert.equal(nodes.get('startup-help').hidden, false);
  assert.equal(nodes.get('capture-results').hidden, false);
  assert.equal(nodes.get('connect-options').hidden, false);
  assert.match(nodes.get('status').textContent, /localhost/);
  assert.match(nodes.get('usb-support').textContent, /directly from disk/);
  const html = fs.readFileSync(new URL('../capture.html', import.meta.url), 'utf8');
  assert.match(html, /<script defer src="src\/recovery\/capture-boot.js"/);
  assert.match(html, /127\.0\.0\.1:4173\/capture\.html/);
});
