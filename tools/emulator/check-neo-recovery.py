#!/usr/bin/env python3
"""Neo 3.01/3.15 conversion and table recovery; 3.15 SmallROM-entry check.

Uses original hash-pinned firmware in temporary flash/RAM. The entry fixture
is already-connected, like trace-neo-smallrom-entry.py, not physical USB capture.
No screenshots, model inference or saved sessions. All captures are removed.
"""
from pathlib import Path
import argparse,hashlib,json,os,subprocess,tempfile,shutil
parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--legacy",action="store_true");legacy=parser.parse_args().legacy
ROOT=Path(__file__).resolve().parents[3]
APP=ROOT/'betasync'
FW=ROOT/'Ghidra/Alphasmart Neo/SmartApplets'
rows=[
 dict(name='ordinary',raw='48656c6c6f0d776f726c64',plain='48656c6c6f0d776f726c64'),
 dict(name='modern controls',raw='4181428d438f44ad45',plain='4120420943442d45'),
 dict(name='old control positions are glyphs',raw='a1a3a4a9',plain='a1a3a4a9'),
 dict(name='gap',raw='41a7a7a742',plain='4142'),
 dict(name='escaped control glyphs',raw='b081b0b08fb0b0a7b0',plain='818fa7'),
 dict(name='opaque records',raw='41b301b3b80741424307b842',plain='4142'),
 dict(name='hidden included',raw='41b101b148b201b242',plain='414842'),
 dict(name='hidden excluded',raw='41b101b148b201b242',plain='4142',skipHidden=True),
 dict(name='form envelope',raw='41a83c464f524d3e3c2f464f524d3e9d42',plain='4142'),
 dict(name='high glyphs',raw='00808090a0b5b6bcbd',plain='00808090a0b5b6bcbd'),
]
if legacy:
 rows[1]=dict(name='legacy controls',raw='41a142a343a444ad45',plain='4120420943442d45')
 rows[2]=dict(name='modern control positions are glyphs',raw='818d8f9d',plain='818d8f9d')
 rows[8]=dict(name='legacy form envelope',raw=rows[8]['raw'].replace('9d42','a942'),plain='4142')

def literal(raw):return 'string.char('+','.join(str(v)for v in raw)+')' if raw else "''"
prefix=(ROOT/'betawise/research/syscalls/text/probe.lua.in').read_text().split('local cases=')[0].replace('@NEO@','true')
if legacy:
 prefix=prefix.replace('0x10d2','0x109a').replace('0x1509c','0x69c0').replace('neo and 0x90 or 0','neo and 0x58 or 0')
setup='local legacy='+str(legacy).lower()+'\nlocal cases={}\n'
for row in rows:
 raw=bytes.fromhex(row['raw']);want=bytes.fromhex(row['plain'])
 setup+='cases[#cases+1]={raw='+literal(raw)+',want='+literal(want)+',skip='+str(int(row.get('skipHidden',False)))+'}\n'
