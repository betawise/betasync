const shared = { stride: 0x48, slots: 128 };
export const PROFILES = Object.freeze({
  as3000: Object.freeze({ ...shared, key:'as3000', name:'AS3000 · System 3.01', size:0x40000, table:0x1042, arena:0x4558, top:0x3d800, floor:0x354e, last:0x3446, encoding:'as3000' }),
  neo301: Object.freeze({ ...shared, key:'neo301', name:'Neo · System 3.01', size:0x80000, table:0x109a, arena:0x69c0, top:0x7d800, floor:0x35a6, last:0x349e, encoding:'as3000' }),
  neo315: Object.freeze({ ...shared, key:'neo315', name:'Neo · System 3.15', size:0x80000, table:0x10d2, arena:0x1509c, top:0x7b800, floor:0x35de, last:0x34d6, encoding:'neo' }),
});
export function resolveProfile(bytes, key='auto') {
  if (!(bytes instanceof Uint8Array) || bytes.length>0x80000) throw new Error('Choose a RAM image of at most 524,288 bytes starting at address zero.');
  if (key==='auto') {
    if (bytes.length>0x40000) throw new Error('Choose the Neo firmware profile before reviewing this 512 KiB image. Neo text encoding varies by firmware.');
    key='as3000';
  }
  const profile=PROFILES[key];
  if (!profile) throw new Error('Unknown recovery profile.');
  if (bytes.length>profile.size) throw new Error(`Image exceeds ${profile.name} RAM size (${profile.size.toLocaleString()} bytes).`);
  return profile;
}
