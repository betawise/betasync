import { backupArchive, ARCHIVE_LIMIT } from './archive.js';
import {
  FILE_TAGS,
  fileName,
  fileSlot,
  patchFileAttributes,
  emptyFileAttributes,
  attributeIdentity,
  checkDestination,
} from './file-management.js';
import { deviceInformation } from './device-info.js';
import {
  parseSettingsPage,
  settingsSnapshot,
  settingsState,
  validateSettingsChanges,
  encodeSettingsChanges,
  exportSettingsIni,
  SETTINGS_MAX_PAGES,
  SETTINGS_MAX_RECORDS,
  SETTINGS_PAGE_BYTES,
} from './settings.js';
import {
  APPLET_RECORD,
  APPLET_PAGE,
  MAX_APPLETS,
  MAX_APPLET,
  appletMetadata,
  inspectAppletImage,
} from './images.js';
// Independently implemented from the wire facts recorded in research/protocol/protocol.md.
export const ALPHAWORD = 0xa000;
export const MAX_FILE = 0x80000;
// Legacy 8-byte bulk devices can be slow; retain bounded inactivity separately.
export const transferBudget = (bytes) => Math.max(120000, 30000 + Math.ceil(bytes / 512) * 1000);
// Reviewed Neo 3.15 FileCreate bounds the complete native table to 127 records.
export const MAX_CATALOG_FILES = 127;
export const sum16 = (bytes) => bytes.reduce((sum, byte) => (sum + byte) & 0xffff, 0);
const bindingTags = [0x2d, 0x2c, 0x04, 0x0f, 0x0e, 0x0a, 0x01, 0x27];

export function frame(command, argument = 0, extra = 0) {
  if (
    !Number.isInteger(command) ||
    command < 0 ||
    command > 255 ||
    !Number.isInteger(argument) ||
    argument < 0 ||
    argument > 0xffffffff ||
    !Number.isInteger(extra) ||
    extra < 0 ||
    extra > 0xffff
  ) {
    throw new Error('Invalid protocol field.');
  }
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  bytes[0] = command;
  view.setUint32(1, argument);
  view.setUint16(5, extra);
  bytes[7] = sum16(bytes.subarray(0, 7)) & 255;
  return bytes;
}

export function header(bytes) {
  if (bytes.length !== 8 || (sum16(bytes.subarray(0, 7)) & 255) !== bytes[7]) {
    throw new Error('Invalid response header checksum or length.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { status: bytes[0], length: view.getUint32(1), checksum: view.getUint16(5) };
}

export function attributes(bytes, index) {
  if (bytes.length !== 40) throw new Error('Expected a 40-byte file attribute record.');
  // The name ends at 0x10, where the password field starts. Never display it.
  const field = bytes.subarray(0, 16);
  const end = field.indexOf(0);
  const nameBytes = field.subarray(0, end < 0 ? 16 : end);
  const name = [...nameBytes]
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '�'))
    .join('');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = view.getUint16(36);
  const binding = bindingTags.indexOf(tag);
  return {
    index,
    slot: binding < 0 ? null : binding + 1,
    name: name || `Unnamed file ${index}`,
    nameKey: [...nameBytes].map((b) => b.toString(16).padStart(2, '0')).join(''),
    storedLength: view.getUint32(24),
    length: view.getUint32(28),
    flags: view.getUint32(32),
    tag,
  };
}

export function previewText(bytes) {
  return [...bytes]
    .map((b) =>
      b === 0
        ? ' '
        : b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)
          ? String.fromCharCode(b)
          : '�',
    )
    .join('')
    .replace(/\r\n?/g, '\n');
}

export function downloadName(file) {
  const name = file.name
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 80);
  return `neo-file-${file.index}-${name || 'file'}.raw`;
}

function validIndex(index) {
  return Number.isInteger(index) && index >= 1 && index <= MAX_CATALOG_FILES;
}

const sameBytes = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const fileIdentity = (a, b) =>
  ['nameKey', 'length', 'storedLength', 'flags', 'tag'].every((key) => a[key] === b[key]);
const sameInventory = (a, b) =>
  a.length === b.length &&
  a.every((item) =>
    b.some((other) => other.id === item.id && other.fingerprint === item.fingerprint),
  );
