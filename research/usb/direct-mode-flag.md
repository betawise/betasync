> Current implementation: see “Trace-only bootstrap” below. Earlier ICE layouts,
> register programming and test results in this document are historical.

# Direct USB mode byte discovery

Static local-ROM investigation, 2026-12-01. Runtime addresses are hexadecimal.

| Main ROM    | RAM byte   | Keyboard-loop predicate | Initial clear | Host-report writes of 1 |
| ----------- | ---------- | ----------------------- | ------------- | ----------------------- |
| AS3000 3.01 | `00004523` | `4CC860`                | `4CC5A6`      | `4E6062`, `4E60F6`      |
| Neo 3.01    | `00005955` | `5CC426`                | `5CC168`      | `5E856E`, `5E8602`      |
| Neo 3.15    | `00013CF9` | `41CDAA`                | `41CAC2`      | `440C66`, `440CFA`      |

These are bytes, not pointers or words. The keyboard-loop predicate is
`(mode & 0xEF) == 1`: bit 4 is suspend state. The descriptor selection tests
the byte against 1. Setting this byte alone is not a complete USB controller
transition. See [stock entry](stock-mode-entry.md) for the native control flow.

The observed mode-byte states are `00` keyboard/awake, `01` direct/awake,
`10` keyboard/suspended and `11` direct/suspended. Only bit 0 (direct mode)
and bit 4 (USB suspend) have recovered meanings; other bits have no recovered
use. In particular, remote-wakeup enable is held separately (Neo 3.15:
`13D02` bit 5), not in this byte. The masked equality check deliberately rejects
values with unexpected bits set; a bit-0-only test is not equivalent.

## Programmatic discovery

No public syscall returning this private byte's address was recovered in the
existing native USB export audit. A small read-only instruction scan works for
all three inventoried main images. Scan an established main-ROM code range on
even addresses for this 26-byte pattern:

```text
10 39 AA AA AA AA 08 80 00 04 72 01 B0 81 66 00 DD DD
13 FC 00 01 AA AA AA AA
```

`AA` is the same big-endian 32-bit RAM address in both operands; `DD` is a
variable branch displacement. This decodes to load mode, clear suspend bit in
the register, compare with 1, branch if unequal, and normalize the already
direct byte to 1. Extract the address at match+2. It appears exactly once in
each tested image. Require uniqueness, a valid RAM address, an independent
`CLR.B` reference, two `CMPI.B #1` descriptor references, and three immediate
stores of 1 to the same address. Fail closed if validation fails. Restrict reads
to the known ROM mapping; do not blindly scan unmapped memory.

This avoids a firmware-version/address lookup table, but is a private-code
signature, not a guaranteed ABI for future firmware. A full-ROM identity lookup
is another simple option for software supporting only these known images;
version 3.01 alone cannot distinguish the AS3000 and Neo layouts.

The three local SmallROM images (AS3000, old Neo and new Neo) have direct-only
device-descriptor handlers rather than this keyboard/direct selector. Their
USB transfer/suspend globals are not substitutes for the main-ROM mode byte.
`UpdaterReverterROM.OS3KOS` is a separate updater payload, outside the three
main-system ROM layouts in this table; its private globals were not established
by this discovery check.

## Reproduce

### Assembly bus-error handler

`find-direct-flag.S` now exports one entry, `find_direct_flag`, with no calls.
It uses 254 bytes of code plus two padding bytes, for exactly 256 bytes (`100`).
An assembler `.org` enforces the 256-byte limit. Size reduction removes discarded internal status/address assignments
and uses short branches, retaining signature/range/ambiguity checks, ICE
programming, register preservation and the bounded timeout epilogue.
It scans and arms the MC68VZ328 ICE comparator on a unique match, then returns
with `RTE`. Enter with ROM start/end in the interrupted A0/A1 (even addresses,
exclusive end). It preserves all interrupted registers; saved SR changes only by setting Z on
a timeout match. There are
no register return values. ICEMACR retains the actual mode-byte load opcode
address; the RAM operand is the long at that address +2.

This entry requires the 14-byte 68000 bus-error frame, not a normal call or an
ordinary interrupt frame. After restoring its temporary registers it discards
8 bytes of bus-error details, then uses the saved SR and PC for `RTE`. The
epilogue searches 64 readable bytes starting at saved PC, on even addresses,
for `000F4240` followed by a short BNE, optionally separated by `D283`
(ADD.L D3,D1). A match redirects saved PC to BNE and sets saved Z; no match
leaves the frame unchanged. It does not repair arbitrary faults. Saved PC must
be at or before the timeout marker in the copied worker.
The supplied ROM range must be readable; it is not a bus-fault-based map probe.

Only a unique, validated local signature enables ICE. Missing/ambiguous matches
and invalid ranges leave ICE untouched. The handler does not write the mode
byte. It programs exact address matching, ICEMCCR=`0003` (instruction read),
ICEMCMR=0, and ICEMCR=`005D` (SWEN, BBIEN, HMDIS, SB, CEN; PBEN clear), after
disabling the comparator and acknowledging stale BBIRQ. The level-7 handler
must already be installed and EMUIRQ unmasked in the interrupt controller.
That handler must clear CEN and acknowledge BBIRQ for one-shot behavior.
The ICE register layout is for MC68VZ328; AS3000's different model requires
separate review.

