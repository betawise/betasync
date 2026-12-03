-- SPEC is supplied by the hash-gated runner. Original applet code in disposable RAM.
-- No installation, USB, files/flash operations, saved state or LCD oracle.
local machine=manager.machine
local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local regs={'D0','D1','D2','D3','D4','D5','D6','D7','A0','A1','A2','A3','A4','A5','A6','SP','PC','SR'}
local saved,ram={},{}
local frame,started,index=0,false,1
local code,stack,request,status,data,base,globals=0x70000,0x7e000,0x74000,0x74200,0x75000,0x40000,0x30000
local function restore()
 for a,v in pairs(ram)do m:write_u8(a,v)end
 for _,r in ipairs(regs)do cpu.state[r].value=saved[r]end
end
local function run()
 local c=SPEC.cases[index]
 local f=assert(io.open(c.path,'rb'));local bytes=f:read('*a');f:close()
 for i=1,#bytes do m:write_u8(base+i-1,bytes:byte(i))end
 for a=0,0x2fff do m:write_u8(globals+a,0x5a)end
 m:write_u16(request,0);m:write_u16(request+2,0x103);m:write_u16(request+4,c.id)
 m:write_u16(request+6,6);m:write_u32(request+8,data)
 m:write_u16(data,c.choice);m:write_u16(data+2,c.first);m:write_u16(data+4,c.first+1)
 m:write_u32(status,0xdeadbeef)
 m:write_u16(code,0x4eb9);m:write_u32(code+2,base+c.handler);m:write_u16(code+6,0x60fe)
 if c.callback then
  m:write_u32(stack,0x1d);m:write_u32(stack+4,request);m:write_u32(stack+8,status)
 else m:write_u32(stack,request)end
 cpu.state.SR.value=0x2700;cpu.state.A5.value=globals;cpu.state.SP.value=stack;cpu.state.PC.value=code
end
emu.register_frame_done(function()
 frame=frame+1
 local ok,err=pcall(function()
  assert(frame<900,'bounded original applet probe deadline')
  if not started then
   local pc=cpu.state.PC.value;local sp=cpu.state.SP.value
   if pc<0x410000 or pc>=0x470000 or sp<0x1000 or sp>=0x80000 then return end
   for _,r in ipairs(regs)do saved[r]=cpu.state[r].value end
   for a=0,0x7ffff do ram[a]=m:read_u8(a)end
   started=true;run();return
  end
  local pc=cpu.state.PC.value;if pc~=code+6 and pc~=code+8 then return end
  assert(cpu.state.SP.value==stack,'balanced original handler stack')
  local c=SPEC.cases[index]
  for a=0,0x2fff do
   local expected=a==c.offset and c.expected or 0x5a
   assert(m:read_u8(globals+a)==expected,string.format('unexpected applet state id=%x offset=%x',c.id,a))
  end
  index=index+1
  if index>#SPEC.cases then restore();print('PASS original built-in settings: '..#SPEC.cases..' cases');machine:exit()
  else run()end
 end)
 if not ok then if started then restore()end;print('FAIL built-in settings: '..tostring(err));machine:exit()end
end)
