import test from 'node:test';
import assert from 'node:assert/strict';
import {
  frame,
  header,
  attributes,
  NeoSession,
  previewText,
  downloadName,
} from '../src/protocol.js';
const hex = (s) =>
  Uint8Array.from(
    s
      .trim()
      .split(/\s+/)
      .map((b) => parseInt(b, 16)),
  );
const out = (b) => ['out', b],
  incoming = (b) => ['in', b];
class Script {
  constructor(steps) {
    this.steps = steps;
    this.closed = false;
  }
  async write(bytes) {
    const s = this.steps.shift();
    assert.equal(s?.[0], 'out');
    assert.deepEqual(bytes, s[1]);
  }
  async read(length) {
    const s = this.steps.shift();
    assert.equal(s?.[0], 'in');
    assert.equal(length, s[1].length);
    return s[1];
  }
  async close() {
    this.closed = true;
  }
}
// Independently authored synthetic fixtures; no production packet/checksum helpers.
const be = (n, w) =>
  n
    .toString(16)
    .padStart(w * 2, '0')
    .match(/../g)
    .join(' ');
function wire(fields) {
  const b = hex(fields);
  return Uint8Array.of(...b, [...b].reduce((n, x) => n + x, 0) % 256);
}
function record(name = 'Draft', { length = 5, tag = 255, flags = 4 } = {}) {
  const b = new Uint8Array(40);
  b.set(new TextEncoder().encode(name).subarray(0, 16));
  b.set(hex(`00 00 02 00 ${be(length, 4)} ${be(flags, 4)} ${be(tag, 2)} 00 00`), 24);
  return b;
}
function attrSteps(index, raw) {
  const sum = [...raw].reduce((n, b) => n + b, 0) % 65536;
  return [
    out(wire(`13 00 00 00 ${be(index, 1)} a0 00`)),
    incoming(wire(`5a 00 00 00 28 ${be(sum, 2)}`)),
    incoming(raw),
  ];
}
const usage = (n) => [
  out(hex('1b 00 00 00 01 a0 00 bc')),
  incoming(wire(`59 00 00 00 00 ${be(n, 2)}`)),
];
const pull = out(hex('10 00 00 00 00 00 00 10'));
function readSetup({
  index = 1,
  raw = record(),
  reply = hex('53 00 00 00 05 00 00 58'),
  tail = [],
} = {}) {
  return {
    file: attributes(raw, index),
    script: new Script([
      ...attrSteps(index, raw),
      out(wire(`1c 08 00 00 ${be(index, 1)} a0 00`)),
      incoming(reply),
      ...tail,
    ]),
  };
}
test('literal vectors distinguish indexed raw reads from File-key text reads', () => {
  assert.deepEqual(frame(0x12, 0x08000012, 0xa000), hex('12 08 00 00 12 a0 00 cc'));
  assert.deepEqual(frame(0x1c, 0x08000009, 0xa000), hex('1c 08 00 00 09 a0 00 cd'));
  assert.deepEqual(frame(0x1b, 1, 0xa000), hex('1b 00 00 00 01 a0 00 bc'));
  assert.deepEqual(frame(0x10), hex('10 00 00 00 00 00 00 10'));
  assert.deepEqual(header(hex('4d 00 00 00 03 00 c6 16')), {
    status: 0x4d,
    length: 3,
    checksum: 198,
  });
  assert.throws(() => header(hex('4d 00 00 00 03 00 c6 17')), /checksum/);
  assert.throws(() => frame(0x10, -1), /Invalid/);
});
test('bootstrap and catalog enumerate named files beyond eight with separate bindings', async () => {
  const steps = [
    out(hex('3f ff 00 72 65 73 65 74')),
    out(hex('01')),
    incoming(hex('02 20')),
    out(hex('3f ff 00 72 65 73 65 74')),
    out(hex('3f 53 77 74 63 68 00 00')),
    incoming(new TextEncoder().encode('Switched')),
    ...usage(10),
  ];
  for (let i = 1; i <= 10; i++)
    steps.push(...attrSteps(i, record(`Draft ${i}`, { tag: i === 9 ? 0x2d : 255 })));
  steps.push(...usage(10));
  const script = new Script(steps),
    neo = new NeoSession(script),
    progress = [];
  await neo.initialize();
  const list = await neo.listFiles((n, t) => progress.push([n, t]));
  assert.equal(list.length, 10);
  assert.equal(list[0].name, 'Draft 1');
  assert.equal(list[0].slot, null);
  assert.equal(list[8].index, 9);
  assert.equal(list[8].slot, 1);
  assert.equal(list[9].name, 'Draft 10');
  assert.deepEqual(progress.at(-1), [10, 10]);
  assert.equal(script.steps.length, 0);
});
test('all File-key tags map independently from index; unknown tags remain unbound', () => {
  [0x2d, 0x2c, 0x04, 0x0f, 0x0e, 0x0a, 0x01, 0x27].forEach((tag, n) => {
    const f = attributes(record('bound', { tag }), 20 - n);
    assert.equal(f.slot, n + 1);
    assert.equal(f.index, 20 - n);
  });
  const f = attributes(record('other', { tag: 0x12ff }), 11);
  assert.equal(f.tag, 0x12ff);
  assert.equal(f.slot, null);
});
test('unterminated name cannot expose the password field', () => {
  const raw = record('1234567890ABCDEF');
  raw.set(new TextEncoder().encode('secret\0'), 16);
  const f = attributes(raw, 12);
  assert.equal(f.name, '1234567890ABCDEF');
  assert.equal(Object.hasOwn(f, 'password'), false);
  assert.equal(f.length, 5);
  assert.equal(f.flags, 4);
  assert.equal(f.storedLength, 512);
});
test('empty catalog sends no attribute requests', async () => {
  const s = new Script([...usage(0), ...usage(0)]);
  assert.deepEqual(await new NeoSession(s).listFiles(), []);
  assert.equal(s.steps.length, 0);
});
test('missing entry within declared count aborts instead of publishing a partial catalog', async () => {
  const s = new Script([
    ...usage(3),
    ...attrSteps(1, record('first')),
    out(hex('13 00 00 00 02 a0 00 b5')),
    incoming(hex('90 00 00 00 00 00 00 90')),
    ...attrSteps(3, record('last')),
    ...usage(3),
  ]);
  await assert.rejects(new NeoSession(s).listFiles(), /replied 0x90/);
  assert.equal(s.closed, true);
});
test('supported catalog upper bound does not wrap selectors', async () => {
  const steps = [...usage(127)];
  for (let i = 1; i <= 127; i++) steps.push(...attrSteps(i, record(`file ${i}`)));
  steps.push(...usage(127));
  const s = new Script(steps),
    files = await new NeoSession(s).listFiles();
  assert.equal(files.at(-1).index, 127);
  assert.equal(s.steps.length, 0);
});
test('unsupported count fails before scanning', async () => {
  const s = new Script(usage(128));
  await assert.rejects(new NeoSession(s).listFiles(), /catalog size/);
  assert.equal(s.closed, true);
});
test('unexpected catalog error is never an absent or empty file', async () => {
  const s = new Script([
    ...usage(1),
    out(hex('13 00 00 00 01 a0 00 b4')),
    incoming(hex('85 00 00 00 00 00 00 85')),
  ]);
  await assert.rejects(new NeoSession(s).listFiles(), /replied/);
  assert.equal(s.closed, true);
});
test('malformed attributes or corrupt checksum abort enumeration', async () => {
  for (const bad of ['size', 'checksum']) {
    const steps = attrSteps(1, record());
    if (bad === 'size') steps[1] = incoming(hex('5a 00 00 00 27 00 00 81'));
    else steps[2][1][0] ^= 1;
    const s = new Script([...usage(1), ...steps]);
    await assert.rejects(
      new NeoSession(s).listFiles(),
      bad === 'size' ? /attributes response/ : /payload checksum/,
    );
    assert.equal(s.closed, true);
  }
});
test('catalog changing during enumeration is rejected', async () => {
  const s = new Script([...usage(1), ...attrSteps(1, record()), ...usage(2)]);
  await assert.rejects(new NeoSession(s).listFiles(), /catalog changed/);
  assert.equal(s.closed, true);
});
for (const [name, tag] of [
  ['named', 255],
  ['File 1', 0x2d],
])
  test(`${name} at index nine downloads by index and preserves tokens`, async () => {
    const { file, script } = readSetup({
      index: 9,
      raw: record(name, { length: 3, tag }),
      reply: hex('53 00 00 00 03 00 00 56'),
      tail: [pull, incoming(hex('4d 00 00 00 03 01 33 84')), incoming(hex('41 b1 41'))],
    });
    assert.equal(file.slot, tag === 255 ? null : 1);
    assert.deepEqual(await new NeoSession(script).readFile(file), hex('41 b1 41'));
    assert.equal(script.steps.length, 0);
  });
