#!/usr/bin/env python3
"""Trace stock Neo 3.15 updater entry in disposable MAME RAM.

Synthetic already-connected USB entry: original MainROM 0x18 handler, mode=2,
then original SmallROM. No USB controller/host enumeration claim. Records every
RAM write (including same-value stores), rather than comparing final bytes.
Temporary ROM copies, NVRAM and logs are deleted on exit. No screen oracle.
"""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
FW = ROOT / 'Ghidra/Alphasmart Neo/SmartApplets'

LUA = r'''
io.stdout:setvbuf('no')
local machine=manager.machine
local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local frame=0;local active=false;local tap;local writes={};local stage=0
local requests={'?\255\0reset','?Swtch\0\0',string.char(0x18,0,0,0,0,0,0,0x18),string.char(0x16,0,0,0,0,0,0,0x16)}
local names={'entry','reset','switch','18','16'}
local expected={
 {{0xc1c,0xc23},{0x141c,0x1431},{0x1c32,0x1c35},{0x1c5c,0x1c5e},
  {0x1c70,0x1c72},{0x1c74,0x1c89},{0x1cdc,0x1cdf},{0x7d800,0x7d802},{0x7d804,0x7d811}},
 {{0x1c5e,0x1c5e},{0x1c74,0x1c77}},
 {{0xc1c,0xc24},{0x1c5e,0x1c5e},{0x1c74,0x1c77}},
 {{0xc1c,0xc23},{0x141d,0x141d},{0x1c74,0x1c77}},
 {{0xc1c,0xc23},{0x141d,0x141d},{0x1c5a,0x1c5b},{0x1c74,0x1c77}},
}
local function verify()
 local want={}
 for _,r in ipairs(expected[stage+1])do for a=r[1],r[2]do want[a]=true end end
 for a,_ in pairs(writes)do
  assert(a<0x1509c or a>=0x7b800,'file-payload arena was written')
  if a<0x7e000 or a>=0x7f100 then assert(want[a],string.format('unexpected write %X',a));want[a]=nil end
 end
 assert(next(want)==nil,'missing expected write')
end
local function report()
 local addresses={};for a,_ in pairs(writes)do addresses[#addresses+1]=a end
 table.sort(addresses)
 local first,last;local count=0
 local function emit()
  if first then print(string.format('WRITE %05X..%05X (%d bytes)',first,last,last-first+1))end
 end
 for _,a in ipairs(addresses)do
  count=count+1
  if last and a==last+1 then last=a else emit();first=a;last=a end
 end
 emit();print('TOTAL '..count)
 local pcs={};for _,p in pairs(writes)do pcs[p]=true end
 local ordered={};for p,_ in pairs(pcs)do ordered[#ordered+1]=p end;table.sort(ordered)
 if os.getenv('NEO_ENTRY_VERBOSE')then
  for _,p in ipairs(ordered)do print(string.format('WRITER %06X',p))end
 end
end
emu.register_frame_done(function()
 frame=frame+1
 if frame==1 then
  for a=0,0x7ffff,2 do m:write_u16(a,0xa5a5)end
  -- Host fixture writes precede the tap. Entry inherits its caller's stack.
  m:write_u8(0x444,2);m:write_u8(0x418,2)
  m:write_u16(0x70000,0x60fe)
  cpu.state.SR.value=0x2700;cpu.state.SP.value=0x7f000
  cpu.state.PC.value=0x4125e2
  tap=m:install_write_tap(0,0x7ffff,'entry_writes',function(offset,data,mask)
   if active then
    -- MAME's 16-bit big-endian program space; retain byte enables.
    if (mask&0xff00)~=0 then writes[offset]=cpu.state.CURPC.value end
    if (mask&0x00ff)~=0 then writes[offset+1]=cpu.state.CURPC.value end
   end
  end)
  active=true
  machine.debugger:command('bpset 40302c,1,{pc=70000;g}')
 elseif active and (cpu.state.PC.value==0x70000 or cpu.state.PC.value==0x70002) then
  active=false
  verify()
  print('STAGE '..names[stage+1]);report()
  if stage==0 then print('REACHED USB POLL');machine.debugger:command('bpclear')end
  stage=stage+1
  if stage>#requests then print('PASS ALL STAGES');machine:exit();return end
  -- Invoke the original USB event wrapper and its numeric/framing callback.
  -- Model the eight-byte ingress at 041C; output is the stock C1C buffer.
  -- These fixture writes are excluded; ingress footprint is reported separately.
  local request=requests[stage]
  for j=1,#request do m:write_u8(0x41b+j,request:byte(j))end
  local sp=0x7ef00
  m:write_u32(sp,0x70000);m:write_u32(sp+4,0x40002)
  m:write_u32(sp+8,#request);m:write_u32(sp+12,0x41c)
  m:write_u32(sp+16,0x7ef30);m:write_u32(sp+20,0x800)
  m:write_u32(sp+24,0x1c74);m:write_u32(sp+28,0xc1c)
  writes={};cpu.state.SP.value=sp;cpu.state.PC.value=0x4017ca
  active=true
 elseif frame>180 then
  active=false;print(string.format('FAIL DEADLINE PC=%X',cpu.state.PC.value));report();machine:exit()
 end
end)
'''


def main():
    images = {}
    for name, digest in (
        ('smallos3kneorom.os3kos', '6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523'),
        ('os3kneorom.os3kos', '32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0'),
    ):
        images[name] = (FW / name).read_bytes()
        assert hashlib.sha256(images[name]).hexdigest() == digest
    with tempfile.TemporaryDirectory(prefix='neo-entry-') as directory:
        out = Path(directory)
        roms = out / 'roms/asneo'; roms.mkdir(parents=True)
        nv = out / 'nvram/asneo'; nv.mkdir(parents=True)
        cfg = out / 'cfg'; cfg.mkdir()
        for name in images:
            shutil.copyfile(FW / name, roms / name)
        flash = bytearray(b'\xff' * 0x400000)
        small = images['smallos3kneorom.os3kos']; flash[:len(small)] = small
        system = images['os3kneorom.os3kos']; source = 0
        for pos in range(0x50, 0x70, 8):
            address = int.from_bytes(system[pos:pos+4], 'big')
            size = int.from_bytes(system[pos+4:pos+8], 'big')
            if not address and not size:
                break
            size = (size + 1023) & ~1023
            flash[address-0x400000:address-0x400000+size] = system[source:source+size]
            source += size
        (nv / 'flashnv').write_bytes(flash)
        (out / 'entry.lua').write_text(LUA)
        (out / 'start.cmd').write_text('g\n')
        command = [str(ROOT / 'mame/neodiag'), 'asneo', '-rompath', str(out/'roms')+';'+str(ROOT/'mame/roms'),
                   '-nvram_directory', str(out/'nvram'), '-cfg_directory', str(cfg),
                   '-video', 'none', '-sound', 'none', '-nothrottle', '-skip_gameinfo',
                   '-debug', '-debugger', 'none', '-debugscript', str(out/'start.cmd'),
                   '-autoboot_delay', '0', '-autoboot_script', str(out/'entry.lua')]
        result = subprocess.run(command, cwd=out, env={**os.environ, 'SDL_VIDEODRIVER': 'dummy'},
                                capture_output=True, text=True, timeout=60)
        print(result.stdout)
        assert result.returncode == 0, result.stderr
        assert 'PASS ALL STAGES' in result.stdout, result.stderr


if __name__ == '__main__':
    main()