Build and inspect from the workspace root:

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/find-direct-flag.S -o /tmp/find-direct-flag-handler.o
m68k-linux-gnu-objdump -d /tmp/find-direct-flag-handler.o
```

Result: plain-68000 assembly passes; disassembly confirms no call/RTS, balanced
register saves, the ICE register writes and the bus-error-frame `RTE` epilogue.
The former callable scanner passed CPU-only QEMU tests against all three
original ROM images and boundary/ambiguity cases. Those tests do not establish
runtime acceptance of this new exception entry, frame continuation or ICE
interrupt delivery; these remain untested on hardware.

```sh
python3 betasync/research/usb/find-direct-flag.py
```

Inputs: the three original main images in `../abi-audit/rom-inventory.json`;
the script verifies their full SHA-256 identities. Result: PASS for all three,
including unique extraction, initialization, descriptor and store checks.
SmallROM distinction was inspected with GNU m68k objdump at base `400000`;
GET_DESCRIPTOR handlers reference the direct descriptor without a mode-byte
selection (AS3000 descriptor file offset `3750`, old Neo `4366`, new Neo found
from its direct device descriptor). This is static evidence, not execution or
physical-device acceptance. No saved state or device was touched. Generated
disassembly under `/tmp` is disposable; no screenshots or model oracle used.

Epilogue CPU test: `python3 betasync/research/usb/test-timeout-epilogue.py`.
PASS: actual assembly against the two older Intel paths and all three AMD
paths, last bounded candidate, missing/invalid matches and odd PC; other saved
SR bits preserved. This extracts the epilogue into a user-mode test wrapper;
it does not execute the hardware RTE, ICE setup or actual flash cleanup.
Neo 3.15 native timeout cleanup returns success, unlike the older workers.

### One-shot ICE interrupt handler

`direct-usb-ice-handler.S` exports the dedicated `direct_usb_ice_handler` IRQ
entry. It clears ICEMCR.CEN, acknowledges BBIRQ, reads the instruction address
from ICEMACR and its absolute RAM operand at +2, writes byte 1 there, sets D0=1,
and executes RTE. It saves/restores A0; all registers other than D0 and the
stacked PC/SR remain unchanged. There is no PC recording, validation or replay.
The scanner must have validated the instruction before arming ICE. This entry
assumes our BBIRQ; other level-7 sources must be dispatched elsewhere or disabled.
Assignment matches the firmware's exact mode state. No controller reset is done.

Build: `m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-ice-handler.S -o /tmp/direct-usb-ice-handler.o`.
Result: PASS assembly and disassembly review of the single-register save/restore,
MMIO writes, operand decoding, D0 assignment and RTE. Hardware delivery, startup
survival and USB enumeration remain untested.

### Combined image

`direct-usb-bootstrap.S` now contains the scanner, ICE handler and temporary
CPU trace bridge inline. It remains exactly 1024 bytes, linked at zero:

| Range           | Contents                                             |
| --------------- | ---------------------------------------------------- |
| `008`           | Bus-error pointer to `200`                           |
| `11C`           | Level-7 pointer to `380`                             |
| `200..37F`      | Signature scanner, timeout epilogue, trace installer |
| `380..39F`      | One-shot ICE handler                                 |
| `3A0..3C1`      | Temporary trace handler                              |
| `3C2..3C9`      | Discovered stop PC and saved trace vector            |
| Remaining bytes | Zero padding                                         |

Vector `24` is saved and installed dynamically, not supplied as a fixed image
pointer. Do not upload the zero-filled vector table over a running table. The
probe copies only `200..3FF` and updates the bus-error/level-7 pointers.

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-bootstrap.S -o /tmp/direct-usb-bootstrap.o
m68k-linux-gnu-ld -Ttext=0 --entry=find_direct_flag /tmp/direct-usb-bootstrap.o -o /tmp/direct-usb-bootstrap.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/direct-usb-bootstrap.elf /tmp/direct-usb-bootstrap.bin
```

The standalone `find-direct-flag.S` remains the earlier 256-byte scanner without
this bridge. The combined scanner requires unique matches for both mode-byte
and interrupt-initialization signatures, and saved T clear. Missing/ambiguous
signatures or existing T leave ICE and vector 9 untouched. Its bounded timeout
epilogue still runs to abort the erase worker. Only a timeout match after
successful discovery installs vector 9 and sets saved T. As before, ICE is
armed before timeout scanning; an invalid worker continuation can leave ICE
armed without installing the trace bridge. Supply the documented worker frame.

The shared interrupt signature is the following 20 bytes, scanned on even
addresses with at least 28 readable bytes remaining in the supplied ROM range:

```text
4278F302 21FC00FF FFFFF304 42B8F30C 42B8F310
```

It clears ICR, writes IMR=`00FFFFFF`, then clears ISR/IPR. Match+20 is the trace
stop: AS3000 3.01 `4CD024`, Neo 3.01 `5CF34C`, Neo 3.15 `41FFCA`. The handler
compares the ordinary frame's saved PC, clears bit 7 at `FFFFF305` to unmask
EMUIRQ, clears only T in the stacked SR, restores the original vector 9, and
returns with RTE. It preserves all registers and leaves ICE armed. No ROM
writes, mode-byte writes, hardware reset or A-line bridging occur in this stage.
The original timeout epilogue sets Z; the trace handler does not change Z.
Do not carry the temporary trace across a hardware/watchdog reset, which clears
T without restoring the vector. This remains a private ROM signature.

