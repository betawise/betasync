#!/usr/bin/env python3
"""Execute bounded key-path probes in disposable MAME RAM; no USB/screen claim."""
import json
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
OUT = Path(sys.argv[1]).resolve()
OUT.mkdir(parents=True, exist_ok=True)
if any(OUT.iterdir()):
    raise SystemExit('Use an empty disposable output directory')


def run(args, **kwargs):
    return subprocess.run(list(map(str, args)), check=True, **kwargs)


run(['python3', HERE/'audit-stock-entry.py'], stdout=(OUT/'anchors.txt').open('w'))
roms = OUT/'roms/asneo'
roms.mkdir(parents=True)
for name in ['os3kneorom.os3kos', 'smallos3kneorom.os3kos']:
    (roms/name).symlink_to(ROOT/'Ghidra/Alphasmart Neo/SmartApplets'/name)
run(['m68k-linux-gnu-gcc', '-m68000', '-msoft-float', '-fomit-frame-pointer',
     '-fno-pic', '-fno-pie', '-fno-builtin', '-Os', '-Wall', '-Wextra', '-Werror',
     '-c', HERE/'connected-key-probe.c', '-o', OUT/'probe.o'])
(OUT/'link.ld').write_text('SECTIONS { . = 0x70400; .text : { *(.text*) *(.rodata*) } .data : { *(.data*) } .bss : { *(.bss*) } }\n')
run(['m68k-linux-gnu-ld', '-T', OUT/'link.ld', '-e', 'probe', OUT/'probe.o', '-o', OUT/'probe.elf'])
run(['m68k-linux-gnu-objcopy', '-O', 'binary', OUT/'probe.elf', OUT/'probe.bin'])
symbols = subprocess.check_output(['m68k-linux-gnu-nm', str(OUT/'probe.elf')], text=True)
entry = next(int(row.split()[0], 16) for row in symbols.splitlines() if row.endswith(' probe'))
assert (OUT/'probe.bin').stat().st_size < 0x3000
aw = ROOT/'Ghidra/Alphasmart Neo/SmartApplets/alphawordplus.os3kapp'
cp = ROOT/'Ghidra/NEOManager3_9_3USPC-extracted/payload/Program Files/AlphaSmart/AlphaSmart Manager 2/SmartApplets/ControlPanel.OS3KApp'
calc = ROOT/'Ghidra/Alphasmart Neo/SmartApplets/calculator.os3kapp'
cases = [dict(name='GetKey(0), every 16-bit event', kind=0, target=0, count=65536),
         dict(name='AlphaWord USB fallback, idle', kind=1, target=0x55cce, image=str(aw), count=3072),
         dict(name='System USB messages', kind=2, target=0x4100a0, count=3072),
         dict(name='Control Panel USB messages, inactive printer transfer', kind=3, target=0x51f30, image=str(cp), count=3072),
         dict(name='Calculator USB messages', kind=4, target=0x50168, image=str(calc), count=3072)]
lua = r'''
local machine=manager.machine
local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local regs={'D0','D1','D2','D3','D4','D5','D6','D7','A0','A1','A2','A3','A4','A5','A6','SP','PC','SR'}
local phase,index,frames='wait',0,0;local saved,ram={},{}
local function load(path,base)
 local f=assert(io.open(path,'rb'));local b=f:read('*a');f:close()
 for i=1,#b do m:write_u8(base+i-1,b:byte(i))end
end
local function restore()
 for a,v in pairs(ram)do m:write_u8(a,v)end
 for _,r in ipairs(regs)do cpu.state[r].value=saved[r]end
end
emu.register_frame_done(function()
 frames=frames+1
 local ok,err=pcall(function()
  assert(frames<1800,string.format('bounded key probe deadline case=%d PC=%x SP=%x result=%x count=%x',index,cpu.state.PC.value,cpu.state.SP.value,m:read_u32(0x74000),m:read_u32(0x74004)))
  if phase=='wait'then
   local pc,sp=cpu.state.PC.value,cpu.state.SP.value
   if pc<0x410000 or pc>=0x470000 or sp<0x1000 or sp>=0x80000 then return end
   for _,r in ipairs(regs)do saved[r]=cpu.state[r].value end
   -- This run is disposable. Save the RAM/register state around firmware calls.
   for a=0,0x7ffff do ram[a]=m:read_u8(a)end
   load(PROBE,0x70400)
   m:write_u16(0x70000,0x4eb9);m:write_u32(0x70002,ENTRY);m:write_u16(0x70006,0x60fe)
   phase='start'
  end
  if phase=='start'then
   index=index+1
   if index>#cases then restore();print('PASS connected key probes 5 cases');machine:exit();return end
   local c=cases[index]
   if c.image then load(c.image,0x50000)end
   for a=0x6b000,0x6cfff do m:write_u8(a,0)end
   m:write_u8(0x13cf9,0);m:write_u32(0x35e2,1);m:write_u32(0x35ec,1)
   m:write_u32(0x74040,c.kind);m:write_u32(0x74044,c.target)
   cpu.state.SR.value=0x2700;cpu.state.SP.value=0x7e000;cpu.state.PC.value=0x70000
   phase='return';return
  end
  if phase=='return'then
   if cpu.state.PC.value~=0x70006 and cpu.state.PC.value~=0x70008 then return end
   local c=cases[index]
   assert(m:read_u32(0x74000)==0x50415353,string.format('%s key=%x reply=%x message=%x',c.name,m:read_u32(0x74004),m:read_u32(0x74008),m:read_u32(0x7400c)))
   assert(m:read_u32(0x74004)==c.count,'case count')
   assert(cpu.state.SP.value==0x7e000,'stack balance')
   print('PASS '..c.name..' events='..c.count)
   phase='start'
  end
 end)
 if not ok then restore();print('FAIL connected key probes '..tostring(err));machine:exit()end
end)
'''
lua = ('local cases=' + '{' + ','.join(
    '{name='+json.dumps(c['name'])+',kind='+str(c['kind'])+',target='+str(c['target'])+
    ',count='+str(c['count'])+(',image='+json.dumps(c['image']) if 'image' in c else '')+'}' for c in cases)+'}\n'+
    'local PROBE='+json.dumps(str(OUT/'probe.bin'))+'\nlocal ENTRY='+str(entry)+'\n'+lua)
(OUT/'probe.lua').write_text(lua)
with (OUT/'mame.log').open('w') as log:
    run([ROOT/'mame/neodiag', 'asneo', '-rompath', OUT/'roms',
         '-nvram_directory', OUT/'nvram', '-cfg_directory', OUT/'cfg', '-video', 'none',
         '-sound', 'none', '-nothrottle', '-autoboot_delay', '0', '-autoboot_script',
         OUT/'probe.lua', '-seconds_to_run', '32'], stdout=log, stderr=subprocess.STDOUT,
        env={**os.environ, 'SDL_VIDEODRIVER': 'dummy'}, cwd=OUT, timeout=90)
log = (OUT/'mame.log').read_text()
assert 'PASS connected key probes 5 cases' in log and 'FAIL connected key probes' not in log, log[-2000:]
for row in log.splitlines():
    if row.startswith('PASS '):
        print(row)
print('Scope: isolated original key routines/callbacks; not physical USB or full installed-app sessions.')
