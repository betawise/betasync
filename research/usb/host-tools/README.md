# Historical host-side USB experiments

These were moved from neotools. They can send destructive requests and are
research tools, not the BetaSync application or a file-safe installer.
Their transport dependency remains the sibling `neotools` package.

### AS3000 invocation marker

`host-tools/examples/as3000-marker.s` assembles to a 44-byte returning stub that writes
`*` into the upper-left LCD cell. It uses private SmallROM LCD writer `40088C`
with busy polling and requires initialized LCD hardware, supervisor mode, and
a valid even stack/return address. It clobbers D0, D1, A0 and condition codes;
it does not preserve the LCD address counter. It does not write flash and does
not use interrupt-driven services or A-line syscalls. Its fixed ROM entry is
specific to the AS3000 SmallROM image SHA-256
`479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874`.
It is not a Neo stub. Subsequent firmware rendering can overwrite the marker.

AS3000 transport distinction: the checked AS3000 SmallROM uses receive pointer
`1458`, staging allocation `146C..1C6B`, staged count `1464`, and destination
cursor `1C90`. These differ from the Neo 3.21 addresses discussed below.
Its 0B worker uses BYTE stores at `402CFA` (Intel branch) and `402DFA` (AMD
branch), so an odd RAM destination does not generate the Neo worker's word-store
address error. Acknowledgment 47 does not mean uploaded code was invoked.
First-segment setup initializes the receive pointer at `4026F6`, but does not
clear staged count `1464`; uploading before that setup can leave an accumulated
count that exceeds the next payload. Do not combine Neo address-error triggering
assumptions with AS3000's byte-programming backend.

Local MAME validation on 2026-12-01 passed: return sentinel reached, stack
balanced, exact controller DDRAM byte `2A` stable across three samples.
No hardware invocation was performed. The Lua test injects code and replaces
CPU execution state, so use only disposable emulator NVRAM. Reproduce from the
workspace root; requires this workspace's MAME build and AS3000 ROM/character
ROM fixtures under `mame/roms`:

```bash
marker_work=$(mktemp -d)
m68k-linux-gnu-as -m68000 -o "$marker_work/marker.o" betasync/research/usb/host-tools/examples/as3000-marker.s
m68k-linux-gnu-objcopy -O binary -j .text "$marker_work/marker.o" "$marker_work/marker.bin"
SDL_VIDEODRIVER=dummy MARKER_BIN="$marker_work/marker.bin" mame/mame asma3k -rompath "$PWD/mame/roms" -nvram_directory "$marker_work/nvram" -cfg_directory "$marker_work/cfg" -video none -sound none -nothrottle -seconds_to_run 17 -autoboot_delay 0 -autoboot_script "$PWD/betasync/research/usb/host-tools/examples/as3000-marker.lua"
```

`host-tools/examples/as3000-address-error-marker.s` is the 54-byte inline handler variant:
it saves D0/D1/A0, writes the marker, restores those registers, skips the eight
additional bytes of a 68000 bus/address-error frame, and executes RTE. It leaves
the stacked PC unchanged; it does not fix or skip a fault and is not a generic
fault-recovery routine. This frame handling is not suitable for ordinary traps,
68010-style frames or Neo. Assemble it as above, substituting its source path,
and add `MARKER_HANDLER=1` to the emulator environment to test a synthetic
14-byte frame with an explicit valid resume PC. That mode also asserts restored
D0/D1/A0 and SR. This synthetic-frame test passed locally on 2026-12-01. It does
not test automatic recovery from an actual odd write.

### Raw USB REPL

Raw direct-USB command REPL (device must already expose `081e:bd01`):

```bash
python3 betasync/research/usb/host-tools/usb_repl.py
```

Enter `CODE VALUE [HEX_BYTES] [--arg HEX16]`, with numbers in hex. The wire
header is one-byte code, four-byte big-endian value, two-byte big-endian arg,
and an automatically calculated one-byte header checksum. `--arg` defaults to
zero, or the payload sum16 for command 02. Optional hex bytes are a separate
payload, not part of the header. For example:

