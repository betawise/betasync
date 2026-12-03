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
- MainROM file headers: 1042, stride 48 hex; current last-header pointer at
  3446. The reserved 128-header region ends at 3442 exclusive.
- SmallROM USB state begins around 141C, with working fields through 145B;
  400FA0 sets the receive-buffer pointer at 1432 to 0C1C.
- Updater working fields include 1458..146B and 1C70..1C9A.
- SmallROM upload staging starts at 146C.
- Erase worker copy: 0C1C..0E8A, independently of staged user data.
- Programming worker copy: 0C1C..0DC6 (ROM 402C96..402E40).

SmallROM USB state and upload staging overlap the *reserved* file-header
region. Whether particular active headers are hit depends on their positions;
this is not a claim that every file is destroyed by every request. Metadata
loss can make intact file bytes inaccessible, so unchanged payload bytes alone
are not a file-preservation proof.

## Commands in the reviewed SmallROM dispatcher

All commands also use transport buffers, stack, response building and USB
state. “No worker copy” does not mean no RAM changes or safe retained MainROM
state. MainROM uses different handlers for these same selector values.

| Selector | SmallROM operation | Additional relevant effect |
| --- | --- | --- |
| 00 | Read fixed version record | Builds 64-byte response; no flash worker |
| 02 | Begin block upload | Receives/copies data into staging at 146C |
| 07 | Finish/restart request | Sets deferred restart flag; restart tail bulk-clears RAM |
| 08 | Restart request | Same deferred clear/restart mechanism; responds 52 |
| 09 | Set serial baud rate | Changes UART/timer state; no flash worker |
| 0A | Return previous status | Uses saved status at 1457; no flash worker |
| 0B | Program staged block | Copies programming worker to 0C1C and executes it |
| 16 | Reset segment-map counters | Updates updater map state |
| 17 | Define/erase segment(s) | Copies erase worker to 0C1C and executes it |
| 18 | Acknowledge updater selection | Returns 56 in SmallROM; MainROM 18 has a different updater-entry meaning |
| 19 | Toggle internal transfer flag | Sets/clears 1C97; no RAM-buffer relocation parameter |

No inspected selector exposes a caller-selected USB scratch/worker area or a
no-RAM-touching updater mode. Avoiding 17 and 0B avoids their worker copies,
but also avoids the erase-fault path used by this bootstrap. It does not undo
RAM already used by entering SmallROM or normal USB traffic.

A file-preserving design needs pre-entry preservation/restoration of every
clobbered live metadata area, or a firmware installation path using MainROM's
own allocator-managed workspace. Verification must create populated files and
check contents and metadata through the complete entry/traffic/install/restart
path; forcing cookies to valid values is not that verification.
