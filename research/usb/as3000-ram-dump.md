# AS3000 / Neo SmallROM RAM response worker

`as3000-ram-dump.S` replaces command `17` at the dispatch branch target
`402614` in AS3000 SmallROM SHA-256
`479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874`.
It uses the existing bulk IN state machine to stream RAM in eight-byte packets.
Run it from within the existing `0x17` handler. It does not arrange a new
protocol or initialize USB. Request value and argument are ignored: every
request dumps physical RAM using the stock bulk IN sender: **256 KiB / 32,768
eight-byte packets** on AS3000, **512 KiB / 65,536 packets** on Neo.

Use **`as3000_ram_dump_bus_error`** as the bus/address exception vector
entry. It expects the AS3000 68000 14-byte group-0 exception frame: eight
extra bytes, saved SR, then saved PC. It replaces saved PC with a local
continuation, discards the eight extra bytes, and executes `RTE`. This restores
the pre-exception SR and stack without retrying the faulting instruction.
The continuation restores flash write protection and locates the dispatcher
frame dynamically. There is no fixed unwind count or dispatcher return address.
The reviewed ROM reset SSP is `03FFF0` on AS3000 and `07FFF0` on both Neo
images. Adding 16 selects the physical RAM end (`040000` or `080000`); any
other value is rejected before scanning. This sets both the stack/output
bounds and response length. There is still one shared frame-search algorithm.
Neo USB delivery and the physical trigger remain untested; the image browser
still analyzes only AS3000 layouts.

## Bounded frame discovery

Starting at the post-`RTE` SP, scan at most 512 bytes in two-byte steps. Clamp
the search so every candidate field stays inside the current 64 KiB RAM bank.
SP must be even and at least `000400`, below the device RAM end selected from
the reviewed ROM reset SSP.
The 512-byte limit bounds candidate locations; validating a candidate reads up
to 80 bytes from its location, always within that bank.

A candidate is the erase-wrapper return-address slot, not an arbitrary pointer
that happens to fall inside ROM. Accept it only when all these checks hold:

- Its even return PC is in SmallROM flash. Exactly 16 bytes before it, the
  four-byte signature `4857 2F0E` identifies `PEA (SP); MOVE.L A6,-(SP)`.
  The offline test requires that signature to occur exactly once in each ROM
  and independently verifies the remaining call layout and shared frame ABI.
- The first pushed argument is an exact self-pointer: return slot + 20 equals
  the dispatcher SP. This distinguishes a live frame from a saved code pointer.
- The response-length pointer is even, within the selected device RAM, and equals
  the caller's saved A4. The highest accepted address is `03FFF8` on AS3000 or
  `07FFF8` on Neo, so the adjacent cursor also fits. Bounds protect the output write; agreement checks frame consistency.
- The dispatcher's own saved return PC is even and in SmallROM flash.

No parent-callback, dispatcher-prologue or cleanup/result-test signature is
checked at runtime. These checks identify a structurally consistent frame for
these reviewed ROMs; they do not authenticate arbitrary RAM contents.

Continue to the search limit after finding a match. Exactly one validated match
is required. No match or a second match restores the search scratch registers,
keeps SP at its post-exception depth, and enters `STOP #$2700` with a local loop.
It does not arm the response or change the IN cursor. The host times out. `STOP #$2700` masks ordinary interrupts and the local
branch re-enters STOP after any wakeup. A hardware reset or CPU power-cycle escapes the loop regardless of the
interrupt mask. Whether ON directly causes that reset/power transition, including
while connected to USB, is not established by these tests. It may therefore
provide an escape; ordinary interrupt wakeup alone does not. Re-entering firmware
can modify retained RAM, so the failure-path tests do not claim RAM preservation
through a subsequent restart. There is no retry, fallback
unwind, or guessed return. Write protection is restored even on rejection.

On success, restore the search registers, set SP to the discovered frame, set
its response-length output, and clear the adjacent IN cursor. All three ROMs'
USB callers pass the cursor from exactly four bytes after the length global.
The payload then executes the common dispatcher epilogue itself:

```asm
lea     16(%sp),%sp
movem.l (%sp)+,%d2/%d7/%a2-%a4/%a6
rts
```

This returns through the real saved caller PC and bypasses the remaining erase
loop and the normal `55` response. It still depends on this reviewed frame ABI
and short call-site signature; it is not an unwinder for unknown ROMs.

| Available SmallROM SHA-256                                                     | Epilogue | Reviewed nested depth |
| ------------------------------------------------------------------------------ | -------- | --------------------- |
| `479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874` (AS3000)    | `402A74` | 84 bytes              |
| `485dac693df00c8149da688bb69c9b51494dacdb512e4cfd9dd9e932498bb81d` (older Neo) | `401F04` | 84 bytes              |
| `6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523` (newer Neo) | `4020C0` | 112 bytes             |

The tests independently calculate these depths from the ROM wrapper/worker
register-save masks and locals. None is an input to the payload. On the AS3000,
84 = dispatcher arguments 16 + wrapper return 4 + saves 20 + arguments 12 +
worker return 4 + saves 28. The newer Neo adds one wrapper register (4 bytes),
two worker registers (8 bytes), and 16 worker-local bytes, giving 112.

For direct entry, `as3000_ram_dump` still requires SP already at the dispatcher
frame. It performs the same response setup and inline epilogue. No on-device
installation is performed by the assembly source or offline tests.