test('changed metadata prevents reading a renumbered file', async () => {
  const f = attributes(record('old'), 9),
    s = new Script(attrSteps(9, record('new')));
  await assert.rejects(new NeoSession(s).readFile(f), /file changed/);
  assert.equal(s.steps.length, 0);
});
test('uninitialized padding and password bytes do not change semantic identity', async () => {
  const original = record('empty', { length: 0 }),
    changed = original.slice();
  changed[17] = 255;
  changed[39] = 128;
  const s = new Script([
    ...attrSteps(1, changed),
    out(hex('1c 08 00 00 01 a0 00 c5')),
    incoming(hex('53 00 00 00 00 00 00 53')),
  ]);
  assert.equal((await new NeoSession(s).readFile(attributes(original, 1))).length, 0);
});
test('multi-chunk reads validate every checksum and report progress', async () => {
  const { file, script } = readSetup({
    tail: [
      pull,
      incoming(hex('4d 00 00 00 03 00 c6 16')),
      incoming(hex('41 42 43')),
      pull,
      incoming(hex('4d 00 00 00 02 00 8b da')),
      incoming(hex('44 47')),
    ],
  });
  const progress = [];
  assert.deepEqual(
    await new NeoSession(script).readFile(file, (n, t) => progress.push([n, t])),
    hex('41 42 43 44 47'),
  );
  assert.deepEqual(progress, [
    [3, 5],
    [5, 5],
  ]);
  assert.equal(script.steps.length, 0);
});
for (const [name, reply, pattern] of [
  ['unexpected status', '90 00 00 00 00 00 00 90', /replied/],
  ['oversize', '53 00 08 00 01 00 00 5c', /limit/],
  ['bad header', '53 00 00 00 05 00 00 59', /checksum/],
  ['wrong raw length', '53 00 00 00 06 00 00 59', /catalog record/],
])
  test(`${name} fails closed without retries`, async () => {
    const { file, script } = readSetup({ reply: hex(reply) }),
      neo = new NeoSession(script);
    await assert.rejects(neo.readFile(file), pattern);
    assert.equal(script.closed, true);
    await assert.rejects(neo.readFile(file), /Reconnect/);
    assert.equal(script.steps.length, 0);
  });
