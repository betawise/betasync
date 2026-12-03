io.stdout:setvbuf('no')
local machine=manager.machine;local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local phase='cold';local frame=0;local taps={};local seen={}
local lcd=neo and dofile(lcd_module) or nil
local held
local stable,last=0,'';local bootstep=0;local answered={};local previous=''
local function event(s)
 print(s)
end
for name,address in pairs(call_audit and {} or points)do
 if name~='after_clear' then
  machine.debugger:command(string.format('bpset %x,1,{tracelog "POINT '..name..' pc=%%X sp=%%X ret=%%X SR=%%X\\n",pc,sp,d@sp,sr;g}',address))
 end
end
if neo then
 -- Original cable classification reads PF6/PF7 and PG1 after driving the
 -- identification pins. Supply USB-present and alternate-cable-absent inputs.
 -- The existing board model otherwise returns all ones for these ports.
 taps[#taps+1]=m:install_read_tap(0xfffff428,0xfffff429,'connected_pf6',function(offset,data,mask)
  local result=phase=='warm' and ((data&0xff3f)|0x40) or (data&0xff3f)
  if not seen['pf'..phase] then seen['pf'..phase]=true;event(string.format('PF TAP width=%d offset=%x data=%x mask=%x result=%x',m.data_width,offset,data,mask,result))end
  return result
 end)
 taps[#taps+1]=m:install_read_tap(0xfffff448,0xfffff449,'no_other_cable_pg1',function(offset,data,mask)return data&0xfffd end)
end
local function prompts()
 if neo then
  -- Same bounded native-input boot path used by WriterHarness: fingerprint
  -- LCD controller RAM locally; no screen-content acceptance assertion.
  local sig=lcd.refresh()
  if sig==last then stable=stable+1 else last=sig;stable=0 end
  if held and stable>=3 then held:clear_value();held=nil end
  local pc=cpu.state.PC.value
  local polling=(pc>=0x423000 and pc<0x424000) or (pc>=0x5d4f00 and pc<0x5d5300)
  if polling and stable>=3 and not held and bootstep<2 and sig~=previous then
   local name=bootstep==0 and 'Y' or 'Enter'
   for row=0,15 do for _,f in pairs(machine.ioport.ports[':ROW'..row].fields)do
    if f.name:sub(1,#name+2)==name..' [' then held=f;f:set_value(1) end
   end end
   assert(held,'missing native key '..name);previous=sig;bootstep=bootstep+1
   event('NATIVE BOOT KEY '..name)
  end
  if frame%120==0 then event(string.format('BOOT %s pc=%x step=%d',phase,pc,bootstep))end
  return
 end
 local rows={}
 for _,tag in ipairs({':ks0066_0',':ks0066_1'})do
  local d=emu.item(machine.devices[tag].items['0/m_ddram'])
  for _,offset in ipairs({0,64})do rows[#rows+1]=d:read_block(offset,40)end
 end
 local text=table.concat(rows,'\n'):gsub('.',function(c)return ({[0]='g',[1]='y',[2]='p',[3]='q'})[c:byte()]or c end)
 if text==previous then stable=stable+1 else previous=text;stable=0;event('LCD '..text)end
 if stable~=3 or answered[phase..text]then return end
 local key
 if text:find('lithium backup battery',1,true)then key='y'
 elseif text:find('Press the enter',1,true)or text:find('(Press a key to continue)',1,true)then key='\r'end
 if key then machine.natkeyboard:post(key);answered[phase..text]=true end
end
-- Cold boot only prepares fresh disposable state; capture starts at warm restart.
emu.register_frame_done(function()
 frame=frame+1
 if frame>2400 then
  event(string.format('DEADLINE phase=%s pc=%x cookie=%x',phase,cpu.state.PC.value,m:read_u16(cookie)))
  machine.debugger:command('trace off');machine:exit();return
 end
 if phase=='cold' and m:read_u16(cookie)==0x2675 and m:read_u16(cookie-4)==0x2675 then phase='restart_pending' end
 if phase=='restart_pending' then
  local ready=assert(io.open('ready','w'));ready:write('cold prepared');ready:close()
  local f=io.open('attached','r');if not f then return end;f:close()
  machine.debugger:command('trace off')
  if call_audit then
   local commands=assert(io.open('call-sites.cmd','r'))
   for command in commands:lines()do machine.debugger:command(command)end;commands:close()
   taps[#taps+1]=m:install_write_tap(0,ram_top-1,'audit_stack_writes',function(offset,data,mask)
    local sp=cpu.state.SP.value
    if phase=='warm' and offset>=sp-8 and offset<ram_top then
     machine.debugger:command(string.format('logerror "WRITE %X %X %X %X %X\\n"',offset,data,mask,cpu.state.CURPC.value,sp))
    end
   end)
   -- Capture every actually installed exception target, including IRQ/A-line.
   local handlers={}
   for vector=2,71 do
    local target=m:read_u32(vector*4)
    if (vector<=47 or vector>=64) and target>=0x400000 and target<0x800000 then
     if not handlers[target] then
      handlers[target]=true
      machine.debugger:command(string.format('bpset %x,1,{logerror "EXC %X %%X %%X %%X\\n",sp,w@sp,d@(sp+2);g}',target,target))
     end
    end
   end
  else
   machine.debugger:command('trace warm.trace')
  machine.debugger:command(string.format('bpset %x,1,{tracelog "OMIT pure clock wait\\n";trace off;g}',wait_enter))
  machine.debugger:command(string.format('bpset %x,1,{trace >>warm.trace;tracelog "RESUME after clock wait\\n";g}',wait_exit))
  end
  if not call_audit then machine.debugger:command(string.format('bpset %x,1,{tracelog "AFTER_CLEAR pc=%%X sp=%%X SR=%%X\\n",pc,sp,sr;save hit.bin,0,4;trace off;g}',points.after_clear)) end
  -- Reproduce the SmallROM warm continuation with initialized disposable RAM.
  -- Clear only the MSG_INIT cookie, then run every normal firmware branch.
  m:write_u16(cookie,0);cpu.state.SR.value=0x2700;cpu.state.SP.value=ram_top-16;cpu.state.PC.value=restart
  -- The native fresh-RAM reboot removes memory taps; reinstall them here.
  phase='warm';for _,tap in ipairs(taps)do tap:reinstall()end;event('WARM SmallROM restart; MSG_INIT cookie cleared; guest T off')
 end
 local hit=io.open('hit.bin','rb')
 if hit then hit:close();local f=assert(io.open('result.json','w'));f:write('{"reached":true,"phase":"warm"}\n');f:close();event('REACHED warm initial USB clear');machine:exit();return end
 prompts()
end)
