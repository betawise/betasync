#!/usr/bin/env python3
"""CPU-execute bounded frame discovery against all available SmallROMs.

Uses real ROM callsite/prologue bytes and synthetic exception/call frames in
throwaway AS3000 MAME RAM. No USB, saved sessions, or screen/model oracle.
"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
SOURCE = Path(__file__).with_name('as3000-ram-dump.S')
ROMS = [
    ('AS3000', 'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KROM.OS3KOS',
     '479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874', 84),
    ('Neo older', 'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KNeoROM.OS3KOS',
     '485dac693df00c8149da688bb69c9b51494dacdb512e4cfd9dd9e932498bb81d', 84),
    ('Neo newer', 'Ghidra/NEOManager3_9_3USPC-extracted/payload/Program Files/AlphaSmart/AlphaSmart Manager 2/SmartApplets/SMALLOS3KNeoROM.OS3KOS',
     '6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523', 112),
]

def unique(data, pattern):
    offsets = [i for i in range(0, len(data), 2) if data.startswith(bytes.fromhex(pattern), i)]
    assert len(offsets) == 1, (pattern, offsets)
    return offsets[0]

with tempfile.TemporaryDirectory(prefix='smallrom-frames-') as directory:
    out = Path(directory)
    cases = []
    for index, (name, path, sha, depth) in enumerate(ROMS):
        rom = (ROOT/path).read_bytes()
        assert hashlib.sha256(rom).hexdigest() == sha
        ram_size = int.from_bytes(rom[:4], 'big') + 16
        assert ram_size == (0x40000 if index == 0 else 0x80000)
        dispatcher = unique(rom, '48e7213a4feffff0')
        epilogue = unique(rom, '4fef00104cdf5c844e75')
        erase = unique(rom, '48572f0e') + 16
        # The four-byte production recognizer is unique over the whole ROM;
        # independently verify the shared argument layout and epilogue ABI.
        assert rom[erase-12:erase-8] == bytes.fromhex('2f0c4879')
        assert rom[dispatcher+20:dispatcher+24] == bytes.fromhex('206f0038')
        parent = unique(rom, '4fef00144a946738206f001870042080')
        assert rom[erase-4:erase-2] == bytes.fromhex('6100')
        assert rom[erase:erase+8] == bytes.fromhex('4fef00104a80670a')
        callback = int.from_bytes(rom[parent-6:parent-2], 'big')
        # The USB caller passes remaining count, then cursor at count+4.
        adjacent = [i for i in range(len(rom)-12)
                    if rom[i:i+2] == bytes.fromhex('2f39')
                    and rom[i+6:i+8] == bytes.fromhex('4879')
                    and int.from_bytes(rom[i+2:i+6], 'big') ==
                        int.from_bytes(rom[i+8:i+12], 'big')+4]
        assert len(adjacent) == 1
        length = int.from_bytes(rom[adjacent[0]+8:adjacent[0]+12], 'big')
        (out/f'rom{index}.bin').write_bytes(rom)
        # Record reviewed stack difference independently of scanner logic.
        wrapper = erase-2+int.from_bytes(rom[erase-2:erase], 'big', signed=True)
        wrapper_mask = int.from_bytes(rom[wrapper+2:wrapper+4], 'big')
        worker = int.from_bytes(rom[wrapper+6:wrapper+10], 'big')-0x400000
        worker_mask = int.from_bytes(rom[worker+2:worker+4], 'big')
        locals_size = 16 if rom[worker+4:worker+8] == bytes.fromhex('4feffff0') else 0
        assert depth == 16+4+wrapper_mask.bit_count()*4+12+4+worker_mask.bit_count()*4+locals_size
        for mode, test_depth in [('success', depth), ('success', 200), ('success', 480), ('success', 530),
                                 ('missing', depth), ('self-pointer', depth),
                                 ('unused-callback', depth), ('output', depth),
                                 ('saved-output', depth), ('odd-output', depth),
                                 ('low-output', depth), ('caller', depth),
                                 ('odd-caller', depth),
                                 ('duplicate', depth), ('outside', 532),
                                 ('bank-edge', depth), ('odd-pc', depth),
                                 ('bad-pc', depth), ('bad-opcode', depth), ('bad-size', depth),
                                 ('output-end', depth), ('output-overflow', depth)]:
            cases.append(dict(rom=index, name=name, mode=mode, depth=test_depth,
                              dispatcher=0x400000+dispatcher,
                              ram_size=ram_size, erase=0x400000+erase, parent=0x400000+parent,
                              callback=callback, length=length, epilogue=0x400000+epilogue))
    subprocess.run(['m68k-linux-gnu-gcc', '-m68000', '-c', str(SOURCE), '-o', str(out/'dump.o')], check=True)
    subprocess.run(['m68k-linux-gnu-ld', '-Ttext=0', '-e', 'as3000_ram_dump_bus_error', str(out/'dump.o'), '-o', str(out/'dump.elf')], check=True)
    subprocess.run(['m68k-linux-gnu-objcopy', '-O', 'binary', '-j', '.text', str(out/'dump.elf'), str(out/'dump.bin')], check=True)
    symbols = subprocess.check_output(['m68k-linux-gnu-nm', '-n', str(out/'dump.o')], text=True)
    failed = next(int(line.split()[0], 16) for line in symbols.splitlines() if line.endswith(' as3000_ram_dump_failed'))
    # Lua table generation avoids a runtime JSON dependency.
    lua_cases = ',\n'.join('{' + ','.join(f'{k}={json.dumps(v)}' for k,v in c.items()) + '}' for c in cases)
    lua = r'''
local cpu = manager.machine.devices[":maincpu"]
local mem = cpu.spaces["program"]
local cases = { CASES }
local failed = 0x30000 + FAILED
local stage, index = "start", 1
local begin = manager.machine.time:as_double()
local frame, c
local function load(path, address, direct)
 local f=assert(io.open(os.getenv("FRAME_WORK").."/"..path,"rb"))
 local bytes=f:read("a"); f:close()
 for i=1,#bytes do
  if direct then mem:write_direct_u8(address+i-1,bytes:byte(i))
  else mem:write_u8(address+i-1,bytes:byte(i)) end
 end
end
local function make_frame(at)
 -- Return PC to the wrapper's caller and its four arguments.
 mem:write_u32(at-20,c.erase)
 mem:write_u32(at-16,mem:read_u32(c.erase-8))
 mem:write_u32(at-4,at) -- exact self-pointer from PEA (SP)
 for i=0,5 do mem:write_u32(at+16+i*4,0x11110000+i) end
 mem:write_u32(at+32,c.length) -- saved caller A4
 mem:write_u32(at+40,c.parent)
 mem:write_u32(at+56,c.length)
 mem:write_u32(at+88,0x1d00) -- caller's USB event output
end
emu.register_frame_done(function()
 local ok,err=pcall(function()
  assert(manager.machine.time:as_double()-begin<12,string.format("CPU case deadline PC=%x SP=%x failed=%x",cpu.state["PC"].value,cpu.state["SP"].value,failed))
  if stage=="start" then
   c=cases[index]
   load("rom"..c.rom..".bin",0x400000,true)
   assert(mem:read_u32(c.dispatcher)==0x48e7213a,"ROM mapping failed")
   load("dump.bin",0x30000,false)
   mem:write_u16(0x31000,0x60fe)
   -- Execute the original caller cleanup/event setup; isolate its continuation.
   mem:write_direct_u16(c.parent+16,0x4ef9)
   mem:write_direct_u32(c.parent+18,0x31000)
   for a=0x3e000,0x3ffff,2 do mem:write_u16(a,0) end
   local base=0x3e000
   if c.mode=="bank-edge" then base=0x3ff80 end
   frame=base+14+c.depth
   if c.mode~="bank-edge" then make_frame(frame) end
   if c.mode=="output-end" or c.mode=="output-overflow" then
    local output=c.ram_size-8
    if c.mode=="output-overflow" then output=output+2 end
    mem:write_u32(frame+32,output)
    mem:write_u32(frame+56,output)
    -- AS3000 MAME has only 256 KiB. A duplicate makes upper-Neo-bound
    -- validation observable without writing unmapped Neo RAM.
    if c.mode=="output-end" and c.ram_size==0x80000 then make_frame(base+350) end
   end
   if c.mode=="bad-size" then mem:write_direct_u32(0x400000,0x5fff0) end
   mem:write_u32(0,0xabcdef)
   mem:write_u32(c.callback,c.dispatcher)
   mem:write_u32(c.length,0xabcdef)
   mem:write_u32(c.length+4,0x12345678)
   mem:write_u32(0x1d00,0xabcdef)
   mem:write_u32(base,0xdeadbeef)
   mem:write_u32(base+4,0x12345678)
   mem:write_u16(base+8,0x2500)
   mem:write_u32(base+10,0xcf2) -- never resumed
   if c.mode=="missing" then mem:write_u32(frame-20,0) end
   if c.mode=="self-pointer" then mem:write_u32(frame-4,frame+2) end
   if c.mode=="unused-callback" then mem:write_u32(c.callback,0x30000000) end
   if c.mode=="saved-output" then mem:write_u32(frame+32,c.length+4) end
   if c.mode=="odd-output" then mem:write_u32(frame+56,c.length+1) end
   if c.mode=="low-output" then mem:write_u32(frame+56,0) end
   if c.mode=="caller" then mem:write_u32(frame+40,0x30000000) end
   if c.mode=="odd-caller" then mem:write_u32(frame+40,c.parent+1) end
   if c.mode=="output" then mem:write_u32(frame+56,0x30000000) end
   if c.mode=="duplicate" then make_frame(base+350) end
   if c.mode=="odd-pc" then mem:write_u32(frame-20,c.erase+1) end
   if c.mode=="bad-pc" then mem:write_u32(frame-20,0x30000000) end
   if c.mode=="bad-opcode" then mem:write_direct_u16(c.erase-16,0x4e71) end
   mem:write_u8(0xfffff110,mem:read_u8(0xfffff110)&0x7f)
   cpu.state["SR"].value=0x2700
   cpu.state["SP"].value=base
   cpu.state["D0"].value=0x12345678
   cpu.state["D1"].value=0x23456789
   cpu.state["A1"].value=0x3456789a
   cpu.state["PC"].value=0x3000c
   begin=manager.machine.time:as_double()
   stage="returned"
  else
   local pc=cpu.state["PC"].value
   local success=c.mode=="success" or c.mode=="unused-callback" or (c.mode=="output-end" and c.ram_size==0x40000)
   if success then
    if pc~=0x31000 and pc~=0x31002 then return end
    assert(cpu.state["SP"].value==frame+64,"caller SP")
    assert((cpu.state["SR"].value&0xffe0)==0x2500,"RTE restored SR")
    assert(cpu.state["D1"].value==0x23456789,"D1")
    assert(cpu.state["A1"].value==0x3456789a,"A1")
    for i,r in ipairs({"D2","D7","A2","A3","A4","A6"}) do
     local expected=0x11110000+i-1
     if r=="A4" then expected=(c.mode=="output-end" and c.ram_size-8 or c.length) end
     assert(cpu.state[r].value==expected,"restored "..r)
    end
    assert(mem:read_u32(0)==c.ram_size,"reported dump size")
    local output=c.mode=="output-end" and c.ram_size-8 or c.length
    assert(mem:read_u32(output)==c.ram_size,"dump length")
    assert(mem:read_u32(output+4)==0,"dump cursor")
    assert(mem:read_u32(0x1d00)==4,"original caller response event")
   else
    if pc~=failed and pc~=failed+4 and pc~=failed+6 then return end
    assert(cpu.state["D0"].value==0x12345678,"failure D0")
    assert(cpu.state["D1"].value==0x23456789,"failure D1")
    assert(cpu.state["A1"].value==0x3456789a,"failure A1")
    assert(mem:read_u32(0)==0xabcdef,"failure changed size marker")
    assert(mem:read_u32(c.length)==0xabcdef,"failure changed response")
    assert(mem:read_u32(c.length+4)==0x12345678,"failure changed cursor")
    assert(mem:read_u32(0x1d00)==0xabcdef,"failure replied")
    assert(cpu.state["SP"].value==((c.mode=="bank-edge") and 0x3ff8e or 0x3e00e),"failure unwound SP")
   end
   assert((mem:read_u8(0xfffff110)&0x80)~=0,"write protection")
   print("PASS: "..c.name.." "..c.mode.." depth="..c.depth)
   index=index+1
   if index>#cases then print("PASS: all "..#cases.." dynamic frame cases"); stage="done";manager.machine:exit()
   else stage="start" end
  end
 end)
 if not ok then print("FAIL: "..c.name.." "..c.mode..": "..tostring(err));stage="done";manager.machine:exit() end
end)
'''.replace('CASES', lua_cases).replace('FAILED', str(failed))
    (out/'test.lua').write_text(lua)
    env = dict(os.environ, SDL_VIDEODRIVER='dummy', FRAME_WORK=str(out))
    result = subprocess.run([
        str(ROOT/'mame/mame'), 'asma3k', '-rompath', str(ROOT/'mame/roms'),
        '-nvram_directory', str(out/'nvram'), '-cfg_directory', str(out/'cfg'),
        '-video', 'none', '-sound', 'none', '-nothrottle', '-seconds_to_run', '60',
        '-autoboot_delay', '0', '-autoboot_script', str(out/'test.lua')
    ], env=env, capture_output=True, text=True, timeout=60)
    output = result.stdout + result.stderr
    assert result.returncode == 0 and f'PASS: all {len(cases)} dynamic frame cases' in output and 'FAIL:' not in output, output
    print('\n'.join(line for line in output.splitlines() if line.startswith('PASS:')))