for (const [name, chunk] of [
  ['zero progress', '4d 00 00 00 00 00 00 4d'],
  ['overflow', '4d 00 00 00 06 00 00 53'],
])
  test(`${name} chunk fails`, async () => {
    const { file, script } = readSetup({ tail: [pull, incoming(hex(chunk))] });
    await assert.rejects(new NeoSession(script).readFile(file), /chunk length/);
    assert.equal(script.closed, true);
  });
test('corrupted content is never returned', async () => {
  const { file, script } = readSetup({
    raw: record('bad', { length: 3 }),
    reply: hex('53 00 00 00 03 00 00 56'),
    tail: [pull, incoming(hex('4d 00 00 00 03 00 c6 16')), incoming(hex('41 42 44'))],
  });
  await assert.rejects(new NeoSession(script).readFile(file), /payload checksum/);
  assert.equal(script.closed, true);
});
test('concurrent operations and invalid selectors are rejected', async () => {
  let release;
  const neo = new NeoSession({ close: async () => {} });
  const first = neo.transaction(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await assert.rejects(neo.listFiles(), /in progress/);
  release();
  await first;
  for (const index of [0, 128, 255, -1, NaN, 1.5])
    await assert.rejects(neo.readFile({ index }), /Invalid/);
  await assert.rejects(neo.readFile(1), /Invalid/);
});
test('lossy preview preserves input bytes; download names include unique catalog indexes', () => {
  const b = hex('41 0d 0a 00 80');
  assert.equal(previewText(b), 'A\n �');
  assert.deepEqual(b, hex('41 0d 0a 00 80'));
  assert.equal(downloadName({ index: 12, name: '../../draft' }), 'neo-file-12-.._.._draft.raw');
  assert.notEqual(
    downloadName({ index: 1, name: 'same' }),
    downloadName({ index: 9, name: 'same' }),
  );
  assert.throws(() => attributes(new Uint8Array(39), 1), /40-byte/);
});
test('unsupported transport negotiation stops before System selection or file access', async () => {
  const script = new Script([
    out(hex('3f ff 00 72 65 73 65 74')),
    out(hex('01')),
    incoming(hex('02 10')),
  ]);
  await assert.rejects(new NeoSession(script).initialize(), /transport protocol/);
  assert.equal(script.closed, true);
  assert.equal(script.steps.length, 0);
});