Reproduce (temporary outputs are removed by default; optionally supply an empty
output directory to retain diagnostics):

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py
```

Result: PASS unique stop discovery against all three SHA-256-checked original
main ROMs, exact 1 KiB layout, and original Neo 3.15 SmallROM warm restart through
main interrupt initialization. The runtime probe executes the actual combined
bus-error entry using a synthetic 14-byte frame and timeout continuation, then
jumps to original SmallROM `40059E`. It observes installation/restoration of
vector 9, verifies saved PC=`41FFCA`, stacked/live T clear, EMUIRQ unmasked,
resident bytes and level-7 vector intact through 60 further frames. Separate
match/nonmatch trace-frame cases verify all guest registers, PC, stack balance
and unrelated saved SR bits. Fresh NVRAM/RAM only; no screenshots or screen oracle.

This emulator does not implement ICE registers: later ICE interrupt delivery,
USB enumeration and physical-device acceptance remain unvalidated. AS3000 and
Neo 3.01 have static signature coverage only. The synthetic worker continuation
does not validate real flash-fault entry or native erase cleanup. The surviving
`200..3FF` range is upper vector space, not universally free RAM. Generated
binaries, logs and disposable NVRAM under `/tmp` need not be retained.

### Earlier warm-start audit: delivery blocker (2026-12-01)

Before the trace bridge above, the combined image had the following delivery blocker.
Static inspection of Neo 3.15 follows SmallROM `40059E -> 40123A`, main trailer
`46FF98 -> 410082 -> 417062`, and its interrupt initializer `41FFB6`. The
deferred restart's clear starts at `418`, and the reviewed main startup uses
scratch RAM at `490` or above. No overwrite of `300..31F` or direct replacement
of vector `7C` was recovered in these startup routines; this is not a complete
dynamic write trace or proof against all indirect stores.

However, `4005A4` and main `41FFBA` write `00FFFFFF` to IMR at `FFFFF304`,
masking EMUIRQ (bit 23). Analogous main initializers are AS3000 `4CD010`
(mask store `4CD014`) and Neo 3.01 `5CF338` (mask store `5CF33C`). The public
Neo enable-interrupt helper at `420164` accepts a restricted source set that
does not include EMUIRQ. Enabling ICE alone does not restore delivery after
these writes.

Correction to earlier vector advice: normal DragonBall interrupts are vectored
through IVR, not necessarily the 68000 autovectors. Neo SmallROM `400578`
programs IVR (`FFFFF300`) to `40`; the normal level-7 vector is therefore `47`,
at RAM `11C`, not `7C`. Main startup installs levels 3..6 at `10C..118`,
consistent with this IVR. The combined image has now been corrected to place its handler pointer at
`11C`, leaving `7C` zero. Until post-startup unmasking is fixed,
preserved handler bytes do not imply a callable handler. The earlier claim
that normal Neo level 7 necessarily uses vector 31 was incorrect.

### CPU trace alternative: A-line blocker (2026-12-01)

The simple proposal to trace from warm start until the later mode-byte load is
NOT verified as a working replacement for ICE, even with USB connected at boot.
All three inventoried main ROMs have an A-line dispatcher that discards its
six-byte exception frame and tail-jumps to the syscall without restoring SR:
AS3000 `4D12D4`, Neo 3.01 `5D5320`, Neo 3.15 `426768`. Entry to the exception clears live T; discarding the
frame loses the saved T. A trace handler that merely leaves saved T unchanged
cannot bridge this syscall.

Pattern: `206F0002301002800000` + mask `03FC` (older) or `07FC` (Neo 3.15) +
`41F9` + the four-byte syscall-table address +
`D1C05C8F20504ED0`. The final words are `ADDQ.L #6,SP; MOVEA.L (A0),A0;
JMP (A0)`, not RTE. Each main ROM has exactly one match.

Connected Neo 3.15 keyboard entry delivers `30001` to the foreground applet at
`41CBF4/41CBFA`, before the signature hook at `41CDAA`. Stock AlphaWord's
transport path calls its A-line stubs at file offsets `12EE4/12EE6` (A2E4/A2E8),
including the shared transfer handler reached from file offset `258`. Therefore
the attached-at-boot restriction does not remove this obstacle for AlphaWord.

Reproduce the isolated original-firmware execution test:

```sh
python3 betasync/research/usb/run-trace-syscall-probe.py /tmp/neo-trace-syscall-new
```

Use an empty output directory. Requires local original Neo 3.15 main/SmallROM,
GNU m68k GCC/binutils and `mame/neodiag`. The runner hash-checks firmware,
stages fresh disposable NVRAM, installs a RAM-only observer, and executes a
strlen syscall through the original A-line dispatcher. Result: PASS—the last
trace PC is the A06C stub (`70020`), strlen returns 3, and final SR is `2700`
(T clear). The trace vector and observer bytes remain intact. No physical USB,
user session, screenshots or model screen oracle are used.

Separate warm-start probes preserved vector `24`, resident code and tracing
through SmallROM restart and main interrupt initialization. Full connected-boot
probes (including a localhost virtual USB cable) did not reach the mode hook
within their bounded deadlines and do not establish connected-path success.
Raw runs under `/tmp/neo-trace-*` are disposable. That probe did not convert the production handler to CPU tracing. Bridging A-line dispatch or a different hook is needed
before claiming a trace-only design works for stock AlphaWord. The current
combined bridge stops earlier and leaves the later mode-byte hook to ICE.

### Current combined-bootstrap three-ROM regression (2026-12-01)

Run `python3 betasync/research/usb/run-trace-bridge-probe.py` from the workspace
root. Requires GNU m68k GCC/binutils, `mame/mame`, `mame/neodiag`, and the original
main/SmallROM files pinned by the runner and `abi-audit/rom-inventory.json`.
Default output is temporary and automatically removed; an optional empty output
directory retains diagnostics. Flash, RAM and configuration are disposable.

Result: PASS on AS3000 3.01, Neo 3.01 and Neo 3.15. The actual assembled
`direct-usb-bootstrap.S` executes from a synthetic erase-worker bus-error frame
through each original SmallROM warm restart and main initializer. Discovery,
EMUIRQ unmasking, T clearing, vector-9 restoration, and resident/vector retention
pass for 60 subsequent frames. Trace-handler match/nonmatch cases also preserve
registers, stack balance and unrelated saved SR bits.

Passive write taps shadow the unimplemented ICE registers: exact ICEMACR,
ICEMAMR=0, ICEMCCR=3, ICEMCMR=0 and ICEMCR=005D remain set through the original
selector's instruction fetch. Write taps reject subsequent comparator changes,
vector-11C changes, IVR changes, or EMUIRQ remasking after trace restoration.
At the fetch, IVR=40, EMUIRQ is unmasked and vector 11C still names the resident
ICE handler. Reviewed load opcodes are AS3000 `4CC860`, Neo 3.01 `5CC426`, and
Neo 3.15 `41CDAA`; the first two old runner expectations were two bytes too high.

No natural hook fetch occurred in the warm-start interval. The runner then
explicitly enters each unmodified ROM's MOVEQ/MOVE.B selector to observe the
would-trigger instruction fetch. Thus this verifies guest programming and
persistence up to a controlled hook access, not natural connected-USB reachability,
ICE hardware semantics, IRQ delivery, or physical-device operation. No ICE reads
or interrupts are fabricated and the production bootstrap is unchanged.

AS3000 full-upload follow-up (2026-12-01):
`python3 betasync/research/usb/run-trace-bridge-probe.py --variant as3000 --full-upload`
PASS. With SR=2700, overwrite and read back every byte at `000..3FF`, including
zero at vector 24, before synthetic bus-error entry. The bridge still discovers
`4C0000..500000`, arms `4CC860`, unmasks EMUIRQ at `4CD056`, restores vector 24
to zero, and retains resident code and ICE delivery configuration for 60 frames
and through the explicitly invoked original-ROM hook fetch. This direct RAM
installation does not execute USB command 02, a real faulting erase worker,
command 08, or ICE delivery. Full-block overwriting alone does not reproduce
the reported hardware failure in this warm-start fixture.

### Trace-only bootstrap (2026-12-01)

`direct-usb-bootstrap.S` now uses CPU tracing throughout; it programs no ICE
registers and supplies no vector 11C. The 1024-byte image can be uploaded as a
whole block at zero. The bus-error frame/timeout continuation requirements
remain unchanged; emulator entry is still synthetic, not a real USB erase fault.

After ROM/header/signature discovery, vector 24 remains installed until the
saved PC points at the USB mode-byte load. The trace handler writes mode=1
before that instruction executes, clears only saved T, and restores the previous
trace vector. Discovery has its existing bounded instruction budget; stage-2
tracing intentionally has no budget while waiting for the USB hook.

For an upcoming A-line, the handler restores its saved register, allocates a
second six-byte frame below the original trace frame, copies the original SR
(including T) into it, and sets its PC to the stock vector-28 dispatcher. RTE
consumes this new frame. The stock dispatcher therefore starts with T enabled
and the original SR/PC frame on its stack, exactly where it expects an A-line
frame. It decodes the original opcode, discards that frame and tail-jumps into
the real syscall. There is no hand-maintained syscall table and no opcode skip
or change to the syscall's native RTS return address. Other exceptions or explicit
SR writes can still interrupt tracing; arbitrary firmware paths are not proven.

Reproduce: `python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload`.
Use `--variant as3000`, `neo_3_01`, or `neo_3_15` to select one. Requirements and
hash-pinned firmware paths remain in the runner. Diagnostics are disposable by
default; an optional empty output-directory argument retains them.

PASS on all three ROMs: exact full-block readback; warm initialization with T
still active; two A06C strlen calls through traced stock dispatch, each returning
3; original A-line frame PC and stack layout; balanced argument/return stack at
the USB hook; mode assignment before the ROM load; preserved hook registers and
unrelated saved SR bits; one-shot T clearing and trace-vector restoration.
The syscall sequence and selector entry are controlled test inputs. Natural
connected-boot reachability, real flash-error/restart sequencing, USB enumeration
and physical-device operation remain unvalidated.

### Two-stage A-line retention check (2026-12-02)

Re-ran `python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload`
with disposable flash/RAM on AS3000 3.01, Neo 3.01 and Neo 3.15. All three
pass warm discovery, two stock A06C calls in stage 2, mode assignment before
the ROM load, T clearing and trace-vector restoration. The runner now also
asserts the stock vector 28 at stage-2 dispatcher entry and final shutdown.
The bootstrap installs vector 24 (trace), not a replacement vector 28 handler.

The new focused case is:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload --variant as3000 --discovery-syscall
```

