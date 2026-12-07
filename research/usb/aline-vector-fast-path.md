# A-line vector fast-path candidate, 2026-12-02

`direct-usb-bootstrap-aline.S` is a separate candidate, retaining the register-free
stage-1 optimization in `direct-usb-bootstrap.S`. The existing main source and
previous device-test binaries are unchanged.

## Mechanism and measured benefit

Ordinary stage-2 trace entries now save **no guest registers** and read no guest
opcode. They copy the saved PC to 3FC, compare it with the discovered hook PC,
rearm T, check ownership of vector 10 at 28, and RTE. The compare's long immediate
operand is patched once by discovery while stage 2 is not executing. This runs
from writable RAM on the reviewed plain-68000 cores, without an instruction cache.

Instead of recognizing an upcoming A-line opcode on every trace, vector 28 points
to a tiny adapter. Hardware A-line entry provides the original SR/PC frame; the
adapter creates a synthetic RTE frame and RTEs into the saved stock dispatcher.
The dispatcher sees its original exception frame and the unchanged guest registers.
The copied SR preserves the caller's T bit: an untraced caller remains untraced.

Focused MAME measurements, from trace-handler entry to immediately before RTE:

| Stage-2 case                        | Previous candidate | A-line-vector candidate |
| ----------------------------------- | -----------------: | ----------------------: |
| Ordinary entry, vector installed    |         124 cycles |              110 cycles |
| Rearming a saved frame with T clear |         124 cycles |              110 cycles |

This is about 11% less **handler** work on ordinary entries, not an 11% whole-boot
measurement. Exception entry and RTE are excluded. Actual A-line calls now pay
hardware exception entry plus the adapter, so their rare path differs from the
old pre-dispatch bridge. No physical-device speed or enumeration claim is made.

The USB hit still writes 1 immediately after the initialization clear, clears T,
restores vector 9 and restores the saved A-line vector when our adapter owns it.
It retains the last next-PC record at 3FC. Only the hit and rare vector-maintenance
paths save A0. Code starts at **1C0**, above the reviewed used vector range through
11F, to accommodate the adapter; total upload size is still 1024 bytes.

## ROM vector registration/readback ordering

The ROM does not merely write vector 28. It immediately compares its readback
with the expected stock handler and displays a power-cycle/update warning if it
differs. Reattaching our adapter between the write and compare triggers that guard.

| ROM         | Store stock pointer through A4=28 | Immediate readback compare |
| ----------- | --------------------------------- | -------------------------- |
| AS3000 3.01 | `4D0A64`                          | `4D0A6A`                   |
| Neo 3.01    | `5D4A34`                          | `5D4A3A`                   |
| Neo 3.15    | `425AAA`                          | `425AB0`                   |

All three hash-pinned images have the same `28BC <handler>; 0C94 <handler>`
sequence. When vector 28 has changed, the rare maintenance path checks the next
opcode. It defers reattachment across `CMPI.L #imm,(A4)` (`0C94`), allowing the
ROM to complete its compare. The following trace reattaches while preserving the
compare's stacked CCR, so its BEQ behaves normally. The steady path still does
not save A0 or fetch an opcode.

The prototype supports stock ROM registration and tested direct replacements.
Arbitrary third-party A-line hooks that already chain back to this adapter are
outside its contract: recapturing such a hook could create a chain cycle. The
requested three-app set retained the stock dispatcher behind the adapter in the
AS3000 test.

## Verification

The runner understands both source layouts using exported symbols. It excludes
only the explicitly mutable four-byte compare immediate from resident-code
integrity checks; the rest of the handler code remains checked. Its STOP-frame
observer accounts for the ordinary path no longer pushing A0.

Pass results:

- **45 focused cases**: 15 cases on all three ROMs. These check every D/A register,
  SP, saved SR/PC, budget, vectors and 3FC, including installation, replacement,
  uninitialized vector, deferred readback, and traced/untraced adapter frames.
- **All three original warm-start paths**, full 1024-byte upload, controlled STOP
  with saved SR=2000, two native A06C strlen calls returning 3, traced stock
  dispatch, post-clear flag assignment, T shutdown and both vector restorations.
- AS3000 also checks flag=1 at the first reconnect routine.
- **AS3000 with DebugTool, MicroPython, AlphaWordPlus**: native MSG_INIT entries
  and returns occur in order with tracing retained. The fixture then enters the
  controlled selector after INIT and repeats the syscall/hook/restoration checks.
  This is not full connected-startup/USB-enumeration or physical-device acceptance.

Reproduce from the workspace root:

```sh
python3 betasync/research/usb/run-trace-bridge-probe.py --full-upload --stop-before-syscalls --assembly betasync/research/usb/direct-usb-bootstrap-aline.S
python3 betasync/research/usb/run-trace-bridge-probe.py --variant as3000 --applets /tmp/applets --hook-after-init --assembly betasync/research/usb/direct-usb-bootstrap-aline.S
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case stage2_normal --assembly betasync/research/usb/direct-usb-bootstrap-aline.S
python3 betasync/research/usb/run-trace-bridge-probe.py --handler-case stage2_readback --assembly betasync/research/usb/direct-usb-bootstrap-aline.S
```

Other focused `--handler-case` values are `ram`, `smallrom`, `trailer`,
`header_miss`, `header_match`, `range_abort`, `budget_abort`, `stage2_rearm`,
`stage2_install`, `stage2_replace`, `stage2_uninitialized`, `aline_traced`, and
`aline_untraced`. Each runs all three ROMs unless `--variant` is supplied.
Temporary regression outputs are removed by default.

Build:

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-bootstrap-aline.S -o /tmp/direct-usb-aline.o
m68k-linux-gnu-ld -Ttext=0 -e find_direct_flag /tmp/direct-usb-aline.o -o /tmp/direct-usb-aline.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/direct-usb-aline.elf /tmp/direct-usb-bootstrap-aline-vector.bin
```

Candidate: `/tmp/direct-usb-bootstrap-aline-vector.bin`, 1024 bytes, SHA256
`3237ad2ae5eec1bf0935430c79529c7e0e451532565c4d2057589cd5421aa94a`.
Previous `/tmp/direct-usb-bootstrap-fast-discovery.bin` remains SHA256
`6d2bbf0307e5808eafe78768eeb35e35e8f9806363c246a91ad4c8dd7c69c46a`.
