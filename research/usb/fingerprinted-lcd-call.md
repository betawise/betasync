# Fingerprinted LCD call candidate, 2026-12-02

`direct-usb-bootstrap-fingerprint.S` replaces the two fixed LCD PCs in the
blank-interval candidate. It retains the exact native RAM-clear optimization,
A-line adapter, T rearming, early direct-mode write and last next-PC at 0x3FC.
Resident origin is 0x120 and upload remains exactly 1024 bytes. The earlier
sources and binaries are separate comparison candidates.

## Recognition and return

On each SmallROM trace, inspect the possible guest return address beneath the
six-byte trace frame, preserving A0. Reject odd addresses and addresses outside
the bounded SmallROM window before dereferencing. Require this call boundary:

```asm
        jsr     LCD_ENTRY       ; absolute long, operand equals saved trace PC
RETURN: addq.l  #4,sp
        jsr     NEXT_FUNCTION   ; absolute long
```

The preceding JSR opcode, its actual target and the ADDQ/JSR opcode pair all
have to match. Neither function address nor the call site's PC is embedded.
The caller sequence occurs exactly once in each reviewed stock SmallROM; the
runner independently asserts this before mutating fixtures. AS3000/Neo 3.01
push zero with CLR.L, whereas Neo 3.15 pushes D7 after clearing it: recognition
does not depend on that encoding difference. This no longer catches the
incidental Neo GPIO-tail PC that the previous address-based candidate did.

On a match, save the actual return PC, replace the guest return with the RAM
trampoline and clear saved T. The original routine executes untraced. Its RTS
enters the trampoline, which constructs an RTE frame using the returned SR and
original return PC, sets T, and resumes the caller with unchanged registers.

This implementation checks the live call boundary, rather than scanning the
ROM once or copying/relocating its startup dispatcher. The check remains active
after the first match. It is a smaller mechanism within the fixed upload budget.
No match leaves tracing active. This supports relocated instances of the reviewed
call convention, not arbitrary future firmware: an unrelated identical call
pattern in a different ROM would also match. There is no runtime whole-ROM
ambiguity scan; only the reviewed images have been established to be unique.
A valid new implementation must still have the expected ordinary RTS contract.

## Size and timing

To fit in 1 KiB, the first 20 bytes of the bus-error entry become five scratch
longwords after execution has passed them. Exported `bootstrap_scratch_start/end`
identify exactly that dead region. The payload is one-shot; reupload before a
second bus fault. Code-integrity checks exempt only those bytes and the two
previously documented mutable stage-2 operands. All remaining bytes are checked.
Live code finishes at 0x3FC, immediately before diagnostic storage.

The focused ordinary SmallROM case costs 236 cycles before RTE versus 196 in
the fixed-PC candidate; RAM return costs 126 versus 142. A successful LCD match
costs 418 once per invocation. Reject costs depend on the candidate stack value.
Stage-2 steady cost stays 76. These exclude exception entry/RTE and do not
measure whole-device boot time. The clear recognition now follows the SmallROM
range classification, avoiding duplicate range checks. A byte test of initial
SSP computes the same reviewed 0x500000/0x600000 ROM bounds more compactly.

## Reproduction and results

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --assembly betasync/research/usb/direct-usb-bootstrap-fingerprint.S --full-upload --stop-before-syscalls
python3 betasync/research/usb/run-trace-bridge-probe.py --assembly betasync/research/usb/direct-usb-bootstrap-fingerprint.S --handler-case lcd_skip --lcd-fixture relocated
```

All 22 focused cases passed on all three ROMs (66 cases). Six extra LCD fixtures
passed on all three ROMs (18 cases): relocated caller/callee, damaged following
opcode, damaged call opcode, wrong call target, aligned out-of-range return and
odd in-range return. The negative cases assert unchanged guest return, T and
trampoline storage. The relocated fixture changes only disposable ROM images;
this is not a device ROM patch. An odd in-range stack value on Neo 3.15 exposed
the need for the alignment guard during development; it is now a regression.

The three-ROM full-upload integration passed: real LCD return trampoline,
STOP T rearming, two traced native A06C calls, early mode assignment, retained
3FC record, code integrity and restored vectors. No screenshot oracle is used.
The known emulator trace/IRQ limitation remains; physical USB enumeration and
speed require device testing.

Build:

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-bootstrap-fingerprint.S -o /tmp/direct-usb-fingerprint.o
m68k-linux-gnu-ld -Ttext=0 -e find_direct_flag /tmp/direct-usb-fingerprint.o -o /tmp/direct-usb-fingerprint.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/direct-usb-fingerprint.elf /tmp/direct-usb-bootstrap-fingerprint.bin
```

SHA-256: `c3d29fbced06836383eec02027c5f247d064459e4e8e72b78d6d3fc96c2b3be9`.

The final binary also passed AS3000 natural MSG_INIT for DebugTool, MicroPython
and AlphaWordPlus in that order, then the controlled native syscall/USB checks.
The original `/tmp/applets` directory disappeared during this session, so final
acceptance used copies of these available repository artifacts:

| Input                                                          | SHA-256                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------ |
| `betawise/applets/DebugTool/DebugTool.OS3KApp`                 | `28eef3149a0a9126b3b65e48764423e6a399b5c856afc9748ec2823c90f826b1` |
| `betawise/applets/MicroPython/build-basic/MicroPython.OS3KApp` | `4d2ef3edddf2f03c0b9c54e6913930373f30448f42387c58a73c873e306b0fff` |
| `Ghidra/Alphasmart 3000/SmartApplets/AlphaWordPlus.OS3KApp`    | `22fc6a9b7ab96b332965074d81e88a61574c82bd118cd0a5122ff17eda348515` |

Copy those three inputs into a disposable directory preserving their basenames,
then run the same runner with `--variant as3000 --applets DIRECTORY
--hook-after-init --assembly betasync/research/usb/direct-usb-bootstrap-fingerprint.S`.
These DebugTool/MicroPython hashes differ from the original `/tmp/applets`
fixtures; this does not claim final acceptance with those missing exact builds.

## Follow-up blank-screen report and milestone profile

Device report: roughly 10–20+ seconds blank, followed by possibly faster applet
initialization. Add `--profile-startup` to the applet command above. It counts
stage-2 entries during the warm phase and distinguishes the steady 76-cycle
path by its installed RTE ownership-check patch. In the same available-repository
applet fixture, the run passed with these cumulative counts:

| Milestone                 | Stage-2 entries | Entries after steady patch |
| ------------------------- | --------------: | -------------------------: |
| Before DebugTool INIT     |         184,559 |                          0 |
| After DebugTool INIT      |         190,561 |                        221 |
| Before MicroPython INIT   |         205,148 |                     14,808 |
| After MicroPython INIT    |         388,289 |                    197,949 |
| Before AlphaWordPlus INIT |         403,230 |                    212,890 |
| After AlphaWordPlus INIT  |         404,654 |                    214,314 |

Thus the steady-path optimization starts _inside_ DebugTool initialization in
this run, which is consistent with faster work after applet initialization
starts. It does not accelerate the preceding 184,559 ordinary entries: at 110
cycles each, those alone cost about 20.3 million handler cycles. The emulator's
configured AS3000 clock is 16 MHz, explicitly marked unverified in its driver;
that gives about 1.27 seconds of handler work, excluding trace entry/RTE,
firmware instructions and physical hardware timing. The one-time discovery
scan is another roughly 6 million cycles. This controlled warm-start profile
does not by itself explain a physical 10–20-second blank interval. It omits
actual flash-worker cleanup and the deferred clear preceding its synthetic
warm continuation. Do not attribute the whole device delay to LCD or MainROM
initialization without locating its start relative to the upload/erase fault.

### Corrected path after the device timing clarification

The user located the long blank interval after the erase-failed message and
its short visible pause, before “Initializing AlphaSmart.” Inspection found
that the previous synthetic warm continuation preserved MainROM's initialized
cookie (AS3000 word 0x3566=0x0D89). Actual deferred restart clears that RAM first,
so MainROM executes the hardware initialization block the warm fixture skipped.
The earlier 184,559 pre-INIT count is therefore not representative of this path.

`--restart-clear` now points the synthetic worker's final JMP at the original
SmallROM clear prelude, not directly at warm restart. The runner checks its
`MOVEA.W #0x418,A4; BRA.S loop_compare` bytes before use. The actual ROM tail
clears RAM, clears its restart flag and calls warm restart. The payload's exact
clear-loop optimization remains active, so this checks its resumed execution
as well as the resulting cold MainROM state. This option currently requires
`--applets` (and therefore AS3000) so early low-level initialization cannot be
mistaken for complete startup by the bare fixture's old ready predicate.

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --assembly betasync/research/usb/direct-usb-bootstrap-fingerprint.S --variant as3000 --applets DIRECTORY --hook-after-init --profile-startup --restart-clear
```

PASS with the same documented repository applet hashes:

| Milestone                 | Stage-2 entries | Entries after steady patch |
| ------------------------- | --------------: | -------------------------: |
| Before DebugTool INIT     |         886,741 |                          0 |
| After DebugTool INIT      |         892,743 |                        221 |
| Before MicroPython INIT   |         907,330 |                     14,808 |
| After MicroPython INIT    |       1,090,471 |                    197,949 |
| Before AlphaWordPlus INIT |       1,105,412 |                    212,890 |
| After AlphaWordPlus INIT  |       1,135,523 |                    243,001 |

The corrected pre-INIT path adds 702,182 trace entries. At 110 ordinary handler
cycles, the pre-INIT handler work alone is approximately 97.5 million cycles,
or 6.1 seconds at the emulator's configured 16 MHz. Trace exception entry/RTE
and original firmware add further work. This is consistent with a substantial
physical blank interval; it is not a physical timing measurement. The tested
path now includes the actual clear/restart tail but still starts after a
synthetic worker continuation rather than performing a destructive erase.
No payload source/binary changed in this profiling follow-up. The next useful
skip targets are the returning MainROM system-initialization calls before the
applet-init dispatcher, rather than additional SmallROM LCD shortcuts.