Repeat with `neo_3_01` and `neo_3_15`. All three currently FAIL: a stock A06C
strlen call before main-ROM discovery returns 3 with vector 28 unchanged and
vector 24 still pointing at `direct_usb_discover`, but T is clear. Stage 1's
ordinary RTE return does not bridge an upcoming A-line; the interception exists
only in `direct_usb_trace_handler` after discovery. Thus vector retention alone
does not establish an active tracing hook. The focused fixture explicitly sets
the reviewed stock vector 28 and inserts the call in the RAM continuation;
it does not establish that a natural SmallROM warm restart executes this call.
No production bootstrap changes were made. Natural connected-boot operation,
other exceptions, and explicit firmware SR changes remain unverified.

Follow-up startup-order check (2026-12-02): instrumented discovery entry and
its stage-2 vector handoff on all three original warm-start paths. PASS:
AS3000 hands off with saved PC `4C007A`, Neo 3.01 at `5C007A`, and Neo 3.15
at `410082`; the pending opcode is `2E7C` (MOVEA.L immediate,SP) in every case.
No pending A-line opcode was observed during stage 1. Thus stage 2 is already
active before the main entry's first instruction, before applet initialization
and the main interrupt initializer. The initializer-ending signature is scanned
as a layout guard; its address in A3 is not used to defer this handoff in the
current trace-only source. The injected `--discovery-syscall` failure is outside
these observed startup paths and is not evidence of a reachable startup defect.

