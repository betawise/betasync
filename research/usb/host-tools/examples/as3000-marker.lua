-- Deterministic smoke test; run only with disposable emulator NVRAM.
-- MARKER_BIN names the assembled raw .text binary.
local machine = manager.machine
local cpu = machine.devices[":maincpu"]
local mem = cpu.spaces["program"]
local lcd = machine.devices[":ks0066_0"]
local ddram = emu.item(assert(lcd.items["0/m_ddram"]))
local f = assert(io.open(assert(os.getenv("MARKER_BIN")), "rb"))
local code = f:read("a"); f:close()
local handler = os.getenv("MARKER_HANDLER")=="1"
assert(#code == (handler and 54 or 44), "unexpected stub length")
local start = machine.time:as_double()
local phase = "ready"
local stable = 0
emu.register_frame_done(function()
    local ok, err = pcall(function()
        assert(machine.time:as_double() - start < 15,
            string.format("marker deadline expired: phase=%s PC=%08x DDRAM=%q",phase,cpu.state["PC"].value,ddram:read_block(0,40)))
        if phase == "ready" then
            -- Observe initialized LCD text, not a guessed frame delay.
            local text = ddram:read_block(0,40)
            if not text:find("[%w]") then return end
            for i=1,#code do mem:write_u8(0x30000+i-1,code:byte(i)) end
            mem:write_u16(0x30100,0x60fe) -- return sentinel: BRA to self
            cpu.state["SR"].value=0x2700
            if handler then
                -- Synthetic 14-byte group-0 frame, with an explicit valid resume PC.
                mem:write_u32(0x3eff2,0); mem:write_u32(0x3eff6,0)
                mem:write_u16(0x3effa,0x2715); mem:write_u32(0x3effc,0x30100)
                cpu.state["SP"].value=0x3eff2
                cpu.state["D0"].value=0x12345678
                cpu.state["D1"].value=0x23456789
                cpu.state["A0"].value=0x3456789a
            else
                mem:write_u32(0x3effc,0x30100)
                cpu.state["SP"].value=0x3effc
            end
            cpu.state["PC"].value=0x30000
            phase="returned"
        elseif phase == "returned" then
            local pc=cpu.state["PC"].value
            if pc ~= 0x30100 and pc ~= 0x30102 then return end
            assert(cpu.state["SP"].value==0x3f000, "stack not balanced")
            if handler then
                assert(cpu.state["SR"].value==0x2715,"SR not restored")
                assert(cpu.state["D0"].value==0x12345678,"D0 not restored")
                assert(cpu.state["D1"].value==0x23456789,"D1 not restored")
                assert(cpu.state["A0"].value==0x3456789a,"A0 not restored")
            end
            assert(ddram:read_block(0,1)=="*", "expected exact '*' in first DDRAM cell")
            stable=stable+1
            if stable==3 then
                print("PASS: marker returned, balanced stack, exact '*' stable for three LCD RAM samples")
                phase="done"; machine:exit()
            end
        end
    end)
    if not ok then print("FAIL: "..tostring(err)); phase="done"; machine:exit() end
end)
