-- Original metadata/allocator helpers and append scanner; disposable RAM only.
local machine=manager.machine;local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local code,stack,data,output,entry,buffer=0x70000,0x7e000,0x74000,0x74200,0x10d2,0x1509c
local regs={'D0','D1','D2','D3','D4','D5','D6','D7','A0','A1','A2','A3','A4','A5','A6','SP','PC','SR'}
local saved,ram={},{};local frame,phase=0,'wait'
local function eq(a,b,why)assert(a==b,(why or '')..string.format(' %x != %x',a,b))end
local function fill(a,n,v)for i=0,n-1 do m:write_u8(a+i,v or 0)end end
local function put(a,s)for i=1,#s do m:write_u8(a+i-1,s:byte(i))end;m:write_u8(a+#s,0)end
local function bytes(a,n)local t={};for i=0,n-1 do t[#t+1]=string.char(m:read_u8(a+i))end;return table.concat(t)end
local function restore()
 for a,v in pairs(ram)do m:write_u8(a,v)end
 for _,r in ipairs(regs)do cpu.state[r].value=saved[r]end
end
local function call(address,args)
 m:write_u16(code,0x4eb9);m:write_u32(code+2,address);m:write_u16(code+6,0x60fe)
 for i,v in ipairs(args)do m:write_u32(stack+4*(i-1),v)end
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code
end
local function seed()
 fill(entry,0x200);fill(buffer,0x20000);put(buffer,'before')
 m:write_u32(entry,buffer);m:write_u32(entry+4,6);m:write_u32(entry+8,6);m:write_u32(entry+12,0x10000)
 m:write_u32(entry+16,512);m:write_u32(entry+32,6);m:write_u16(entry+68,1);m:write_u16(entry+70,0xff)
 put(entry+52,'Original');put(entry+24,'secret')
 local clip=entry+72;m:write_u32(clip,buffer+0x10000);m:write_u32(clip+12,0x10000)
 m:write_u32(clip+32,4);m:write_u16(clip+68,0xcb);put(clip+52,'Clipboard')
 m:write_u32(0x34d2,entry);m:write_u32(0x34d6,clip);m:write_u32(0x34da,clip);m:write_u32(0x35de,buffer+0x20000)
 m:write_u32(0x35ec,0);m:write_u16(0xe92,0);m:write_u32(0xfd2,entry);m:write_u8(0xfd6,1);m:write_u8(0xfd7,0xff)
 m:write_u8(0x3e82,0);m:write_u8(0x3e83,0)
 fill(data,40);put(data,'Renamed');put(data+16,'secret');m:write_u32(data+24,512);m:write_u32(data+28,6);m:write_u32(data+32,6);m:write_u16(data+36,0x0f)
end
local function nonnegative()assert(cpu.state.D0.value<0x80000000,string.format('native error %x',cpu.state.D0.value))end
local function image(address,active)
 fill(address,256,0xff);m:write_u32(address,0xc0ffeead);m:write_u32(address+4,256);m:write_u32(address+8,512)
 m:write_u32(address+16,active and 0xff000040 or 0x00000040);m:write_u32(address+132,0x94);m:write_u32(address+252,0xcafefeed)
end
emu.register_frame_done(function()
 frame=frame+1
 local ok,err=pcall(function()
  assert(frame<1200,'bounded file-management probe deadline')
  if phase=='wait'then
   local pc=cpu.state.PC.value;local sp=cpu.state.SP.value
   if pc<0x410000 or pc>=0x470000 or sp<0x1000 or sp>=0x80000 then return end
   for _,r in ipairs(regs)do saved[r]=cpu.state[r].value end;for a=0,0x7ffff do ram[a]=m:read_u8(a)end
   seed();call(0x43c660,{1,data});phase='rename';return
  end
  local pc=cpu.state.PC.value;if pc~=code+6 and pc~=code+8 then return end
  eq(cpu.state.SP.value,stack,'balanced helper stack')
  if phase=='rename'then
   nonnegative();assert(bytes(entry+52,8)=='Renamed\0');assert(bytes(entry+24,7)=='secret\0');assert(bytes(buffer,6)=='before')
   eq(m:read_u16(entry+70),0x0f);eq(m:read_u32(entry+16),512);eq(m:read_u32(entry+32),6)
   call(0x43c5ee,{1,output});phase='export'
  elseif phase=='export'then
   nonnegative();assert(bytes(output,8)=='Renamed\0');assert(bytes(output+16,7)=='secret\0');eq(m:read_u32(output+24),512);eq(m:read_u32(output+28),6);eq(m:read_u16(output+36),0x0f)
   fill(data,40);put(data,'New');m:write_u32(data+24,512);m:write_u32(data+32,4);m:write_u16(data+36,0xff)
   call(0x43c660,{2,data});phase='create'
  elseif phase=='create'then
   nonnegative();eq(m:read_u8(0xfd6),2,'created namespace count')
   local base=m:read_u32(0xfd2);local found=false
   for i=0,1 do local p=base+72*i
    if m:read_u16(p+68)==2 then found=true;assert(bytes(p+52,4)=='New\0');eq(m:read_u32(p+4),0);eq(m:read_u32(p+16),512);eq(m:read_u32(p+32),4);eq(m:read_u16(p+70),0xff)
    else assert(bytes(m:read_u32(p),6)=='before','prior contents preserved');assert(bytes(p+24,7)=='secret\0')end
   end
   assert(found,'new indexed record exists');call(0x43c5ee,{2,output});phase='create-export'
  elseif phase=='create-export'then
   nonnegative();assert(bytes(output,4)=='New\0');eq(m:read_u32(output+24),512);eq(m:read_u32(output+28),0);eq(m:read_u16(output+36),0xff)
   -- Reset all guest state before isolated flash-record scanner inputs.
   restore();image(0x50000,true);image(0x50100,false);fill(0x50200,0x100,0xff)
   m:write_u32(0xe8a,0x50000);m:write_u32(0xe8e,0x51000);call(0x41307a,{});phase='append'
  elseif phase=='append'then
   eq(cpu.state.D0.value,0x50200,'tombstone is scanned past, not reclaimed')
   restore();print('PASS original file-management helpers: 4 cases');machine:exit()
  end
 end)
 if not ok then if next(saved)then restore()end;print('FAIL file-management '..tostring(err));machine:exit()end
end)
