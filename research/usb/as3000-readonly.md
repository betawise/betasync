# Attached AS3000 read-only USB investigation

2026-12-01. Physical device already enumerated as 081e:bd01. No erase,
program, updater-entry, reboot, installation or saved-file write requests sent.

Reproduce from the workspace root with PyUSB and USB device access:

```sh
python3 betasync/research/usb/as3000-readonly-probe.py
```

The probe uses the existing neotools transport, framing reset and System
selection. It queries 00, 04, 1A and 0F (IDs 0000 and A000); it does not
download user files. Version data length and checksum are checked.

Result: 00 returned 64 bytes, System 3.01, Nov 09 2005, 11:48:02,
checksum 3243 matching the advertised checksum. All four other queries
returned the valid packet `92 00 00 00 00 00 00 92`.

Local original AS3000 SmallROM SMALLOS3KROM.OS3KOS explains this pattern:
4025A6..4025CE dispatches only selectors 00,02,07,08,09,0A,0B,16,17,18,19.
The unsupported-command branch at 402A5A emits 92. Version handler 40270A
reads exactly 64 bytes from main-ROM trailer 4FFFC0, so a System 3 version
reply does not identify the currently executing protocol as main firmware.
The live results strongly identify the SmallROM command environment; no
CPU PC observation or complete firmware identity was obtained.

This version operation exposes only the fixed version record, not the main
header at 4C0000 (segment descriptors at +50). No stock SmallROM command
for general flash/header reads, chip-ID/CFI retrieval, or segment-map readback
was identified. USB descriptors cannot establish NOR erase geometry.
The RAM erase worker's internal chip queries are not host-readable geometry
queries and must not be invoked through command 17 as a diagnostic: it erases.

Normal main firmware has separate applet-list/read and free-space handlers;
their availability and System-image readability on this physical unit remain
untested until the user returns it to normal mode. Do not reboot automatically
to conduct that test. Main firmware's free-space calculation uses a fixed
4C0000 applet boundary, not a physical flash geometry report.

## User-authorized normal-mode follow-up

The user explicitly authorized reboot and normal-mode read-only queries.
Command 08 returned 52; HID 081e:bd04 appeared within a 20-second deadline.
The neotools e0..e4 SET_REPORT sequence then exposed normal direct mode.
Version remained System 3.01. Command 04 returned four headers, including
System ID zero, rom_size 278528 (0x44000). Command 1A returned 419608 free
ROM bytes and 140288 free RAM bytes. Neither number is chip geometry.

Commands 0F/10 now succeeded for System zero. The first 2032 bytes passed
both block checksums and matched the local original ROM bytes at package
offset 28380 exactly. This is the embedded C0FFEEAD System applet header
(runtime 4E8380), not the update package header at 4C0000. It declares System,
ID zero, size 0x44000, RAM 0x4554, version 3.0 revision '1'. No segment
descriptors can be decoded from its copyright bytes at +50.

A complete 278528-byte read attempt failed a block checksum. It is not a
validated ROM dump. Static 4C1CAA..4C1CCC uses the selected header address and
rom_size as a contiguous read range; this does not reconstruct the update
package's noncontiguous destinations. No physical chip ID/CFI geometry was
obtained. Temporary readback files are diagnostics only.

Reproduce normal-mode queries after a normal reboot (script switches HID to
direct, but does not reboot or send flash commands), then the bounded header read:

```sh
python3 betasync/research/usb/as3000-normal-read.py
python3 betasync/research/usb/as3000-fetch-system.py
```

Physical normal-direct descriptors: 081e:bd01, interface 0 class 02/subclass
01/protocol 00, bulk IN 81, OUT 01, eight-byte max packets. This differs from
the Neo's IN 82 endpoint; discover endpoints rather than hard-code Neo values.
Device left in normal direct mode, with USB resources released.

AS3000 shortcut audit: normalized Ctrl+Command+U key C024 maps through the
table at 4C847C (normalized zero) to 4C851A. It closes the current applet,
selects System zero and restarts its foreground loop. It does not set USB
direct flag 4523. Normal USB initialization clears that flag at 4CC5A6;
the mode-dependent path 4CC860 requires it already equal 1 ignoring suspend
bit 4. The recognizer at 4E5F8A consumes report byte 4540, accepts the four
five-byte sequences at 4EB062, and sets the direct flag at 4E6062/4E60F6.
This corroborates separate frontend selection and host-report USB switching.
No key-only main-ROM direct-mode recovery entry was established. These key
paths were inspected statically, not tested by physical keystrokes.

## Startup chord and browser-bootstrap follow-up

Further AS3000-specific inspection found a main-ROM startup chord previously
omitted from the answer: 4C765E tests raw matrix keys 0C and 0E through
4CE9C8 (Tab and Left Shift respectively). On success it selects System zero
at 4C7684..4C76CA. This is main-ROM updater/frontend entry, not evidence that
USB enumerates direct: common USB initialization still clears 4523 at 4CC5A6.
It has not been physically key-tested in this investigation.

SmallROM's early service test 400B12 checks raw codes 6E,60,62,73: Right Shift,
Comma, Period, Slash. 400B5A compares five successive keys with bytes
3A 3D 7F 30 3A at 4036E6, which decode as ERNIE using the AS3000 matrix.
Accepted entry calls 400BE0 and 402120 before the normal-system handoff.
400AD2 also enters that updater if the normal-system validation fails.

For a browser bootstrap, SmallROM is a useful candidate precisely because it
offers direct USB without the normal HID-to-direct host-report sequence.
The addressed 16/17/02/0B path could potentially place a valid applet in
available applet flash or program a qualified spare region. Installation,
registration/selection on boot, correct geometry and preservation of existing
sector contents remain untested; storing code alone does not execute it.

SmallROM 02 uploads to staging RAM at 146C; 0B invokes flash worker 402C96.
That worker issues flash command sequences and then byte stores/verifies at
the configured destination. Those ordinary stores make RAM destinations a
possible research lead, not a supported WRITE_RAM contract: command 17 also
invokes an erase worker, and geometry/address behavior must first be tested
on disposable emulated state. The restart path 40225C..402272 clears RAM
0418..2FFF0 before startup, so a staged upload is not an established
reboot-persistent or executable payload. No physical writes were attempted.
