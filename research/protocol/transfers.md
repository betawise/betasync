# Applet transfers and experimental file writes

This is an independently implemented host protocol, not a port of upstream
source. The wire facts below come from the workspace's Manager/Neo ROM research,
including `../../../betawise/research/usb/README.md` and the focused sections
“Applet List Format”, “Retrieve Applet From Device”, and “Send Applet To Device”
in `../../../.research-work/neo-re-usb/docs/2026-03-31-smartapplets-dataflow.md`.
The original Neo 3.15 dispatcher at `410c82` and receiver at `412b20` were
reviewed afresh. The generic framing and catalog selectors are in
[protocol.md](protocol.md); applet settings and INI backup/restore are in
[settings.md](settings.md). Numeric multibyte fields below are big endian.

## Implemented operations

| Operation                    | Request fields                                                         | Response/flow                                                            |
| ---------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Applet inventory             | `04`, argument = number of occupied entries already read, trailing = 7 | `44`, payload length and sum16; 132-byte records                         |
| Applet image read            | `0f`, argument = 0, trailing = applet ID                               | `53`, full image size; `10` chunk pulls with `4d` and per-chunk sum16    |
| Space query                  | `1a`, zero arguments                                                   | `58`; argument = reported flash bytes, trailing = RAM in 256-byte units  |
| Indexed raw file replacement | `1f`, argument = `(index * 0x1000000) + length`, trailing = `a000`     | `50`; block uploads; finish with `15` / `51`                             |
| Upload block                 | `02`, argument = length (1–1024), trailing = payload sum16             | `42`; host sends exact payload; device emits `43` or checksum error `8e` |
| Begin regular applet install | `06`, packed size/RAM arguments below                                  | `46`                                                                     |
| Program applet block         | `0b`, zero arguments                                                   | `47`; do this after **each** acknowledged upload block                   |
| Finalize applet              | `07`, zero arguments                                                   | `48`; then verify inventory and image readback                           |

The `43` completion is read without transmitting another command. Historical
host implementations describe `ff` as a helper sentinel, but it is **not an
on-wire completion packet**. Firmware restores the numeric receiver and builds
`43` directly when the block is complete. A checksum rejection does not imply
bytes were never written to the destination RAM: the receiver copies before
checking its accumulated checksum. Never silently retry or claim rollback.

The inbound firmware response buffer includes the eight-byte header, leaving
at most 1016 bytes for each `4d` chunk. Outbound blocks can be 1024 bytes because
they use the separate staging/destination path. USB packets, protocol headers,
and transfer blocks are separate boundaries.

## Inventory and image formats

The firmware scans up to 32 installed slots and skips empty slots. The offset
for `04` counts occupied entries, not the internal slot-table index. Seven
132-byte records fit safely in the firmware output buffer. Request subsequent
pages until a short/empty page, reject partial records, excessive lengths,
invalid signatures and duplicate IDs, and enforce the 32-slot bound.

The first 132 bytes of an image and each inventory record share this layout:

| Hex offset | Meaning                                                        |
| ---------- | -------------------------------------------------------------- |
| `00`       | Signature `c0ffeead` (u32)                                     |
| `04`       | Total image length (u32)                                       |
| `08`       | Base RAM requirement (u32)                                     |
| `0c`       | Optional information-table offset (u32)                        |
| `10`       | Flags (u32)                                                    |
| `14`       | Applet ID (u16)                                                |
| `16`       | Header version (u8), regular upload supports 1                 |
| `17`       | Declared file count (u8)                                       |
| `18..3b`   | Name, bounded to 36 bytes                                      |
| `3c..3e`   | Display version/build bytes                                    |
| `3f`       | Language/class byte, not interpreted                           |
| `40..7f`   | Information/copyright/Manager-version area, preserved in image |
| `80`       | Extra RAM requirement (u32)                                    |

Regular `.os3kapp` files continue with entry offset at `84`, then u32 markers
0, 1, 2 at `88`, `8c`, `90`. Code starts at or after `94`. A final `cafefeed`
u32 terminates the image. The host checks signature, exact length, four-byte
alignment, an even entry within the image, marker values, optional info-table
bounds and footer before any install command. It caps images at 2 MiB. These
checks are structural, not proof of executable correctness, board compatibility,
adequate power, or a correct info-table schema.

Image reads support ID zero (System) but System/firmware uploads are refused.
System dumps are not forced through the regular-app upload validator: firmware
images have different internal contracts. Readback must match the listed
header and announced size; every chunk checksum is verified. Downloads preserve
the complete image without attempting to rewrite addresses or settings.

## File replacement workflow

The raw-content upload workflow replaces an existing catalog entry. Deletion,
append and password editing are not implemented. Empty creation,
rename and File-key assignment now have a separate [attribute workflow](backups-and-files.md).

1. `prepareFileWrite(file, bytes)` snapshots the upload bytes, revalidates the
   selected indexed record and downloads the original raw bytes. It returns a
   session-bound review plan. `fileBackup(plan)` returns a separate recovery copy.
2. The UI displays the exact destination/name/index, old/new sizes and source
   filename. The user must request the recovery download before the replacement
   button becomes available. Download initiation cannot prove a browser download
   completed; the copy remains in tab memory until reload and should be kept.
