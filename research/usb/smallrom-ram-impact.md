# AS3000 SmallROM RAM impact and cookie repair limits

Static original-ROM audit, 2026-12-02. No device traffic sent. These addresses
refer to the reviewed AS3000 images, not a portable address-based patch.

## Invalidating the applet cookie is not a catalog reconstruction

MainROM 4C74C8 compares applet-init cookie 3568 with 2675. An invalid value takes
4C74D4 onward: it clears workspace beginning at the pointer in 354E, resets
some globals and file positions, then operates on existing tables at 0D82,
0E02, 0E42, 0EC2, 0F42 and 34CE. It does not first rebuild the overwritten
0D82 ROM-pointer catalog from flash. A bad retained catalog is therefore not
repaired simply by invalidating 3568.

The separate system-cookie check at 4C7484 compares 3566 with 0D89. If invalid,
4C748E..4C74AA clears RAM 4558..3D800 (exclusive end) and calls 4C3038. That
routine reconstructs applet tables. Forcing that path is not a demonstrated
file-preserving repair. The ordinary applet-reinit convention can preserve
files when its allocator/catalog/file metadata are intact; the damaged-updater
case does not satisfy that prerequisite.

## Overlapping state

- MainROM applet-pointer table: 0D82; related ID table 0E02 and arrays nearby.
- MainROM file headers: 1042, stride 48 hex; current last-header pointer at 3446. The reserved 128-header region ends at 3442 exclusive.
- SmallROM USB state begins around 141C, with working fields through 145B;
  400FA0 sets the receive-buffer pointer at 1432 to 0C1C.
- Updater working fields include 1458..146B and 1C70..1C9A.
- SmallROM upload staging starts at 146C.
- Erase worker copy: 0C1C..0E8A, independently of staged user data.
- Programming worker copy: 0C1C..0DC6 (ROM 402C96..402E40).

SmallROM USB state and upload staging overlap the _reserved_ file-header
region. Whether particular active headers are hit depends on their positions;
this is not a claim that every file is destroyed by every request. Metadata
loss can make intact file bytes inaccessible, so unchanged payload bytes alone
are not a file-preservation proof.

## Commands in the reviewed SmallROM dispatcher

All commands also use transport buffers, stack, response building and USB
state. “No worker copy” does not mean no RAM changes or safe retained MainROM
state. MainROM uses different handlers for these same selector values.

| Selector | SmallROM operation            | Additional relevant effect                                               |
| -------- | ----------------------------- | ------------------------------------------------------------------------ |
| 00       | Read fixed version record     | Builds 64-byte response; no flash worker                                 |
| 02       | Begin block upload            | Receives/copies data into staging at 146C                                |
| 07       | Finish/restart request        | Sets deferred restart flag; restart tail bulk-clears RAM                 |
| 08       | Restart request               | Same deferred clear/restart mechanism; responds 52                       |
| 09       | Set serial baud rate          | Changes UART/timer state; no flash worker                                |
| 0A       | Return previous status        | Uses saved status at 1457; no flash worker                               |
| 0B       | Program staged block          | Copies programming worker to 0C1C and executes it                        |
| 16       | Reset segment-map counters    | Updates updater map state                                                |
| 17       | Define/erase segment(s)       | Copies erase worker to 0C1C and executes it                              |
| 18       | Acknowledge updater selection | Returns 56 in SmallROM; MainROM 18 has a different updater-entry meaning |
| 19       | Toggle internal transfer flag | Sets/clears 1C97; no RAM-buffer relocation parameter                     |

No inspected selector exposes a caller-selected USB scratch/worker area or a
no-RAM-touching updater mode. Avoiding 17 and 0B avoids their worker copies,
but also avoids the erase-fault path used by this bootstrap. It does not undo
RAM already used by entering SmallROM or normal USB traffic.

A file-preserving design needs pre-entry preservation/restoration of every
clobbered live metadata area, or a firmware installation path using MainROM's
own allocator-managed workspace. Verification must create populated files and
check contents and metadata through the complete entry/traffic/install/restart
path; forcing cookies to valid values is not that verification.

## Physical marked-path capture, 2026-12-02

The user supplied a complete 0x40000-byte raw RAM stream, SHA-256
`a0ea6a7ad31ffaa3596a53b74a699a16fe7f9fef2a875214994806cab7027ebd`.
Against address-aligned DEAD words in 0400..3FFFF, 1,004 bytes differ in 23
exact runs. Reproduce with
`python3 betasync/research/usb/analyze-as3000-marked-ram.py /tmp/bytes.bin`.
The input is not retained in the repository. Below 0400 is unmarked; identical
marker bytes cannot prove absence of writes, and the stream is not atomic.

| Observed footprint (inclusive bounds)      | MainROM overlap / interpretation                                                                                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 041C..0423                                 | SmallROM eight-byte command receive buffer                                                                                                                            |
| 0C1C..0E89                                 | Exact 622-byte original erase-worker copy; overwrites all 32 applet ROM pointers at 0D82..0E01, all 32 IDs at 0E02..0E41, and first 18 RAM-size entries at 0E42..0E89 |
| Sparse writes in 141C..146B                | USB/updater working state; reserved file-header slots 13 and 14                                                                                                       |
| 1C6C..1C6F and sparse writes in 1C96..1C9D | Updater callback/flags/cookie; reserved file-header slot 43                                                                                                           |
| 1FE8..1FEB and 1FF8..1FFB                  | Additional observed words, 30000000 and 00000400; reserved file-header slot 55; writer not established                                                                |
| Sparse writes in 3FEBC..3FFEF              | High-RAM stack residue, including fault and USB sender frames                                                                                                         |

File-header slots are zero based, base 1042, stride 48 hex. There are 77
marker-differing bytes in that reserved region; this does not mean those slots
held active files before painting. The worker overwrites table[0] with
0AAA47EB, matching the earlier MainROM pointer+14 fault attribution.

The EC2..F41 applet array, A5 bases 34CE..354D, floor 354E..3551, cookies
3566..3569, and entire file/applet arena 4558..3D7FF retain the marker.
Thus this measured path has a localized footprint rather than a bulk arena
clear. It does not prove preservation of real files: the marker replaced their
contents, and retained cookies cannot make the overwritten catalog valid.

The retained group-0 frame at 3FECA records fault address 30000000, instruction
word 12BC, SR 2700, and the handler-replaced saved PC 00000210. Its end gives
pre-exception SP 3FED8. Return addresses 402C8A at 3FEF4 and 4026AE at 3FF18
identify the real worker/wrapper chain. After worker saves (28), return (4),
arguments (12), wrapper saves (20), return (4), and dispatcher arguments (16),
the dispatcher depth is 3FF2C: an independently observed 84-byte unwind.
The original saved PC was overwritten and cannot be recovered here. The
complete raw stream supplies physical delivery evidence for this invocation;
it is not a USB stress or repeated-run qualification.
