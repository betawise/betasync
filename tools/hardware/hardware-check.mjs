// Opt-in physical-device acceptance runner. Uses production protocol, ZIP writer,
// and WebUSBTransport over a native USBDevice-shaped adapter; this is NOT browser
// permission/Chromium acceptance. Native bridge rejects all flash/content writes.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { NeoSession } from '../../src/protocol.js';
import { WebUSBTransport } from '../../src/usb.js';
const here = path.dirname(fileURLToPath(import.meta.url)),
  args = process.argv.slice(2);
const output = args[args.indexOf('--output') + 1];
if (!args.includes('--output') || !output) throw new Error('Specify --output directory');
const resume = args.includes('--resume');
const baselinePath = args.includes('--baseline') ? args[args.indexOf('--baseline') + 1] : null;
const exercise = args.includes('--exercise'),
  scratch = args.includes('--scratch-index')
    ? Number(args[args.indexOf('--scratch-index') + 1])
    : null;
const disposable = args.includes('--disposable-index')
  ? Number(args[args.indexOf('--disposable-index') + 1])
  : null;
if (exercise && (!Number.isInteger(scratch) || scratch < 1 || scratch > 127))
  throw new Error('Exercise requires explicit new --scratch-index');
const child = spawn(
  'python3',
  [
    path.join(here, 'hardware-usb-bridge.py'),
    ...(exercise
      ? [
          '--scratch-index',
          String(scratch),
          ...(disposable ? ['--disposable-index', String(disposable)] : []),
        ]
      : []),
  ],
  { stdio: ['pipe', 'pipe', 'inherit'] },
);
let serial = 0;
const pending = new Map();
let resolveReady, rejectReady;
const ready = new Promise((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});
createInterface({ input: child.stdout }).on('line', (line) => {
  const value = JSON.parse(line);
  if (value.ready) {
    resolveReady(value.configuration);
    return;
  }
  const promise = pending.get(value.id);
  if (!promise) return;
  pending.delete(value.id);
  value.error ? promise.reject(new Error(value.error)) : promise.resolve(value.result);
});
child.on('exit', (code) => {
  const error = new Error(`Native USB bridge exited (${code})`);
  rejectReady(error);
  for (const item of pending.values()) item.reject(error);
  pending.clear();
});
function call(op, fields = {}) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, op, ...fields }) + '\n');
  });
}
const configuration = await ready;
const device = {
  vendorId: 0x081e,
  productId: 0xbd01,
  configuration,
  configurations: [configuration],
  opened: false,
  open: async () => {
    await call('open');
    device.opened = true;
  },
  close: async () => {
    await call('close');
    device.opened = false;
  },
  claimInterface: (interfaceNumber) => call('claim', { interface: interfaceNumber }),
  selectAlternateInterface: (interfaceNumber, alternate) =>
    call('alternate', { interface: interfaceNumber, alternate }),
  transferOut: (endpoint, bytes) =>
    call('write', { endpoint, hex: Buffer.from(bytes).toString('hex') }),
  transferIn: async (endpoint, length) => {
    const value = await call('read', { endpoint, length });
    const bytes = Uint8Array.from(Buffer.from(value.hex, 'hex'));
    return {
      status: value.status,
      data: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    };
  },
};
let transport = new WebUSBTransport(device),
  neo = new NeoSession(transport);
