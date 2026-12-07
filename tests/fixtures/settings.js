import { put, image } from './firmware.js';
export function tlv(type, id, data) {
  const b = new Uint8Array(6 + data.length + (data.length % 2));
  put(b, 0, 2, type);
  put(b, 2, 2, id);
  put(b, 4, 2, data.length);
  b.set(data, 6);
  return b;
}
export function nums(width, ...values) {
  const b = new Uint8Array(width * values.length);
  values.forEach((n, i) => put(b, width * i, width, n));
  return b;
}
export const label = (id, text) => tlv(1, id, new TextEncoder().encode(text + '\0'));
export function configureSettings(fw) {
  fw.settings = new Map([
    [
      0,
      [
        label(0x4001, 'Key repeat'),
        label(0x4004, 'Sleep delay'),
        label(0x400e, 'Startup app'),
        label(0x1001, 'On'),
        label(0x1002, 'Off'),
        tlv(0x0103, 0x4001, nums(2, 0x1001, 0x1001, 0x1002)),
        tlv(0x0102, 0x4004, nums(4, 5, 4, 59)),
        tlv(0x8002, 0x400e, nums(2, 0xa000)),
        tlv(0x0105, 0x400b, new TextEncoder().encode('secret')),
        label(0x8003, 'Delete all files'),
        tlv(0x0103, 0x8003, nums(2, 0x1002, 0x1001, 0x1002)),
        tlv(0x9999, 0x5000, Uint8Array.of(1, 2, 3)),
      ],
    ],
    [0xa000, [label(0x100f, 'Cursor style'), tlv(0x0103, 0x100f, nums(2, 0x1001, 0x1001, 0x1002))]],
  ]);
  if (!fw.applets.some((b) => b[0x14] === 0xa0 && b[0x15] === 0)) fw.applets.push(image(0xa000));
  return fw;
}
// Independent preference/action fixtures for the reviewed stock ID contracts.
export function configureBuiltinSettings(fw, variant) {
  configureSettings(fw);
  const beamer = variant === 'beamer',
    id = beamer ? 0xa006 : 0xa004;
  fw.applets.push(image(id, 0x9c, { name: `Synthetic ${variant}` }));
  const ids = beamer
    ? [0x8000, 0x8001, 0x8002, 0x8003]
    : [
        0x8000,
        0x8003,
        0x8004,
        0x8005,
        0x8006,
        0x8007,
        0x8008,
        ...(variant === 'wireless' ? [0x8009] : []),
      ];
  const records = ids.flatMap((setting) => {
    const first = !beamer && setting === 0x8006 ? 0x1003 : 0x1001;
    return [
      label(setting, `Fixture preference ${setting.toString(16)}`),
      tlv(0x0103, setting, nums(2, first, first, first + 1)),
    ];
  });
  if (!beamer)
    records.push(tlv(0x0102, 0x8001, nums(4, 8, 1, 99)), tlv(0x0102, 0x8002, nums(4, 12, 0, 99)));
  fw.settings.set(id, records);
  return id;
}
