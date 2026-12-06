io.stdout:setvbuf('no')
-- MAME re-runs autoboot scripts after soft reset; keep one observer/fixture.
if _G.ram_roundtrip_active then return end
_G.ram_roundtrip_active=true
local machine=manager.machine;local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local frame=0
local function field(col,mask)
 for _,f in pairs(machine.ioport.ports[':COL.'..col].fields)do if f.mask==mask then return f end end
 error('missing key')
end
local function lcd()
 local t={}
 for _,tag in ipairs({':ks0066_0',':ks0066_1'})do
  local ram=emu.item(machine.devices[tag].items['0/m_ddram'])
  t[#t+1]=ram:read_block(0,40);t[#t+1]=ram:read_block(0x40,40)
 end
 local map={[0]='g',[1]='y',[2]='p',[3]='q'}
 return (table.concat(t,'\n'):gsub('.',function(c)return map[c:byte()]or c end))
end

local function bytes(a,n)local t={};for i=0,n-1 do t[#t+1]=string.char(m:read_u8(a+i))end;return table.concat(t)end
local function put(a,s)for i=1,#s do m:write_u8(a+i-1,s:byte(i))end;m:write_u8(a+#s,0)end
local function snapshot(label)
 local f=assert(io.open(label..'.ram','wb'));f:write(bytes(0,0x40000));f:close()
 local f=assert(io.open(label..'.lcd','wb'))
 for _,tag in ipairs({':ks0066_0',':ks0066_1'})do f:write(emu.item(machine.devices[tag].items['0/m_ddram']):read_block(0,128))end
 f:close();print('SNAPSHOT '..label)
end
local function wait(fn,label,limit)
 local deadline=frame+(limit or 250)
 repeat if fn()then return end;assert(frame<deadline,'timeout '..label..string.format(' PC=%x SP=%x current=%x SR=%x A5=%x',cpu.state.PC.value,cpu.state.SP.value,m:read_u32(0x3442),cpu.state.SR.value,cpu.state.A5.value));coroutine.yield()until false
end
local function stable(label)
 local prior=nil;local count=0
 wait(function()
  local screen=lcd();local pc=cpu.state.PC.value
  if screen==prior and (pc>=0x4d1200 and pc<0x4d1300 or pc>=0x4ce900 and pc<0x4ceb00)then count=count+1 else count=0 end
  prior=screen;return count>=3
 end,label)
end
local function post(s)
 machine.natkeyboard:post(s)
 wait(function()return not machine.natkeyboard.is_posting end,'keyboard delivery')
end
local password=false;local checks=0;local released=0;local updater=false;local connected=false
local console_index=0
local function observe()
 local log=machine.debugger.consolelog
 for i=console_index+1,#log do
  local line=log[i]or ''
  if line:match('^RT ')then print('OBSERVER '..line)end
  if line:find('PW ENTRY',1,true)then password=true end
  local index,result=line:match('PW CHECK (%x+) (%x+)')
  if index then
   assert(tonumber(index,16)==checks and tonumber(result,16)~=0,'native password comparison')
   checks=checks+1;print('PASSWORD CHECK '..checks)
  end
  if line:find('PW RELEASE',1,true)then released=released+1 end
  if line:find('PW UPDATER',1,true)then updater=true end
  if line:find('PW CONNECTED',1,true)then connected=true end
 end
 console_index=#log
end
local function signal(name)local f=assert(io.open(name,'w'));f:close()end
local function exists(name)local f=io.open(name,'r');if f then f:close();return true end;return false end
-- The workspace AS3000 flash share is read-only and does not model NOR ID
-- mode. Model only command-driven identification for the stock Intel branch;
-- no ROM byte is changed and no backing flash write/erase is implemented.
local hardware_taps={}
local function install_nor_fixture()
local nor_id=false;local nor_identified=false
hardware_taps[#hardware_taps+1]=m:install_write_tap(0x400000,0x400001,'roundtrip_nor_command',function(offset,data,mask)
 local command=(mask&0xff00)~=0 and ((data>>8)&255)or(data&255)
 if command==0x90 then nor_id=true elseif command==0xff or command==0xf0 then nor_id=false end
end)
hardware_taps[#hardware_taps+1]=m:install_read_tap(0x400000,0x400003,'roundtrip_nor_identity',function(offset,data,mask)
 if nor_id then
  assert((m:read_u8(0xfffff110)&0x80)==0,'NOR command while write protected')
  if not nor_identified then nor_identified=true;print('HARDWARE FIXTURE accepted Intel NOR ID 89998999')end
  return 0x8999
 end
end)
end
local main=coroutine.create(function()
 if seed_only then
  local f=assert(io.open('seed.ram','rb'));local seed=f:read('a');f:close();assert(#seed==0x40000)
  for i=1,#seed do m:write_u8(i-1,seed:byte(i))end
  wait(function()return lcd():find(file3_prefix,1,true)and cpu.state.PC.value>=0x4c0000 end,'seed native foreground',1000)
  stable('seed editor ready')
 else
 wait(function()return lcd():find('N for no',1,true)end,'cold confirmation');post('y')
 wait(function()return lcd():find('to restart...',1,true)end,'restart confirmation');post('\r')
 wait(function()return m:read_u32(0x354e)>0x30000 and m:read_u32(0x3446)==0x1282 and lcd()==string.rep(' ',40)..'\n'..string.rep(' ',40)..'\n'..string.rep(' ',40)..'\n'..string.rep(' ',40)end,'AlphaWord ready',600)
 signal('load-ready')
 wait(function()return exists('loaded')end,'host uploads and verified raw readback',100000)
 wait(function()return exists('detached')end,'host cable detach',2000)
 wait(function()return not lcd():find('Connected to',1,true)and m:read_u32(0x3442)>=0x108a and m:read_u32(0x3442)<=m:read_u32(0x3446)end,'native return from USB',2000)
 stable('editor ready after USB');snapshot('after-load')
 field(10,1):set_value(1)
 wait(function()return m:read_u32(0x3442)==0x111a end,'open File 3')
 field(10,1):clear_value();stable('File 3 rendered')
 assert(lcd():find(file3_prefix,1,true),'known File 3 text visible in controller RAM')
 end
 snapshot('before-reset')
 local chord={field(14,0x40),field(0,0x40),field(2,0x40),field(3,0x80)}
 password=false;checks=0;released=0;updater=false
 for _,k in ipairs(chord)do k:set_value(1)end
 machine.debugger:command('temp0=0;temp1=0;temp2=0')
 machine.debugger:command('bpset 400b5a,1,{printf "PW ENTRY";g}')
 machine.debugger:command('bpset 400bb2,1,{printf "PW CHECK %x %x",d7,d0;g}')
 machine.debugger:command('bpset 400b98,d0==0 && temp0==0,{temp0=1;printf "PW RELEASE";g}')
 machine.debugger:command('bpset 402156,temp1==0,{temp1=1;printf "PW UPDATER";g}')
 machine.debugger:command('bpset 400fd4,temp2==0,{temp2=1;printf "PW CONNECTED";g}')
 machine.debugger:command('bpset c,1,{printf "RT BUS ENTER %x",sp;g}')
 machine.debugger:command('bpset 22,1,{printf "RT SEARCH %x",sp;g}')
 machine.debugger:command('bpset 134,1,{printf "RT DUMP DIRECT %x",sp;g}')
 machine.debugger:command('bpset cf0,1,{printf "RT FAULT SITE %x",a1;g}')
 machine.debugger:command('bpset 12c,1,{printf "RT DUMP REJECT %x",sp;g}')
 machine:soft_reset()
 wait(function()return password end,'power-on chord recognized')
 for _,k in ipairs(chord)do k:clear_value()end
 wait(function()return released>0 end,'password key release')
 snapshot('password')
 for i,k in ipairs({field(10,8),field(13,8),field(15,0x80),field(0,8),field(10,8)})do
  local before=released;k:set_value(1)
  wait(function()return checks==i end,'password key '..i)
  k:clear_value();machine.debugger:command('temp0=0')
  if i<5 then wait(function()return released>before end,'password release '..i)end
 end
 wait(function()return updater and lcd():find('Waiting for USB',1,true)end,'SmallROM updater waiting')
 assert(checks==5,'five native password checks')
 snapshot('smallrom')
 signal('smallrom-ready')
 wait(function()return connected end,'native USB initialization after cable attach',2000)
 assert(m:read_u32(0x1432)==0xc1c and m:read_u8(0x141f)==1,'SmallROM USB initialized')
 snapshot('connected');install_nor_fixture();signal('usb-initialized')
 wait(function()return exists('dump-complete')end,'complete 256 KiB USB RAM stream',300000)
 snapshot('after-dump');print('PASS AS3000 upload/capture round trip');machine:exit()
end)
emu.register_frame_done(function()
 frame=frame+1;observe()
 if exists('payload-probe')and not exists('payload-probed')then
  snapshot('payload-uploaded')
  print(string.format('PAYLOAD vector=%x receive=%x SCR=%x mapCount=%x',m:read_u32(8),m:read_u32(0x1458),m:read_u8(0xfffff000),m:read_u8(0x1c94)))
  signal('payload-probed')
 end
 if exists('host-error')then print(string.format('FAIL round trip host transport PC=%x SP=%x remaining=%x cursor=%x',cpu.state.PC.value,cpu.state.SP.value,m:read_u32(0x1422),m:read_u32(0x1426)));machine:exit();return end
 local ok,err=coroutine.resume(main)
 if not ok then print('FAIL round trip '..tostring(err));print('LCD '..lcd());machine:exit()end
end)
