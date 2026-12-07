#!/usr/bin/env python3
"""Compare JS recovery conversion with independent cases and original AS3000 ROM.

Requires workspace mame/mame, mame/roms/asma3k and the shared fixture constructor.
No physical USB, saved sessions, screens, or inference. Temporary state removed.
"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
APP = ROOT / 'betasync'
ROM = ROOT / 'mame/roms/asma3k/os3krom.os3kos'
if hashlib.sha256(ROM.read_bytes()).hexdigest() != '732dca63399d883071ce41cc07ad352fa19c506b7b8c307ace16d5c53e6f8708':
    raise SystemExit('Unexpected AS3000 main ROM')
rows = json.loads((APP / 'tests/fixtures/recovery-text.json').read_text())
template = (ROOT / 'betawise/research/syscalls/text/probe.lua.in').read_text()
prefix = template[:template.index('local cases=')].replace('@NEO@', 'false')


def literal(data):
    return 'string.char(' + ','.join(map(str, data)) + ')' if data else "''"


setup = 'local cases={}\n'
for row in rows:
    raw, plain = bytes.fromhex(row['raw']), bytes.fromhex(row['plain'])
    setup += 'cases[#cases+1]={prepare=function()\nfile(' + literal(raw) + ');state();fill(cursor,44);m:write_u32(cursor,editor);fill(data+0x800,256,0xa5)\n'
    if 'gap' in row:
        setup += f"m:write_u32(editor+0x28,{row['gap'][0]});m:write_u32(editor+0x2c,{row['gap'][1]})\n"
    setup += 'end,check=function()eq(cpu.state.D0.value,' + str(len(plain)) + ');assert(bytes(data+0x800,' + str(len(plain)) + ')==' + literal(plain) + ',' + json.dumps(row['name']) + ');eq(m:read_u8(data+0x800+' + str(len(plain)) + '),0xa5)end,skip=' + str(int(row.get('skipHidden', False))) + '}\n'
engine = '''
local frame,index,phase=0,0,'wait'
local function run()
 index=index+1
 if index>#cases then
  eq(m:read_u32(0x4222),0x4cf7f2);eq(m:read_u32(0x4226),0x4d0a26)
  print('PASS AS3000 recovery conversion: '..#cases..' cases');machine:exit();return end
 cases[index].prepare()
 m:write_u16(code,0x4eb9);m:write_u32(code+2,0x4d54a8);m:write_u16(code+6,0x60fe)
 local args={cursor,200,data+0x800,0,1,cases[index].skip,0,0,1,0}
 for i,v in ipairs(args)do m:write_u32(stack+4*(i-1),v)end
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code;phase='run'
end
emu.register_frame_done(function()
 frame=frame+1
 local ok,err=pcall(function()
  assert(frame<1200,'bounded conversion deadline')
  if phase=='wait' then if m:read_u32(0x28)>=0x4c0000 and m:read_u32(0x28)<0x500000 and cpu.state.PC.value>=0x4c0000 and cpu.state.PC.value<0x500000 then run()end;return end
  local pc=cpu.state.PC.value;if pc~=code+6 and pc~=code+8 then return end
  eq(cpu.state.SP.value,stack);cases[index].check();run()
 end)
 if not ok then print('FAIL AS3000 recovery conversion case '..index..': '..tostring(err));machine:exit()end
end)
'''
with tempfile.TemporaryDirectory(prefix='as3000-recovery-text-') as directory:
    work = Path(directory)
    script = work / 'probe.lua'
    script.write_text(prefix + setup + engine)
    result = subprocess.run([str(ROOT / 'mame/mame'), 'asma3k', '-rompath', str(ROOT / 'mame/roms'),
        '-nvram_directory', str(work / 'nvram'), '-cfg_directory', str(work / 'cfg'),
        '-video', 'none', '-sound', 'none', '-nothrottle', '-autoboot_delay', '0',
        '-autoboot_script', str(script), '-seconds_to_run', '22'], cwd=work,
        env={**os.environ, 'SDL_VIDEODRIVER': 'dummy'}, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, timeout=60)
    if result.returncode or f'PASS AS3000 recovery conversion: {len(rows)} cases' not in result.stdout or 'FAIL AS3000' in result.stdout:
        raise SystemExit(result.stdout[-3000:])
    print(f'PASS {len(rows)} original AS3000 TextScanRead cases; exact native output and buffer boundary')
subprocess.run(['node', '--input-type=module', '-e', '''
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {decodeText} from './src/recovery/decode.js';
const rows=JSON.parse(fs.readFileSync('tests/fixtures/recovery-text.json'));
for(const r of rows) assert.equal(Buffer.from(decodeText(new Uint8Array(Buffer.from(r.raw,'hex')),{skipHidden:!!r.skipHidden}).plainBytes).toString('hex'),r.plain,r.name);
console.log(`PASS JS recovery conversion matches all ${rows.length} independent ROM cases`);
'''], cwd=APP, check=True)