### AS3000 applet startup without USB emulation (2026-12-02)

The runner now accepts the requested images, installed consecutively at
`408000` (DebugTool), `40A044` (MicroPython), and `440C0C` (AlphaWordPlus):

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload --variant as3000 --applets /tmp/applets
```

Required files are `DebugTool.OS3KApp`, `MicroPython.OS3KApp`, and
`AlphaWordPlus.OS3KApp`. This run used SHA256
`9eeef362d5001cb0b81829c657dab027c4a1cf490694120cf7bb922cc03ce74b`,
`55dcdb003e1ed1d98a0460ea35d4f29d2c03aef9fd660ebf4a1c46f48cd946d8`, and
`22fc6a9b7ab96b332965074d81e88a61574c82bd118cd0a5122ff17eda348515`, respectively.
The runner records current input hashes and checks header/footer/length, ROM
identity and the MSG_INIT call-site bytes. It uses disposable flash/RAM and
native-key responses to stable LCD DDRAM prompts; no screenshots or USB cable,
USB/IP, packet host, or physical device is involved. The wall watchdog is 300 s.

Preparation completes a clean cold boot first, avoiding the fresh-battery
recovery/reset path with low vectors already overwritten. An ordinary warm
restart skips MSG_INIT via cookie `3568`; this fixture clears that cookie in
disposable RAM before the synthetic bus-error/bootstrap entry to require the
original firmware's complete applet initialization loop again. It does not
emulate the real erase fault or USB upload transport. MSG_INIT observations
account for the core's JSR target prefetch before its return-address push, and
return observations require the applet's RTS fetching the reviewed caller.
Trace-entry observations exclude ordinary applet reads of resident low RAM.

Result: all three MSG_INIT calls execute in the requested order and return
with T set: DebugTool SR=`A014`, MicroPython SR=`A000`, AlphaWordPlus SR=`A004`.
Vector 24 still names the resident trace handler (`38E` for this assembly), and
vector 28 remains `4D12D4`. Continuing natural startup FAILS the trace-retention
assertion after these calls: a later trace entry has saved SR=`2000`, saved
PC=`000000`, while the direct-mode byte is still zero and vector 24 remains
installed. The last normal traced PC is `44358C` in an AlphaWord timer-wait loop;
this is a localization point, not proof of the instruction that cleared T.
No natural USB-selector reachability is claimed without a cable.

The positive control bypasses that later startup interval and explicitly enters
the original ROM selector immediately after all three MSG_INIT returns:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload --variant as3000 --applets /tmp/applets --hook-after-init
```

PASS: two stock A06C calls return 3 with tracing retained; mode=1 is assigned
before the original `4CC860` load, saved T is intentionally cleared and vector
24 is restored. Thus MSG_INIT itself does not reproduce hook loss, but tracing
through the later natural startup interval is not reliable. Production bootstrap
assembly was not changed by this verification.

The same post-MSG_INIT failure also reproduces without `--full-upload`, preserving
the existing low vectors except the explicit bus-error/trace setup. The resident
write guard reports no code write before the failure. Thus it is not specific
to zeroing the complete low-RAM upload block.

### Post-MSG_INIT exception diagnosis (2026-12-02)

Run the same applet case with `--exception-log`. This enables the headless
MAME debugger, logs non-trace exceptions and continues automatically; default
output remains disposable. The observed sequence is:

```
vector=40 PC=0044358C CURPC=000003CC SR=2000 SP=0003FF28 TARGET=00000000
vector=46 PC=0000038E CURPC=000003CC SR=2600 SP=0003FF1C TARGET=004CD37A
vector=04 PC=00000008 CURPC=00000008 SR=2000 SP=0003FF22 TARGET=004D128A
```