const copyBytes = (bytes, limit) => {
  if (!(bytes instanceof Uint8Array) || bytes.length > limit)
    throw new Error('Invalid upload bytes or size.');
  return Uint8Array.from(bytes);
};

export class WriteFailure extends Error {
  constructor(kind, phase, cause) {
    super(
      `${kind} write failed during ${phase}: ${cause.message} The device may contain a partial write; no automatic retry or rollback was attempted.`,
      { cause },
    );
    this.name = 'WriteFailure';
    this.kind = kind;
    this.phase = phase;
    this.mayHaveChanged = true;
  }
}

export class NeoSession {
  #settingsPlans = new WeakMap();
  #settingsSnapshots = new WeakSet();
  #filePlans = new WeakMap();
  #managementPlans = new WeakMap();
  #appletPlans = new WeakMap();
  constructor(transport) {
    this.transport = transport;
    this.busy = false;
    this.failed = false;
  }

  async transaction(work) {
    if (this.busy) throw new Error('Another Neo operation is in progress.');
    if (this.failed) throw new Error('Reconnect after a protocol error.');
    this.busy = true;
    try {
      return await work();
    } catch (error) {
      this.failed = true;
      await this.transport.close().catch(() => {});
      throw error;
    } finally {
      this.busy = false;
    }
  }

  async command(code, argument, extra, expected) {
    await this.transport.write(frame(code, argument, extra));
    const response = header(await this.transport.read(8));
    if (
      !(Array.isArray(expected) ? expected.includes(response.status) : response.status === expected)
    ) {
      throw new Error(
        `Neo replied 0x${response.status.toString(16)} to command 0x${code.toString(16)}.`,
      );
    }
    return response;
  }

  async payload(response, limit) {
    if (response.length > limit) throw new Error('Neo payload exceeds the allowed length.');
    const bytes = await this.transport.read(response.length);
    if (sum16(bytes) !== response.checksum) throw new Error('Neo payload checksum mismatch.');
    return bytes;
  }

  initialize() {
    return this.transaction(async () => {
      await this.transport.write(Uint8Array.of(0x3f, 0xff, 0, 0x72, 0x65, 0x73, 0x65, 0x74));
      // This is a one-byte transport query, not numeric updater opcode 01.
      await this.transport.write(Uint8Array.of(1));
      const protocol = await this.transport.read(2);
      this.protocolVersion = protocol[0] * 256 + protocol[1];
      if (protocol.length !== 2 || this.protocolVersion < 0x0220 || this.protocolVersion >= 0x0300)
        throw new Error('Unsupported AlphaSmart transport protocol version.');
      await this.transport.write(Uint8Array.of(0x3f, 0xff, 0, 0x72, 0x65, 0x73, 0x65, 0x74));
      await this.transport.write(Uint8Array.of(0x3f, 0x53, 0x77, 0x74, 0x63, 0x68, 0, 0));
      const reply = await this.transport.read(8);
      if (String.fromCharCode(...reply) !== 'Switched')
        throw new Error('Neo could not select its System applet.');
    });
  }

  getDeviceInformation() {
    return this.transaction(async () => {
      const reply = await this.command(0x00, 0, 0, 0x40);
      if (reply.length !== 64) throw new Error('Unsupported device-information response size.');
      const info = deviceInformation(await this.payload(reply, 64));
      const system = (await this._listApplets()).find((applet) => applet.id === 0);
      if (!system)
        throw new Error('Normal System applet is unavailable; recovery mode is not supported.');
      return Object.freeze({ ...info, system, protocolVersion: this.protocolVersion ?? null });
    });
  }

  async _attributeBytes(index, appletId = ALPHAWORD) {
    const response = await this.command(0x13, index, appletId, 0x5a);
    if (response.length !== 40) throw new Error('Unsupported file attributes response.');
    return this.payload(response, 40);
  }

  async fileAttributes(index, appletId = ALPHAWORD) {
    return attributes(await this._attributeBytes(index, appletId), index);
  }

  listFiles(onProgress = () => {}, appletId = ALPHAWORD) {
    return this.transaction(() => this._listFiles(onProgress, appletId, appletId !== ALPHAWORD));
  }

