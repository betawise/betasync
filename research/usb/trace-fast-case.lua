-- Stop immediately before RTE: inspect the complete guest state without
-- executing an arbitrary test PC. The normal regression separately tests RTE.
io.stdout:setvbuf('no')
local machine=manager.machine;local cpu=machine.devices[':maincpu'];local m=cpu.spaces.program
local started=false
emu.register_frame_done(function()
 if started then return end
 local pc=cpu.state.PC.value
 if pc<expected_begin or pc>=expected_end or cpu.state.SP.value<0x1000 then return end
 started=true;cpu.state.SR.value=0x2700
 for a=0,#blob-1 do m:write_u8(a,blob[a+1])end
 local test_pc=worker
 if handler_case=='smallrom' then test_pc=restart
 elseif handler_case=='trailer' then test_pc=expected_end-0x20
 elseif handler_case=='header_miss' then
  test_pc=expected_begin+0x10080
  assert(m:read_u32(expected_begin+0x10000)~=0xffffffff,'fixture requires nonheader block')
 elseif handler_case=='header_match' then test_pc=expected_begin+0x80
 elseif handler_case=='range_abort' then test_pc=0x600000 end
 if handler_case=='lcd_skip' then test_pc=native_lcd_pc end
 if handler_case=='lcd_return' then test_pc=native_lcd_return end
 if handler_case:find('fast_clear',1,true)==1 then
  test_pc=handler_case=='fast_clear_reject' and restart or native_clear_pc
  for address=0x400,ram_top-0x10010+15 do m:write_u8(address,0x5a)end
 end
 local frame=ram_top-0x2000
 m:write_u16(frame,(handler_case=='stage2_rearm' or handler_case=='aline_untraced') and 0x2715 or 0xa715);m:write_u32(frame+2,test_pc)
 if handler_case=='fast_clear' then m:write_u16(frame,0xa71f)end
 if handler_case=='fast_clear_x0' then m:write_u16(frame,0xa70f)end
 if old_aline_vector_address~=0 then m:write_u32(old_aline_vector_address,0)end
 m:write_u32(trace_budget,handler_case=='budget_abort' and 1 or 3)
 m:write_u32(old_trace_vector,0x41414140);m:write_u32(0x24,0x22222220)
 for i=0,7 do cpu.state['D'..i].value=0x11000000+i*0x10101 end
 for i=0,6 do cpu.state['A'..i].value=0x22000000+i*0x10101 end
 if handler_case:find('fast_clear',1,true)==1 then cpu.state.A4.value=handler_case=='fast_clear_midloop' and 0x41c or 0x418 end
 if handler_case=='lcd_skip' then m:write_u32(skip_return_pc_address,0);m:write_u32(frame+6,lcd_invalid_return==1 and lcd_test_return or native_lcd_return)end
 if handler_case:find('stage2_',1,true)==1 then
  m:write_u16(worker,0x4e71);m:write_u32(trace_pc,0x12345678)
  local vector=aline_vector_hook
  if handler_case=='stage2_install' or handler_case=='stage2_readback' then vector=aline_handler end
  if handler_case=='stage2_readback' then m:write_u16(worker,0x0c94)end
  if handler_case=='stage2_replace' then vector=0x33333330;m:write_u32(old_aline_vector_address,0x44444440)end
  if handler_case=='stage2_uninitialized' then vector=0 end
  m:write_u32(0x28,vector)
 end
 if handler_case=='stage2_steady' then assert(trace_owner_check_address~=0);m:write_u16(trace_owner_check_address,0x4e73)end
 local at=(handler_case=='header_miss' or handler_case=='header_match') and direct_usb_discover_full_return or direct_usb_discover_return
 if handler_case=='range_abort' or handler_case=='budget_abort' then at=abort_return end
 if handler_case:find('stage2_',1,true)==1 then at=direct_usb_trace_return end
 if handler_case=='stage2_steady' then at=trace_owner_check_address end
 if handler_case=='lcd_skip' and lcd_expected_match==1 then at=skip_call_return end
 if handler_case=='lcd_return' then
  m:write_u32(skip_return_pc_address,native_lcd_return);cpu.state.SR.value=0x2715;at=skip_resume_return
 end
 if handler_case=='fast_clear' or handler_case=='fast_clear_x0' then at=clear_return end
 local wrapper=handler_case:find('aline_',1,true)==1
 if wrapper then
  assert(aline_wrapper_return~=0,'this case requires the A-line vector prototype')
  m:write_u32(old_aline_vector_address,aline_handler);m:write_u32(0x28,aline_vector_hook)
  at=aline_wrapper_return
 end
 local entry=handler_case:find('stage2_',1,true)==1 and direct_usb_trace_handler or direct_usb_discover
 if wrapper then entry=aline_vector_hook end
 if handler_case=='lcd_return' then entry=skip_return_entry end
 machine.debugger:command(string.format('bpset %x,1,{temp0=totalcycles;g}',entry))
 local expr={'sp'}
 for i=0,7 do expr[#expr+1]='d'..i end
 for i=0,6 do expr[#expr+1]='a'..i end
 for _,v in ipairs({'w@sp','d@(sp+2)',string.format('d@%x',trace_budget),'d@24','d@3fc',string.format('d@%x',trace_pc),string.format('d@%x',trace_mode)})do expr[#expr+1]=v end
 expr[#expr+1]='totalcycles-temp0'
 expr[#expr+1]='d@28'
 expr[#expr+1]=old_aline_vector_address~=0 and string.format('d@%x',old_aline_vector_address) or '0'
 expr[#expr+1]='w@(sp+6)';expr[#expr+1]='d@(sp+8)'
 expr[#expr+1]=skip_return_pc_address~=0 and string.format('d@%x',skip_return_pc_address) or '0'
 expr[#expr+1]=trace_owner_check_address~=0 and string.format('w@%x',trace_owner_check_address) or '0'
 if handler_case=='lcd_skip' and lcd_expected_match==1 then
 machine.debugger:command(string.format('bpset %x,1,{logerror "LCD_REJECT PC=%%X RET=%%X PREV=%%X NEXT=%%X\\n",d@(sp+2),d@(sp+6),w@403902,d@403908;quit}',direct_usb_discover_return))end
 local fmt='HANDLER '..string.rep('%X ',#expr)..'\\n'
 local save=handler_case:find('fast_clear',1,true)==1 and string.format('save clear.bin,400,%x;',ram_top-0x10010+16-0x400)or''
 if warm_probe_record~=0 and (handler_case=='fast_clear' or handler_case=='fast_clear_x0') then save=save..string.format('save probe.bin,%x,18;',warm_probe_record)end
 machine.debugger:command(string.format('bpset %x,1,{logerror "%s",%s;%squit}',at,fmt,table.concat(expr,','),save))
 cpu.state.SP.value=frame;cpu.state.PC.value=entry
end)
