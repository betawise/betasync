// Independent settings/TLV and backup implementation; see research/protocol/settings.md.
export const SETTINGS_PAGE_BYTES = 1016;
export const SETTINGS_MAX_PAGES = 64;
export const SETTINGS_MAX_RECORDS = 1024;
export const settingsKey = (record) =>
  `${record.type.toString(16).padStart(4, '0')}.${record.id.toString(16).padStart(4, '0')}`;
const secret = (type, id) => type === 0x0105 || type === 0xc001 || id === 0x400b;
const text = (bytes) => {
  const end = bytes.indexOf(0);
  return [...bytes.subarray(0, end < 0 ? bytes.length : end)]
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '�'))
    .join('');
};
export function parseSettingsPage(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > SETTINGS_PAGE_BYTES)
    throw new Error('Invalid settings page length or no progress.');
  const records = [],
    v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset < bytes.length) {
    if (bytes.length - offset < 6) throw new Error('Truncated settings record header.');
    const type = v.getUint16(offset),
      id = v.getUint16(offset + 2),
      length = v.getUint16(offset + 4);
    const end = offset + 6 + length + (length % 2);
    if (end > bytes.length) throw new Error('Truncated settings record payload or padding.');
    if (!type) {
      if (id || length || end !== bytes.length)
        throw new Error('Invalid settings terminator or trailing data.');
      return { records, done: true };
    }
    if (!length) throw new Error('Zero-length settings record cannot make native cursor progress.');
    const data = bytes.subarray(offset + 6, offset + 6 + length);
    const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let item = { type, id, length, key: settingsKey({ type, id }) };
    if (secret(type, id)) item.kind = 'redacted';
    else if ([1, 0x0104, 0x0106].includes(type)) item = { ...item, kind: 'text', text: text(data) };
    else if (type === 0x0101) {
      if (length !== 4) throw new Error('Invalid scalar setting length.');
      item = { ...item, kind: 'number', value: d.getUint32(0) };
    } else if (type === 0x0102) {
      if (length !== 12) throw new Error('Invalid range setting length.');
      item = {
        ...item,
        kind: 'range',
        value: d.getUint32(0),
        min: d.getUint32(4),
        max: d.getUint32(8),
      };
      if (item.min > item.max || item.value < item.min || item.value > item.max)
        throw new Error('Invalid setting range or current value.');
    } else if (type === 0x0103) {
      if (length < 4 || length % 2) throw new Error('Invalid option setting length.');
      const choices = [];
      for (let i = 2; i < length; i += 2) choices.push(d.getUint16(i));
      const value = d.getUint16(0);
      if (new Set(choices).size !== choices.length || !choices.includes(value))
        throw new Error('Invalid setting choices or current option.');
      item = { ...item, kind: 'option', value, choices: Object.freeze(choices) };
    } else if (type === 0x8002) {
      if (length !== 2 && length !== 4) throw new Error('Invalid applet-ID setting width.');
      const value = length === 2 ? d.getUint16(0) : d.getUint32(0);
      if (value > 0xffff) throw new Error('Invalid applet-ID setting value.');
      item = { ...item, kind: 'applet', value };
    } else item.kind = 'unsupported';
    records.push(Object.freeze(item));
    offset = end;
  }
  return { records, done: false };
}

