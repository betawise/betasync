#!/usr/bin/env python3
"""Check original Neo plain conversion with independent byte expectations in disposable RAM."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
here=Path(__file__).resolve().parent
workspace=here.parents[2]
fixtures=workspace/'Ghidra/Alphasmart Neo/SmartApplets'
expected={'os3kneorom.os3kos':'32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0',
          'smallos3kneorom.os3kos':'6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523'}
for name,digest in expected.items():
 if hashlib.sha256((fixtures/name).read_bytes()).hexdigest()!=digest:raise SystemExit('Unsupported ROM fixture')
# Reuse only the workspace's RAM fixture construction, not its historical runs.
template=(workspace/'betawise/research/syscalls/text/probe.lua.in').read_text()
prefix=template[:template.index('local cases=')].replace('@NEO@','true')
def literal(b):
 return '('+'..'.join('string.char('+','.join(map(str,b[i:i+64]))+')' for i in range(0,len(b),64))+')' if b else "''"
rows=[('empty',b'',b''),('ordinary',b'Hello\rWorld',b'Hello\rWorld'),
 ('space',b'a\x81b',b'a b'),('tab',b'a\x8db',b'a\tb'),('hyphen',b'a\xadb',b'a-b'),
 ('format',b'a\xb1\x04\xb1b\xb2\x04\xb2c',b'abc'),
 ('hidden',b'a\xb1\x01\xb1secret\xb2\x01\xb2b',b'ab'),
 ('protected',b'a\xb1\x02\xb1b\xb2\x02\xb2c',b'abc'),
 ('opaque',b'a\xb8\x07ABC\x07\xb8b',b'ab'),
 ('escaped',b'a\xb0\xa7\xb0b',b'a\xa7b'),
 ('form',b'a\xa8<FORM></FORM>\x9db',b'ab'),
 ('gap',b'Hello'+b'\xa7'*512+b'world\r',b'Helloworld\r')]
setup='local cases={}\n'
for name,raw,plain in rows:
 setup+='cases[#cases+1]={prepare=function()\nfile('+literal(raw)+');state();fill(cursor,44);m:write_u32(cursor,editor)\n'
 setup+='local desc=m:read_u32(0x5c68);for i=0,3 do m:write_u32(editor+0x4e+i*4,desc)end;m:write_u32(cursor+16,desc);fill(data+0x800,256,0xa5)\n'
 if name=='gap':setup+='m:write_u32(editor+0x28,5);m:write_u32(editor+0x2c,517)\n'
 setup+='end,check=function()eq(cpu.state.D0.value,'+str(len(plain))+');assert(bytes(data+0x800,'+str(len(plain))+')=='+literal(plain)+',"'+name+' output");eq(m:read_u8(data+0x800+'+str(len(plain))+'),0xa5)end}\n'
engine='''
local frame,index,phase,saved,ram=0,0,'wait',{},{}
local regs={'D0','D1','D2','D3','D4','D5','D6','D7','A0','A1','A2','A3','A4','A5','A6','SP','PC','SR'}
local function restore()
 for a,v in pairs(ram)do m:write_u8(a,v)end
 for _,r in ipairs(regs)do cpu.state[r].value=saved[r]end
end
local function run()
 index=index+1
 if index>#cases then restore();print('PASS native text export: '..#cases..' cases');machine:exit();return end
 cases[index].prepare()
 m:write_u16(code,0xa2cc);m:write_u16(code+2,0x60fe);m:write_u32(stack,code+2)
 local args={cursor,200,data+0x800,0,1,1,0,0,1,0}
 for i,v in ipairs(args)do m:write_u32(stack+4*i,v)end
 cpu.state.D0.value=0xa5a5a5a5;cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code;phase='running'
end
emu.register_frame_done(function()
 frame=frame+1
 local ok,err=pcall(function()
  assert(frame<1200,'bounded native conversion deadline')
  if phase=='wait'then
   local pc=cpu.state.PC.value;local sp=cpu.state.SP.value;local font=m:read_u32(0x5c68)
   if pc<0x410000 or pc>=0x470000 or sp<0x1000 or sp>=0x80000 or font<0x410000 or font>=0x470000 then return end
   for _,r in ipairs(regs)do saved[r]=cpu.state[r].value end
   for a=0,0x7ffff do ram[a]=m:read_u8(a)end
   run();return
  end
  local pc=cpu.state.PC.value;if pc~=code+2 and pc~=code+4 then return end
  eq(cpu.state.SP.value,stack+4);cases[index].check();run()
 end)
 if not ok then if next(saved)then restore()end;print('FAIL native text export: '..tostring(err));machine:exit()end
end)
'''
with tempfile.TemporaryDirectory(prefix='betasync-text-export-') as directory:
 root=Path(directory);roms=root/'roms/asneo';roms.mkdir(parents=True)
 for name in expected:(roms/name).symlink_to(fixtures/name)
 script=root/'probe.lua';script.write_text(prefix+setup+engine)
 result=subprocess.run([str(workspace/'mame/neodiag'),'asneo','-rompath',str(root/'roms'),
   '-nvram_directory',str(root/'nvram'),'-cfg_directory',str(root/'cfg'),'-video','none',
   '-sound','none','-nothrottle','-autoboot_delay','0','-autoboot_script',str(script),
   '-seconds_to_run','20'],cwd=root,env={**os.environ,'SDL_VIDEODRIVER':'dummy'},
   stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=60)
 if result.returncode or f'PASS native text export: {len(rows)} cases' not in result.stdout or 'FAIL native text' in result.stdout:
  raise SystemExit('FAIL native conversion probe\n'+result.stdout[-2000:])
 print(f'PASS {len(rows)} original Neo plain TextScanRead cases; exact output bytes and output boundary')
 print('Disposable RAM/registers restored; temporary config/NVRAM removed; no screens, physical USB or saved state')