  async _listFiles(onProgress = () => {}, appletId = ALPHAWORD, optionalNamespace = false) {
    const usage = await this.command(0x1b, 1, appletId, optionalNamespace ? [0x59, 0x90] : 0x59);
    if (usage.status === 0x90) return null;
    // This header's last word is a count, not a following payload checksum.
    const count = usage.checksum;
    if (count > MAX_CATALOG_FILES) throw new Error('Unsupported AlphaWord catalog size.');
    const files = [];
    const deadline = Date.now() + 120000;
    for (let index = 1; index <= count; index++) {
      if (Date.now() >= deadline) throw new Error('Catalog read deadline exceeded.');
      // Native create/delete renumbers the normal catalog consecutively.
      // A missing record within the declared count is an incomplete catalog,
      // not an end marker or an empty file. Fail instead of publishing a subset.
      files.push(await this.fileAttributes(index, appletId));
      onProgress(index, count);
    }
    // Never publish a partial list if the table changed while it was scanned.
    const after = await this.command(0x1b, 1, appletId, 0x59);
    if (after.checksum !== count || after.length !== usage.length) {
      throw new Error('AlphaWord catalog changed while reading. Reconnect and refresh files.');
    }
    return files;
  }

  readFile(file, onProgress = () => {}, appletId = ALPHAWORD) {
    if (!file || !validIndex(file.index))
      return Promise.reject(new Error('Invalid AlphaWord catalog index.'));
    return this.transaction(() => this._readFile(file, onProgress, appletId));
  }

  readTextFile(file, onProgress = () => {}) {
    // A local availability error does not poison an otherwise healthy session.
    if (
      !file ||
      !validIndex(file.index) ||
      !Number.isInteger(file.slot) ||
      file.slot < 1 ||
      file.slot > 8 ||
      !(file.flags & 4)
    )
      return Promise.reject(
        new Error(
          'Native text export requires an AlphaWord text file bound to File 1–8. Raw backup is available for named/unbound files.',
        ),
      );
    return this.transaction(async () => {
      const applet = (await this._listApplets()).find((item) => item.id === ALPHAWORD);
      if (!applet || !(applet.flags & 0x40))
        throw new Error(
          'This AlphaWord applet does not advertise the reviewed File-key text protocol.',
        );
      const verify = async () => {
        const catalog = await this._listFiles();
        const matches = catalog.filter((item) => item.slot === file.slot);
        if (
          matches.length !== 1 ||
          matches[0].index !== file.index ||
          !fileIdentity(matches[0], file)
        )
          throw new Error(
            'AlphaWord File-key binding or metadata changed; refresh before exporting text.',
          );
      };
      await verify();
      const start = await this.command(0x12, MAX_FILE * 256 + file.slot, ALPHAWORD, 0x53);
      // Converted size is announced separately; stored length includes native tokens/gap.
      const bytes = await this._chunks(start.length, MAX_FILE, onProgress);
      await verify();
      return bytes;
    });
  }

  async _readFile(file, onProgress = () => {}, appletId = ALPHAWORD) {
    const current = await this.fileAttributes(file.index, appletId);
    if (!fileIdentity(current, file))
      throw new Error('AlphaWord file changed since listing. Reconnect and refresh files.');
    const start = await this.command(0x1c, MAX_FILE * 256 + file.index, appletId, 0x53);
    if (start.length > MAX_FILE) throw new Error('File exceeds the supported 512 KiB read limit.');
    if (start.length !== current.length)
      throw new Error('Raw file length differs from its catalog record.');
    return this._chunks(start.length, MAX_FILE, onProgress);
  }

  async _chunks(length, limit, onProgress = () => {}) {
    if (length > limit) throw new Error('Transfer exceeds its supported size limit.');
    const result = new Uint8Array(length);
    const deadline = Date.now() + transferBudget(length);
    let offset = 0;
    while (offset < length) {
      if (Date.now() >= deadline) throw new Error('Transfer read deadline exceeded.');
      const chunk = await this.command(0x10, 0, 0, 0x4d);
      // The native 1024-byte response buffer includes its eight-byte header.
      if (!chunk.length || chunk.length > Math.min(1016, length - offset))
        throw new Error('Invalid file chunk length.');
      result.set(await this.payload(chunk, 1016), offset);
      offset += chunk.length;
      onProgress(offset, length);
    }
    return result;
  }