// A numeric/option shape is not evidence that a record is a persistent preference.
// Only reviewed stock preference handlers are writable; labels/types alone do not authorize replay.
const systemPreferences = new Map([
  [0x4001, 0x0103],
  [0x4002, 0x0103],
  [0x4003, 0x0103],
  [0x4004, 0x0102],
  [0x4005, 0x0103],
  [0x4006, 0x0102],
  [0x4009, 0x0103],
  [0x400a, 0x0103],
  [0x400c, 0x0103],
  [0x400e, 0x8002],
  [0x4010, 0x0103],
  [0x4011, 0x0103],
]);
const appletPreferences = new Map([
  [0xa000, new Map([[0x100f, 0x0103]])],
  // Beamer: send permission, overwrite warning, Palm transfer format.
  [
    0xa006,
    new Map([
      [0x8000, 0x0103],
      [0x8001, 0x0103],
      [0x8002, 0x0103],
    ]),
  ],
  // KeyWords (classic and wireless): shift, home row, spacing, sequential lessons.
  // Wireless additionally advertises offline mode (8009); absent records add no control.
  [0xa004, new Map([0x8004, 0x8005, 0x8006, 0x8007, 0x8009].map((id) => [id, 0x0103]))],
]);
function writable(applet, record) {
  return (
    (applet.id === 0 ? systemPreferences : appletPreferences.get(applet.id))?.get(record.id) ===
    record.type
  );
}
function readOnlyReason(applet, record) {
  if (
    (applet.id === 0xa004 && [0x8000, 0x8003].includes(record.id)) ||
    (applet.id === 0xa000 && record.id === 0x8003) ||
    (applet.id === 0 && record.id === 0x400f)
  )
    return 'Read-only action: deletion or reset is not a restorable preference.';
  if (
    (applet.id === 0xa006 && record.id === 0x8003) ||
    (applet.id === 0xa000 && record.id === 0x8002)
  )
    return 'Read-only security control: password requirements are not restored.';
  if (applet.id === 0xa004 && [0x8001, 0x8002, 0x8008].includes(record.id))
    return 'Read-only: coupled goal/student update workflow requires separate support.';
  return 'Read-only: action, unsupported type, or unreviewed preference.';
}
export function settingsSnapshot(applet, target, shared = [], inventory = []) {
  const labels = new Map(),
    descriptions = new Map(),
    seen = new Set();
  for (const r of [...shared, ...target]) {
    if (r.type === 1) labels.set(r.id, r.text);
    if (r.type === 0x0106) descriptions.set(r.id, r.text);
  }
  const records = [];
  for (const r of target) {
    if (seen.has(r.key)) throw new Error('Duplicate settings identity.');
    seen.add(r.key);
    if (r.type === 1 || r.type === 0x0106) continue;
    const editable = r.kind !== 'redacted' && writable(applet, r);
    records.push(
      Object.freeze({
        ...r,
        editable,
        label: labels.get(r.id) || `Setting 0x${r.id.toString(16).padStart(4, '0')}`,
        description: descriptions.get(r.id) || '',
        choiceLabels: Object.freeze(
          (r.choices || []).map((id) => labels.get(id) || `0x${id.toString(16).padStart(4, '0')}`),
        ),
        reason:
          r.kind === 'redacted'
            ? 'Password hidden; omitted from backup and restore.'
            : editable
              ? ''
              : readOnlyReason(applet, r),
      }),
    );
  }
  return Object.freeze({
    applet,
    records: Object.freeze(records),
    appletIds: Object.freeze(inventory.map((item) => item.id)),
  });
}
export function settingNumber(value) {
  if (typeof value === 'string' && !/^(?:0x[0-9a-f]+|0|[1-9][0-9]*)$/i.test(value))
    throw new Error('Enter an unsigned integer or 0x hexadecimal value.');
  const n = Number(value);
  if (
    !Number.isInteger(n) ||
    n < 0 ||
    n > 0xffffffff ||
    !['string', 'number'].includes(typeof value)
  )
    throw new Error('Invalid setting value.');
  return n;
}
export function validateSettingsChanges(snapshot, changes) {
  if (!Array.isArray(changes) || !changes.length) throw new Error('No settings changes to apply.');
  const seen = new Set(),
    result = [];
  for (const change of changes) {
    if (!change || typeof change.key !== 'string' || seen.has(change.key))
      throw new Error('Invalid or duplicate settings change.');
    seen.add(change.key);
    const record = snapshot.records.find((r) => r.key === change.key);
    if (!record?.editable) throw new Error('This setting is read-only or redacted.');
    const value = settingNumber(change.value);
    if (record.kind === 'range' && (value < record.min || value > record.max))
      throw new Error(`${record.label} is outside its advertised range.`);
    if (record.kind === 'option' && !record.choices.includes(value))
      throw new Error(`${record.label} is not an advertised option.`);
    if (record.kind === 'applet' && !snapshot.appletIds.includes(value))
      throw new Error('Choose an installed startup applet.');
    if (value !== record.value)
      result.push(
        Object.freeze({ key: record.key, value, before: record.value, label: record.label }),
      );
  }
  if (!result.length) throw new Error('No settings changes to apply.');
  return Object.freeze(result);
}
export function encodeSettingsChanges(snapshot, changes) {
  const chunks = [];
  let length = 0;
  for (const change of validateSettingsChanges(snapshot, changes)) {
    const r = snapshot.records.find((item) => item.key === change.key);
    const n = r.length;
    const b = new Uint8Array(6 + n + (n % 2)),
      v = new DataView(b.buffer);
    v.setUint16(0, r.type);
    v.setUint16(2, r.id);
    v.setUint16(4, n);
    if (r.kind === 'range') {
      v.setUint32(6, change.value);
      v.setUint32(10, r.min);
      v.setUint32(14, r.max);
    } else if (r.kind === 'option') {
      v.setUint16(6, change.value);
      r.choices.forEach((id, i) => v.setUint16(8 + i * 2, id));
    } else if (r.kind === 'applet') {
      if (n === 2) v.setUint16(6, change.value);
      else v.setUint32(6, change.value);
    } else throw new Error('Unsupported setting write shape.');
    chunks.push(b);
    length += b.length;
  }
  if (length > 1024)
    throw new Error('Settings changes exceed the native 1024-byte staging buffer.');
  const payload = new Uint8Array(length);
  let at = 0;
  for (const b of chunks) {
    payload.set(b, at);
    at += b.length;
  }
  // Apply walks a length-delimited stream: do not append a zero-length terminator.
  return payload;
}
export const settingsState = (snapshot) =>
  JSON.stringify({
    applet: snapshot.applet.fingerprint,
    ids: snapshot.appletIds,
    records: snapshot.records
      .filter((r) => r.editable)
      .map((r) => [r.key, r.kind, r.value, r.min, r.max, r.choices, r.length]),
  });

