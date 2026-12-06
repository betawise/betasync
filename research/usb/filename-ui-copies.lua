-- MAME re-runs autoboot scripts after soft reset; keep one observer/fixture.
if _G.filename_ui_copy_active then return end
_G.filename_ui_copy_active=true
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

local function cursor_flags()
 local parts={}
 for _,tag in ipairs({':ks0066_0',':ks0066_1'})do
  for _,name in ipairs({'m_ac','m_cursor_on','m_blink_on'})do
   parts[#parts+1]=emu.item(machine.devices[tag].items['0/'..name]):read(0)
  end
 end
 return table.concat(parts,',')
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
local code,stack,input=0x36000,0x34000,0x38000
local function call(slot,args)
 m:write_u16(code,0x4eb9);m:write_u32(code+2,code+16);m:write_u16(code+6,0x60fe)
 m:write_u16(code+16,0xa000+slot*4);m:write_u16(code+18,0x4e75)
 for i,v in ipairs(args)do m:write_u32(stack+(i-1)*4,v)end
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code
 wait(function()return cpu.state.PC.value==code+6 or cpu.state.PC.value==code+8 end,'syscall '..slot)
 assert(cpu.state.SP.value==stack,'balanced stack')
 local result=cpu.state.D0.value;assert(result<0x80000000 or slot==112 and result==0xffffffff,'native error '..string.format('%x',result));return result
end
local password=false;local checks=0;local released=0;local updater=false;local connected=false
local console_index=0
local function observe()
 local log=machine.debugger.consolelog
 for i=console_index+1,#log do
  local line=log[i]or ''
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
local main=coroutine.create(function()
 wait(function()return lcd():find('N for no',1,true)end,'cold confirmation');post('y')
 wait(function()return lcd():find('to restart...',1,true)end,'restart confirmation');post('\r')
 wait(function()return m:read_u32(0x354e)>0x30000 and m:read_u32(0x3446)==0x1282 and lcd()==string.rep(' ',40)..'\n'..string.rep(' ',40)..'\n'..string.rep(' ',40)..'\n'..string.rep(' ',40)end,'AlphaWord editor ready',600)
 print('READY AlphaWord')
 field(6,0x10):set_value(1)
 wait(function()return lcd():find('Select a SmartApplet',1,true)end,'leave AlphaWord before preparation')
 field(6,0x10):clear_value();stable('initial applet chooser ready')
 wait(function()return cpu.state.PC.value==0x4d12c4 and (cpu.state.SR.value&0x700)==0 end,'unmasked firmware boundary')
 local regs={'D0','D1','D2','D3','D4','D5','D6','D7','A0','A1','A2','A3','A4','A5','A6','SP','PC','SR'}
 local saved={};for _,r in ipairs(regs)do saved[r]=cpu.state[r].value end
 print(string.format('BOUNDARY SR=%x SP=%x CURPC=%x',saved.SR,saved.SP,cpu.state.CURPC.value))
 -- The 68000 exports its prefetched PC two bytes beyond the post-STOP RTS.
 -- Resume the actual next instruction, not the exported prefetch address.
 assert(m:read_u32(0x4d12be)==0x4e722000 and m:read_u16(0x4d12c2)==0x4e75,'reviewed sleep boundary')
 saved.PC=0x4d12c2
 local scratch={};for _,range in ipairs({{0x36000,32},{0x38000,512},{0x33000,0x1100}})do scratch[#scratch+1]={range[1],bytes(range[1],range[2])}end
 local previous=call(112,{1,0})
 local oldfloor=m:read_u32(0x354e)
 call(115,{});call(110,{0xfffffffc})
 m:write_u32(0x354e,0x30000)
 for i,name in ipairs(names)do
  put(input,name)
  if i<=8 then assert(call(124,{i,input,1})~=0,'rename original')
  else assert(call(122,{0,input,512,512})==i,'create ID')end
  assert(bytes(0x1042+i*72+52,16)==name..'\0','inline name')
  local n=100+i*3
  for j=0,n-1 do m:write_u8(input+j,65+(i+j)%26)end
  assert(call(102,{i,input,n,1})==n,'write payload')
  local entry=0x1042+i*72
  assert(m:read_u32(entry)+m:read_u32(entry+12)<=0x30000,'fixture allocation bounds '..i)
 end
 -- Bind selected file to F1 using original tag service, then let AlphaWord open it.
 local target=tonumber(scenario:match('%d+'))or 13

 call(115,{});m:write_u32(0x355c,previous)
 m:write_u32(0x354e,oldfloor)
 for _,r in ipairs(scratch)do for i=1,#r[2]do m:write_u8(r[1]+i-1,r[2]:byte(i))end end
 for _,r in ipairs(regs)do cpu.state[r].value=saved[r]end
 snapshot('seeded')
 -- Re-enter AlphaWord through normal foreground initialization.
 field(9,0x40):set_value(1)
 wait(function()return m:read_u32(0x3442)==0x108a and not lcd():find('Select a SmartApplet',1,true)end,'reopen AlphaWord')
 field(9,0x40):clear_value();stable('AlphaWord focus restored')
 snapshot('target-open')
 if scenario:match('^list')then
  field(12,0x80):set_value(1);field(2,8):set_value(1)
  wait(function()return lcd():find('Select a file to open',1,true)end,'native file list')
  field(2,8):clear_value();field(12,0x80):clear_value();stable('list ready')
  snapshot('list-initial')
  local steps=0
  while not lcd():match('[^\n]*\n[^\n]*\n[^\n]*\n([^\n]*)'):find(names[target],1,true)do
   steps=steps+1;assert(steps<80,'target absent from list')
   local before=lcd();field(5,2):set_value(1)
   wait(function()return lcd()~=before end,'list navigation')
   field(5,2):clear_value();stable('list navigation ready')
  end
  print('LIST TARGET '..target..' '..lcd());snapshot('list-target')
 end
 if scenario:match('rename')or scenario:match('fm-list')then
  field(6,0x10):set_value(1)
  wait(function()return lcd():find('File Manager',1,true)end,'applet selector')
  field(6,0x10):clear_value();stable('applet selector ready')
  print('APPLET MENU '..lcd())
  -- Native applet chooser: Down selects File Manager after AlphaWord.
  local before=cursor_flags();print('CURSOR BEFORE '..before)
  field(5,2):set_value(1)
  wait(function()return cursor_flags()~=before end,'select File Manager')
  field(5,2):clear_value();stable('File Manager selected');print('CURSOR AFTER '..cursor_flags())
  field(9,0x40):set_value(1)
  wait(function()return lcd():find('File Manager: applets',1,true)end,'File Manager foreground')
  field(9,0x40):clear_value();stable('folder chooser ready')
  field(9,0x40):set_value(1)
  wait(function()return lcd():find('ID:',1,true)end,'AlphaWord folder')
  field(9,0x40):clear_value();stable('file manager list ready')
  local idtext=string.format('ID:%04X',target)
  local steps=0
  while not lcd():find(idtext,1,true)do
   steps=steps+1;assert(steps<80,'File Manager target absent')
   local before=lcd();field(5,2):set_value(1)
   wait(function()return lcd()~=before end,'File Manager next');field(5,2):clear_value();stable('File Manager next ready')
  end
  assert(lcd():find(names[target],1,true),'File Manager target name')
  snapshot('fm-list-target');print('FM TARGET '..lcd())
  if scenario:match('rename')then
   field(13,8):set_value(1)
   wait(function()return lcd():find('Rename (15 characters)',1,true)end,'rename dialog')
   field(13,8):clear_value();stable('rename dialog ready')
   assert(lcd():find(names[target],1,true),'rename input name')
   snapshot('rename-open');print('RENAME '..lcd())
  end
 end
 snapshot('pre-reset')
 local chord={field(14,0x40),field(0,0x40),field(2,0x40),field(3,0x80)}
 password=false;checks=0;released=0;updater=false
 for _,k in ipairs(chord)do k:set_value(1)end
 machine.debugger:command('temp0=0;temp1=0;temp2=0')
 machine.debugger:command('bpset 400b5a,1,{printf "PW ENTRY";g}')
 machine.debugger:command('bpset 400bb2,1,{printf "PW CHECK %x %x",d7,d0;g}')
 machine.debugger:command('bpset 400b98,d0==0 && temp0==0,{temp0=1;printf "PW RELEASE";g}')
 machine.debugger:command('bpset 402156,temp1==0,{temp1=1;printf "PW UPDATER";g}')
 machine.debugger:command('bpset 400fd4,temp2==0,{temp2=1;printf "PW CONNECTED";g}')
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
 if chord_only then print('PASS filename UI copy '..scenario);machine:exit();return end
 print('WAITING '..lcd())
 local f=assert(io.open('attach-ready','w'));f:close()
 wait(function()return connected end,'native USB initialization after cable attach',600)
 assert(m:read_u32(0x1432)==0xc1c and m:read_u8(0x141f)==1,'initialized SmallROM USB state')
 snapshot('connected')
 local f=assert(io.open('usb-initialized','w'));f:close()
 wait(function()local f=io.open('handshaken','r');if f then f:close();return true end;return false end,'USB enumeration and handshake',1500)
 snapshot('handshaken')
 print('FINAL '..lcd());print('PASS filename UI copy '..scenario);machine:exit()
end)
emu.register_frame_done(function()
 frame=frame+1
 observe()
 local ok,err=coroutine.resume(main)
 if not ok then print('FAIL filename UI '..tostring(err));print('LCD '..lcd());local log=machine.debugger.consolelog;for i=math.max(1,#log-12),#log do print('DEBUG '..(log[i]or ''))end;machine:exit()end
end)
