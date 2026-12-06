-- AS3000 3.01: synthetic clipboard/namespace, native file creation/name reads,
-- then stock connected SmallROM entry. All RAM/flash belongs to this run.
local machine=manager.machine;local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local code,stack,input,output=0x36000,0x3f000,0x38000,0x38200
local first,payload=0x1042,0x4558
local frame=0
local function fill(a,n)for i=0,n-1 do m:write_u8(a+i,0)end end
local function put(a,s)fill(a,16);for i=1,#s do m:write_u8(a+i-1,s:byte(i))end end
local function bytes(a,n)local t={};for i=0,n-1 do t[#t+1]=string.char(m:read_u8(a+i))end;return table.concat(t)end
local function wait(fn,label)
 local deadline=frame+180
 repeat if fn()then return end;assert(frame<deadline,'timeout '..label..string.format(' PC=%x SP=%x',cpu.state.PC.value,cpu.state.SP.value));coroutine.yield()until false
end
local function call(slot,args)
 m:write_u16(code,0x4eb9);m:write_u32(code+2,code+16);m:write_u16(code+6,0x60fe)
 m:write_u16(code+16,0xa000+slot*4);m:write_u16(code+18,0x4e75)
 for i,v in ipairs(args)do m:write_u32(stack+(i-1)*4,v)end
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code
 wait(function()return cpu.state.PC.value==code+6 or cpu.state.PC.value==code+8 end,'native call '..slot)
 assert(cpu.state.SP.value==stack,'unbalanced syscall stack')
 return cpu.state.D0.value
end
local function snapshot(label)
 local f=assert(io.open(label..'.ram','wb'));f:write(bytes(0,0x40000));f:close();print('SNAPSHOT '..label)
end
local main=coroutine.create(function()
 wait(function()return m:read_u32(0x28)>=0x4c0000 and m:read_u32(0x28)<0x500000 and cpu.state.PC.value>=0x4c0000 and cpu.state.PC.value<0x500000 end,'MainROM A-line readiness')
 -- Isolated namespace layout, shared with the public file regression fixtures.
 fill(first,128*72);fill(payload,0x10000)
 m:write_u32(first,payload);m:write_u32(first+12,512);m:write_u32(first+32,4);m:write_u16(first+68,0xcb)
 put(first+52,'Clipboard')
 m:write_u32(0x3442,0);m:write_u32(0x3446,first);m:write_u32(0x344a,first)
 m:write_u32(0x354e,0x30000);m:write_u32(0x355c,1)
 m:write_u16(0xe04,0x7010);m:write_u16(0xe02,0)
 m:write_u32(0xf4a,first+72);m:write_u8(0xf4e,0);m:write_u8(0xf4f,0xff);m:write_u16(0xf50,2)
 m:write_u8(0x3df2,0);m:write_u8(0x3df3,0)
 for i,name in ipairs(names)do
  put(input,name)
  local id=call(122,{0,input,512,512});assert(id==i,'create ID '..i..' got '..string.format('%x',id))
  assert(bytes(first+i*72+52,16)==name..'\0','native inline name')
 end
 fill(input,16);snapshot('created')
 if scenario~='created' then
 for i,name in ipairs(names)do
  call(124,{i,output,0});assert(bytes(output,16)==name..'\0','native name read')
 end
 snapshot('name-read')
 end
 if scenario=='read-cleared' then fill(output,16)end
 snapshot('pre-smallrom')
 -- Mode 3 is the stock connected USB updater entry, not the cold key chord.
 -- Break at the first poll after stock initialization; no firmware patches.
 machine.debugger:command('bpset 4010fc,1,{pc=36006;g}')
 m:write_u16(code,0x4eb9);m:write_u32(code+2,0x400420)
 m:write_u32(stack,3);m:write_u32(stack+4,0)
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code
 wait(function()return cpu.state.PC.value==code+6 or cpu.state.PC.value==code+8 end,'SmallROM first poll')
 assert(m:read_u32(0x1432)==0xc1c,'SmallROM receive buffer')
 assert(m:read_u8(0x141f)==1,'SmallROM USB initialized')
 snapshot('smallrom');machine.debugger:command('bpclear')
 print('PASS filename copy experiment');machine:exit()
end)
emu.register_frame_done(function()
 frame=frame+1
 local ok,err=coroutine.resume(main)
 if not ok then print('FAIL filename copy '..tostring(err));machine:exit()end
end)
