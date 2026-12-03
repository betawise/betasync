# RAM-preserving warm restart candidate, 2026-12-02

**Device-rejected path:** the no-clear variant faults in MainROM applet
selection after the updater overwrites its table. Do not treat this as a
file-preserving installation method. Reverting to bulk clearing is also not
certified to preserve user files. See the exact overlap regression below.


`direct-usb-bootstrap-warm.S` is a separate candidate for the non-mutating erase
failure scenario. The prior clearing candidates are unchanged. Resident origin
is 0x120, payload size 1024 bytes and last traced next-PC remains at 0x3FC.

## Device follow-up limitation

The device still performed applet initialization and a long blank interval.
The completed-session test below started after a synthetic worker continuation;
it did not establish that real SmallROM entry/upload/erase preserves MainROM
state. SmallROM overwrites RAM overlapping MainROM applet tables. See
`warm-restart-diagnostic.md` and use its snapshots before concluding that the
bypass selected warm initialization on hardware. Unchanged flash alone is not
a sufficient precondition.

## Change

The original stage-1 recognizer still requires the actual SmallROM clear loop
bytes, A4=0x418, a SmallROM PC and a limit matching the initial SSP minus 0x10000.
Instead of executing that loop, set A4 to its final limit, reproduce its final
NZVC while preserving X/other saved SR bits, and resume after its ten bytes.
No writes to the recognized clear range are performed. The native restart-flag
clear and call into warm restart execute normally. The RAM erase worker's flash
read-array/protection cleanup is not bypassed or changed.

This retains MainROM's initialized-state and applet-init cookies when they were
valid beforehand. MainROM can then use its normal warm path, preserving its
applet state and skipping MSG_INIT, rather than repeating the full cold setup.
This is for retained RAM consistent with unchanged flash; it does not claim
that a partially successful erase or changed installed applet set can reuse the
same state. If the initial cookies are invalid, MainROM retains its own decision
to initialize; the payload does not manufacture valid cookies.

All fingerprinted LCD-call and stage-2 mechanisms from the preceding candidate
are retained. The first 20 dead bus-entry bytes still become scratch after use;
this remains a one-shot payload requiring reupload before another bus fault.

## Verification

The runner uses exported `preserve_restart_ram=1` to change expected clear-case
contents: every byte of 0x418..limit stays at its pre-entry marker value, with
both outside guards intact. All registers, SP, saved PC, final A4, NZVC and X
are independently checked. Normal-X and cleared-X positive cases, rejected
opcode and midloop cases passed on all three ROMs (12 focused cases). The
preserving handler takes 396 cycles before RTE, independent of RAM size.

All three ROMs passed full-upload controlled integration through the actual
SmallROM clear/restart tail, native A06C calls, STOP T rearming and early USB
mode assignment. Those bare fixtures are not completed retained applet sessions.

For the stronger AS3000 warm-session acceptance, prepare a complete disposable
boot with the three repository applet artifacts/hashes documented in
`fingerprinted-lcd-call.md`, then run:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --assembly betasync/research/usb/direct-usb-bootstrap-warm.S --variant as3000 --applets DIRECTORY --hook-after-init --profile-startup --restart-clear --full-upload
```

PASS: initial cookies 0x3566=0x0D89 and 0x3568=0x2675 were required before the
upload. The actual ROM clear/restart tail ran with its loop intercepted. No
warm-phase MSG_INIT occurred; the tracer observed the real applet-initializer
return via the trace frame, not a ROM scan/prefetch read. All previously nonzero
exception vectors from 0x0C through 0x11C (except the intentionally interposed
trace/A-line slots) matched the prepared session values at that return. Two
native A06C calls returned correctly; mode=1 after the USB initialization clear,
T cleared and the trace/A-line vectors restored. No screen inference is used.
This is emulator acceptance, not measured physical speed or enumeration.

## Build

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-bootstrap-warm.S -o /tmp/direct-usb-warm.o
m68k-linux-gnu-ld -Ttext=0 -e find_direct_flag /tmp/direct-usb-warm.o -o /tmp/direct-usb-warm.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/direct-usb-warm.elf /tmp/direct-usb-bootstrap-warm.bin
```

SHA-256: `0f20f9ee81bf4cdbd5c9d0758d473da0ada9caef7c55ed55de69834f80415b01`.

## Static restart/protocol audit

The payload does not locate or embed the warm-restart PC. At a traced PC it
matches `429C B9FC <limit> 65F6`, with A4=0x418 and the checked SmallROM limit,
then advances that saved PC by ten bytes. Stock ROM code performs the subsequent
restart-flag clear and restart call. This skips zeroing, not a memory copy.

All three direct references to warm restart in each reviewed SmallROM have this
clear immediately beforehand (two USB event paths and one serial path):
AS3000 calls 402272/402348/40320A; Neo 3.01 401702/4017D8/4026BC; Neo 3.21
401882/401958/402712. The listed PCs are audit evidence, not payload constants.

In AS3000 SmallROM, protocol command 08 reaches 40292C, sets the deferred
restart byte at 1C96, and responds 52. The event callback later handles the
request through a clear/restart tail. It does not inspect an argument choosing
RAM preservation. The alternate request at 402940 also sets the same flag.
The reviewed USB cable-loss handling resets connection/controller state and
returns to the SmallROM updater event loop; that loop has no normal cable-loss
return into MainROM. No stock RAM-preserving SmallROM protocol exit was found.
This is static-path evidence, not a physical unplug test or proof about every
possible indirect/unsupported firmware path.

## Exact device-fault attribution

The reported address error at 0x0AAA47FF, next instruction 0x4C8850, matches
the stock erase-worker copy exactly. SmallROM copies 402E42..4030B0 to RAM
0C1C..0E8A even with no user upload to that buffer. Worker bytes from ROM
402FA8 land at RAM 0D82, MainROM applet table slot zero, as 0AAA47EB. MainROM
4C884A loads that slot and 4C884E reads a word at pointer+14, yielding precisely
0AAA47FF. This proves corrupted retained applet metadata, not an unrelated
tracer fault. It does not establish whether file data survived.

Reproduce the static original-ROM check with
`python3 betasync/research/usb/test-warm-worker-overlap.py`. Future installation
acceptance must replay actual SmallROM entry/traffic/worker execution, reconstruct
required volatile metadata through a verified firmware path, and compare
preexisting file contents and metadata before/after on disposable state. The
synthetic continuation tests did not exercise the corruption.
