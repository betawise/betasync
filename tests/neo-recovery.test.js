import test from 'node:test';
import assert from 'node:assert/strict';
import { scanRAM } from '../src/recovery/scan.js';
import { PROFILES, resolveProfile } from '../src/recovery/profiles.js';
import { decodeText } from '../src/recovery/decode.js';

function fixture(key) {
 const p=PROFILES[key], bytes=new Uint8Array(p.size), view=new DataView(bytes.buffer);
 view.setUint32(p.floor,p.top);view.setUint32(p.last,p.table+72);
 for(let i=0;i<2;i++) {
  const raw=Uint8Array.from([65,p.encoding==='neo'?0x81:0xa1,66,0xa7,0xa7,0xa7,0xa7,67,13]);
  const a=p.table+i*72,start=p.arena+i*512;
  view.setUint32(a,start);view.setUint32(a+4,raw.length);view.setUint32(a+8,raw.length);view.setUint32(a+12,512);
  bytes.set(raw,start);bytes.set(new TextEncoder().encode(`Demo ${i}`),a+0x34);view.setUint16(a+0x44,i+1);
 }
 return bytes;
}
test('Neo profiles reconstruct each distinct file table and use the matching decoder',()=>{
 for(const key of ['neo301','neo315']) {
  const bytes=fixture(key), before=bytes.slice();
  const report=scanRAM(bytes,{profile:key,carve:false});
  assert.equal(report.expected,0x80000);assert.equal(report.complete,true);assert.equal(report.candidates.length,2);
  assert.equal(report.candidates[0].text,'A BC\n');assert.equal(report.candidates[0].gapBytes,4);
  assert.equal(report.candidates[0].start,PROFILES[key].arena);assert.deepEqual(bytes,before);
 }
});
test('Neo storage has different plain equivalents, literal old controls and form terminator',()=>{
 const neo=raw=>decodeText(Uint8Array.from(raw),{encoding:'neo'});
 assert.deepEqual([...neo([65,0x81,66,0x8d,67,0x8f,68,0xad]).plainBytes],[65,32,66,9,67,68,45]);
 assert.deepEqual([...neo([0xa1,0xa3,0xa4,0xa9]).plainBytes],[0xa1,0xa3,0xa4,0xa9]);
 const form=[65,0xa8,...new TextEncoder().encode('<FORM></FORM>'),0x9d,66];
 assert.equal(neo(form).text,'AB');
 assert.equal(decodeText(Uint8Array.from(form),{encoding:'neo',includeForms:true}).text,'A<FORM></FORM>B');
 assert.deepEqual([...neo([0xb0,0x81,0xb0,0xb0,0x8f,0xb0]).plainBytes],[0x81,0x8f]);
});
test('ambiguous full Neo captures require an explicit profile, partial Neo data is not padded',()=>{
 assert.throws(()=>resolveProfile(new Uint8Array(0x80000)),/Neo firmware profile/);
 assert.throws(()=>resolveProfile(new Uint8Array(0x80000),'as3000'),/exceeds/);
 assert.throws(()=>resolveProfile(new Uint8Array(1),'unknown'),/Unknown/);
 const partial=fixture('neo315').subarray(0,0x1519c);
 const report=scanRAM(partial,{profile:'neo315',carve:false});
 assert.equal(report.complete,false);assert.equal(report.received,partial.length);
 assert.equal(report.candidates[0].complete,false);assert.equal(report.candidates[0].text,'A BC\n');
});