```text
usb> 16 0
usb> 17 410000 --arg 0000
usb> 02 4 4e 71 4e 75
usb> 08 0
usb> quit
```

This example clears the map, initializes an empty segment without erasing,
then stages four bytes and requests a device restart with `08 0` (reply `52`;
USB may disconnect). It does not program them. The value `410000` is the hex
CPU address `00410000`, in the main-firmware flash region of Neo 3.21, not a
RAM staging address or reserved scratch space. `--arg 0000` gives the segment
zero length, so this setup skips erase. `17 ... --arg 0001` instead
configures a 1 KiB segment and erases the containing sector. `0b 0` requests
programming against the existing segment state. The REPL deliberately allows
raw address values; it does not enforce the addressed writer's flash bounds.
The staging pointer must already be initialized before using 02, and cumulative
staged bytes must stay within the 2048-byte allocation. The per-command 2048-byte
limit does not track cumulative usage or infer the device's current pointer.

The REPL prints transmitted bytes, replies, decoded header fields and readable
READY/ACK/DATA/INFO/ERROR status labels. Unknown codes stay explicitly UNKNOWN;
recognized request/phase mismatches are flagged. Error 90 also displays the
signed 32-bit error number. ACK describes the firmware's response, not an
independent verification of memory contents. In particular: 42 means ready for
upload; 43 means upload checksum accepted/staged; 47 acknowledges programming;
54 acknowledges map clear; 55 acknowledges segment setup/erase (zero length
skips erase); 52 acknowledges restart. For 02
it checks the supplied length, waits for 42, sends the payload, then reads 43.
For other commands an optional payload is sent after a valid non-error reply;
the caller must know that command's protocol. Known response types 40/44/4B/4D
also read and print their declared payload (up to 64 KiB) and check its checksum.
For command 17, add `--dump FILE` to save the entire raw response to that file,
overwriting its previous contents. For example:
`17 410000 aabb --arg 0000 --dump /tmp/bytes.bin`.
Quote file names containing spaces. Without `--dump`, command 17 uses normal
header validation and response handling. With `--dump`, it reads eight-byte packets
until a short packet or an idle timeout of `min(--timeout, 1000)` milliseconds.
The first read uses the full command timeout. All received bytes are included,
including any initial ACK and any final short packet; raw data needs no header
checksum. Dump mode does not decode response headers or report status mismatches. Received bytes are
flushed as they arrive and remain available if the transfer is interrupted.
If an outgoing payload is supplied, it is sent after the first response packet
without requiring a valid header, checksum, or non-error status. Both the initial
packet and subsequent response bytes are saved. The first read after
sending the payload uses the full command timeout.
Other response types print the eight-byte header only. USB errors or malformed
replies end the session without retry; device error statuses are printed.

Startup sends reset and selects System/updater, with no numeric commands sent
automatically. `--no-bootstrap` skips this to preserve an existing dialogue.
`--timeout MS` defaults to 30000. `help` lists syntax; `quit` or EOF releases USB
without resetting/restarting the device. No automatic writes to a physical
device were used in development. Transport tests:
`python3 -m unittest discover -s betasync/research/usb/host-tools/tests -p test_usb_repl.py`.

Write a short hexadecimal buffer while the device is already in SmallROM direct
USB mode (PID `081e:bd01`):

```bash
python3 betasync/research/usb/host-tools/smallrom.py 0x410002 "4e 71 4e 75" --dry-run
python3 betasync/research/usb/host-tools/smallrom.py 0x410002 "4e 71 4e 75"
```

Run these commands from the AlphaSmart workspace root with the sibling
`neotools` checkout available. Requires PyUSB/libusb and USB
device access for the real write. **This erases the containing flash sector,
including surrounding bytes outside the supplied buffer.** Stock SmallROM has
no identified arbitrary-address readback or no-erase destination-setting command,
so this utility cannot preserve those bytes. Have a suitable recovery image.
The sample address is illustrative, not a reserved scratch area.

