#!/usr/bin/env python3
"""Run the actual two-stage bridge through all three original warm-start paths.

Fresh disposable flash/RAM, synthetic bus-error frame and worker continuation.
After warm initialization with tracing still active, execute two original-ROM
strlen syscalls, then explicitly enter the original ROM USB selector. Verify
traced stock A-line dispatch, results, mode assignment and one-shot shutdown.
No flash commands, screenshots, natural USB enumeration or hardware claim.
With --applets, prepare a clean AS3000 boot, clear its MSG_INIT cookie and
follow all three applets through natural initialization and startup to idle.
--hook-after-init instead runs the controlled selector immediately after INIT.
Optional output directory retains diagnostics; default removes them.
--discovery-syscall adds a controlled stage-1 stock syscall with vector 28
explicitly supplied by the fixture. It currently detects loss of T, rather
than proving that this syscall occurs on a natural SmallROM restart path.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--lcd-fixture', choices=('relocated','bad_following','bad_call','wrong_target','invalid_return','odd_return'), help='disposable fingerprint mutation with --handler-case lcd_skip')
parser.add_argument('--invalidate-warm-cookies',action='store_true',help='AS3000 applet fixture: invalidate retained MainROM cookies before bootstrap')
parser.add_argument('--restart-clear',action='store_true',help='enter the actual SmallROM deferred RAM-clear/restart tail instead of bypassing it')
parser.add_argument('--profile-startup',action='store_true',help='count early and steady stage-2 trace entries at applet initialization milestones')
parser.add_argument('--profile-lcd', action='store_true', help='count stage-1 trace entries between native LCD entry and its actual stack return')
parser.add_argument('output', nargs='?')
parser.add_argument('--variant', choices=('as3000', 'neo_3_01', 'neo_3_21'))
parser.add_argument('--assembly',type=Path,default=HERE/'direct-usb-bootstrap.S',help='assembly input, for controlled handler comparisons')
parser.add_argument('--handler-case', choices=('ram','smallrom','trailer','header_miss','header_match','range_abort','budget_abort','stage2_normal','stage2_rearm','stage2_install','stage2_replace','stage2_uninitialized','stage2_readback','aline_traced','aline_untraced','stage2_steady','lcd_skip','lcd_return','fast_clear','fast_clear_x0','fast_clear_reject','fast_clear_midloop'), help='focused discovery handler register/frame case, stops before RTE')
parser.add_argument('--full-upload', action='store_true', help='overwrite all 0x400 low-RAM bytes before bus-error entry')
parser.add_argument('--discovery-syscall', action='store_true',
                    help='require tracing to survive a stock A06C call before main-ROM discovery')
parser.add_argument('--applets', type=Path, help='AS3000 natural startup with DebugTool, MicroPython, AlphaWordPlus from this directory')
parser.add_argument('--hook-after-init', action='store_true',
                    help='with --applets, enter the controlled USB selector after MSG_INIT instead of waiting for idle')
parser.add_argument('--exception-log', action='store_true', help='log non-trace exceptions with the headless MAME debugger')
parser.add_argument('--stop-before-syscalls', action='store_true', help='execute STOP #2000 before the controlled A-line/USB-hook checks with IRQ sources masked')
args = parser.parse_args()
if args.invalidate_warm_cookies and not args.applets:parser.error('--invalidate-warm-cookies requires --applets')
if args.lcd_fixture and args.handler_case!='lcd_skip':parser.error('--lcd-fixture requires --handler-case lcd_skip')
if args.applets and args.variant != 'as3000':
    parser.error('--applets currently requires --variant as3000')
if args.hook_after_init and not args.applets:
    parser.error('--hook-after-init requires --applets')
temporary = tempfile.TemporaryDirectory(prefix='neo-trace-bridge-') if args.output is None else None
OUT = Path(temporary.name if temporary else args.output).resolve()
OUT.mkdir(parents=True, exist_ok=True)
if any(OUT.iterdir()):
    raise SystemExit('Use an empty disposable output directory')


def run(args, **kwargs):
    return subprocess.run(list(map(str, args)), check=True, **kwargs)


run(['m68k-linux-gnu-gcc', '-m68000', '-c', args.assembly.resolve(), '-o', OUT/'bridge.o'])
run(['m68k-linux-gnu-ld', '-Ttext=0', '-e', 'find_direct_flag', OUT/'bridge.o', '-o', OUT/'bridge.elf'])
run(['m68k-linux-gnu-objcopy', '-O', 'binary', '-j', '.text', OUT/'bridge.elf', OUT/'bridge.bin'])
symbols = {row.split()[2]: int(row.split()[0], 16) for row in subprocess.check_output(
    ['m68k-linux-gnu-nm', '-n', str(OUT/'bridge.elf')], text=True).splitlines() if len(row.split()) == 3}
if args.restart_clear and not args.applets and not symbols.get('preserve_restart_ram'):
    parser.error('--restart-clear requires --applets for a clearing payload to observe complete startup')
blob = (OUT/'bridge.bin').read_bytes()
assert len(blob) == 1024 and symbols['resident_end'] <= 0x400
assert symbols['last_trace_pc'] == 0x3fc
assert blob[0x3fc:0x400] == b'\0'*4
assert int.from_bytes(blob[8:12], 'big') == symbols['find_direct_flag']
assert not any(blob[0x11c:0x120])
assert not any(blob[0x24:0x28])

inventory = json.loads((ROOT/'betawise/research/abi-audit/rom-inventory.json').read_text())
profiles = [
    dict(small='Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KROM.OS3KOS',
         small_sha='479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874',
         restart=0x40051e, stop=0x4cd056, hook=0x4cc860, driver='asma3k'),
    dict(small='Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KNeoROM.OS3KOS',
         small_sha='485dac693df00c8149da688bb69c9b51494dacdb512e4cfd9dd9e932498bb81d', restart=0x40059e, stop=0x5cf386, hook=0x5cc426, driver='asneo'),
    dict(small='Ghidra/Alphasmart Neo/SmartApplets/smallos3kneorom.os3kos',
         small_sha='6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523',
         restart=0x40059e, stop=0x420004, hook=0x41cda8+2, driver='asneo'),
]
# Reviewed identities for the older Neo SmallROM are recorded with the original
# image inventory below; never derive an accepted digest from an unverified run.
LUA = r'''
io.stdout:setvbuf('no')
local machine=manager.machine
local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local phase,frames='wait',0
local old_vector,discovered,hit,failure,initialized
local taps={};local bridged=0
local hook_regs,hook_sr
local syscall_results
local first_connect=false
local stop_observed=false
local discovery_alines=0
local discovery_pc
local init_seen={};local init_returns={};local last_trace_pc=0;local first_untraced
local answered={}
local previous_prompt='';local prompt_stable=0
local prepared=false
local setup_booted=false
local warm_booted=false
local warm_init_returned=false
local retained_vectors={}
local startup_trace_count=0
local startup_steady_count=0
local lcd_profile_active=false
local lcd_profile_return=0
local lcd_profile_count=0
local discovery_profile_count=0
local trace_drop
local natural_reported=false
local next_init=1
local resident_checked=false
local function startup_prompts()
 local rows={}
 for _,tag in ipairs({':ks0066_0',':ks0066_1'}) do
  local d=emu.item(machine.devices[tag].items['0/m_ddram'])
  for _,offset in ipairs({0,64}) do rows[#rows+1]=d:read_block(offset,40) end
 end
 local ascii={[0]='g',[1]='y',[2]='p',[3]='q'}
 local text=table.concat(rows,'\n'):gsub('.',function(c)return ascii[c:byte()]or c end)
 if text==previous_prompt then prompt_stable=prompt_stable+1 else previous_prompt=text;prompt_stable=0 end
 if prompt_stable~=3 then return end
 print('STARTUP LCD '..text)
 if phase=='setup' and text:find('AlphaSmart System 3.01 Initialized',1,true) then setup_booted=true end
 if phase=='warm' and text:find('AlphaSmart System 3.01 Initialized',1,true) then warm_booted=true end
 local key
 if text:find('lithium backup battery',1,true) then key='y'
 elseif text:find('Press the enter',1,true) then key='\r' end
 if text:find('(Press a key to continue)',1,true) then key='\r' end
 if key and not answered[text] then
  print('STARTUP key '..string.byte(key));machine.natkeyboard:post(key);answered[text]=true
 end
end
local function observe_applets()
 for i,a in ipairs(applets) do
  taps[#taps+1]=m:install_read_tap(a.entry,a.entry+1,'applet_entry_'..i,function()
   if phase~='warm' and phase~='setup' then return end
   local sp=cpu.state.SP.value
   -- AS3000's JSR prefetches the target before pushing its return address.
   -- At this bus observation PC is the caller's next instruction, and the
   -- message is still at SP, not SP+4. Pin the reviewed call site below.
   if cpu.state.PC.value~=0x4c78b8 or m:read_u32(sp)~=0x18 or init_seen[i] then return end
   if i~=next_init then failure='unexpected MSG_INIT applet order' end
   next_init=next_init+1
   init_seen[i]=true
   if profile_startup==1 and phase=='warm' then print(string.format('STARTUP_PROFILE before_INIT %s traces=%d steady=%d',a.name,startup_trace_count,startup_steady_count)) end
   print(string.format('MSG_INIT phase=%s %s entry=%x SR=%04x vector9=%x vector10=%x last_trace=%x',phase,a.name,a.entry,cpu.state.SR.value,m:read_u32(0x24),m:read_u32(0x28),last_trace_pc))
   local ret=0x4c78b8
   taps[#taps+1]=m:install_read_tap(ret,ret+1,'init_return_'..i,function()
    local pc=cpu.state.PC.value
    if pc<a.entry or pc>=a.limit then return end
    if not init_returns[i] then
     if m:read_u16(pc-2)~=0x4e75 then failure='MSG_INIT return fetch not from RTS' end
     init_returns[i]=true
     if profile_startup==1 and phase=='warm' then print(string.format('STARTUP_PROFILE after_INIT %s traces=%d steady=%d',a.name,startup_trace_count,startup_steady_count)) end
     print(string.format('MSG_INIT_RETURN phase=%s %s PC=%x SR=%04x vector9=%x last_trace=%x',phase,a.name,cpu.state.PC.value,cpu.state.SR.value,m:read_u32(0x24),last_trace_pc))
    end
   end)
  end)
  taps[#taps+1]=m:install_read_tap(a.base,a.limit-1,'applet_trace_state_'..i,function(offset)
   if phase~='warm' or first_untraced or not discovered then return end
   local pc=cpu.state.PC.value
   if pc>=a.entry and pc<a.limit and (cpu.state.SR.value&0x8000)==0 then
    first_untraced=true
    print(string.format('UNTRACED_APPLET %s PC=%x fetch=%x SR=%04x vector9=%x vector10=%x last_trace=%x',a.name,pc,offset,cpu.state.SR.value,m:read_u32(0x24),m:read_u32(0x28),last_trace_pc))
   end
  end)
 end
end
local function failcheck(f)
 local ok,err=pcall(f);if not ok then failure=failure or tostring(err) end
end
emu.register_frame_done(function()
 frames=frames+1
 local ok,err=pcall(function()
  assert(not failure,failure)
  assert(frames<1800,string.format('deadline phase=%s PC=%x SR=%x vector=%x traces=%d',phase,cpu.state.PC.value,cpu.state.SR.value,m:read_u32(0x24),bridged))
  if phase=='setup' then
   startup_prompts()
   local complete=true
   for i=1,#applets do if not init_returns[i] then complete=false end end
   if not complete then return end
   if not setup_booted or prompt_stable<3 or not (previous_prompt:match('^%s*$') or previous_prompt:find('Select a SmartApplet',1,true)) then return end
   for _,tap in ipairs(taps) do tap:remove() end;taps={}
   init_seen={};init_returns={};next_init=1;answered={};previous_prompt='';prompt_stable=0;prepared=true;phase='wait'
   print('SETUP completed clean cold-start MSG_INIT; beginning bootstrap warm-start test')
  end
  if phase=='wait' then
   local pc=cpu.state.PC.value
   if pc<expected_begin or pc>=expected_end or cpu.state.SP.value<0x1000 then return end
   if #applets>0 and not prepared then observe_applets();phase='setup';return end
   if invalidate_warm_cookies==1 then m:write_u16(0x3566,0);m:write_u16(0x3568,0)end
   if #applets>0 and preserve_restart_ram_mode==0 then
    -- Re-run the original initialization loop after a clean disposable boot.
    -- Its reviewed 0x3568 cookie skips MSG_INIT on an ordinary warm restart.
    m:write_u16(0x3568,0)
   end
   if preserve_restart_ram_mode==1 and #applets>0 then
    assert(m:read_u16(0x3566)==0x0d89 and m:read_u16(0x3568)==0x2675,'fixture is not a completed warm session')
    for a=12,0x11c,4 do if a~=0x24 and a~=0x28 and m:read_u32(a)~=0 then retained_vectors[a]=m:read_u32(a) end end
   end
   cpu.state.SR.value=0x2700
   if full_upload==1 then
    for a=0,#blob-1 do m:write_u8(a,blob[a+1])end
    for a=0,#blob-1 do assert(m:read_u8(a)==blob[a+1],'full upload readback')end
   else
    for a=resident_start,resident_end-1 do m:write_u8(a,blob[a+1])end
    m:write_u32(8,find_direct_flag)
   end
   old_vector=m:read_u32(0x24)
   if expected_connect~=0 then
    taps[#taps+1]=m:install_read_tap(expected_connect,expected_connect+1,'first_usb_connect',function()
     if phase~='syscalls' or not hit then return end
     failcheck(function()
      assert(m:read_u8(expected_mode)==1,'mode not direct before first USB reconnect')
      assert(m:read_u32(0x24)==old_vector,'trace vector active at first USB reconnect')
      assert((cpu.state.SR.value&0x8000)==0,'T active at first USB reconnect')
      assert(m:read_u32(last_trace_pc_address)==expected_hook,'last-PC changed before USB reconnect')
      first_connect=true
     end)
    end)
   end
   if stop_probe==1 then
    taps[#taps+1]=m:install_write_tap(last_trace_pc_address,last_trace_pc_address+3,'stop_trace_record',function(offset)
     local pc=cpu.state.PC.value
     if stop_observed or phase~='syscalls' or offset~=last_trace_pc_address or pc<direct_usb_trace_handler or pc>=handler_end then return end
     local sp=cpu.state.SP.value
     if m:read_u32(sp+2+trace_entry_save_bytes)~=worker+0x100 then return end
     failcheck(function()
      assert(m:read_u16(sp+trace_entry_save_bytes)==0x2000,'STOP did not supply the expected saved SR')
      stop_observed=true
      print('STOP saved SR=2000 observed before stage-2 T repair')
     end)
    end)
   end
   if exception_log==1 then
    for vector=2,255 do
     if vector~=9 then
      machine.debugger:command(string.format('epset %x,1,{logerror "EXCEPTION vector=%x PC=%%08X CURPC=%%08X SR=%%04X SP=%%08X TARGET=%%08X",pc,curpc,sr,sp,d@%x; g}',vector,vector,vector*4))
     end
    end
   end
   if #applets>0 then
    observe_applets()
    taps[#taps+1]=m:install_write_tap(resident_start,handler_end-1,'resident_integrity',function(offset)
     if offset>=bootstrap_scratch_begin and offset<bootstrap_scratch_limit then return end
     if offset>=trace_pc and offset<trace_pc+4 then return end
     if trace_owner_check_address~=0 and offset>=trace_owner_check_address and offset<trace_owner_check_address+2 then return end
     failure=failure or string.format('resident code write PC=%x address=%x',cpu.state.PC.value,offset)
    end)
   end
   taps[#taps+1]=m:install_read_tap(direct_usb_discover,direct_usb_discover+1,'discovery_entry',function()
    if cpu.state.PC.value~=0x24 then return end
    local pc=m:read_u32(cpu.state.SP.value+2)
    if profile_lcd==1 then
     discovery_profile_count=discovery_profile_count+1
     if not lcd_profile_active and pc==native_lcd_pc then
      print(string.format('LCD_PROFILE before_entry_trace_entries=%d',discovery_profile_count-1))
      lcd_profile_active=true;lcd_profile_return=m:read_u32(cpu.state.SP.value+6);lcd_profile_count=0
     end
     if lcd_profile_active then
      if pc==lcd_profile_return then
       print(string.format('LCD_PROFILE entry=%x return=%x interior_trace_entries=%d',native_lcd_pc,lcd_profile_return,lcd_profile_count-1))
       lcd_profile_active=false
      else lcd_profile_count=lcd_profile_count+1 end
     end
    end
    local opcode=m:read_u16(pc)
    if opcode>=0xa000 and opcode<0xb000 then discovery_alines=discovery_alines+1 end
   end)
   taps[#taps+1]=m:install_read_tap(direct_usb_trace_handler,direct_usb_trace_handler+1,'trace_entry',function()
    -- This core fetches the target during vector resolution with PC=0x24.
    -- Applet data reads of resident RAM must not be mistaken for trace entries.
    if cpu.state.PC.value~=0x24 or hit then return end
    if preserve_restart_ram_mode==1 and phase=='warm' and m:read_u32(cpu.state.SP.value+2)==0x4c745c then warm_init_returned=true end
    if profile_startup==1 and phase=='warm' then
     startup_trace_count=startup_trace_count+1
     if trace_owner_check_address~=0 and m:read_u16(trace_owner_check_address)==0x4e73 then startup_steady_count=startup_steady_count+1 end
    end
    local previous=last_trace_pc
    last_trace_pc=m:read_u32(cpu.state.SP.value+2)
    local saved_sr=m:read_u16(cpu.state.SP.value)
    if #applets>0 and (saved_sr&0x8000)==0 and not trace_drop then
     trace_drop=true
     print(string.format('TRACE_T_CLEARED previous_PC=%x previous_opcode=%04x saved_PC=%x saved_SR=%04x vector9=%x',previous,m:read_u16(previous),last_trace_pc,saved_sr,m:read_u32(0x24)))
    end
    if phase=='syscalls' and m:read_u32(cpu.state.SP.value+2)==expected_hook then
     assert(m:read_u8(expected_mode)==0,'mode clear did not execute before hook')
     hook_regs={};hook_sr=m:read_u16(cpu.state.SP.value)
     for i=0,7 do hook_regs['D'..i]=cpu.state['D'..i].value end
     for i=0,6 do hook_regs['A'..i]=cpu.state['A'..i].value end
    end
   end)
   taps[#taps+1]=m:install_write_tap(0x24,0x27,'trace_vector',function(offset,data,mask)
    failcheck(function()
     local pc=cpu.state.PC.value
     if pc>=direct_usb_discover and pc<direct_usb_trace_handler then
      assert(m:read_u32(trace_pc)==expected_hook,'discovered hook')
      assert(m:read_u32(trace_mode)==expected_mode,'discovered mode byte')
      discovery_pc=m:read_u32(cpu.state.SP.value+34)
      assert(m:read_u32(last_trace_pc_address)==discovery_pc,'stage 1 last-PC record')
      if not discovered then print(string.format('DISCOVERY handoff saved_PC=%x pending_opcode=%04x stage1_pending_alines=%d',discovery_pc,m:read_u16(discovery_pc),discovery_alines)) end
      if profile_lcd==1 and not discovered then print(string.format('LCD_PROFILE total_stage1_trace_entries=%d',discovery_profile_count)) end
      discovered=true
     elseif pc>=direct_usb_trace_handler and pc<handler_end then
      assert(phase=='syscalls','unexpected early hook')
      assert(hook_regs,'missing hook entry observation')
      assert(cpu.state.SP.value+10==ram_top-0x2000,'unbalanced syscall stack')
      assert(m:read_u16(cpu.state.SP.value+4)==(hook_sr&0x7fff),'unrelated SR bits changed')
      for i=0,7 do assert(cpu.state['D'..i].value==hook_regs['D'..i],'hook changed D register')end
      for i=1,6 do assert(cpu.state['A'..i].value==hook_regs['A'..i],'hook changed A register')end
      assert(m:read_u32(cpu.state.SP.value)==hook_regs.A0,'saved A0 changed')
      assert(m:read_u32(cpu.state.SP.value+6)==expected_hook,'wrong hook PC')
      assert((m:read_u16(cpu.state.SP.value+4)&0x8000)==0,'T not cleared')
      assert(m:read_u8(expected_mode)==1,'mode not set')
      -- Capture before the ROM USB loop can reuse this disposable scratch RAM.
      syscall_results={m:read_u32(worker+0x230),m:read_u32(worker+0x234)}
      assert(syscall_results[1]==3 and syscall_results[2]==3,'native strlen results at hook')
      hit=true
     end
    end)
   end)
   taps[#taps+1]=m:install_read_tap(expected_stop,expected_stop+1,'init_end',function() if phase=='warm' then initialized=true end end)
   taps[#taps+1]=m:install_read_tap(aline_handler,aline_handler+1,'aline_entry',function()
    if phase=='syscalls' and not hit then
     failcheck(function()
      assert(m:read_u32(0x28)==aline_vector_hook,'A-line vector replaced during stage 2')
      assert((cpu.state.SR.value&0x8000)~=0,'stock dispatcher entered without T')
      assert(m:read_u32(cpu.state.SP.value+2)==worker+0x220,'original A-line PC not preserved')
      assert(cpu.state.SP.value==ram_top-0x2000-14,'synthetic frame stack layout')
      bridged=bridged+1
     end)
    end
   end)
   m:write_u32(worker,1000000);m:write_u16(worker+4,0x6602)
   m:write_u16(worker+6,0x4ef9);m:write_u32(worker+8,restart_transfer)
   if discovery_syscall==1 then
    -- Deliberately exercise stage 1 while its trace PC is still in RAM.
    -- Supply the reviewed stock A-line vector as an explicit fixture input;
    -- full upload otherwise leaves it zero until firmware initialization.
    m:write_u32(0x28,aline_handler)
    m:write_u32(worker+8,worker+0x100)
    m:write_u16(worker+0x100,0x4879);m:write_u32(worker+0x102,worker+0x200)
    m:write_u16(worker+0x106,0x4eb9);m:write_u32(worker+0x108,worker+0x220)
    m:write_u16(worker+0x10c,0x588f)
    m:write_u16(worker+0x10e,0x4ef9);m:write_u32(worker+0x110,restart)
    m:write_u32(worker+0x200,0x41424300);m:write_u16(worker+0x220,0xa06c)
    taps[#taps+1]=m:install_read_tap(worker+0x10e,worker+0x10f,'stage1_syscall_return',function()
     failcheck(function()
      assert(cpu.state.D0.value==3,'stage 1 native strlen result')
      assert(m:read_u32(0x28)==aline_handler,'stage 1 A-line vector replaced')
      assert(m:read_u32(0x24)==direct_usb_discover,'stage 1 trace vector replaced')
      assert((cpu.state.SR.value&0x8000)~=0,
       'stage 1 A-line returned successfully but cleared T; discovery hook is installed and inactive')
     end)
    end)
   end
   local sp=ram_top-0x2000
   for a=sp,sp+13 do m:write_u8(a,0)end
   m:write_u16(sp+8,0x2700);m:write_u32(sp+10,worker)
   cpu.state.SP.value=sp;cpu.state.PC.value=find_direct_flag
   phase='warm';return
  end
  if phase=='warm' and #applets>0 then
   startup_prompts()
   local complete=true
   for i=1,#applets do if not init_returns[i] then complete=false end end
   if preserve_restart_ram_mode==1 then complete=warm_init_returned end
   if complete then
    if not resident_checked then
     for a=resident_start,handler_end-1 do if (a<bootstrap_scratch_begin or a>=bootstrap_scratch_limit) and (a<trace_pc or a>=trace_pc+4) and (trace_owner_check_address==0 or a<trace_owner_check_address or a>=trace_owner_check_address+2) then assert(m:read_u8(a)==blob[a+1],'resident code changed during applet initialization')end end
     resident_checked=true
    end
    -- A saved T-clear input is now repaired by stage 2; it is not itself
    -- proof that the following application instruction runs untraced.
    assert(not first_untraced,'tracing lost during natural applet MSG_INIT startup')
    assert(m:read_u32(0x24)==direct_usb_trace_handler,'trace vector lost during applet initialization')
    if hook_after_init==0 and (not warm_booted or prompt_stable<3 or not (previous_prompt:match('^%s*$') or previous_prompt:find('Select a SmartApplet',1,true))) then return end
    if preserve_restart_ram_mode==1 then
     assert(next_init==1,'warm restart unexpectedly reran MSG_INIT')
     for a,v in pairs(retained_vectors)do assert(m:read_u32(a)==v,string.format('warm vector not restored %x got=%x expected=%x',a,m:read_u32(a),v))end
    end
    if not natural_reported then print(preserve_restart_ram_mode==1 and 'PASS RAM-preserving warm restart; MSG_INIT skipped; live exception vectors restored' or 'PASS natural MSG_INIT for all three applets; trace vector retained');natural_reported=true end
    -- Continue into the existing controlled syscall/USB-selector checks below.
   else return end
  end
  if phase=='warm' and discovered and initialized then
   if cpu.state.PC.value>=resident_start and cpu.state.PC.value<resident_end then return end
   assert(m:read_u32(0x24)==direct_usb_trace_handler,'trace vector lost during warm start')
   assert(discovery_pc>=expected_begin and discovery_pc<expected_begin+0x100,'discovery did not hand off at main header entry')
   if m:read_u32(0x28)~=aline_vector_hook or (cpu.state.SR.value&0x8000)==0 then return end
   if old_aline_vector_address~=0 then assert(m:read_u32(old_aline_vector_address)==aline_handler,'wrong chained A-line handler')end
   -- Two actual A06C strlen calls, with stack arguments and native RTS return.
   -- Then JMP to the unchanged ROM selector, where the trace sets its mode.
   local code=worker+0x100
   local words={0x4879,0,0,0x4eb9,0,0,0x588f,0x23c0,0,0,
                0x4879,0,0,0x4eb9,0,0,0x588f,0x23c0,0,0,0x4ef9,0,0}
   for i,w in ipairs(words)do m:write_u16(code+2*(i-1),w)end
   for _,o in ipairs({2,22})do m:write_u32(code+o,worker+0x200)end
   for _,o in ipairs({8,28})do m:write_u32(code+o,worker+0x220)end
   m:write_u32(code+16,worker+0x230);m:write_u32(code+36,worker+0x234)
   m:write_u32(code+42,expected_hook-6)
   m:write_u16(worker+0x220,0xa06c)
   m:write_u32(worker+0x200,0x41424300)
   m:write_u32(worker+0x230,0xffffffff);m:write_u32(worker+0x234,0xffffffff)
   m:write_u8(expected_mode,0)
   cpu.state.SR.value=0xa715;cpu.state.SP.value=ram_top-0x2000
   if stop_probe==1 then
    -- Isolate STOP's SR change from the separately diagnosed IRQ arbitration.
    m:write_u32(0xfffff304,0x00ffffff)
    m:write_u16(code-6,0x4e71)
    m:write_u16(code-4,0x4e72);m:write_u16(code-2,0x2000)
    code=code-6
   end
   cpu.state.PC.value=code;phase='syscalls';return
  end
  if phase=='syscalls' and hit then
   if expected_connect~=0 and not first_connect then return end
   assert(syscall_results and syscall_results[1]==3 and syscall_results[2]==3,'missing native strlen results at hook')
   assert(bridged>=2,'two traced dispatcher entries not observed')
   assert(stop_probe==0 or stop_observed,'STOP trace frame was not observed')
   assert(m:read_u32(0x24)==old_vector,'old trace vector not restored')
   assert(m:read_u32(0x28)==aline_handler,'A-line vector changed at shutdown')
   assert((cpu.state.SR.value&0x8000)==0,'T still set after hook')
   assert(m:read_u32(last_trace_pc_address)==expected_hook,'stage 2 final last-PC record')
   if warm_probe_mode==1 and restart_clear_mode==1 then
    assert(m:read_u32(0x3e0)==0x4b454550,'probe did not record clear interception')
    assert(m:read_u32(0x3ec)==native_clear_pc,'probe clear PC mismatch')
    assert(m:read_u32(0x3f4)==discovery_pc,'probe MainROM PC mismatch')
    if preserve_restart_ram_mode==1 and #applets>0 then
     assert(m:read_u32(0x3f0)==0x0d892675,'probe warm cookies changed before MainROM')
    elseif invalidate_warm_cookies==1 then assert(m:read_u32(0x3f0)==0,'probe cold cookies not recorded')end
    print(string.format('WARM_PROBE status=%08x initial=%08x applet_sentinel=%08x clear_pc=%08x main_cookies=%08x main_pc=%08x',m:read_u32(0x3e0),m:read_u32(0x3e4),m:read_u32(0x3e8),m:read_u32(0x3ec),m:read_u32(0x3f0),m:read_u32(0x3f4)))
   end
   if skip_return_pc_address~=0 then
    local r=m:read_u32(skip_return_pc_address)
    assert(r==native_lcd_return or (profile=='neo_3_01' and (r==0x4014d0 or r==0x4011f0)) or (profile=='neo_3_21' and (r==0x401650 or r==0x401252)),string.format('LCD trampoline return=%x',r))
    assert(m:read_u16(trace_owner_check_address)==0x4e73,'steady trace fast path not installed')
   end
   for a=resident_start,handler_end-1 do if (a<bootstrap_scratch_begin or a>=bootstrap_scratch_limit) and (a<trace_pc or a>=trace_pc+4) and (trace_owner_check_address==0 or a<trace_owner_check_address or a>=trace_owner_check_address+2) then assert(m:read_u8(a)==blob[a+1],'resident code overwritten')end end
   print(string.format('PASS %s trace-only full_upload=%d: warm discovery; two native A06C calls returned 3, traced stock dispatch entries=%d; mode=1 after USB clear at %x; T cleared and old vector restored',profile,full_upload,bridged,expected_hook))
   machine:exit()
  end
 end)
 if not ok then print(string.format('FAIL %s last_trace_PC=%x last_trace_opcode=%04x SR=%04x vector9=%x vector10=%x mode=%d',tostring(err),last_trace_pc,m:read_u16(last_trace_pc),cpu.state.SR.value,m:read_u32(0x24),m:read_u32(0x28),m:read_u8(expected_mode)));machine:exit()end
end)
'''

if args.handler_case:
    LUA=(HERE/'trace-fast-case.lua').read_text()

for record, profile in zip(inventory, profiles):
    name = record['name']
    if args.variant and name != args.variant:
        continue
    out = OUT/name
    out.mkdir()
    system = (ROOT/record['path']).read_bytes()
    small = (ROOT/profile['small']).read_bytes()
    assert hashlib.sha256(system).hexdigest() == record['sha256']
    if profile['small_sha']:
        assert hashlib.sha256(small).hexdigest() == profile['small_sha']
    else:
        raise AssertionError('Older Neo SmallROM digest must be pinned before running')
    if args.restart_clear:
        clear={'as3000':0x2262,'neo_3_01':0x16f2,'neo_3_21':0x1872}[name]
        assert small[clear-6:clear]==bytes.fromhex('387c04186002'),('clear prelude',name,small[clear-6:clear].hex())
    base = int.from_bytes(system[0x50:0x54], 'big')
    length = int.from_bytes(system[0x54:0x58], 'big')
    assert base == record['base']
    hook_offset = profile['hook']-base
    assert system[hook_offset-2:hook_offset+2] == bytes.fromhex('70001039')
    mode = int.from_bytes(system[hook_offset+2:hook_offset+6], 'big')
    clears = [i for i in range(0, hook_offset-2, 2) if system[i:i+6] == bytes.fromhex('4239')+mode.to_bytes(4, 'big')]
    assert len(clears) == 1
    early_hook = base+clears[0]+6
    tail = [i for i in range(0, length-11, 2) if system[i:i+2] == bytes.fromhex('21fc')
            and system[i+6:i+12] == bytes.fromhex('011870004e75')]
    assert len(tail) == 1 and base+tail[0]+10 == profile['stop']
    if 'lcd_fingerprint_check' in symbols:
        matches=[i for i in range(0,len(small)-10,2)
                 if small[i:i+2]==bytes.fromhex('4eb9') and small[i+6:i+10]==bytes.fromhex('588f4eb9')]
        assert len(matches)==1,('stock LCD caller fingerprint is not unique',name,matches)
        target=int.from_bytes(small[matches[0]+2:matches[0]+6],'big')
        assert target==(0x400644 if name=='as3000' else 0x4007c0),('stock LCD caller target',name,target)
    if args.lcd_fixture:
        small=bytearray(small)
        # Relocated function and caller, deliberately away from stock PCs.
        small[0x3900:0x3910]=bytes.fromhex('42a74eb900403960588f4eb900403980')
        small[0x3960:0x3962]=bytes.fromhex('4e75')
        if args.lcd_fixture=='bad_following':small[0x3908:0x390a]=bytes.fromhex('508f')
        if args.lcd_fixture=='bad_call':small[0x3902:0x3904]=bytes.fromhex('4e71')
        if args.lcd_fixture=='wrong_target':small[0x3904:0x3908]=(0x403962).to_bytes(4,'big')
    driver = profile['driver']
    roms = out/'roms'/driver
    nvram = out/'nvram'/driver
    cfg = out/'cfg'
    for path in (roms, nvram, cfg):
        path.mkdir(parents=True)
    flash = bytearray(b'\xff'*(0x100000 if driver == 'asma3k' else 0x400000))
    flash[:len(small)] = small
    cursor = 0
    for pos in range(0x50, 0x70, 8):
        address = int.from_bytes(system[pos:pos+4], 'big')
        size = int.from_bytes(system[pos+4:pos+8], 'big')
        if not address and not size:
            break
        extent = (size+1023)&~1023 if name == 'neo_3_21' else size
        flash[address-0x400000:address-0x400000+extent] = system[cursor:cursor+extent]
        cursor += extent
    applets = []
    if args.applets:
        assert system[0x78aa:0x78ba] == bytes.fromhex('486f001442a74878001820524e904fef')
        offset = 0x8000
        for filename in ('DebugTool', 'MicroPython', 'AlphaWordPlus'):
            image = (args.applets / (filename+'.OS3KApp')).read_bytes()
            assert image[:4] == bytes.fromhex('c0ffeead')
            assert int.from_bytes(image[4:8], 'big') == len(image)
            assert image[-4:] == bytes.fromhex('cafefeed'), image[-4:].hex()
            assert offset+len(image)<=base-0x400000
            flash[offset:offset+len(image)] = image
            entry = int.from_bytes(image[0x84:0x88], 'big')
            assert 0x94<=entry<len(image)-4
            applets.append(dict(name=filename, base=0x400000+offset,
                                limit=0x400000+offset+len(image), entry=0x400000+offset+entry))
            print(f'APPLET {filename} flash={0x400000+offset:x} entry={0x400000+offset+entry:x} sha256={hashlib.sha256(image).hexdigest()}', flush=True)
            offset += len(image)
    if driver == 'asma3k':
        (roms/'smallos3krom.os3kos').write_bytes(small)
        (roms/'os3krom.os3kos').write_bytes(system)
        # AS3000 shared uint16_t flash NVRAM is serialized in host word order.
        swapped = bytearray(len(flash))
        swapped[0::2], swapped[1::2] = flash[1::2], flash[0::2]
        (nvram/'flash').write_bytes(swapped)
        executable = ROOT/'mame/mame'
    else:
        loader = ROOT/'Ghidra/Alphasmart Neo/SmartApplets'
        for filename in ('smallos3kneorom.os3kos', 'os3kneorom.os3kos'):
            shutil.copyfile(loader/filename, roms/filename)
        (nvram/'flashnv').write_bytes(flash)
        (cfg/'asneo.cfg').write_text('<mameconfig version="10"><system name="asneo"><input><port tag=":NOR_PROFILE" type="CONFIG" mask="1" defvalue="0" value="1" /></input></system></mameconfig>')
        executable = ROOT/'mame/neodiag'
    ram_top = int.from_bytes(small[:4], 'big')+16
    definitions = dict(symbols, warm_probe_mode=int(bool(symbols.get('warm_probe'))), warm_probe_record=symbols.get('warm_probe_record',0), restart_clear_mode=int(args.restart_clear), invalidate_warm_cookies=int(args.invalidate_warm_cookies), preserve_restart_ram_mode=int(bool(symbols.get('preserve_restart_ram')) and not args.invalidate_warm_cookies), profile_startup=int(args.profile_startup), bootstrap_scratch_begin=symbols.get('bootstrap_scratch_start',0), bootstrap_scratch_limit=symbols.get('bootstrap_scratch_end',0), profile_lcd=int(args.profile_lcd), last_trace_pc_address=symbols['last_trace_pc'], full_upload=int(args.full_upload), discovery_syscall=int(args.discovery_syscall), hook_after_init=int(args.hook_after_init), exception_log=int(args.exception_log), stop_probe=int(args.stop_before_syscalls), expected_begin=base, expected_end=base+length,
                       expected_hook=early_hook, expected_mode=mode, expected_connect=0x4e5910 if name=='as3000' else 0, expected_stop=profile['stop'], handler_end=symbols.get('resident_code_end',symbols['trace_pc']),
                       aline_vector_hook=symbols.get('direct_usb_aline_handler',{'as3000':0x4d12d4,'neo_3_01':0x5d5320,'neo_3_21':0x426768}[name]),
                       trace_entry_save_bytes=0 if 'old_aline_vector' in symbols else 4,
                       trace_owner_check_address=symbols.get('trace_owner_check',0),
                       lcd_expected_match=int(not args.lcd_fixture or args.lcd_fixture=='relocated'), lcd_invalid_return=int(args.lcd_fixture in ('invalid_return','odd_return')), lcd_test_return=0x400083 if args.lcd_fixture=='odd_return' else 0xdeadbeee if args.lcd_fixture=='invalid_return' else 0,
                       skip_return_pc_address=symbols.get('skip_return_pc',0),
                       skip_return_entry=symbols.get('direct_usb_skip_return',0),
                       skip_call_return=symbols.get('direct_usb_skip_call_return',0),
                       skip_resume_return=symbols.get('direct_usb_skip_resume_return',0),
                       clear_return=symbols.get('direct_usb_clear_return',0), abort_return=symbols.get('direct_usb_abort_return',symbols['direct_usb_discover_return']),
                       restart_transfer=({'as3000':0x402262,'neo_3_01':0x4016f2,'neo_3_21':0x401872}[name]-6) if args.restart_clear else profile['restart'],
                       native_clear_pc={'as3000':0x402262,'neo_3_01':0x4016f2,'neo_3_21':0x401872}[name],
                       native_lcd_pc=0x403960 if args.lcd_fixture else 0x400644 if name=='as3000' else 0x4007c0,
                       native_lcd_return=0x403908 if args.lcd_fixture else {'as3000':0x400a98,'neo_3_01':0x4011e8,'neo_3_21':0x40124a}[name],
                       old_aline_vector_address=symbols.get('old_aline_vector',0), aline_wrapper_return=symbols.get('direct_usb_aline_return',0),
                       aline_handler={'as3000':0x4d12d4,'neo_3_01':0x5d5320,'neo_3_21':0x426768}[name], restart=profile['restart'], ram_top=ram_top, worker=ram_top-0x10000)
    script = 'local profile='+json.dumps(name)+'\nlocal handler_case='+(json.dumps(args.handler_case) if args.handler_case else 'nil')+'\n'
    script += 'local applets={' + ','.join('{name='+json.dumps(a['name'])+f",base={a['base']},limit={a['limit']},entry={a['entry']}"+'}' for a in applets) + '}\n'
    script += '\n'.join(f'local {key}={value}' for key, value in definitions.items())+'\n'
    script += 'local blob={'+','.join(map(str, blob))+'}\n'+LUA
    (out/'probe.lua').write_text(script)
    debug_args=[]
    if args.exception_log or args.handler_case:
        (out/'start.cmd').write_text('g\n')
        debug_args=['-debug', '-debugger', 'none', '-debugscript', str(out/'start.cmd'), '-log']
    with (out/'mame.log').open('w') as log:
        run([executable, driver, *debug_args, '-rompath', str(out/'roms')+';'+str(ROOT/'mame/roms'),
             '-nvram_directory', out/'nvram', '-cfg_directory', cfg,
             '-video', 'none', '-sound', 'none', '-nothrottle', '-skip_gameinfo',
             '-autoboot_delay', '0', '-autoboot_script', out/'probe.lua', '-seconds_to_run', '40'],
            stdout=log, stderr=subprocess.STDOUT,
            env={**os.environ, 'SDL_VIDEODRIVER': 'dummy'}, cwd=out, timeout=300 if args.applets else 90)
    log = (out/'mame.log').read_text(errors='backslashreplace')
    if args.handler_case:
        import re
        error_text=(out/'error.log').read_text(errors='replace')
        match=re.search(r'HANDLER ([0-9A-F ]+)',error_text)
        assert match, log[-2000:]+error_text[-2000:]
        values=[int(v,16) for v in match[1].split()]
        assert len(values)==30,values
        extra_case=args.handler_case.startswith('fast_clear') or args.handler_case in ('stage2_steady','lcd_skip','lcd_return')
        expected_pc=dict(ram=ram_top-0x10000,smallrom=profile['restart'],trailer=base+length-0x20,
                         header_miss=base+0x10080,header_match=base+0x80,
                         range_abort=0x600000,budget_abort=ram_top-0x10000,
                         stage2_normal=ram_top-0x10000,stage2_rearm=ram_top-0x10000,
                         stage2_install=ram_top-0x10000,stage2_replace=ram_top-0x10000,stage2_uninitialized=ram_top-0x10000,stage2_readback=ram_top-0x10000,
                         aline_traced=ram_top-0x10000,aline_untraced=ram_top-0x10000,
                         stage2_steady=ram_top-0x10000,lcd_skip=definitions['native_lcd_pc'],lcd_return=definitions['native_lcd_return'],
                         fast_clear=definitions['native_clear_pc'],fast_clear_x0=definitions['native_clear_pc'],
                         fast_clear_reject=profile['restart'],fast_clear_midloop=definitions['native_clear_pc'])[args.handler_case]
        abort=args.handler_case in ('range_abort','budget_abort')
        wrapper=args.handler_case.startswith('aline_')
        assert values[0]==ram_top-0x2000-(6 if wrapper or args.handler_case=='lcd_return' else 0),values
        assert values[1:9]==[0x11000000+i*0x10101 for i in range(8)],values
        aregs=[0x22000000+i*0x10101 for i in range(7)]
        if args.handler_case.startswith('fast_clear'):
            aregs[4]=ram_top-0x10010 if args.handler_case in ('fast_clear','fast_clear_x0') else 0x41c if args.handler_case=='fast_clear_midloop' else 0x418
        assert values[9:16]==aregs,values
        expected_sr=0x2715 if abort or args.handler_case=='aline_untraced' or (args.handler_case=='lcd_skip' and definitions['lcd_expected_match']) else 0xa714 if args.handler_case=='fast_clear' else 0xa704 if args.handler_case=='fast_clear_x0' else 0xa715
        assert values[16]==expected_sr,values
        assert values[17]==(definitions['aline_handler'] if wrapper else expected_pc+10 if args.handler_case in ('fast_clear','fast_clear_x0') else expected_pc),values
        assert values[18]==(3 if args.handler_case.startswith('stage2_') or wrapper or args.handler_case=='lcd_return' else 0 if args.handler_case=='budget_abort' else 2),values
        expected_vector=0x41414140 if abort else symbols['direct_usb_trace_handler'] if args.handler_case=='header_match' else 0x22222220
        assert values[19]==expected_vector and values[20]==(0 if wrapper or args.handler_case=='lcd_return' else expected_pc),values
        if old_aline:=symbols.get('old_aline_vector'):
            hook=symbols['direct_usb_aline_handler']
            if args.handler_case in ('stage2_normal','stage2_rearm'):assert values[24]==hook,values
            if args.handler_case in ('stage2_install','stage2_replace'):
                assert values[24:26]==[hook,definitions['aline_handler'] if args.handler_case=='stage2_install' else 0x33333330],values
            if args.handler_case=='stage2_uninitialized':assert values[24:26]==[0,0],values
            if args.handler_case=='stage2_readback':assert values[24:26]==[definitions['aline_handler'],0],values
            if wrapper:
                assert values[24:26]==[hook,definitions['aline_handler']],values
                assert values[26:28]==[0x2715 if args.handler_case=='aline_untraced' else 0xa715,expected_pc],values
        if args.handler_case=='stage2_steady' or (wrapper and symbols.get('skip_return_pc')):assert values[29]==0x4e73,values
        if args.handler_case=='lcd_skip' and definitions['lcd_expected_match']:
            assert values[28]==definitions['native_lcd_return'],values
            assert (values[26]<<16)|(values[27]>>16)==definitions['skip_return_entry'],values
        if args.handler_case=='lcd_skip' and not definitions['lcd_expected_match']:
            assert values[28]==0,values
            assert (values[26]<<16)|(values[27]>>16)==(definitions['lcd_test_return'] if definitions['lcd_invalid_return'] else definitions['native_lcd_return']),values
        if args.handler_case=='lcd_return':assert values[28]==expected_pc,values
        if args.handler_case.startswith('fast_clear'):
            data=(out/'clear.bin').read_bytes();limit=ram_top-0x10010
            assert len(data)==limit+16-0x400
            if args.handler_case in ('fast_clear','fast_clear_x0'):
                expected=b'Z'*len(data) if symbols.get('preserve_restart_ram') else b'Z'*24+b'\0'*(limit-0x418)+b'Z'*16
                assert data==expected,'clear/preserve contents and boundaries'
                if symbols.get('warm_probe'):
                    assert (out/'probe.bin').read_bytes()==b'KEEP'+b'Z'*8+expected_pc.to_bytes(4,'big')+bytes(8),'probe snapshot'
            else:assert data==b'Z'*len(data),'rejected clear changed RAM'
        if args.handler_case=='header_match':assert values[21:23]==[early_hook,mode],values
        print(f'PASS {name} {args.handler_case}: all D/A registers, SP, saved SR/PC, budget, vector and 3FC; handler cycles before RTE={values[23]}',flush=True)
        continue
    if args.exception_log:
        error_log=(out/'error.log').read_text(errors='backslashreplace')
        events = error_log.replace('EXCEPTION vector=', '\nEXCEPTION vector=').splitlines()
        print('EXCEPTION LOG:\n' + '\n'.join(line for line in events if line.startswith('EXCEPTION vector='))[-6000:], flush=True)
    print(name, log[-3000:], flush=True)
    assert f'PASS {name} trace-only' in log
    assert 'FAIL ' not in log

if temporary:
    temporary.cleanup()
