# Rejected SmallROM bootstrap research

This directory contains this chat's SmallROM/direct-USB bootstrap investigation,
its payload sources, probes and experimental host tools. Older USB protocol,
native applet, MTP/MSC and general host-report research remains in `betawise`;
the earlier RAM-applet feasibility note remains in `neotools`.

This is separate from the BetaSync application. Nothing here is an approved
installation procedure. Firmware images, user backups and raw capture archives
are not distributed here.

## Outcome: unsuitable for preserving the files we want to access

The SmallROM bootstrap was intended to obtain direct USB access without first
installing a switcher applet. It successfully enabled direct USB on a device,
but **does not satisfy the requirement to preserve existing user files**.

SmallROM uses MainROM's RAM for USB state, staging and copied flash workers.
The erase worker is copied to `0x0C1C..0x0E8A` even without a user-data upload,
overwriting MainROM's applet table at `0x0D82`. Other working areas overlap the
potential file-record region. The stock exit clears RAM before restarting;
MainROM's cold reconstruction also clears its heap. Recovering usable firmware
by clearing/resetting this state can destroy the very files direct USB was
supposed to retrieve. A reset acceptable to a user who has backed up their data
is not a generally acceptable file-access installation method.

Skipping the clear did not solve this: the device faulted reading `0x0AAA47FF`
near `0x4C8850`. The copied worker puts `0x0AAA47EB` in applet table slot zero;
MainROM dereferences it at offset `0x14`, reproducing that address exactly.
Clearing only the applet-init cookie still uses the damaged tables. Forcing
cookies valid is not a repair. **No file-preserving variant was demonstrated.**
This is not proof that every request destroys every file: actual damage depends
on live metadata. It is a rejection of the preservation guarantee, not an
invitation to try another reset on valuable data.

- [Exact fault and diagnostic layout](warm-restart-diagnostic.md)
- [Cookie reconstruction and SmallROM command/RAM effects](smallrom-ram-impact.md)
- [Warm-start attempt and its rejected assumptions](ram-preserving-warm-restart.md)
- [Observed Neo SmallROM entry writes](neo-smallrom-entry-impact.txt)
- [Neo recovery profiles and emulator qualification](neo-recovery.md)
- [AS3000 filename and file-table copy experiment](filename-copies.md)
- [Power-on chord/password and UI filename-copy experiment](filename-ui-copies.md)
- [Populated dump diagnosis and USB round-trip procedure](populated-ram-roundtrip.md)
- [Reproducible original-ROM overlap regression](test-warm-worker-overlap.py)

## Current 1024-byte source and offline build

The latest diagnostic source is
[`direct-usb-bootstrap-warm-probe.S`](direct-usb-bootstrap-warm-probe.S).
It records clear interception and AS3000 initialization cookies at
`0x3E0..0x3F7`; `0x3FC` retains the last traced next-PC. It remains an unsafe
research payload, **not a fix or installer**. The earlier working direct-mode
source and all later optimization attempts are retained alongside it.

From the AlphaSmart workspace root, with GNU `m68k-linux-gnu` tools installed:

```sh
python3 betasync/research/usb/build-bootstrap.py --output /tmp/direct-usb-bootstrap-warm-probe.bin
```

The builder verifies the archived SHA-256, exact 1024-byte size, bus-vector
entry and last-PC slot. It performs no USB operations. Latest diagnostic hash:
`b67d86050eb8f20812ab237a34825e13128cd46fc56f2f6a9feb618a8253f8e8`.
Use `--variant` to build earlier sources listed in
[`bootstrap-builds.json`](bootstrap-builds.json). Output artifacts belong outside
the repository. From the BetaSync repo root, use `python3
research/usb/build-bootstrap.py --output /tmp/direct-usb-bootstrap-warm-probe.bin`.

Equivalent direct commands from the workspace root:

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-bootstrap-warm-probe.S -o /tmp/direct-usb-warm-probe.o
m68k-linux-gnu-ld -Ttext=0 -e find_direct_flag /tmp/direct-usb-warm-probe.o -o /tmp/direct-usb-warm-probe.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/direct-usb-warm-probe.elf /tmp/direct-usb-bootstrap-warm-probe.bin
```

## Research map

- [AS3000 command 17 RAM dump worker](as3000-ram-dump.md)
- [Historical USB protocol and host compatibility notes](../../../betawise/research/usb/README.md)
- [MainROM HID/direct entry and Ctrl+Command+U](stock-mode-entry.md)
- [AS3000 physical read-only investigation](as3000-readonly.md)
- [Mode-flag and AlphaUSB investigation](direct-mode-flag.md)
- [Connected startup paths and return-trampoline candidates](connected-startup.md)
- [Observed call/return policies](startup-call-policies/README.md)
- [A-line optimization](aline-vector-fast-path.md), [blank interval](blank-interval-fast-path.md),
  [fingerprinted call](fingerprinted-lcd-call.md)
- [Moved host tools and marker examples](host-tools/README.md)

Historical documents retain provisional conclusions and test results. The
rejection above and device-fault analysis supersede earlier suggestions that
unchanged flash alone permits safe retained-RAM startup. Emulator continuations
that begin after updater work do not test the full installation path.

## Offline validation and dependencies

The archive uses the surrounding AlphaSmart workspace for private ROM fixtures,
the sibling `neotools` core transport package and `betawise` SDK/ABI inventories.
These are dependencies, not copies kept in those repos. ROMs and emulator builds
are not included. Most path examples assume the workspace root. The broader
[USB protocol and native-interface research](../../../betawise/research/usb/README.md)
remains maintained in Betawise.

```sh
python3 -m unittest discover -s betasync/research/usb/host-tools/tests
python3 betasync/research/usb/test-warm-worker-overlap.py
python3 betasync/research/usb/audit-stock-entry.py
```

Only run hardware writers or emulator mutation probes on disposable state.
Static checks, dry runs and builds do not access USB. Existing tests establish
bounded protocol/CPU behavior, not file preservation. A future installation
claim requires the actual entry/traffic/worker/restart sequence with preexisting
files and metadata compared before and after, using the deterministic local
screen procedures in the workspace instructions.

### Migration verification

The relocation was checked offline: all six manifest builds matched their
archived binary hashes; 11 migrated host transport tests passed; the original-ROM
worker-overlap, mode/entry and timeout-epilogue audits passed. Older native
USB and AlphaWord audits were also checked in their restored Betawise location. The relocated clear/preserve CPU probe passed on all three ROMs with
RAM guards and diagnostic snapshots checked. Python/shell syntax and all local
Markdown links in this archive were checked. No physical USB operation or
file-preserving installation was performed during migration.
