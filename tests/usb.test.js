import test from 'node:test';
import assert from 'node:assert/strict';
import { WebUSBTransport } from '../src/usb.js';
const endpoint = (direction, endpointNumber) => ({
  direction,
  endpointNumber,
  type: 'bulk',
  packetSize: 64,
});
function fake() {
  const alt = {
    interfaceClass: 255,
    alternateSetting: 0,
    endpoints: [endpoint('out', 1), endpoint('in', 2)],
  };
  const config = { configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [alt] }] };
  return {
    vendorId: 0x081e,
    productId: 0xbd01,
    configuration: null,
    configurations: [config],
    opened: false,
    async open() {
      this.opened = true;
    },
    async close() {
      this.opened = false;
      this.closed = true;
    },
    async selectConfiguration() {
      this.configuration = config;
    },
    async claimInterface(n) {
      this.claimed = n;
    },
    async selectAlternateInterface() {},
    async transferOut(n, b) {
      return { status: 'ok', bytesWritten: b.length };
    },
  };
}
test('select vendor bulk interface and assemble short packets without dropping a tail', async () => {
  const device = fake();
  const chunks = [[1, 2, 3], [4, 5, 6, 7, 8, 9], [10]];
  device.transferIn = async (number, length) => {
    assert.equal(number, 2);
    assert.equal(length, 64);
    return { status: 'ok', data: new DataView(Uint8Array.from(chunks.shift()).buffer) };
  };
  const usb = new WebUSBTransport(device);
  await usb.open();
  assert.equal(device.claimed, 0);
  assert.deepEqual([...(await usb.read(5))], [1, 2, 3, 4, 5]);
  assert.deepEqual([...(await usb.read(5))], [6, 7, 8, 9, 10]);
  assert.equal(chunks.length, 0);
  await usb.close();
  assert.equal(device.closed, true);
});
test('writes use packet sized chunks and reject partial writes', async () => {
  const device = fake(),
    sizes = [];
  device.transferOut = async (n, b) => {
    sizes.push(b.length);
    return { status: 'ok', bytesWritten: b.length };
  };
  const usb = new WebUSBTransport(device);
  await usb.open();
  await usb.write(new Uint8Array(130));
  assert.deepEqual(sizes, [64, 64, 2]);
  device.transferOut = async () => ({ status: 'ok', bytesWritten: 0 });
  await assert.rejects(usb.write(Uint8Array.of(1)), /Incomplete/);
  await usb.close();
});
test('stock Neo class 02 interface is accepted; unrelated class 02 interfaces are rejected', async () => {
  const device = fake();
  const alt = device.configurations[0].interfaces[0].alternates[0];
  Object.assign(alt, { interfaceClass: 2, interfaceSubclass: 1, interfaceProtocol: 0 });
  const usb = new WebUSBTransport(device);
  await usb.open();
  assert.equal(device.claimed, 0);
  await usb.close();
  const other = fake();
  Object.assign(other.configurations[0].interfaces[0].alternates[0], {
    interfaceClass: 2,
    interfaceSubclass: 2,
    interfaceProtocol: 1,
  });
  await assert.rejects(new WebUSBTransport(other).open(), /supported Neo direct/);
  assert.equal(other.claimed, undefined);
});
test('timeout closes a hung transfer and prohibits subsequent reads', async () => {
  const device = fake();
  device.transferIn = () => new Promise(() => {});
  const usb = new WebUSBTransport(device, { timeout: 20 });
  await usb.open();
  await assert.rejects(usb.read(8), /timed out/);
  assert.equal(device.closed, true);
  await assert.rejects(usb.read(8), /closed/);
});
test('stalls, empty packets, and unplugged devices fail', async () => {
  for (const result of [
    { status: 'stall' },
    { status: 'ok', data: new DataView(new ArrayBuffer(0)) },
    new Error('unplugged'),
  ]) {
    const device = fake();
    device.transferIn = async () => {
      if (result instanceof Error) throw result;
      return result;
    };
    const usb = new WebUSBTransport(device);
    await usb.open();
    await assert.rejects(usb.read(8));
    await usb.close();
  }
});
test('keyboard PID and protected interface are never claimed', async () => {
  const keyboard = fake();
  keyboard.productId = 0xbd04;
  await assert.rejects(new WebUSBTransport(keyboard).open(), /direct USB mode/);
  assert.equal(keyboard.opened, false);
  const device = fake();
  device.configurations[0].interfaces[0].alternates[0].interfaceClass = 3;
  await assert.rejects(new WebUSBTransport(device).open(), /supported Neo direct/);
  assert.equal(device.claimed, undefined);
  assert.equal(device.closed, true);
});
test('legacy eight-byte endpoint reads exact headers and bounded payload batches without requiring a ZLP', async () => {
  const device = fake(),
    alt = device.configurations[0].interfaces[0].alternates[0];
  alt.endpoints.forEach((ep) => (ep.packetSize = 8));
  const calls = [];
  let header = true,
    remaining = 1016;
  device.transferIn = async (_endpoint, length) => {
    calls.push(length);
    if (header) {
      assert.equal(length, 8);
      header = false;
      return { status: 'ok', data: new DataView(new Uint8Array(8).buffer) };
    }
    assert.equal(length, Math.min(128, remaining));
    remaining -= length;
    return { status: 'ok', data: new DataView(new Uint8Array(length).buffer) };
  };
  const usb = new WebUSBTransport(device);
  await usb.open();
  await usb.read(8);
  assert.equal((await usb.read(1016)).length, 1016);
  assert.equal(calls[0], 8);
  assert.deepEqual(calls.slice(1), [128, 128, 128, 128, 128, 128, 128, 120]);
  await usb.close();
});
test('packet-aligned payload batch preserves short responses and over-read tails', async () => {
  const device = fake(),
    calls = [];
  const parts = [new Uint8Array(512).fill(3), new Uint8Array(512).fill(4)];
  device.transferIn = async (_endpoint, length) => {
    calls.push(length);
    return { status: 'ok', data: new DataView(parts.shift().buffer) };
  };
  const usb = new WebUSBTransport(device);
  await usb.open();
  const data = await usb.read(1016);
  assert.equal(data[511], 3);
  assert.equal(data[512], 4);
  assert.deepEqual(calls, [1024, 512]);
  assert.deepEqual([...(await usb.read(8))], new Array(8).fill(4));
  await usb.close();
});
test('successful short reads and packet writes renew inactivity time instead of a fixed whole-call deadline', async () => {
  const device = fake();
  let now = 0;
  const original = Date.now;
  Date.now = () => now;
  try {
    let count = 0;
    device.transferIn = async () => {
      now += 15;
      count++;
      return { status: 'ok', data: new DataView(Uint8Array.of(count).buffer) };
    };
    device.transferOut = async (_ep, b) => {
      now += 15;
      return { status: 'ok', bytesWritten: b.length };
    };
    const usb = new WebUSBTransport(device, { timeout: 20 });
    await usb.open();
    assert.deepEqual([...(await usb.read(4))], [1, 2, 3, 4]);
    await usb.write(new Uint8Array(130));
    assert.ok(now > 20);
    await usb.close();
  } finally {
    Date.now = original;
  }
});
test('an already-selected alternate is not reset during connection', async () => {
  const device = fake(),
    iface = device.configurations[0].interfaces[0];
  iface.alternate = iface.alternates[0];
  device.selectAlternateInterface = async () => {
    throw new Error('Redundant alternate selection');
  };
  const usb = new WebUSBTransport(device);
  await usb.open();
  await usb.close();
});