`3CC` is the resident trace handler's RTE. The first interrupt uses vector 40,
whose pointer at `100` is zero. This precedes the trace frame with saved PC zero
and T clear. Thus the startup failure described above includes an invalid
interrupt destination; it is not evidence that an ordinary valid ISR fails to
restore T, nor is it established to reproduce a physical-device startup fault.
Tracing and A-line-vector retention alone were insufficient checks. Why the
emulator selects vector 40 and why that slot is unset remain to be qualified.

Other definite T-clearing mechanisms exist independently of A-lines:
AS3000 `4D12BE` is `STOP #2000` (loads the complete SR, including clear T),
and `4D12D0` is `MOVE.W D0,SR` (restores whatever T the caller supplied).
Interrupt/exception entry also clears live T while saving the prior SR for RTE.
By contrast `ORI.W #0700,SR` at `4D12C6` only raises the interrupt mask and
preserves T. The exception log localizes this particular failed applet run to
interrupt delivery, not a proven execution of the STOP instruction.

### Interrupt level versus trace-state diagnosis (2026-12-02)

The AS3000 MC68EZ328 derives from `m68000_device` (the generated cycle-level
core), not `m68000_musashi_device`. The generated core's debugger exception hook
runs after interrupt entry has cleared live T; therefore the SR=2000 log above
is not a measurement of the interrupted program's saved T bit.

The generated RTE tail (`m68000-sdf.cpp`, `rte_df`, and the equivalent partial
and indirect handlers) first sets `m_inst_state` from `m_next_state`, selecting
any pending interrupt. It then sets `m_next_state=S_TRACE` when restored SR has
T set. However, `state_interrupt_df` subsequently derives both the interrupt
mask and IACK address from `m_next_state`, not the selected state's retained
level. S_TRACE has no interrupt-level high bits. This source sequence explains
an acknowledged offset zero (vector 40 with IVR=40) when returning from the
trace handler while the timer interrupt is pending. The responsible generator
sequence is `m68000gen.py`'s `next_trace` expansion. It is strong evidence of an
emulator trace/interrupt arbitration defect; no emulator patch has yet been
built or tested in this investigation.

The stock AS3000 main interrupt initializer writes vectors 44/45/46 at
110/114/118; vector 46 points at 4CD37A. With IVR=40 a level-7 interrupt would
use vector 47 (pointer at 11C), not vector 40 (pointer at 100). A zero pointer
at 100 is consequently not evidence that the ROM forgot to initialize the
timer ISR. The unexpected selection of offset zero must be addressed first.

This qualifies the previous startup-failure conclusion: it is an emulator-run
failure with invalid interrupt selection, not established loss of tracing in a
valid firmware interrupt path. A normal ISR clears live T on entry and restores
the interrupted saved SR through RTE. That alone does not require tracing its
body or forcibly enabling T. Test the real timer vector/frame/RTE path after
qualifying the emulator arbitration before deciding whether IRQ bridging is
necessary. STOP is a separate potential T-clearing mechanism, not the observed
cause of this timer-wait reproduction.

### Static timer-wait T preservation (2026-12-02)

Reviewed the hash-pinned AS3000 3.01 ROM and the AlphaWordPlus input hash above,
independently of emulator execution. The specific wait sequence has no recovered
firmware path that discards the interrupted program's T bit:

- AlphaWord `44355C..44356C` passes callback=0, handle-output=0, the flag pointer
  A4 and delay 1000 to A0E8 (`452EEA`), i.e. TimerStart. The wait at
  `443586..443592` only loads offset 145, tests the byte at A5+145, branches,
  and returns. No STOP or SR write occurs in this wait loop.
- TimerStart (`4CFA56`) calls the save/mask helper at `4CFABE` and keeps its
  full returned SR in D4. `4CFB90..4CFB96` zero-extends that word and passes it
  to the restore helper. `4D12C4` reads SR before OR-ing interrupt mask 0700;
  `4D12CC` loads the supplied word back into SR. This pair preserves T.
- The initializer registers timer-service routine `4CF7F2` using interrupt
  source mask 2 at `4CF56C..4CF576`, putting it behind vector 46's dispatcher.
- Dispatcher `4CD37A` saves five registers (20 bytes), invokes the pointer at
  4222 when timer status bit 1 is set, restores exactly those five registers
  at `4CD398`, and RTEs at `4CD39C`. It does not store to or replace the original
  six-byte exception frame.
- Timer service `4CF7F2..4CF9B0` acknowledges timer status, advances counters,
  expires slots, and sets notification bytes (including writes at `4CF83A`,
  `4CF8B8`, `4CF982`). It has no SR-writing instruction, STOP, or exception-frame
  edit, and ends with balanced register restoration plus RTS. The callback is
  zero for this particular AlphaWord timer; arbitrary callbacks of other timers
  are outside this bounded conclusion.

Reproduce the disassembly with `m68k-linux-gnu-objdump -D -b binary -m m68k:68000
--adjust-vma=0x4c0000 --start-address=0x4cd37a --stop-address=0x4cd39e
betawise/tests/mame/asma3k/OS3KROM.OS3KOS`, then inspect the service and TimerStart
ranges above. For AlphaWord use `--adjust-vma=0x440c0c` on
`/tmp/applets/AlphaWordPlus.OS3KApp`. The hashes and key instruction windows
were checked against the actual files, not inferred from the emulator log.

Conclusion: ordinary timer interrupt entry temporarily clears live T, but its
untouched saved SR restores T through RTE. No interrupt-body tracing or forced
T re-enable is justified by this static path. This is not an exhaustive proof
for arbitrary firmware execution: the separate STOP path and callers that
explicitly supply an SR without T remain capable of clearing it.

