-- Isolated original-ROM upload receiver calls, with disposable RAM/NVRAM.
-- No screen inspection, USB host, flash programming or installed-file writes.
local machine=manager.machine
local cpu=machine.devices[':maincpu'];local mem=cpu.spaces.program
local regs={'D0','D1','D2','D3','D4','D5','D6','D7','A0','A1','A2','A3','A4','A5','A6','SP','PC','SR'}
local saved,ram={},{}
local frames,phase,case=0,'wait',0
local code,stack,input,output,count,dest=0x70000,0x7e000,0x74000,0x74100,0x74200,0x75000
local payload={0,255,128,66,0,127,165,42} -- sum 783, independent literal fixture
local function eq(actual,expected,why)assert(actual==expected,(why or '')..string.format(' %x != %x',actual,expected))end
local function restore()
 for a,v in pairs(ram)do mem:write_u8(a,v)end
 for _,r in ipairs(regs)do cpu.state[r].value=saved[r]end
end
local function invoke(offset,n)
 for i=0,31 do mem:write_u8(output+i,0xcc)end
 mem:write_u32(count,0xdeadbeef)
 mem:write_u16(code,0x4eb9);mem:write_u32(code+2,0x412b20);mem:write_u16(code+6,0x60fe)
 mem:write_u32(stack,input+offset);mem:write_u32(stack+4,n)
 mem:write_u32(stack+8,output);mem:write_u32(stack+12,count)
 cpu.state.SR.value=0x2700;cpu.state.SP.value=stack;cpu.state.PC.value=code
end
local function setup(checksum)
 mem:write_u32(0x452,dest);mem:write_u32(0x456,dest+8)
 mem:write_u16(0x45a,0);mem:write_u16(0x45c,checksum)
 mem:write_u32(0x45e,0);mem:write_u32(0x462,8)
 -- Prevent this isolated callback-registration helper from touching chip MMIO.
 mem:write_u8(0x5da5,0)
 for i,v in ipairs(payload)do mem:write_u8(input+i-1,v);mem:write_u8(dest+i-1,0xaa)end
end
local function ack(status)
 eq(mem:read_u32(count),8,'response length')
 eq(mem:read_u8(output),status,'status')
 for i=1,6 do eq(mem:read_u8(output+i),0,'ack argument')end
 eq(mem:read_u8(output+7),status,'ack checksum')
 for i,v in ipairs(payload)do eq(mem:read_u8(dest+i-1),v,'staged byte')end
end
emu.register_frame_done(function()
 frames=frames+1
 local ok,err=pcall(function()
  assert(frames<900,'bounded receiver probe deadline')
  if phase=='wait' then
   local pc=cpu.state.PC.value;local sp=cpu.state.SP.value
   if pc<0x410000 or pc>=0x470000 or sp<0x1000 or sp>=0x80000 then return end
   for _,r in ipairs(regs)do saved[r]=cpu.state[r].value end
   -- Preserve all guest RAM, including scratch code, stack and firmware globals.
   for a=0,0x7ffff do ram[a]=mem:read_u8(a)end
   phase='start'
  end
  if phase=='start'then
   case=case+1
   if case==4 then restore();print('PASS original Neo block receiver: 3 cases');machine:exit();return end
   setup(case==2 and 782 or 783)
   invoke(0,case==3 and 3 or 8);phase='return';return
  end
  if phase=='return'or phase=='fragment-return'then
   local pc=cpu.state.PC.value;if pc~=code+6 and pc~=code+8 then return end
   eq(cpu.state.SP.value,stack,'balanced stack')
   if case==3 and phase=='return'then
    eq(mem:read_u32(count),0,'no early acknowledgement')
    eq(mem:read_u32(0x452),dest+3,'partial pointer')
    eq(mem:read_u16(0x45a),383,'partial checksum')
    eq(mem:read_u32(0x45e),0,'no completed bytes')
    invoke(3,5);phase='fragment-return';return
   end
   ack(case==2 and 0x8e or 0x43)
   eq(mem:read_u32(0x452),case==2 and dest or dest+8,'final pointer')
   eq(mem:read_u32(0x45e),case==2 and 0 or 8,'accepted byte count')
   eq(mem:read_u32(0x47a),0x410c82,'numeric handler restored')
   print('PASS receiver case '..case);phase='start'
  end
 end)
 if not ok then
  if saved.PC then restore()end
  print('FAIL receiver '..tostring(err));machine:exit()
 end
end)
