# Blank-interval candidate, 2026-12-02

`direct-usb-bootstrap-blank.S` is a separate 1024-byte device-test candidate.
The working A-line-vector source and binary are preserved. Resident code now
starts at **0x120**, immediately above the reviewed used vectors through 0x11F;
code/data finish below the unchanged last-PC longword at **0x3FC**.

It targets two known sources of blank-screen trace overhead. This is not a
measurement identifying the exact interval seen on the physical device.

* Step over the SmallROM LCD initializer (AS3000 0x400644, Neo 0x4007C0).
  Replace its actual stack return address with a RAM trampoline, clear saved T,
  execute the initializer normally, then restore tracing at its return. Required
  LCD operations and calibrated delays still execute. Returned registers and SR
  are preserved except for intentional T rearming. The reviewed routines return
  normally; this is not a generic arbitrary-call step-over heuristic. On Neo,
  0x400644 is also reached as the short, stack-neutral tail of GPIO initialization
  at 0x4005D2 (two CLR.B operations, MOVEQ, RTS); the same trampoline steps over
  that tail safely. Its actual return is 0x4011F0 / 0x401252.
* Recognize the exact SmallROM restart clear loop only at its initial A4=0x418:
  `CLR.L (A4)+; CMPA.L #limit,A4; BCS loop`. Check its instruction bytes,
  SmallROM address range, and limit = SmallROM initial SSP minus 0x10000. Perform
  that same clear inside one trace exception and resume after the loop, preserving
  final A4 and CCR. No clearing is omitted. This removes 146,658 individual trace
  exceptions on AS3000 or 343,266 on either Neo from that loop. The warm restart
  entry used by the integration fixture follows this clear, so the clear is
  separately tested with real ROM loop bytes, exact RAM boundaries and guards.

Stage 2 also becomes faster: after its first A-line adapter entry, replace the
vector ownership check with RTE. The reviewed connected startup paths finish
ROM vector registration before that first A-line. Until then the existing vector
readback guard and repair remain active. Later direct vector replacement and
third-party chains back into this adapter are outside this candidate's contract.
The requested DebugTool / MicroPython / AlphaWordPlus initialization retains the
stock dispatcher. Use the older candidate if continuous vector repair is needed.

The steady handler still writes the saved next-PC at 0x3FC, checks the USB hook,
and rearms T on every trace. Its measured entry-to-before-RTE cost is **76 cycles**,
down from 110 in the device-working A-line candidate (31% less handler work).
Exception entry/RTE and firmware execution are excluded from this comparison.
Postincrement ROM signature scans also reduce discovery: the header-match test
measures 5,989,400 / 5,971,794 / 8,520,878 cycles for AS3000 / Neo 3.01 / Neo 3.15.
The original A-line candidate measured 8,262,472 / 8,237,438 / 11,833,134.

## Reproduction and results

Use disposable RAM/flash only. No screen oracle or physical USB enumeration is
involved. From the workspace root:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --assembly betasync/research/usb/direct-usb-bootstrap-blank.S --full-upload --stop-before-syscalls
python3 betasync/research/usb/run-trace-bridge-probe.py --assembly betasync/research/usb/direct-usb-bootstrap-blank.S --variant as3000 --applets /tmp/applets --hook-after-init
```

Run the same runner with `--handler-case CASE` for each case listed by `--help`;
omitting `--variant` evaluates all three hash-pinned ROMs. All 22 cases passed on
all three ROMs (66 cases): registers, frames, SR, stack, diagnostic PC, discovery,
A-line bridging, vector registration/readback, LCD trampoline, exact clear and
rejected/midloop clear. AS3000 native initialization of all three requested
applets passed, followed by two stock A06C calls and the early USB-mode hook.
The three-ROM integration also checks STOP T rearming, actual LCD trampoline
return address, code integrity and restored vectors. Neo has two reviewed LCD
call sites and the GPIO tail, so the actual saved return can differ from the
isolated LCD case fixture.
The known MAME trace/IRQ arbitration defect remains; these controlled tests do
not establish an unrestricted natural traced boot or physical enumeration.

Build:

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-bootstrap-blank.S -o /tmp/direct-usb-blank.o
m68k-linux-gnu-ld -Ttext=0 -e find_direct_flag /tmp/direct-usb-blank.o -o /tmp/direct-usb-blank.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/direct-usb-blank.elf /tmp/direct-usb-bootstrap-blank-fast.bin
```

SHA-256: `645e384b0b047a975facf28d62d25e9d1eb2c9562ae9db1ac04dc750ca581717`.

## Follow-up cost and LCD measurements

The shortcuts increase ordinary stage-1 handler work. The focused SmallROM
case is 196 cycles before RTE versus 98 in the A-line-vector candidate; the RAM
case is 142 versus 98. The clear instruction signature is only checked when
A4=0x418, not on every instruction. LCD PC classification is on the ordinary
SmallROM path. These checks do not run in stage 2 (steady cost remains 76).

To measure LCD trace entries on the previous candidate:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --profile-lcd --assembly betasync/research/usb/direct-usb-bootstrap-aline.S
```

All three controlled warm integrations passed. Saved-PC trace entries strictly
inside the LCD entry/actual stack-return interval were 2,554 (AS3000), 647,162
(Neo 3.01), and 647,167 (Neo 3.15). This excludes the entry/return boundary and
trampoline costs. These are observed fixture counts, not guaranteed physical
counts: hardware-timer polling can depend on elapsed time and tracing overhead.
At the earlier ordinary 98-cycle handler cost, the avoided handler work alone
is approximately 0.25 million cycles on AS3000 and 63.4 million on each Neo,
before accounting for added stage-1 checks outside the skipped interval. Thus
AS3000 LCD step-over by itself is a modest benefit and does not establish that
LCD initialization accounts for a long physical blank-screen interval.

A future address-independent alternative is to scan SmallROM once for a
validated initializer or delay-helper signature, validate its call/return
structure, and cache the resulting PC. Keep only a cheap PC comparison in the
trace hot path, and retire it after use. Signatures must cover the distinct
AS3000 and Neo implementations and reject missing/ambiguous matches; generic
function prologues alone are insufficient. This alternative is not implemented
in the current device-test binary.

AS3000 `--profile-lcd --variant as3000` on the previous A-line candidate also
counts 11 stage-1 entries before LCD entry and 2,931 total before MainROM discovery.
This fixture starts at its synthetic worker continuation and jumps directly to
warm restart: it excludes actual erase-worker cleanup and deferred SRAM clear.
Of the total, 2,554 entries are inside LCD initialization, leaving about 366 at
the entry/return boundaries and afterward. Do not present 11 as the complete
physical erase-fault-to-LCD count.