### On-device last-trace PC record (2026-12-02)

Both `direct_usb_discover` and `direct_usb_trace_handler` now write the saved
exception-frame PC to the aligned big-endian longword at `000003FC..000003FF`.
This is the next instruction address in the trace frame, not the address of
the instruction that just finished. The upload initializes the record to zero;
no shutdown/abort cleanup clears it. Inspect these four bytes with DebugTool
after tracing stops. Successful mode-hook shutdown leaves the mode-load address
there (AS3000 `004CC860`).

The image remains exactly 1024 bytes. The named `last_trace_pc` slot is reserved
with `.org 0x3fc`; assembly fails if the preceding code/data no longer fits.
Reproduce with the existing GNU m68k build commands above and run
`python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload`.
The probe asserts the fixed symbol address and zero initial bytes, compares the
record with stage 1's discovery-handoff PC, and checks the final stage-2 record
against the original ROM USB-hook address while retaining the existing register,
stack, mode, and SR assertions.

Result: PASS on AS3000 3.01, Neo 3.01 and Neo 3.15, including both last-PC
assertions. The probe now snapshots syscall results at hook shutdown, before
the continuing ROM USB loop can reuse its disposable scratch area; asserting
those scratch bytes only at the next video frame was timing-dependent.

### Stage-2 T rearm for device STOP observation (2026-12-02)

The device's 3FC record was `004D12C2`, the saved next PC after AS3000
`4D12BE: STOP #2000`. Stage 2 now ORs 8000 into the saved SR for every
non-hook trace return, including the original frame passed to the A-line bridge.
It leaves other saved SR bits unchanged. The hook-match branch precedes this
rearm and still clears saved T and restores vector 24 intentionally. Stage 1
is unchanged; both stages retain their last-PC write at 3FC, and the image
remains 1024 bytes.

The dedicated reproduction executes NOP, STOP #2000, two stock A06C calls,
and the controlled original ROM selector:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload --stop-before-syscalls
```

The probe masks SoC interrupt sources before this controlled STOP case to
isolate SR rearming from the separate emulator IRQ arbitration problem. It
observes the actual stage-2 frame with saved SR=2000 before the repair, then checks traced stock A-line dispatch and the
existing mode/register/stack/one-shot-shutdown and final-3FC assertions. A saved
T-clear input alone is no longer an error in the natural-startup fixture;
application execution observed with T clear remains an error. This change does
not claim to repair or validate the emulator's separate interrupt-selection path.

Result: PASS on AS3000 3.01, Neo 3.01 and Neo 3.15 for the controlled STOP
probe. Device-test binary: `/tmp/direct-usb-bootstrap-last-pc-t-rearm.bin`,
1024 bytes, SHA256
`d169ff81e6012611ef72ca92290f915aa8cd73175c85ec1ba27662793a9b8602`.

### Re-enumeration comparison with neo-re AlphaUsb (2026-12-02)

Read the exact requested file
`/home/kirk/Projects/Alphasmart-clean/neo-re/smartapplets/alpha_usb_bw/AlphaUsb.c`;
it is byte-identical to the historical workspace copy. No code was changed in
neo-re. `complete_hid_to_direct` uses Neo 3.15 absolute addresses:
`41F9A0(1,NULL,0)`, `424780(100)`, byte `13CF9=1`, `44044E()`,
`424780(100)`, then `44047C()`. `mark_direct_connected` then calls System
callback `410B26`, and MSG_USB_PLUG returns status 11. Delay 100 is in
centiseconds (one second). These Neo addresses must not be called on AS3000.

The matching AS3000 stock HID-report completion path is `4E60E2..4E6114`:
`4E52E2(3,NULL,0)`, SleepCentiseconds(100), `4523=1`, `4E58A0()`,
SleepCentiseconds(100), `4E58D8()`. Another recognized report sequence sets
4523 after the disconnect, but likewise finishes by reconnecting.
`4E58A0` calls `4E4F22(81,3)` and clears session words 452C/452E;
`4E58D8` clears those words and calls `4E4F22(91,3)`. The latter writes the
PDIUSBD11 mode/clock pair through command F3: mode bit 10 changes from clear
to set, giving the software-disconnect/reconnect transition. Neither helper
clears 4523. Descriptor handler `4E5C6E` chooses the direct device descriptor
at `4EB0D0` if 4523==1; `4E5CA2` applies the same condition to configuration
selection.

Our hook only writes 4523=1, clears T and restores vector 24. Resumed ROM code
`4CC860..4CC8B6` selects the already-direct arm, sends applet message 3000C,
enters service `4E61F6`, and waits at `4CCEBA` for session
progress. Those entry steps do not perform the stock 4E58A0 / disconnect wait /
4E58D8 sequence. An existing host HID enumeration therefore is not forcibly
discarded merely by changing the descriptor-selection byte.

Missing operation: the stock disconnect/session-reset, sufficient disconnected
interval, and reconnect with the direct flag already set. The empty response
and first delay belong to completion of the host's SET_REPORT switch request;
our trace-hook path has no such triggering request. For a bootstrap adaptation,
reuse the controller-transition semantics in normal firmware execution context,
not an unqualified blocking call from the trace exception handler. This is
static control-flow comparison; no new device transition was executed here.

### Set direct mode before the initial reconnect (2026-12-02)

The current bootstrap now hooks the instruction immediately after the initial
CLR.B of the discovered mode byte. AS3000's hook is `4CC5AC`, after
`4CC5A6: CLR.B 4523`, and before initial reconnect call `4CC692 -> 4E5910`.
It sets 4523=1 there, clears saved T and restores the old trace vector. Keeping
tracing to the former 4CC860 selector would add diagnostic confirmation but is
not needed for descriptor selection or direct-mode entry.

Discovery still validates the unique mode-load signature to recover the mode
byte address, then searches only the preceding ROM range for a unique
CLR.B abs.l of that address. There is also a later cleanup clear (`4E67CC` on
AS3000), so a whole-ROM uniqueness assertion for the clear would be wrong.
The callback PC and the mode-byte pointer are now stored separately as
`trace_pc` and `trace_mode`; no instruction operand is inferred from the new
hook's following instruction. Corresponding new hook PCs are `5CC16E` on Neo
3.01 and `41CAC8` on Neo 3.15. All previous statements about shutting down at
the mode-byte load describe older binaries.

T rearming remains active for all non-hook stage-2 returns. Both trace stages
still record the saved next PC at 3FC..3FF; a successful AS3000 run now leaves
`004CC5AC`, not `004CC860`. The upload is still exactly 1024 bytes.

Reproduce the controlled STOP/A-line and early-clear checks with:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload --stop-before-syscalls
```