await mkdir(output, { recursive: true });
async function save(name, bytes) {
  await writeFile(path.join(output, name), bytes, { flag: 'wx' });
}
try {
  console.log('Opening production WebUSBTransport through native USB adapter');
  await transport.open();
  console.log('USB interface open; selecting System');
  await neo.initialize();
  console.log('System selected; querying firmware information');
  const info = await neo.getDeviceInformation();
  console.log(
    `Device reports ${info.name}, revision ${info.revision}; System ${info.system.version}`,
  );
  const files = await neo.listFiles();
  const inventory = await neo.listApplets();
  const summary = {
    mode: exercise ? 'scratch-file-exercise' : 'read-only',
    reportedFirmware: info,
    inventory,
    files,
  };
  await save('before-catalog.json', JSON.stringify(summary, null, 2) + '\n');
  if (!exercise) {
    if (!args.includes('--ram-only')) {
      console.log(
        `Reading ROM/app backup (${inventory.filter((a) => a.id !== 0).length} non-System images)`,
      );
      await save(
        'rom.zip',
        await neo.backupRom((name, done, total) => console.log(`ROM ${done}/${total}: ${name}`)),
      );
    }
    console.log('Reading RAM files backup');
    await save(
      'ram.zip',
      await neo.backupRam((name, done, total) => console.log(`RAM ${name}: ${done}/${total}`)),
    );
    console.log(
      `PASS physical read-only archives saved to ${output}; ${files.length} AlphaWord files`,
    );
  } else {
    assert.equal(
      resume ? files.length : files.length + 1,
      scratch,
      'Unexpected scratch/catalog identity',
    );
    if (!resume)
      assert.ok(
        !files.some((f) => f.name.startsWith('BS Test')),
        'Refuse conflicting disposable test names',
      );
    if (resume) {
      assert.ok(baselinePath, 'Resume requires original baseline');
      const existing = files.find((f) => f.index === scratch);
      assert.ok(
        existing?.name.startsWith('BS Test') && existing.length === 0 && existing.slot === null,
        'Refuse non-disposable resume target',
      );
      assert.equal(
        existing.name,
        'BS Test 1202',
        'Interrupted attribute stage must not have applied the rename',
      );
    }

    const baseline = await neo.backupRam();
    await save('ram-before-exercise.zip', baseline);
    const originalFiles = resume ? JSON.parse(await readFile(baselinePath, 'utf8')).files : files;
    const originalDisposable = disposable
      ? originalFiles.find((f) => f.index === disposable)
      : null;
    let result, current;
    if (!resume) {
      // Validate creation before changing even the designated disposable binding.
      const feasibility = await neo.prepareFileManagement(null, { name: 'BS Test 1202', slot: 0 });
      await save('creation-preflight.zip', neo.fileManagementBackup(feasibility));
      if (disposable) {
        assert.ok(
          originalDisposable?.slot,
          'Disposable index must identify its currently bound document',
        );
        const unbind = await neo.prepareFileManagement(originalDisposable, {
          name: originalDisposable.name,
          slot: 0,
        });
        await save('before-unbind-disposable.zip', neo.fileManagementBackup(unbind));
        await neo.applyFileManagement(unbind);
        console.log(`PASS temporarily unbound disposable File ${originalDisposable.slot}`);
      }
      const create = await neo.prepareFileManagement(null, { name: 'BS Test 1202', slot: 0 });
      await save('before-create.zip', neo.fileManagementBackup(create));
      result = await neo.applyFileManagement(create);
      current = result.file;
      console.log(`PASS created empty disposable file #${current.index}`);
    } else current = files.find((f) => f.index === scratch);
    const freeKey =
      originalDisposable?.slot ??
      [1, 2, 3, 4, 5, 6, 7, 8].find((slot) => !files.some((f) => f.slot === slot));
    for (const [name, slot] of [
      ['BS Test Renamed', 0],
      ...(freeKey
        ? [
            ['BS Test Renamed', freeKey],
            ['BS Test Renamed', 0],
          ]
        : []),
    ]) {
      const plan = await neo.prepareFileManagement(current, { name, slot });
      await save(`before-change-${serial}.zip`, neo.fileManagementBackup(plan));
      result = await neo.applyFileManagement(plan);
      current = result.file;
      console.log(`PASS scratch metadata: ${name}, ${slot ? 'File ' + slot : 'unbound'}`);
    }
    if (originalDisposable) {
      const fresh = (await neo.listFiles()).find((f) => f.index === disposable);
      const restore = await neo.prepareFileManagement(fresh, {
        name: originalDisposable.name,
        slot: originalDisposable.slot,
      });
      await save('before-restore-disposable.zip', neo.fileManagementBackup(restore));
      await neo.applyFileManagement(restore);
      console.log(`PASS restored original File ${originalDisposable.slot} binding`);
    }
    // Exercise a real preflight rejection without issuing a mutating command.
    const occupied = files.find((f) => f.slot && f.index !== disposable);
    if (occupied) {
      await assert.rejects(
        neo.prepareFileManagement(current, { name: current.name, slot: occupied.slot }),
        /already assigned/,
      );
      assert.equal(neo.failed, true);
      assert.equal(device.opened, false);
      console.log(
        `PASS occupied File ${occupied.slot} refused before write; failed session released USB`,
      );
      transport = new WebUSBTransport(device);
      neo = new NeoSession(transport);
      await transport.open();
      await neo.initialize();
      console.log('PASS reconnected after rejected preflight');
    }
    const after = await neo.backupRam();
    await save('ram-after-exercise.zip', after);
    const final = await neo.listFiles();
    assert.equal(final.length, originalFiles.length + 1);
    assert.equal(current.index, scratch);
    assert.equal(current.length, 0);
    assert.equal(current.slot, null);
    await save(
      'after-catalog.json',
      JSON.stringify({ files: final, scratch: current, freeKeyTested: freeKey ?? null }, null, 2) +
        '\n',
    );
    console.log(
      'PASS disposable creation/rename' +
        (freeKey
          ? `/File ${freeKey} bind/unbind`
          : '; no free File key, existing bindings untouched'),
    );
    console.log(
      `Left empty unbound ${current.name} at #${scratch}; no deletion or flash command sent`,
    );
  }
} finally {
  await transport.close().catch(() => {});
  child.stdin.end();
}
