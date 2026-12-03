-- Isolated System settings callbacks on original Neo 3.21, disposable RAM only.
-- No USB host, saved session, applet install, file/flash operation or LCD oracle.
local machine=manager.machine
local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local registers={'D0','D1','D2','D3','D4','D5','D6','D7','A0','A1','A2','A3','A4','A5','A6','SP','PC','SR'}
local saved,ram={},{}
local frame,phase,baseline,changed=0,'wait',0,0
local code,stack,request,status,data=0x70000,0x7e000,0x74000,0x74200,0x75000
local function eq(a,b,why)assert(a==b,(why or '')..string.format(' %x != %x',a,b))end
local function restore()
 for a,v in pairs(ram)do m:write_u8(a,v)end
 for _,r in ipairs(registers)do cpu.state[r].value=saved[r]end
end
local function call(message)
 m:write_u32(status,0xdeadbeef)
 m:write_u16(code,0x4eb9);m:write_u32(code+2,0x4100a0);m:write_u16(code+6,0x60fe)
 m:write_u32(stack,message);m:write_u32(stack+4,request);m:write_u32(stack+8,status)
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code
end
local function read(type,id)
 -- targeted search + reset + current-value fetch + leave static labels intact
 m:write_u16(request,0x2b);m:write_u16(request+2,type);m:write_u16(request+4,id)
 m:write_u16(request+6,0);m:write_u32(request+8,0);call(0x1c)
end
local function writeRepeat(value)
 m:write_u16(data,value);m:write_u16(data+2,0x1001);m:write_u16(data+4,0x1002)
 m:write_u16(request,0);m:write_u16(request+2,0x0103);m:write_u16(request+4,0x4001)
 m:write_u16(request+6,6);m:write_u32(request+8,data);call(0x1d)
end
local function repeatValue()
 eq(m:read_u16(request+2),0x0103,'option type');eq(m:read_u16(request+4),0x4001,'preference id')
 eq(m:read_u16(request+6),6,'option length')
 local p=m:read_u32(request+8);eq(p,0x930,'reviewed System response buffer')
 eq(m:read_u16(p+2),0x1001,'On choice');eq(m:read_u16(p+4),0x1002,'Off choice')
 return m:read_u16(p)
end
emu.register_frame_done(function()
 frame=frame+1
 local ok,err=pcall(function()
  assert(frame<900,'bounded settings probe deadline')
  if phase=='wait'then
   local pc=cpu.state.PC.value;local sp=cpu.state.SP.value
   if pc<0x410000 or pc>=0x470000 or sp<0x1000 or sp>=0x80000 then return end
   for _,r in ipairs(registers)do saved[r]=cpu.state[r].value end
   for a=0,0x7ffff do ram[a]=m:read_u8(a)end
   read(0x0103,0x4001);phase='baseline';return
  end
  local pc=cpu.state.PC.value;if pc~=code+6 and pc~=code+8 then return end
  eq(cpu.state.SP.value,stack,'balanced callback stack')
  if phase=='baseline'then
   baseline=repeatValue();assert(baseline==0x1001 or baseline==0x1002,'valid original preference')
   changed=baseline==0x1001 and 0x1002 or 0x1001
   writeRepeat(changed);phase='written'
  elseif phase=='written'then read(0x0103,0x4001);phase='verify'
  elseif phase=='verify'then eq(repeatValue(),changed,'changed preference');writeRepeat(baseline);phase='restore-written'
  elseif phase=='restore-written'then read(0x0103,0x4001);phase='verify-restore'
  elseif phase=='verify-restore'then
   eq(repeatValue(),baseline,'normal callback restore observed')
   print('PASS System preference write/read/restore')
   -- Explicit isolated startup-ID input, unrelated to installed file state.
   m:write_u16(0x35e6,0xa000);read(0x8002,0x400e);phase='startup'
  elseif phase=='startup'then
   eq(m:read_u16(request+2),0x8002,'startup type');eq(m:read_u16(request+6),2,'startup width')
   eq(m:read_u16(m:read_u32(request+8)),0xa000,'startup value')
   restore();print('PASS original Neo settings callbacks: 2 cases');machine:exit()
  end
 end)
 if not ok then if saved.PC then restore()end;print('FAIL settings '..tostring(err));machine:exit()end
end)