engine=r'''
local frame,index,phase=0,0,'boot'
local function snapshot(name)
 local f=assert(io.open(name..'.ram','wb'));f:write(bytes(0,0x80000));f:close()
end
local function nextcase()
 index=index+1
 if index>#cases then
  -- Independent synthetic allocation fixture: 60 adjacent records, each with
  -- a 512-byte native editing gap and separately known source text.
  fill(entry,128*72);fill(buffer,60*1024,0xa7)
  for i=0,59 do
   local a=entry+i*72;local p=buffer+i*1024
   local raw='Recovery '..string.format('%02d',i)..string.char(legacy and 0xa1 or 0x81)..'still here.'..string.char(13)
   local left=raw:sub(1,8);local right=raw:sub(9)
   put(p,left);fill(p+#left,512,0xa7);put(p+#left+512,right)
   m:write_u32(a,p);m:write_u32(a+4,#raw+512);m:write_u32(a+8,#raw+512);m:write_u32(a+12,1024)
   m:write_u32(a+0x20,4);put(a+0x34,'Demo '..string.format('%02d',i));m:write_u16(a+0x44,i+1)
  end
  m:write_u32(legacy and 0x35a6 or 0x35de,legacy and 0x7d800 or 0x7b800);m:write_u32(legacy and 0x349e or 0x34d6,entry+59*72)
  -- Execute original connected-updater entry. Debugger stops at first poll,
  -- before executing commands 02/17 or any erase/program action.
  m:write_u16(code,0x60fe);m:write_u8(0x444,2);m:write_u8(0x418,2)
  snapshot('before')
  if legacy then print('PASS Neo conversion and table fixture');machine:exit();return end
  machine.debugger:command('bpset 40302c,1,{pc=70000;g}')
  cpu.state.SR.value=0x2700;cpu.state.SP.value=0x7f000;cpu.state.PC.value=0x4125e2
  phase='entry';return
 end
 local c=cases[index];file(c.raw);state();fill(cursor,44);m:write_u32(cursor,editor)
 local font=m:read_u32(0x5c68);if not legacy then assert(font~=0,'native font initialized')end
 for j=0,3 do m:write_u32(editor+0x4e+4*j,font)end;m:write_u32(cursor+16,font)
 fill(data+0x800,256,0xa5)
 m:write_u16(code,0x4eb9);m:write_u32(code+2,legacy and 0x5d7786 or 0x4291be);m:write_u16(code+6,0x60fe)
 for j,v in ipairs({cursor,200,data+0x800,0,1,c.skip,0,0,1,0})do m:write_u32(stack+4*(j-1),v)end
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code;phase='read'
end
emu.register_frame_done(function()
 frame=frame+1
 local ok,err=pcall(function()
  assert(frame<2400,'bounded native conversion/entry deadline')
  if phase=='boot' then
   if m:read_u32(0x28)>=0x400000 and cpu.state.PC.value>=0x400000 and (legacy or m:read_u32(0x5c68)~=0) then nextcase()end
  elseif phase=='read' and (cpu.state.PC.value==code+6 or cpu.state.PC.value==code+8) then
   local c=cases[index];eq(cpu.state.SP.value,stack);eq(cpu.state.D0.value,#c.want)
   assert(bytes(data+0x800,#c.want)==c.want,'native output case '..index)
   eq(m:read_u8(data+0x800+#c.want),0xa5);nextcase()
  elseif phase=='entry' and (cpu.state.PC.value==code or cpu.state.PC.value==code+2)then
   snapshot('entry');print('PASS Neo conversion and SmallROM entry');machine:exit()
  end
 end)
 if not ok then print('FAIL Neo recovery '..index..' '..tostring(err));machine:exit()end
end)
'''
with tempfile.TemporaryDirectory(prefix='neo-recovery-')as tmp:
 work=Path(tmp);roms=work/'roms/asneo';roms.mkdir(parents=True)
 for name,digest in [('os3kneorom.os3kos','32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0'),('smallos3kneorom.os3kos','6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523')]:
  assert hashlib.sha256((FW/name).read_bytes()).hexdigest()==digest
  shutil.copyfile(FW/name,roms/name)
 if legacy:
  old=ROOT/'Ghidra/Alphasmart 3000/SmartApplets'
  system=(old/'OS3KNeoROM.OS3KOS').read_bytes();small=(old/'SMALLOS3KNeoROM.OS3KOS').read_bytes()
  inventory=json.loads((ROOT/'betawise/research/abi-audit/rom-inventory.json').read_text())
  assert hashlib.sha256(system).hexdigest()==next(r['sha256']for r in inventory if r['name']=='neo_3_01')
  assert hashlib.sha256(small).hexdigest()=='485dac693df00c8149da688bb69c9b51494dacdb512e4cfd9dd9e932498bb81d'
  flash=bytearray(b'\xff'*0x400000);flash[:len(small)]=small;flash[0x1c0000:0x200000]=system[:0x40000];flash[0x6000:0x6014]=system[0x40000:0x40014]
  nv=work/'nvram/asneo';nv.mkdir(parents=True);(nv/'flashnv').write_bytes(flash)
 (work/'probe.lua').write_text(prefix+setup+engine);(work/'start.cmd').write_text('g\n');(work/'cases.json').write_text(json.dumps(rows))
 result=subprocess.run([str(ROOT/'mame/neodiag'),'asneo','-rompath',str(work/'roms'),'-nvram_directory',str(work/'nvram'),'-cfg_directory',str(work/'cfg'),'-video','none','-sound','none','-nothrottle','-debug','-debugger','none','-debugscript',str(work/'start.cmd'),'-autoboot_delay','0','-autoboot_script',str(work/'probe.lua'),'-seconds_to_run','45'],cwd=work,env={**os.environ,'SDL_VIDEODRIVER':'dummy'},capture_output=True,text=True,timeout=90)
 expected='PASS Neo conversion and table fixture' if legacy else 'PASS Neo conversion and SmallROM entry'
 assert result.returncode==0 and expected in result.stdout and 'FAIL Neo recovery'not in result.stdout,result.stdout[-3000:]+result.stderr[-1000:]
 before=(work/'before.ram').read_bytes();after=before if legacy else (work/'entry.ram').read_bytes()
 if not legacy: assert before[0x1509c:0x7b800]==after[0x1509c:0x7b800],'file arena changed'
 subprocess.run(['node',str(APP/'tools/emulator/verify-neo-recovery.mjs'),str(work), 'neo301' if legacy else 'neo315'],check=True)
 print(f"PASS {len(rows)} original Neo {'3.01' if legacy else '3.15'} plain-reader cases; temporary state removed")
