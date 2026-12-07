import test from 'node:test';
import assert from 'node:assert/strict';
import { NeoSession, WriteFailure } from '../src/protocol.js';
import {
  parseSettingsPage,
  settingsSnapshot,
  encodeSettingsChanges,
  exportSettingsIni,
  importSettingsIni,
  validateSettingsChanges,
  settingNumber,
} from '../src/settings.js';
import { appletMetadata } from '../src/images.js';
import { Firmware, packet } from './fixtures/firmware.js';
import {
  configureSettings,
  configureBuiltinSettings,
  tlv,
  nums,
  label,
} from './fixtures/settings.js';
const setup = () => {
  const fw = configureSettings(new Firmware()),
    neo = new NeoSession(fw);
  return { fw, neo, applet: appletMetadata(fw.applets[0].subarray(0, 132)) };
};
const key = '0103.4001';
const snapshot = async (context) => context.neo.getSettings(context.applet);
const joined = (...records) => Uint8Array.from(records.flatMap((b) => [...b]));

test('TLV parser respects odd padding, terminator, range and original applet-ID width', () => {
  const bytes = joined(
    label(1, 'Hi'),
    tlv(0x0102, 0x4004, nums(4, 5, 4, 59)),
    tlv(0x8002, 0x400e, nums(2, 0xa000)),
    new Uint8Array(6),
  );
  const parsed = parseSettingsPage(bytes);
  assert.equal(parsed.done, true);
  assert.equal(parsed.records[0].text, 'Hi');
  assert.equal(parsed.records[1].max, 59);
  assert.equal(parsed.records[2].length, 2);
  assert.equal(parsed.records[2].value, 0xa000);
});
test('malformed TLVs fail instead of truncating or guessing', () => {
  for (const bytes of [
    Uint8Array.of(0, 1),
    tlv(1, 1, Uint8Array.of(65)).subarray(0, 7),
    new Uint8Array(12),
    tlv(0x0102, 1, nums(4, 5, 10, 3)),
    tlv(0x0103, 1, nums(2, 1, 2)),
    tlv(0x0101, 1, nums(2, 1)),
    tlv(0x8002, 1, nums(4, 0x10000)),
  ])
    assert.throws(() => parseSettingsPage(bytes));
});
test('secret records never retain password bytes and unknown types remain read-only', async () => {
  const c = setup(),
    s = await snapshot(c);
  assert.equal(JSON.stringify(s).includes('secret'), false);
  assert.equal(s.records.find((r) => r.id === 0x400b).kind, 'redacted');
  assert.equal(s.records.find((r) => r.id === 0x5000).editable, false);
  assert.equal(s.records.find((r) => r.id === 0x8003).editable, false);
});
test('pagination resets once and continues until explicit terminator', async () => {
  const c = setup();
  c.fw.settingsPageCapacity = 70;
  const s = await snapshot(c);
  assert.equal(s.records.find((r) => r.id === 0x4001).label, 'Key repeat');
  const reads = c.fw.trace.filter((t) => t[0] === 0x0c);
  assert.ok(reads.length > 1);
  assert.equal(reads[0][1], 15);
  assert.ok(reads.slice(1).every((t) => t[1] === 7));
});
test('shared System labels supplement applet options without editing System records through the applet', async () => {
  const c = setup(),
    applet = (await c.neo.listApplets()).find((a) => a.id === 0xa000),
    s = await c.neo.getSettings(applet);
  assert.equal(s.records.length, 1);
  assert.deepEqual(s.records[0].choiceLabels, ['On', 'Off']);
  assert.equal(s.records[0].editable, true);
});
test('empty/nonprogress and repeated settings pages fail closed', async () => {
  for (const mode of ['empty', 'repeat']) {
    const c = setup();
    if (mode === 'empty') c.fw.settingsPageCapacity = 1;
    else {
      c.fw.settingsPageCapacity = 32;
      const orig = c.fw.write.bind(c.fw);
      c.fw.write = async (b) => {
        if (b[0] === 0x0c) c.fw.settingsCursor = 0;
        await orig(b);
      };
    }
    await assert.rejects(snapshot(c));
    assert.equal(c.fw.closed, true);
  }
});
test('INI roundtrip preserves editable IDs/types/values and omits secrets/actions from replay', async () => {
  const c = setup(),
    s = await snapshot(c),
    ini = exportSettingsIni(s);
  assert.match(ini, /\[setting\.0103\.4001\]/);
  assert.equal(ini.includes('secret'), false);
  assert.deepEqual(importSettingsIni(ini, s), []);
  const edited = ini.replace('value=4097', 'value=4098'),
    changes = importSettingsIni(edited, s);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].key, key);
  assert.equal(changes[0].value, 4098);
});
test('INI parser rejects different applets, duplicate sections/keys, unknown types and unsafe values', async () => {
  const c = setup(),
    s = await snapshot(c),
    ini = exportSettingsIni(s);
  for (const bad of [
    ini.replace('version=1', 'version=2'),
    ini.replace('applet_id=0x0000', 'applet_id=0xa000'),
    ini + '\n[betasync]\n',
    ini.replace('version=1', 'version=1\nversion=1'),
    ini + '\n[setting.9999.ffff]\nlabel="bad"\nmode=readonly\n',
    ini.replace('value=4097', 'value=123'),
    ini.replace('value=4097', 'value=1e3'),
    ini.replace('fingerprint=', 'fingerprint=0'),
  ])
    assert.throws(() => importSettingsIni(bad, s));
});
test('redacted/action backup sections cannot be relabeled editable or injected with payloads', async () => {
  const c = setup(),
    s = await snapshot(c),
    ini = exportSettingsIni(s);
  assert.throws(() => importSettingsIni(ini.replace('mode=redacted', 'mode=editable\nvalue=0'), s));
  assert.throws(() =>
    importSettingsIni(ini.replace('[setting.0103.8003]', '[setting.0103.8003]\nvalue=4097'), s),
  );
});
test('labels containing newlines/INI syntax are JSON quoted and never become sections', async () => {
  const c = setup();
  c.fw.settings.get(0).unshift(label(0x4001, 'New\n[evil]'));
  // Use a single label identity, as native enumeration must remain unambiguous.
  c.fw.settings.get(0).splice(1, 1);
  const s = await snapshot(c),
    ini = exportSettingsIni(s);
  assert.deepEqual(importSettingsIni(ini, s), []);
  assert.equal(ini.split('\n').includes('[evil]'), false);
});
test('change validation enforces range, option, startup inventory and read-only actions', async () => {
  const c = setup(),
    s = await snapshot(c);
  for (const change of [
    { key, value: 123 },
    { key: '0102.4004', value: 60 },
    { key: '8002.400e', value: 0xa777 },
    { key: '0103.8003', value: 4097 },
    { key: '0105.400b', value: 1 },
  ])
    assert.throws(() => validateSettingsChanges(s, [change]));
  for (const v of ['-1', '1.5', '1e3', '', 'Infinity', '0x', null])
    assert.throws(() => settingNumber(v));
  assert.equal(settingNumber('0x1002'), 4098);
});
test('wire payload preserves type, options, bounds, widths and has no terminator', async () => {
  const c = setup(),
    s = await snapshot(c);
  assert.deepEqual(
    [...encodeSettingsChanges(s, [{ key, value: 4098 }])],
    [1, 3, 0x40, 1, 0, 6, 0x10, 2, 0x10, 1, 0x10, 2],
  );
  assert.equal(encodeSettingsChanges(s, [{ key: '8002.400e', value: 0 }]).length, 8);
  assert.equal(encodeSettingsChanges(s, [{ key: '0102.4004', value: 6 }]).length, 18);
});
test('prepare is read-only; apply uses 0d/payload/43 then 0e, with verified readback', async () => {
  const c = setup(),
    s = await snapshot(c),
    changes = [{ key, value: 4098 }],
    plan = await c.neo.prepareSettingsWrite(s, changes);
  changes[0].value = 4097;
  assert.equal(
    c.fw.trace.some((t) => [0x0d, 0x0e].includes(t[0])),
    false,
  );
  assert.equal(c.neo.settingsBackup(plan).includes('secret'), false);
  const result = await c.neo.applySettings(plan);
  assert.equal(result.verified, true);
  assert.equal(result.snapshot.records.find((r) => r.key === key).value, 4098);
  assert.equal(c.fw.trace.filter((t) => t[0] === 0x0d).length, 1);
  assert.equal(c.fw.trace.filter((t) => t[0] === 0x0e).length, 1);
  assert.equal(
    c.fw.trace.some((t) => [2, 0xff].includes(t[0])),
    false,
  );
  await assert.rejects(c.neo.applySettings(plan), /consumed/);
});
test('stale snapshots, changed settings after review and forged plans never write', async () => {
  for (const when of ['before', 'after']) {
    const c = setup(),
      s = await snapshot(c);
    let plan;
    if (when === 'after') plan = await c.neo.prepareSettingsWrite(s, [{ key, value: 4098 }]);
    const r = c.fw.settings.get(0).find((b) => b[0] === 1 && b[1] === 3 && b[3] === 1);
    r[7] = 2;
    if (when === 'before')
      await assert.rejects(c.neo.prepareSettingsWrite(s, [{ key, value: 4098 }]), /changed/);
    else await assert.rejects(c.neo.applySettings(plan), /changed/);
    assert.equal(
      c.fw.trace.some((t) => [13, 14].includes(t[0])),
      false,
    );
  }
  const c = setup();
  await assert.rejects(c.neo.applySettings({}));
  await assert.rejects(c.neo.prepareSettingsWrite({}, []));
  assert.equal(c.fw.trace.length, 0);
});
test('apply ACK is not success when the firmware ignores a preference', async () => {
  const c = setup(),
    s = await snapshot(c),
    plan = await c.neo.prepareSettingsWrite(s, [{ key, value: 4098 }]);
  c.fw.ignoreSettingsApply = true;
  await assert.rejects(
    c.neo.applySettings(plan),
    (e) => e instanceof WriteFailure && e.phase === 'readback verification',
  );
  assert.equal(c.fw.closed, true);
});
test('bad staging ACK never sends apply and exposes uncertain state without retries', async () => {
  const c = setup(),
    s = await snapshot(c),
    plan = await c.neo.prepareSettingsWrite(s, [{ key, value: 4098 }]);
  c.fw.completionStatus = 0x8e;
  await assert.rejects(
    c.neo.applySettings(plan),
    (e) => e instanceof WriteFailure && e.mayHaveChanged,
  );
  assert.equal(
    c.fw.trace.some((t) => t[0] === 14),
    false,
  );
});