For example, the standard request `17 00 00 00 00 00 00 17` produces exactly
262,144 raw response bytes on AS3000 or 524,288 on Neo. The uploaded image
reserves RAM `000000..000007`: before returning, the worker writes the detected
byte count to `000000..000003`; `000004..000007` already contains ASCII `RAMD`.
Thus the first raw packet is `00 04 00 00 52 41 4D 44` on AS3000 or
`00 08 00 00 52 41 4D 44` on Neo. These bytes are part of the uploaded vector
area and are retained in the saved RAM image, not stripped as a header.
The browser accumulates this packet, validates the size/tag and reads exactly
that many total bytes. There is no `55` response, additional data header,
payload checksum or completion marker. Read the entire count; short USB reads
must be accumulated. Use bounded host timeouts and stop on disconnect or
incomplete data. The historical `usb_repl.py` expects framed replies and is
unsuitable for collecting this raw stream unchanged.

The worker changes the RAM size slot at zero, the IN source pointer `1426`
(on the reviewed AS3000) and the dispatcher's response
length output. At `401494`, the caller initially sets source `1426` to `0C1C`
and passes `1422` as the response length output. After dispatch it calls
`401412`, which queues up to eight bytes from `1426`, advances that pointer and
decrements `1422`. Later IN completions continue through this same sender.
The inline dispatcher epilogue preserves the original saved-register restore.

This is a live RAM dump, not an atomic snapshot. USB state, stack, response
length, and cursor may change while transferring; the worker must also reside
in RAM if used there. It does not undo any RAM changes made by entering SmallROM.
Use disposable emulator state for integration testing.

## Reproduce offline checks

From the workspace root, requires GNU m68k toolchain, qemu-m68k, and the private
AS3000 SmallROM fixture at the path used by the test:

```sh
python3 betasync/research/usb/build-ram-dump.py
python3 betasync/research/usb/test-as3000-ram-dump.py
python3 betasync/research/usb/test-as3000-ram-dump-frame.py
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/as3000-ram-dump.S -o /tmp/as3000-ram-dump.o
m68k-linux-gnu-ld -Ttext=0 -e as3000_ram_dump_bus_error /tmp/as3000-ram-dump.o -o /tmp/as3000-ram-dump.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/as3000-ram-dump.elf /tmp/as3000-ram-dump.bin
```

The handler code uses PC-relative internal references and can execute at an
even RAM address. The vector at payload offset 8 points to offset `0C` for an
upload at address zero; relocate that vector if installing elsewhere. Direct
entry still requires the original dispatcher frame. Assemble with gcc as shown.

Result: actual worker CPU tests passed with four different request argument
pairs, all producing cursor zero and length `0x40000`. The original ROM IN pump
also ran under qemu with RAM globals rebound and hardware calls stubbed. It
queued exactly 32,768 packets of eight bytes at successive addresses
`000000..03FFF8`, ended at cursor `040000` and remaining count zero, and invoked
the completion callback on the next IN event. The endpoint stub checks address,
length and ordering; it does not transfer RAM bytes over USB. ROM identity and
sender contract are checked against the private fixture. Actual USB delivery
and a mid-handler insertion on the device remain untested. No physical USB
operations were performed.

The frame test requires `mame/mame`, its AS3000 ROM fixtures in `mame/roms`,
and all three private SmallROM images at the paths listed in the test. It
CPU-executes the linked production payload against each actual ROM's instruction
bytes, using synthetic exception/call frames in disposable AS3000 RAM. The
caller continuation is isolated after the first 16 original instruction bytes;
the original caller executes its cleanup and sets response event 4.

2026-12-03 dual-size update: all 66 cases passed. For each ROM: successful lookup at its
reviewed depth and at 200, 480 and 530 bytes; rejection for missing match,
incorrect self-pointer, invalid/mismatched/odd/low output pointers, invalid/odd
caller PCs, duplicate valid frames,
a candidate exactly outside the search limit, a RAM-bank edge, odd/unmapped
return PCs and altered ROM instructions. Success checks the real caller's final
SP, restored registers, `RTE` SR, write protection, response length, cursor and
response event. A successful case with an invalid unused callback global checks
that the removed callback recognizer is no longer required. Failure checks unchanged response/cursor/event, scratch-register
restoration and no unwind. Additional cases reject an unsupported reset SSP and an output/cursor pair
extending past each device's RAM end. The AS3000 boundary pair executes
successfully. For Neo, a candidate at `07FFF8` plus a second valid frame must
reject as ambiguous; this proves upper-bound acceptance without writing
unmapped upper RAM in the AS3000 MAME machine. These tests do not execute a
stack in the upper 256 KiB, generate a physical bus error, or qualify a Neo
trigger or on-device USB delivery.

The QEMU worker/sender check also runs both reset SSP values and verifies exact
completion after 32,768 / 65,536 eight-byte packets. Browser tests verify both
complete lengths, split first-packet handling, rejection of invalid size markers,
and Neo ZIP metadata. Neo captures cannot be handed to the AS3000-only analyzer.

`build-ram-dump.py` assembles and links in a temporary directory and checks the
browser payload against the exact resulting bytes. Use `--write` to regenerate
`src/recovery/capture-commands.js` after an intentional assembly change. The
342-byte upload stays within the first `0x400` bytes (the vector-table area),
below the reviewed USB staging/file workspace. No build binaries are retained.