The fixture executes the original CLR before entering the new hook, checks
that the flag was zero at hook entry, then verifies flag=1, preserved registers
and unrelated SR bits, intentional T shutdown, vector restoration and the final
last-PC record. For AS3000 it also follows original ROM execution into the
initial USB reconnect routine and checks flag=1, T clear, vector restored and
unchanged last-PC record at that point. This is CPU/RAM verification without
USB enumeration or hardware acceptance claims.

Device-test binary: `/tmp/direct-usb-bootstrap-early-direct.bin`, 1024 bytes,
SHA256 `8e11fed377bb5952b5c4607526c7bb06f737bf904932b61dac1143014fcb5b2e`.

Result: PASS on AS3000 3.01, Neo 3.01 and Neo 3.15 for STOP recovery, traced
A-line dispatch, post-clear mode assignment, shutdown and 3FC checks. AS3000's
additional first-reconnect assertions also PASS.

### Register-free stage-1 common path (2026-12-02)

`direct_usb_discover` now records the saved PC directly from the six-byte
exception frame, decrements the discovery budget through absolute-short RAM,
and checks the saved PC without using a guest register. PCs below `408000`,
or outside the first 256 bytes of a candidate main-ROM block, return directly
with RTE. Only a possible header saves D0–D3/A0–A3 and enters the existing
validation/scanning path. The old common path saved and restored those eight
registers on every trace entry (64 bytes of stack traffic per entry).

The low-word test is a byte test of the high byte of the saved PC's low word;
it is equivalent to the previous unsigned `< 0100` check. Range/budget aborts
still clear only stacked T and restore vector 9. Header rejection, successful
discovery, the USB hook, A-line bridging, T rearming and 3FC recording retain
their previous behavior. Resident start remains `200`, and the image remains
exactly 1024 bytes; telemetry remains at `3FC`.

Focused cycle measurements on the AS3000 M68000 emulator, from the handler's
first instruction to immediately before RTE:

| Case                             | Previous binary | Fast discovery |      Change |
| -------------------------------- | --------------: | -------------: | ----------: |
| Stage 1, RAM/SmallROM PC         |             266 |             98 | -168 cycles |
| Stage 1, non-header ROM position |             312 |            154 | -158 cycles |
| Stage 2, ordinary NOP / T rearm  |             124 |            124 |   unchanged |

These exclude exception-entry and RTE overhead, and are not a whole-boot or
physical-device timing measurement. The A/B baseline reassembled byte-for-byte
to the previous device-test SHA256 `8e11fed377bb5952b5c4607526c7bb06f737bf904932b61dac1143014fcb5b2e`.
`totalcycles` at entry/exit debugger breakpoints provides the measurements.
An experimental BSET/BCLR replacement for stage 2's ORI/ANDI measured no faster
and was reverted. Stage 2 already saves only A0 and peeks at the next opcode to
preserve A-line tracing; this change does not implement call step-over or an
alternative A-line vector hook.

Focused handler cases stop before RTE to inspect all D0–D7/A0–A6, original SP,
stacked SR/PC, budget, vector 9 and 3FC. This permits invalid/out-of-range saved
PC tests without executing those PCs. Run each case against all three ROMs:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case ram
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case smallrom
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case trailer
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case header_miss
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case header_match
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case range_abort
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case budget_abort
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case stage2_normal
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case stage2_rearm
python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload --stop-before-syscalls
```

Result: all 27 focused ROM/case combinations pass. The normal regression
separately exercises actual RTE, SmallROM/main handoff, STOP trace repair,
native A-line dispatch, the post-clear assignment and intentional trace
shutdown. AS3000 additionally verifies the flag at the initial reconnect.
The new binary has not been tested on a physical device.

Device-test candidate: `/tmp/direct-usb-bootstrap-fast-discovery.bin`, SHA256
`6d2bbf0307e5808eafe78768eeb35e35e8f9806363c246a91ad4c8dd7c69c46a`.
The prior `/tmp/direct-usb-bootstrap-early-direct.bin` remains unchanged.