  listApplets() {
    return this.transaction(() => this._listApplets());
  }

  async _listApplets() {
    const applets = [];
    while (applets.length < MAX_APPLETS) {
      const reply = await this.command(0x04, applets.length, APPLET_PAGE, 0x44);
      if (reply.length > APPLET_PAGE * APPLET_RECORD || reply.length % APPLET_RECORD) {
        throw new Error('Invalid applet catalog page length.');
      }
      const bytes = await this.payload(reply, APPLET_PAGE * APPLET_RECORD);
      for (let offset = 0; offset < bytes.length; offset += APPLET_RECORD) {
        const item = appletMetadata(bytes.subarray(offset, offset + APPLET_RECORD));
        if (applets.length === MAX_APPLETS || applets.some((previous) => previous.id === item.id)) {
          throw new Error('Duplicate applet ID or oversized applet catalog.');
        }
        applets.push(item);
      }
      if (reply.length < APPLET_PAGE * APPLET_RECORD) break;
    }
    return applets;
  }

  readApplet(applet, onProgress = () => {}) {
    if (!applet || !Number.isInteger(applet.id) || applet.id < 0 || applet.id >= 0xffff)
      return Promise.reject(new Error('Invalid applet selection.'));
    return this.transaction(async () => {
      const current = (await this._listApplets()).find((item) => item.id === applet.id);
      if (!current || current.fingerprint !== applet.fingerprint)
        throw new Error('Applet catalog changed. Refresh applets.');
      return this._readApplet(current, onProgress);
    });
  }

  async _readApplet(applet, onProgress = () => {}) {
    const start = await this.command(0x0f, 0, applet.id, 0x53);
    if (start.length !== applet.size)
      throw new Error('Applet transfer length differs from its catalog record.');
    const bytes = await this._chunks(start.length, MAX_APPLET, onProgress);
    if (appletMetadata(bytes.subarray(0, APPLET_RECORD)).fingerprint !== applet.fingerprint) {
      throw new Error('Downloaded applet header differs from its catalog record.');
    }
    return bytes;
  }

  async _space() {
    const reply = await this.command(0x1a, 0, 0, 0x58);
    return { flash: reply.length, ram: reply.checksum * 256 };
  }

  async _captureFiles(appletId, onProgress = () => {}, optionalNamespace = false) {
    const catalog = await this._listFiles(undefined, appletId, optionalNamespace);
    if (catalog === null) return null;
    const items = [];
    let size = 0;
    const deadline = Date.now() + transferBudget(catalog.reduce((n, file) => n + file.length, 0));
    for (const file of catalog) {
      if (Date.now() >= deadline) throw new Error('File backup deadline exceeded.');
      const wire = await this._attributeBytes(file.index, appletId);
      if (!fileIdentity(attributes(wire, file.index), file))
        throw new Error('File changed during backup.');
      const bytes = await this._readFile(file, undefined, appletId);
      size += bytes.length;
      if (size > ARCHIVE_LIMIT) throw new Error('File backup exceeds the archive limit.');
      items.push({ appletId, file, bytes, wire });
      onProgress(items.length, catalog.length);
    }
    const after = await this._listFiles(undefined, appletId);
    if (JSON.stringify(after) !== JSON.stringify(catalog))
      throw new Error('File catalog changed during backup.');
    return items;
  }