3. `writeFile(plan)` consumes the plan, rereads original bytes, and refuses a
   changed selection or same-size content edit before sending a truncating
   command. It does not claim a firmware snapshot lock.
4. Send `1f` with the **catalog index in the high byte**, unlike read `1c`, whose
   index is in the low byte. Bit 31 remains zero, selecting replacement/truncate.
   The firmware can truncate before its reply; even failure of the first reply
   can leave uncertain state. An empty upload still needs begin and finish.
5. Upload acknowledged blocks, send `15`, require `51`, reread attributes and
   the raw contents, and compare every byte before reporting success.

The raw image must already be valid AlphaWord stored data. Byte-exact readback
does not prove native text/editor semantics. `.txt` conversion is deliberately
not guessed or substituted for raw restoration. The visible name/tag are checked
afterward. Metadata/password fields are never uploaded by this workflow.

## New applet installation workflow

Let `memory = be32(image+08) + be32(image+80)`. Require memory <= `ffffff`.
The begin fields are:

```text
argument = image_length + floor(memory / 65536) * 0x1000000
trailing = memory modulo 65536
```

For memory `012345` and image length `000200`, the full request is
`06 01 00 02 00 23 45 71`. Use unsigned arithmetic; a JavaScript signed shift
must not turn a valid packed field negative.

`prepareAppletInstall(bytes)` performs local image checks, reads inventory and
reported free space, requires normal System ID zero, rejects an existing target
ID or full inventory, and snapshots a one-use session-bound plan. It does not
remove, replace, erase, program or restart anything. The space query invokes
native RAM compaction; it is not an electrical/fragmentation guarantee.

`installApplet(plan)` rechecks inventory and space, sends `06`, and repeats
`02` → `42` → payload → `43` → `0b` → `47` for every block. Only after the last
block does it send `07` / `48`. The host then verifies the new inventory entry,
unchanged prior applet metadata, and the entire downloaded image. A successful
program/finalize ACK alone is not reported as success. The user is not forced
through a restart. Installed code is not executed or behaviorally qualified by
this verification.

This supports **new applet IDs only**. It neither automatically removes an
existing ID nor runs broad flash erase/compaction to recover insufficient or
non-erased space. A changed inventory, inadequate reported space, or protocol
error ends the operation. Normal application lifecycle/memory effects and
interrupted flash programming still need dedicated hardware qualification;
metadata checks do not prove that all existing documents were unchanged.

## Failure semantics and unimplemented commands

Any protocol error closes the session; there is no automatic resend, rollback,
erase or restart. After a potentially mutating request, `WriteFailure` reports
the phase and `mayHaveChanged=true`, including readback mismatch. The recovery
copy stays available in the UI after disconnect. Read and upload loops use the size-aware budget in [protocol.md](protocol.md). USB operations use renewed 10-second inactivity
bounds. A slow device
can exceed these limits after a partial write; that is an error, not a retry cue.

The reconstructed wire map also includes these operations, intentionally not
exposed by BetaSync yet:

| Command    | Research finding / reason not exposed                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `14`       | Normal File-key text write. Differs from indexed `1f`; may change flags/password/name and apply native text semantics. Needs separate text-import qualification.          |
| `1d`, `1e` | Implemented for reviewed AlphaWord rename/binding and empty creation; see [file management](backups-and-files.md). Generic metadata/password editing remains unavailable. |
| `05`       | Applet removal. The trailing selector is an internal slot-table index, not the visible applet ID or paginated row. Mapping is not qualified.                              |
| `11`       | Broad SmartApplet-area erase; Manager backs up/restores around it. Not a narrow failed-install recovery operation.                                                        |
| `08`       | Restart; not required for ordinary transfer completion.                                                                                                                   |

## Evidence and reproducibility

From the repository root:

```sh
npm test
python3 tools/rom/audit-transfers.py
python3 tools/emulator/check-block-receiver.py
```

The Python tools require the separately obtained exact Neo 3.15 main ROM
(SHA-256 `32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0`).
The receiver probe also needs the reviewed SmallROM fixture (SHA-256
`6402c40878ba28747642ce474361b1596555b2a1f137db79c7ea8bb5b35a9523`) and
`../mame/neodiag`. It creates fresh temporary ROM symlinks, NVRAM and config,
waits for original main-ROM execution, then calls only the original receiver
with explicit RAM fixtures. It preserves all guest RAM/registers around these
isolated calls. Temporary output is removed, and no screen is evaluated.

The receiver's three executed cases verify good and bad checksums, exact reply
bytes, accepted-byte counts, pointer state, fragmented delivery and numeric
handler restoration. They do not execute flash programming, complete file
replacement, physical USB or installed-applet lifecycle. Host tests use an
independently authored synthetic firmware model to exercise those larger
sequences, failure phases, plan invalidation and readback mismatches. The local
regular-image validator also accepted all 27 original `.os3kapp` samples in the
workspace; none is bundled in this repository.

Result (2026-12-02): transfer static anchors PASS; original receiver 3 isolated
cases PASS; host tests PASS. Browser/hardware acceptance is tracked separately
in [testing.md](../validation/testing.md). No physical device or saved user session was written.

For the independently reviewed tombstone/append behavior and recovery requirements,
see [applet replacement research](applet-replacement.md).