export function exportSettingsIni(snapshot) {
  const lines = [
    '; BetaSync settings backup v1. Password values are omitted.',
    '; Read-only records are informational and cannot be replayed.',
    '[betasync]',
    'version=1',
    `applet_id=0x${snapshot.applet.id.toString(16).padStart(4, '0')}`,
    `applet_name=${JSON.stringify(snapshot.applet.name)}`,
    `fingerprint=${snapshot.applet.fingerprint}`,
  ];
  for (const r of snapshot.records) {
    lines.push(
      '',
      `[setting.${r.key}]`,
      `label=${JSON.stringify(r.label)}`,
      `mode=${r.kind === 'redacted' ? 'redacted' : r.editable ? 'editable' : 'readonly'}`,
    );
    if (r.editable) lines.push(`value=${r.value}`);
    else if (r.kind !== 'redacted' && r.kind !== 'unsupported')
      lines.push(`observed=${JSON.stringify(r.value ?? r.text)}`);
  }
  return lines.join('\n') + '\n';
}
export function importSettingsIni(source, snapshot) {
  if (typeof source !== 'string' || source.length > 262144)
    throw new Error('Settings backup is too large or invalid.');
  const sections = new Map();
  let current;
  for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith(';') || s.startsWith('#')) continue;
    if (s.startsWith('[')) {
      if (!/^\[(?:betasync|setting\.[0-9a-f]{4}\.[0-9a-f]{4})\]$/i.test(s))
        throw new Error('Unknown settings backup section.');
      const name = s.slice(1, -1).toLowerCase();
      if (sections.has(name)) throw new Error('Duplicate settings backup section.');
      current = new Map();
      sections.set(name, current);
      continue;
    }
    const match = /^([a-z_]+)=(.*)$/i.exec(s);
    if (!current || !match) throw new Error('Invalid settings backup line.');
    const key = match[1].toLowerCase();
    if (current.has(key)) throw new Error('Duplicate settings backup key.');
    current.set(key, match[2].trim());
  }
  const meta = sections.get('betasync');
  if (
    !meta ||
    meta.size !== 4 ||
    !['version', 'applet_id', 'applet_name', 'fingerprint'].every((k) => meta.has(k)) ||
    meta.get('version') !== '1' ||
    settingNumber(meta.get('applet_id')) !== snapshot.applet.id ||
    meta.get('fingerprint') !== snapshot.applet.fingerprint
  ) {
    throw new Error('Settings backup version or applet identity does not match.');
  }
  const jsonString = (raw) => {
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error('Invalid quoted settings label.');
    }
    if (typeof value !== 'string' || value.length > 4096)
      throw new Error('Invalid settings label.');
    return value;
  };
  jsonString(meta.get('applet_name'));
  const changes = [];
  for (const [section, fields] of sections) {
    if (section === 'betasync') continue;
    const key = section.slice(8),
      r = snapshot.records.find((item) => item.key === key);
    if (!r) throw new Error('Backup contains an unknown setting identity.');
    jsonString(fields.get('label'));
    const mode = r.kind === 'redacted' ? 'redacted' : r.editable ? 'editable' : 'readonly';
    const expected =
      mode === 'editable'
        ? ['label', 'mode', 'value']
        : mode === 'readonly' && r.kind !== 'unsupported'
          ? ['label', 'mode', 'observed']
          : ['label', 'mode'];
    if (
      fields.get('mode') !== mode ||
      fields.size !== expected.length ||
      !expected.every((k) => fields.has(k))
    ) {
      throw new Error(
        'Backup attempts to change a read-only/redacted setting or has unknown fields.',
      );
    }
    if (mode === 'editable') changes.push({ key, value: settingNumber(fields.get('value')) });
    else if (fields.has('observed')) {
      try {
        JSON.parse(fields.get('observed'));
      } catch {
        throw new Error('Invalid observed backup value.');
      }
    }
  }
  // Empty/no-change imports are a useful successful preview, not a write request.
  const different = changes.filter(
    (c) => snapshot.records.find((r) => r.key === c.key).value !== c.value,
  );
  return different.length ? validateSettingsChanges(snapshot, different) : [];
}
export function settingsDownloadName(snapshot) {
  const name = snapshot.applet.name
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 80);
  return `neo-settings-${snapshot.applet.id.toString(16).padStart(4, '0')}-${name || 'applet'}.ini`;
}