  backupRam(onProgress = () => {}) {
    return this.transaction(async () => {
      const inventory = await this._listApplets(),
        items = [],
        unavailable = [];
      let size = 0;
      for (const applet of inventory) {
        const files = await this._captureFiles(
          applet.id,
          (done, total) => onProgress(applet.name, done, total),
          applet.id !== ALPHAWORD,
        );
        if (files === null) {
          unavailable.push({
            appletId: applet.id,
            name: applet.name,
            reason: 'No file namespace exposed by usage query (90).',
          });
          continue;
        }
        for (const item of files) {
          size += item.bytes.length;
          if (size > ARCHIVE_LIMIT) throw new Error('RAM files exceed the archive limit.');
          items.push(item);
        }
      }
      if (!sameInventory(inventory, await this._listApplets()))
        throw new Error('Applet inventory changed during RAM backup.');
      // Recheck every namespace at the end, not only while its files were read.
      for (const applet of inventory) {
        if (unavailable.some((item) => item.appletId === applet.id)) {
          if ((await this._listFiles(undefined, applet.id, true)) !== null)
            throw new Error('A previously unavailable namespace appeared during backup. Retry.');
          continue;
        }
        const before = items.filter((item) => item.appletId === applet.id).map((item) => item.file);
        if (JSON.stringify(before) !== JSON.stringify(await this._listFiles(undefined, applet.id)))
          throw new Error('File catalog changed during RAM backup.');
      }
      return backupArchive('ram', items, inventory, unavailable);
    });
  }

  backupRom(onProgress = () => {}) {
    return this.transaction(async () => {
      const inventory = await this._listApplets(),
        items = [];
      let size = 0;
      for (const applet of inventory.filter((item) => item.id !== 0)) {
        size += applet.size;
        if (size > ARCHIVE_LIMIT) throw new Error('ROM images exceed the archive limit.');
        const bytes = await this._readApplet(applet);
        items.push({ appletId: applet.id, bytes });
        onProgress(applet.name, items.length, inventory.filter((item) => item.id !== 0).length);
      }
      if (!sameInventory(inventory, await this._listApplets()))
        throw new Error('Applet inventory changed during ROM backup.');
      return backupArchive('rom', items, inventory);
    });
  }

  prepareFileManagement(file, proposed) {
    let name, slot;
    try {
      name = fileName(proposed.name);
      slot = fileSlot(proposed.slot);
      if (file && !validIndex(file.index)) throw new Error('Invalid catalog index.');
    } catch (error) {
      return Promise.reject(error);
    }
    file = file ? { ...file } : null;
    return this.transaction(async () => {
      const applet = (await this._listApplets()).find((item) => item.id === ALPHAWORD);
      if (!applet || !(applet.flags & 0x40))
        throw new Error('Reviewed AlphaWord metadata protocol is unavailable.');
      const before = await this._captureFiles(ALPHAWORD),
        catalog = before.map((item) => item.file);
      const target = file ? before.find((item) => item.file.index === file.index) : null;
      if (file && (!target || !fileIdentity(target.file, file)))
        throw new Error('Selected file changed. Refresh files.');
      if (target && !FILE_TAGS.includes(target.file.tag))
        throw new Error('Unknown File-key tag; metadata editing is unsupported for this record.');
      checkDestination(catalog, name, slot, file?.index);
      if (target && name === target.file.name && slot === (target.file.slot || 0))
        throw new Error('No file metadata changes to apply.');
      if (!target && catalog.length >= MAX_CATALOG_FILES) throw new Error('File catalog is full.');
      if (!target && (await this._space()).ram < 1024)
        throw new Error('Insufficient reported RAM for an empty file.');
      const wire = target
        ? patchFileAttributes(target.wire, { name, slot })
        : emptyFileAttributes(name, slot);
      const index = target ? target.file.index : catalog.length + 1;
      const plan = Object.freeze({
        kind: target ? 'metadata' : 'create',
        name,
        index,
        slot,
        oldName: target?.file.name,
        oldSlot: target?.file.slot || 0,
      });
      const recovery = backupArchive('ram', before);
      this.#managementPlans.set(plan, { before, target, wire, recovery, applet });
      return plan;
    });
  }

  fileManagementBackup(plan) {
    const state = this.#managementPlans.get(plan);
    if (!state) throw new Error('Unknown or consumed file-management plan.');
    return state.recovery.slice();
  }

  async _sameFiles(expected) {
    const actual = await this._captureFiles(ALPHAWORD);
    if (
      actual.length !== expected.length ||
      actual.some(
        (item, i) =>
          !fileIdentity(item.file, expected[i].file) ||
          attributeIdentity(item.wire) !== attributeIdentity(expected[i].wire) ||
          !sameBytes(item.bytes, expected[i].bytes),
      )
    )
      throw new Error('File contents or attributes changed after preparation.');
    return actual;
  }

