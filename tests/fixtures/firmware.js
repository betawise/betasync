// Synthetic, in-memory device model authored from research/protocol/transfers.md.
// No production parsers/encoders, vendor binaries, saved sessions, or hardware.
const enc = new TextEncoder();
export const word = (bytes, offset, width) =>
  [...bytes.subarray(offset, offset + width)].reduce((n, b) => n * 256 + b, 0);
export function put(bytes, offset, width, value) {
  for (let i = width - 1; i >= 0; i--) {
    bytes[offset + i] = value % 256;
    value = Math.floor(value / 256);
  }
}
const sum = (bytes) => [...bytes].reduce((n, b) => n + b, 0) % 65536;
export function packet(op, arg = 0, extra = 0) {
  const b = new Uint8Array(8);
  b[0] = op;
  put(b, 1, 4, arg);
  put(b, 5, 2, extra);
  b[7] = sum(b.subarray(0, 7)) % 256;
  return b;
}
export function image(
  id = 0xa160,
  size = 0x9c,
  { ram = 512, extraRam = 0, name = 'Fixture Applet' } = {},
) {
  const b = new Uint8Array(size);
  put(b, 0, 4, 0xc0ffeead);
  put(b, 4, 4, size);
  put(b, 8, 4, ram);
  put(b, 0x14, 2, id);
  b[0x16] = 1;
  b.set(enc.encode(name).subarray(0, 36), 0x18);
  b[0x3c] = 1;
  put(b, 0x80, 4, extraRam);
  put(b, 0x84, 4, 0x94);
  put(b, 0x8c, 4, 1);
  put(b, 0x90, 4, 2);
  b.set([0x4e, 0x75], 0x94);
  put(b, size - 4, 4, 0xcafefeed);
  return b;
}
export class Firmware {
  constructor() {
    this.applets = [image(0, 0x98, { name: 'Synthetic System' })];
    this.files = [
      {
        index: 9,
        name: 'Named fixture',
        tag: 255,
        flags: 4,
        reserve: 512,
        data: enc.encode('before'),
      },
    ];
    this.version = new Uint8Array(64);
    this.version.set([3, 0x15], 4);
    this.version.set(enc.encode('Synthetic Neo'), 6);
    this.version.set(enc.encode('Dec 02 2026'), 25);
    this.queue = [];
    this.trace = [];
    this.events = [];
    this.closed = false;
    this.flash = 0x100000;
    this.ram = 0x40000;
    this.faults = [];
  }
  namespace(id) {
    return id === 0xa000 ? this.files : this.extraFiles?.get(id) || [];
  }
  attrs(file) {
    const b = new Uint8Array(40);
    b.set(enc.encode(file.name).subarray(0, 16));
    if (file.password) b.set(enc.encode(file.password).subarray(0, 6), 16);
    b[23] = file.padding || 0;
    put(b, 38, 2, file.tail || 0);
    put(b, 24, 4, file.reserve);
    put(b, 28, 4, file.data.length);
    put(b, 32, 4, file.flags);
    put(b, 36, 2, file.tag);
    return b;
  }
  reply(op, arg = 0, extra = 0, data) {
    this.queue.push(...packet(op, arg, extra));
    if (data) this.queue.push(...data);
  }
  dataReply(op, data) {
    this.reply(op, data.length, sum(data), data);
  }
  async write(bytes) {
    if (this.closed) throw new Error('Synthetic device disconnected.');
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      if (bytes.length !== p.length || sum(bytes) !== p.checksum)
        throw new Error('Bad synthetic upload length/checksum.');
      this.events.push(['payload', bytes.length]);
      if (this.completionStatus && this.completionStatus !== 0x43) {
        this.reply(this.completionStatus);
        return;
      }
      if (this.writer.kind === 'file') {
        this.writer.data.push(...bytes);
        // Model the fact that failure can leave already-written bytes, with no rollback.
        this.writer.file.data = Uint8Array.from(this.writer.data);
      } else if (this.writer.kind === 'settings') this.writer.settingsData = Uint8Array.from(bytes);
      else this.writer.staged = Uint8Array.from(bytes);
      this.reply(0x43);
      return;
    }
    if (bytes.length !== 8 || sum(bytes.subarray(0, 7)) % 256 !== bytes[7])
      throw new Error('Invalid synthetic command.');
    const op = bytes[0],
      arg = word(bytes, 1, 4),
      extra = word(bytes, 5, 2);
    this.trace.push([op, arg, extra]);
    const faultIndex = this.faults.findIndex((f) => f.op === op);
    if (faultIndex >= 0) {
      const fault = this.faults.splice(faultIndex, 1)[0];
      if (fault.error) throw new Error(fault.error);
      this.reply(fault.status);
      return;
    }
    if (op === 0x00) {
      this.dataReply(0x40, this.version);
    } else if (op === 0x0c) {
      if (!this.settings) throw new Error('No synthetic settings configured.');
      if (arg & 8) this.settingsCursor = 0;
      const records = this.settings.get(extra) || [];
      const data = [],
        capacity = this.settingsPageCapacity || 1016;
      while (
        this.settingsCursor < records.length &&
        data.length + records[this.settingsCursor].length <= capacity
      ) {
        data.push(...records[this.settingsCursor++]);
      }
      if (this.settingsCursor === records.length && data.length + 6 <= capacity)
        data.push(0, 0, 0, 0, 0, 0);
      this.dataReply(0x4b, Uint8Array.from(data));
    } else if (op === 0x0d) {
      this.writer = { kind: 'settings', length: arg };
      this.pending = { length: arg, checksum: extra };
      this.reply(0x42);
    } else if (op === 0x0e) {
      if (!this.writer?.settingsData) throw new Error('Settings apply before staging.');
      const bytes = this.writer.settingsData;
      if (!this.ignoreSettingsApply) {
        for (let at = 0; at < bytes.length;) {
          const type = word(bytes, at, 2),
            id = word(bytes, at + 2, 2),
            length = word(bytes, at + 4, 2);
          const record = (this.settings.get(extra) || []).find(
            (r) => word(r, 0, 2) === type && word(r, 2, 2) === id,
          );
          if (!record || record.length !== 6 + length + (length % 2) || !length)
            throw new Error('Invalid synthetic settings apply.');
          record.set(bytes.subarray(at + 6, at + 6 + length), 6);
          at += 6 + length + (length % 2);
        }
      }
      this.reply(0x4c);
    } else if (op === 0x04) {
      const selected = this.applets.slice(arg, arg + extra);
      const data = new Uint8Array(selected.length * 132);
      selected.forEach((b, n) => data.set(b.subarray(0, 132), n * 132));
      this.dataReply(0x44, data);
    } else if (op === 0x13) {
      const file = this.namespace(extra).find((f) => f.index === arg);
      if (!file) this.reply(0x90);
      else this.dataReply(0x5a, this.attrs(file));
    } else if (op === 0x1b) {
      if (this.missingNamespaces?.has(extra)) this.reply(0x90);
      else
        this.reply(
          0x59,
          this.namespace(extra).reduce((n, f) => n + f.data.length, 0),
          this.namespace(extra).length,
        );
    } else if (op === 0x1a) this.reply(0x58, this.flash, this.ram / 256);
    else if (op === 0x1c || op === 0x0f || op === 0x12) {
      const fileKeyTags = [0x2d, 0x2c, 4, 15, 14, 10, 1, 39];
      const textFile =
        op === 0x12
          ? this.namespace(extra).find((f) => f.tag === fileKeyTags[(arg % 256) - 1])
          : null;
      const data =
        op === 0x12
          ? textFile?.plain
          : op === 0x1c
            ? this.namespace(extra).find((f) => f.index === arg % 256)?.data
            : this.applets.find((b) => word(b, 0x14, 2) === extra);
      if (!data) {
        this.reply(0x90);
        return;
      }
      this.reader = { data: data.slice(), offset: 0 };
      this.reply(0x53, data.length);
    } else if (op === 0x10) {
      const r = this.reader,
        data = r.data.subarray(r.offset, r.offset + 1016);
      r.offset += data.length;
      this.dataReply(0x4d, data);
    } else if (op === 0x1d) {
      this.writer = { kind: 'attributes', index: arg, appletId: extra };
      this.reply(0x5b);
    } else if (op === 0x1e) {
      const w = this.writer;
      if (
        w?.kind !== 'attributes' ||
        !w.staged ||
        w.staged.length !== 40 ||
        w.index !== arg ||
        w.appletId !== extra
      )
        throw new Error('Invalid synthetic attribute apply.');
      if (!this.ignoreAttributesApply) {
        const b = w.staged,
          decode = (from, to) => new TextDecoder().decode(b.subarray(from, to)).split('\0')[0];
        const group = this.namespace(extra);
        let file = group.find((f) => f.index === arg);
        if (!file) {
          if (arg !== group.length + 1) throw new Error('Unexpected creation index.');
          file = { index: arg, data: new Uint8Array(word(b, 28, 4)) };
          group.push(file);
        }
        Object.assign(file, {
          name: decode(0, 16),
          password: decode(16, 23),
          reserve: word(b, 24, 4),
          flags: word(b, 32, 4),
          tag: word(b, 36, 2),
          padding: b[23],
          tail: word(b, 38, 2),
        });
        if (this.corruptOtherOnAttributes && group.length > 1)
          group.find((f) => f.index !== arg).data[0] ^= 1;
      }
      this.reply(0x5c);
    } else if (op === 0x1f) {
      const index = Math.floor(arg / 0x1000000),
        file = this.namespace(extra).find((f) => f.index === index);
      if (!file) throw new Error('Wrong indexed write target.');
      file.data = new Uint8Array();
      this.writer = { kind: 'file', file, data: [], length: arg % 0x1000000 };
      this.reply(0x50);
    } else if (op === 0x06) {
      this.writer = { kind: 'applet', data: [], length: arg % 0x1000000 };
      this.reply(0x46);
    } else if (op === 0x02) {
      if (!this.writer || arg > 1024 || !arg)
        throw new Error('Unexpected/oversized synthetic block.');
      this.pending = { length: arg, checksum: extra };
      this.reply(0x42);
    } else if (op === 0x0b) {
      if (this.writer?.kind !== 'applet' || !this.writer.staged)
        throw new Error('Program before staged block.');
      this.events.push(['program', this.writer.staged.length]);
      this.writer.data.push(...this.writer.staged);
      this.writer.staged = null;
      this.reply(0x47);
    } else if (op === 0x15) {
      if (this.writer?.kind !== 'file' || this.writer.data.length !== this.writer.length)
        throw new Error('Bad file commit.');
      if (this.corruptFileAfterCommit && this.writer.file.data.length)
        this.writer.file.data[0] ^= 1;
      this.reply(0x51);
    } else if (op === 0x07) {
      if (
        this.writer?.kind !== 'applet' ||
        this.writer.data.length !== this.writer.length ||
        this.writer.staged
      )
        throw new Error('Bad applet finalize.');
      const data = Uint8Array.from(this.writer.data);
      if (this.corruptAppletAfterCommit) data[0x94] ^= 1;
      this.applets.push(data);
      this.reply(0x48);
    } else
      throw new Error(`Unexpected command ${op.toString(16)}; no erase/restart/ff is modeled.`);
  }
  async read(length) {
    if (this.queue.length < length) throw new Error('Synthetic response underrun.');
    return Uint8Array.from(this.queue.splice(0, length));
  }
  async close() {
    this.closed = true;
  }
}
