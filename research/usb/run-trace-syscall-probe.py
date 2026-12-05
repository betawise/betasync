#!/usr/bin/env python3
"""Execute original Neo 3.15 A-line dispatch with T set; disposable state only.

This isolated syscall probe is not a full connected-boot acceptance test.
"""
from pathlib import Path
import subprocess, os, sys, hashlib, json, re
here=Path(__file__).resolve().parent
root=here.parents[2]
out=Path(sys.argv[1]).resolve()
out.mkdir(parents=True,exist_ok=True)
if any(out.iterdir()):raise SystemExit('Use an empty disposable output directory')
pattern=re.compile(re.escape(bytes.fromhex('206f0002301002800000'))+
                   b'[\x03\x07]'+re.escape(bytes.fromhex('fc41f9'))+b'.{4}'+
                   re.escape(bytes.fromhex('d1c05c8f20504ed0')), re.S)
for record in json.loads((root/'betawise/research/abi-audit/rom-inventory.json').read_text()):
 data=(root/record['path']).read_bytes()
 assert hashlib.sha256(data).hexdigest()==record['sha256']
 hits=list(pattern.finditer(data));assert len(hits)==1,record['name']
 print(f"PASS static {record['name']}: frame-discard dispatcher {record['base']+hits[0].start():06X}",flush=True)
aw=(root/'Ghidra/Alphasmart Neo/SmartApplets/alphawordplus.os3kapp').read_bytes()
assert hashlib.sha256(aw).hexdigest()=='a8ae516734a0e0b2e19d51ffb7dff3893074ca733fa40207cbff7ead1433f29e'
assert aw[0x12ee4:0x12ee8]==bytes.fromhex('a2e4a2e8')
for name,digest in [('os3kneorom.os3kos','32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0'),('smallos3kneorom.os3kos','6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523')]:
 assert hashlib.sha256((root/'Ghidra/Alphasmart Neo/SmartApplets'/name).read_bytes()).hexdigest()==digest
subprocess.run(['m68k-linux-gnu-gcc','-m68000','-c',str(here/'trace-syscall-probe.S'),'-o',str(out/'probe.o')],check=True)
subprocess.run(['m68k-linux-gnu-ld','-Ttext=0x300','-e','trace_probe',str(out/'probe.o'),'-o',str(out/'probe.elf')],check=True)
subprocess.run(['m68k-linux-gnu-objcopy','-O','binary','-j','.text',str(out/'probe.elf'),str(out/'probe.bin')],check=True)
rom=out/'roms/asneo';rom.mkdir(parents=True,exist_ok=True)
for name in ['os3kneorom.os3kos','smallos3kneorom.os3kos']:
 p=rom/name
 if not p.exists():p.symlink_to(root/'Ghidra/Alphasmart Neo/SmartApplets'/name)
blob=(out/'probe.bin').read_bytes()
lua='local blob={'+','.join(map(str,blob))+'}\n'+r'''
local machine=manager.machine
local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local phase,frames='wait',0
local expected={};for i,v in ipairs(blob)do expected[i]=v end
emu.register_frame_done(function()
 frames=frames+1
 local ok,err=pcall(function()
  local pc=cpu.state.PC.value
  assert(frames<1800,string.format('deadline phase=%s PC=%x last=%x traces=%d flags=%x SR=%x vector=%x',phase,pc,m:read_u32(0x384),m:read_u32(0x380),m:read_u32(0x388),cpu.state.SR.value,m:read_u32(0x24)))
  if phase=='wait' then
   if pc<0x410000 or pc>=0x470000 or cpu.state.SP.value<0x1000 then return end
   for i,v in ipairs(blob)do m:write_u8(0x300+i-1,v)end
   for a=0x380,0x39f do m:write_u8(a,0)end
   m:write_u16(0x3c0,0x60fe);m:write_u32(0x24,0x300)
   m:write_u32(0x28,0x426768)
   m:write_u16(0x70000,0x4e71);m:write_u16(0x70002,0x4e71)
   m:write_u16(0x70004,0x4879);m:write_u32(0x70006,0x70040)
   m:write_u16(0x7000a,0x4eb9);m:write_u32(0x7000c,0x70020)
   m:write_u16(0x70010,0x588f);m:write_u16(0x70012,0x23c0);m:write_u32(0x70014,0x70044)
   m:write_u16(0x70018,0x60fe);m:write_u16(0x70020,0xa06c)
   m:write_u32(0x70040,0x41424300)
   cpu.state.SR.value=0xa700;cpu.state.SP.value=0x7e000;cpu.state.PC.value=0x70000
   phase='aline';return
  end
  assert(m:read_u32(0x24)==0x300,'trace vector replaced')
  for i,v in ipairs(expected)do assert(m:read_u8(0x300+i-1)==v,'resident overwritten')end
  if pc==0x70018 or pc==0x7001a then
   assert(m:read_u32(0x70044)==3,'native strlen result')
   assert(m:read_u32(0x384)==0x70020,'last trace not at A-line stub')
   assert((cpu.state.SR.value&0x8000)==0,'T unexpectedly retained')
   print(string.format('PASS original A-line dispatcher drops T: traces=%d last=%x result=%d SR=%x',m:read_u32(0x380),m:read_u32(0x384),m:read_u32(0x70044),cpu.state.SR.value))
   machine:exit()
  end
 end)
 if not ok then print('FAIL '..tostring(err));machine:exit()end
end)
'''
(out/'probe.lua').write_text(lua)
with (out/'mame.log').open('w') as log:
 subprocess.run([str(root/'mame/neodiag'),'asneo','-rompath',str(out/'roms'),'-nvram_directory',str(out/'nvram'),'-cfg_directory',str(out/'cfg'),'-video','none','-sound','none','-nothrottle','-autoboot_delay','0','-autoboot_script',str(out/'probe.lua'),'-seconds_to_run','40'],stdout=log,stderr=subprocess.STDOUT,env={**os.environ,'SDL_VIDEODRIVER':'dummy'},cwd=out,timeout=90)
print((out/'mame.log').read_text()[-4000:])

assert 'PASS original A-line dispatcher drops T:' in (out/'mame.log').read_text()