  applyFileManagement(plan) {
    const state = this.#managementPlans.get(plan);
    if (!state) return Promise.reject(new Error('Unknown or consumed file-management plan.'));
    return this.transaction(async () => {
      this.#managementPlans.delete(plan);
      const applet = (await this._listApplets()).find((item) => item.id === ALPHAWORD);
      if (applet?.fingerprint !== state.applet.fingerprint)
        throw new Error('AlphaWord changed after preparation.');
      const current = await this._sameFiles(state.before);
      if (!state.target && (await this._space()).ram < 1024)
        throw new Error('Insufficient reported RAM for creation.');
      // Preserve the latest export padding; secret/name/value identities were rechecked above.
      const wire = state.target
        ? patchFileAttributes(current.find((item) => item.file.index === plan.index).wire, {
            name: plan.name,
            slot: plan.slot,
          })
        : state.wire;
      let phase = 'stage attributes';
      try {
        await this.command(0x1d, plan.index, ALPHAWORD, 0x5b);
        await this._upload(wire, false, () => {});
        phase = 'apply attributes';
        await this.command(0x1e, plan.index, ALPHAWORD, 0x5c);
        phase = 'readback verification';
        const after = await this._captureFiles(ALPHAWORD);
        if (after.length !== state.before.length + (state.target ? 0 : 1))
          throw new Error('Unexpected file count after metadata change.');
        for (const item of after) {
          const old = state.before.find((old) => old.file.index === item.file.index);
          if (item.file.index === plan.index) {
            if (
              attributeIdentity(item.wire) !== attributeIdentity(wire) ||
              !sameBytes(item.bytes, old?.bytes || new Uint8Array())
            )
              throw new Error('Changed file failed exact attribute/content readback.');
          } else if (
            !old ||
            attributeIdentity(item.wire) !== attributeIdentity(old.wire) ||
            !sameBytes(item.bytes, old.bytes)
          )
            throw new Error('Another file changed during metadata application.');
        }
        return {
          file: after.find((item) => item.file.index === plan.index).file,
          files: after.map((item) => item.file),
          verified: true,
        };
      } catch (error) {
        throw new WriteFailure('File metadata', phase, error);
      }
    });
  }

  prepareFileWrite(file, bytes) {
    let payload;
    try {
      if (!file || !validIndex(file.index)) throw new Error('Invalid AlphaWord catalog index.');
      payload = copyBytes(bytes, MAX_FILE);
    } catch (error) {
      return Promise.reject(error);
    }
    const snapshot = { ...file };
    return this.transaction(async () => {
      const before = await this._readFile(snapshot);
      const plan = Object.freeze({
        kind: 'file',
        index: snapshot.index,
        name: snapshot.name,
        oldLength: before.length,
        newLength: payload.length,
      });
      this.#filePlans.set(plan, { snapshot, before, payload });
      return plan;
    });
  }

  fileBackup(plan) {
    const state = this.#filePlans.get(plan);
    if (!state) throw new Error('Unknown or consumed file write plan.');
    return state.before.slice();
  }

  writeFile(plan, onProgress = () => {}) {
    const state = this.#filePlans.get(plan);
    if (!state) return Promise.reject(new Error('Unknown or consumed file write plan.'));
    return this.transaction(async () => {
      this.#filePlans.delete(plan);
      // A same-size edit also invalidates the reviewed plan. No truncate before this check.
      const before = await this._readFile(state.snapshot);
      if (!sameBytes(before, state.before))
        throw new Error('File content changed after preparation. Prepare a new write.');
      let phase = 'begin/truncate';
      try {
        await this.command(
          0x1f,
          state.snapshot.index * 0x1000000 + state.payload.length,
          ALPHAWORD,
          0x50,
        );
        phase = 'upload';
        await this._upload(state.payload, false, onProgress);
        phase = 'commit';
        await this.command(0x15, 0, 0, 0x51);
        phase = 'readback verification';
        const after = await this.fileAttributes(state.snapshot.index);
        if (
          after.nameKey !== state.snapshot.nameKey ||
          after.tag !== state.snapshot.tag ||
          after.length !== state.payload.length
        ) {
          throw new Error('File metadata differs after replacement.');
        }
        const actual = await this._readFile(after);
        if (!sameBytes(actual, state.payload))
          throw new Error('File readback differs from uploaded bytes.');
        return { file: after, bytes: actual, verified: true };
      } catch (error) {
        throw new WriteFailure('File', phase, error);
      }
    });
  }

