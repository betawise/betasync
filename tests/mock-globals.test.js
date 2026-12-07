import test from 'node:test';
import assert from 'node:assert/strict';
import { mockGlobals } from './fixtures/globals.js';

test('browser mocks replace getter-only globals and restore exact descriptors', () => {
  const target = {};
  Object.defineProperty(target, 'navigator', {
    configurable: true,
    enumerable: false,
    get() {
      throw new Error('Original getter must not run');
    },
  });
  Object.defineProperty(target, 'URL', {
    configurable: true,
    enumerable: false,
    writable: false,
    value: 'original',
  });
  const before = Object.getOwnPropertyDescriptors(target);
  const navigator = { usb: {} };
  const restore = mockGlobals({ navigator, URL: 'mock', document: {} }, target);
  assert.equal(target.navigator, navigator);
  assert.equal(target.URL, 'mock');
  assert.ok(Object.hasOwn(target, 'document'));
  restore();
  assert.deepEqual(Object.getOwnPropertyDescriptors(target), before);
  assert.equal(Object.hasOwn(target, 'document'), false);
});