for (const variant of ['beamer', 'classic', 'wireless'])
  test(`${variant} preferences survive INI preview, staged apply and readback; actions are not staged`, async () => {
    const fw = new Firmware(),
      id = configureBuiltinSettings(fw, variant),
      neo = new NeoSession(fw);
    const applet = (await neo.listApplets()).find((a) => a.id === id),
      s = await neo.getSettings(applet);
    const expected =
      variant === 'beamer'
        ? [0x8000, 0x8001, 0x8002]
        : [0x8004, 0x8005, 0x8006, 0x8007, ...(variant === 'wireless' ? [0x8009] : [])];
    assert.deepEqual(
      s.records.filter((r) => r.editable).map((r) => r.id),
      expected,
    );
    let ini = exportSettingsIni(s);
    for (const r of s.records.filter((r) => r.editable))
      ini = ini.replace(
        `[setting.${r.key}]\nlabel=${JSON.stringify(r.label)}\nmode=editable\nvalue=${r.value}`,
        `[setting.${r.key}]\nlabel=${JSON.stringify(r.label)}\nmode=editable\nvalue=${r.choices[1]}`,
      );
    const changes = importSettingsIni(ini, s);
    assert.equal(changes.length, expected.length);
    const plan = await neo.prepareSettingsWrite(s, changes);
    assert.equal(
      fw.trace.some((t) => t[0] === 0x0d || t[0] === 0x0e),
      false,
    );
    const { snapshot: after } = await neo.applySettings(plan);
    for (const r of after.records)
      assert.equal(
        r.value,
        r.editable ? r.choices[1] : s.records.find((p) => p.key === r.key).value,
      );
    assert.deepEqual(importSettingsIni(exportSettingsIni(after), after), []);
    for (const r of s.records.filter((r) => !r.editable)) {
      assert.throws(() => validateSettingsChanges(s, [{ key: r.key, value: 0x1002 }]), /read-only/);
      assert.throws(() =>
        importSettingsIni(
          exportSettingsIni(s).replace(
            `[setting.${r.key}]\nlabel=${JSON.stringify(r.label)}\nmode=readonly\nobserved=${JSON.stringify(r.value)}`,
            `[setting.${r.key}]\nlabel=${JSON.stringify(r.label)}\nmode=editable\nvalue=4098`,
          ),
          s,
        ),
      );
    }
  });
test('stock-shaped options in unknown applets and wrong types in known applets stay read-only', () => {
  const options = parseSettingsPage(
    joined(tlv(0x0103, 0x8004, nums(2, 0x1001, 0x1001, 0x1002)), new Uint8Array(6)),
  ).records;
  assert.equal(settingsSnapshot({ id: 0xa123 }, options).records[0].editable, false);
  const wrong = parseSettingsPage(
    joined(tlv(0x0102, 0x8004, nums(4, 1, 0, 2)), new Uint8Array(6)),
  ).records;
  assert.equal(settingsSnapshot({ id: 0xa004 }, wrong).records[0].editable, false);
  const beam = settingsSnapshot(
    { id: 0xa006 },
    parseSettingsPage(
      joined(tlv(0x0103, 0x8003, nums(2, 0x1001, 0x1001, 0x1002)), new Uint8Array(6)),
    ).records,
  );
  assert.match(beam.records[0].reason, /security/);
});