  prepareAppletInstall(bytes) {
    let image, meta;
    try {
      image = copyBytes(bytes, MAX_APPLET);
      meta = inspectAppletImage(image);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.transaction(async () => {
      const inventory = await this._listApplets();
      this._checkNewApplet(meta, inventory);
      const space = await this._space();
      this._checkAppletSpace(meta, space);
      const plan = Object.freeze({
        kind: 'applet',
        name: meta.name,
        id: meta.id,
        size: meta.size,
        memory: meta.memory,
      });
      this.#appletPlans.set(plan, { meta, image, inventory });
      return plan;
    });
  }

  _checkNewApplet(meta, inventory) {
    if (!inventory.some((item) => item.id === 0))
      throw new Error('Normal System applet is missing; installation is unavailable.');
    if (inventory.some((item) => item.id === meta.id))
      throw new Error('Applet ID is already installed. Replacement/removal is not supported.');
    if (inventory.length >= MAX_APPLETS) throw new Error('No free applet catalog slot.');
  }

  _checkAppletSpace(meta, space) {
    if (meta.size > space.flash || meta.memory > space.ram)
      throw new Error('Insufficient reported flash or RAM for this applet.');
  }

  installApplet(plan, onProgress = () => {}) {
    const state = this.#appletPlans.get(plan);
    if (!state) return Promise.reject(new Error('Unknown or consumed applet install plan.'));
    return this.transaction(async () => {
      this.#appletPlans.delete(plan);
      const inventory = await this._listApplets();
      this._checkNewApplet(state.meta, inventory);
      if (!sameInventory(inventory, state.inventory))
        throw new Error('Applet inventory changed after preparation. Prepare again.');
      this._checkAppletSpace(state.meta, await this._space());
      let phase = 'begin';
      try {
        const argument = state.meta.size + Math.floor(state.meta.memory / 65536) * 0x1000000;
        await this.command(0x06, argument, state.meta.memory % 65536, 0x46);
        phase = 'upload/program';
        await this._upload(state.image, true, onProgress);
        phase = 'finalize';
        await this.command(0x07, 0, 0, 0x48);
        phase = 'readback verification';
        const after = await this._listApplets();
        const added = after.find((item) => item.id === state.meta.id);
        if (
          !added ||
          added.fingerprint !== state.meta.fingerprint ||
          !sameInventory(
            after.filter((item) => item.id !== state.meta.id),
            state.inventory,
          )
        ) {
          throw new Error('Applet inventory differs after installation.');
        }
        const actual = await this._readApplet(added);
        if (!sameBytes(actual, state.image))
          throw new Error('Applet readback differs from uploaded image.');
        return { applet: added, applets: after, verified: true };
      } catch (error) {
        throw new WriteFailure('Applet', phase, error);
      }
    });
  }

  getSettings(applet) {
    if (!applet || !Number.isInteger(applet.id) || applet.id < 0 || applet.id >= 0xffff)
      return Promise.reject(new Error('Invalid applet selection.'));
    return this.transaction(async () => {
      const snapshot = await this._settingsSnapshot(applet);
      this.#settingsSnapshots.add(snapshot);
      return snapshot;
    });
  }

  async _settingsRecords(id) {
    const records = [],
      seen = new Set();
    const deadline = Date.now() + 120000;
    for (let page = 0; page < SETTINGS_MAX_PAGES; page++) {
      if (Date.now() >= deadline) throw new Error('Settings enumeration deadline exceeded.');
      // Reset once, then continue the firmware resource cursor. Resetting every
      // page would repeat the first settings forever. 4b carries a payload directly.
      const reply = await this.command(0x0c, page === 0 ? 15 : 7, id, 0x4b);
      if (!reply.length || reply.length > SETTINGS_PAGE_BYTES)
        throw new Error('Invalid settings page length or no progress.');
      const parsed = parseSettingsPage(await this.payload(reply, SETTINGS_PAGE_BYTES));
      for (const record of parsed.records) {
        if (seen.has(record.key))
          throw new Error('Repeated settings record; enumeration did not progress.');
        seen.add(record.key);
        records.push(record);
        if (records.length > SETTINGS_MAX_RECORDS)
          throw new Error('Settings catalog exceeds the supported record bound.');
      }
      if (parsed.done) return records;
    }
    throw new Error('Settings enumeration deadline/page limit exceeded.');
  }

  async _settingsSnapshot(applet) {
    const inventory = await this._listApplets();
    const current = inventory.find((item) => item.id === applet.id);
    if (!current || current.fingerprint !== applet.fingerprint)
      throw new Error('Applet catalog changed. Refresh applets.');
    const shared = applet.id === 0 ? [] : await this._settingsRecords(0);
    const target = await this._settingsRecords(applet.id);
    return settingsSnapshot(current, target, shared, inventory);
  }

  prepareSettingsWrite(snapshot, changes) {
    let proposed, payload;
    try {
      if (!this.#settingsSnapshots.has(snapshot))
        throw new Error('Load settings in this session before preparing changes.');
      proposed = validateSettingsChanges(snapshot, changes);
      payload = encodeSettingsChanges(snapshot, proposed);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.transaction(async () => {
      const before = await this._settingsSnapshot(snapshot.applet);
      if (settingsState(before) !== settingsState(snapshot))
        throw new Error('Settings changed since loading. Reload before editing.');
      const plan = Object.freeze({
        kind: 'settings',
        name: snapshot.applet.name,
        id: snapshot.applet.id,
        changes: proposed,
        size: payload.length,
      });
      this.#settingsPlans.set(plan, { before, proposed, payload });
      return plan;
    });
  }

  settingsBackup(plan) {
    const state = this.#settingsPlans.get(plan);
    if (!state) throw new Error('Unknown or consumed settings plan.');
    return exportSettingsIni(state.before);
  }

  applySettings(plan) {
    const state = this.#settingsPlans.get(plan);
    if (!state) return Promise.reject(new Error('Unknown or consumed settings plan.'));
    return this.transaction(async () => {
      this.#settingsPlans.delete(plan);
      const current = await this._settingsSnapshot(state.before.applet);
      if (settingsState(current) !== settingsState(state.before))
        throw new Error('Settings changed after preparation. Prepare again.');
      let phase = 'staging';
      try {
        await this.command(0x0d, state.payload.length, sum16(state.payload), 0x42);
        await this.transport.write(state.payload);
        const ack = header(await this.transport.read(8));
        if (ack.status !== 0x43)
          throw new Error(`Neo rejected settings data with status 0x${ack.status.toString(16)}.`);
        phase = 'apply';
        await this.command(0x0e, 0, state.before.applet.id, 0x4c);
        phase = 'readback verification';
        const after = await this._settingsSnapshot(state.before.applet);
        const expected = {
          ...state.before,
          records: state.before.records.map((record) => {
            const change = state.proposed.find((item) => item.key === record.key);
            return change ? { ...record, value: change.value } : record;
          }),
        };
        if (settingsState(after) !== settingsState(expected))
          throw new Error('Settings readback differs from the reviewed changes.');
        this.#settingsSnapshots.add(after);
        return { snapshot: after, verified: true };
      } catch (error) {
        throw new WriteFailure('Settings', phase, error);
      }
    });
  }

  async _upload(bytes, program, onProgress) {
    const deadline = Date.now() + transferBudget(bytes.length);
    for (let offset = 0; offset < bytes.length;) {
      if (Date.now() >= deadline) throw new Error('Upload deadline exceeded.');
      const block = bytes.subarray(offset, offset + 1024);
      await this.command(0x02, block.length, sum16(block), 0x42);
      await this.transport.write(block);
      // 43 is unsolicited after the payload. There is no ff completion command.
      const ack = header(await this.transport.read(8));
      if (ack.status !== 0x43)
        throw new Error(`Neo rejected uploaded block with status 0x${ack.status.toString(16)}.`);
      if (program) await this.command(0x0b, 0, 0, 0x47);
      offset += block.length;
      onProgress(offset, bytes.length);
    }
  }
}