Address and buffer length must be even; 2–1024 bytes must fit within one aligned
1 KiB window. The utility checks the flash address envelope `400000..5FFFFF`;
the actual installed flash and valid firmware destinations depend on the model.
It clears the segment map (`16`), maps/erases the aligned 1 KiB window (`17`,
length 1), stages FF padding up to the address followed by your buffer (`02`,
`42`, payload, `43`), then requests programming (`0B`, `47`). Physical erase
sectors can be much larger than 1 KiB. It does not restart or retry writes.
The nonmutating `1A` probe must return SmallROM's `92` before checking `18`/`56`;
normal firmware is rejected before erase. Every numeric response is checked for
length, checksum and status. Success means SmallROM acknowledged programming,
not an independent readback comparison.

Protocol basis: local Neo 3.21 SmallROM handlers `401C10` (clear map), `401C24`
(map/erase), `401D6A` (stage), `401DB4` (program). Hardware and other SmallROM
revisions have not been qualified for this utility. Reproduce transport and
input checks without hardware with
`python3 -m unittest discover -s betasync/research/usb/host-tools/tests -p test_smallrom.py`.

### Command 17 address-validation audit

Read-only disassembly of Neo 3.21 SmallROM on 2026-12-01 found **no flash
address-range validation before the erase call**. This finding is specific to
`Ghidra/Alphasmart Neo/SmartApplets/smallos3kneorom.os3kos`, SHA-256
`6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523`.

At `401C30` the handler rejects a fifth segment. It then stores the supplied
32-bit base (`401C58`), scales the unsigned 16-bit length by 1024 (`401C5C..62`),
and forms the end with an unchecked 32-bit addition (`401C9E..A2`). The unsigned
cursor/end comparison at `401CD8..DC` controls entry into the erase loop; it
does not check the flash bounds, alignment, protected/active SmallROM sectors,
or address wraparound. The first erase-wrapper call is at `401CBA`, targeting
`4022B8`. Zero length skips the erase loop but also describes a zero-capacity
segment; it is not a usable no-erase map for the programming routine.

The staging allocation is 2048 bytes: `1432..1C31`, immediately before the
callback pointer at `1C32`. The utility deliberately uses at most 1024 staged
bytes in one aligned 1 KiB map window. Command 02 does not enforce that allocation
bound and appends at the pointer in `141E`. Initialization at `402228` clears
that pointer to zero; 02 itself does not set it to `1432`. The first successful
17 initializes it at `401D00..0C`, even with a zero length (which skips erase).
Thus a fresh session must not assume 02 alone targets the staging allocation.
For staging without erase, 16 followed by a zero-length 17 initializes a fresh
empty map and the staging pointer before 02; the empty segment cannot itself
support a nonempty 0B programming operation. This is static control-flow
analysis, not a qualified hardware staging procedure.

The wrapper copies `4023F6..4025B8` into RAM and calls it. The worker checks a
transaction marker and the fixed flash's CFI signature/command set. It scans
CFI geometry (`402474..4024F6`), but the sector-found flag only terminates that
scan; there is no subsequent rejection when no sector matched. At `402582` it
issues the erase-confirm byte `30` through A1, which still holds the supplied
address. These chip/protocol checks are not an address-validation guarantee.

Consequently, the utility's host-side checks are necessary: firmware cannot be
relied on to reject an invalid address. Its current broad address envelope is
not a detected chip-size/sector map or protection against erasing active
SmallROM. No erase requests were sent during this audit.

Reproduce from the workspace root (inspect both the caller and RAM worker):

```bash
m68k-linux-gnu-objdump -D -b binary -m m68k:68000 --adjust-vma=0x400000 --start-address=0x401c24 --stop-address=0x401d1a 'Ghidra/Alphasmart Neo/SmartApplets/smallos3kneorom.os3kos'
m68k-linux-gnu-objdump -D -b binary -m m68k:68000 --adjust-vma=0x400000 --start-address=0x4022b8 --stop-address=0x4025b8 'Ghidra/Alphasmart Neo/SmartApplets/smallos3kneorom.os3kos'
```
