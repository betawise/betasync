# Neo protocol: catalog and read transfers

BetaSync's implementation was written from wire-level facts, without copying or
translating AlphaSync or NeoTools implementation code. Community research sources:
[AlphaSync](https://github.com/tSoniq/alphasync) and
[NeoTools](https://github.com/isotherm/neotools). The initial implementation uses
the workspace's independent Manager/ROM research notes to specify this subset:

- `../../../.research-work/neo-re-usb/docs/2026-03-31-direct-usb-driver-notes.md`
- `../../../.research-work/neo-re-usb/docs/2026-03-31-alphaword-get-print-dataflow.md`

These paths are workspace research references, not runtime dependencies. This
standalone document records the facts needed to reproduce our implementation.
Research findings from one device/firmware are not universal compatibility claims.

## USB and bootstrap

Direct device VID:PID is `081e:bd01`. Discover the stock class `02`, subclass
`01`, protocol `00` interface (or a custom vendor-specific class `ff` interface)
with bulk IN and OUT endpoints rather than claiming a protected keyboard interface.
The researched device used interface 0, OUT address `01`, IN address `82`,
64-byte endpoint packets. WebUSB endpoint numbers omit the direction bit.
Accumulate short reads and preserve unread tails between protocol reads.

Write `3f ff 00 72 65 73 65 74`, send the one-byte transport query `01`,
then read the two-byte big-endian protocol version. Require supported `0220..02ff`.
This query is not the eight-byte numeric updater command `01`. Reset again,
then send `3f 53 77 74 63 68 00 00` (select System applet 0). Require the exact
eight-byte response `Switched`. This selects
an applet and resets the communication dialogue; it is not a factory/data reset.

Normal keyboard mode is `081e:bd04`. Native research found HID output reports
`e0 e1 e2 e3 e4` activate direct mode on a tested Neo. BetaSync deliberately does
not send them: protected keyboard interfaces are not a generally available
WebUSB path. Browser-only activation is an open feasibility item. Do not use
SmallROM/recovery mode as a shortcut; the same PID alone does not prove normal
firmware or AlphaWord availability. Unexpected replies terminate this session.

## Framing

Numeric headers are eight bytes:

| Offset | Meaning                                       |
| ------ | --------------------------------------------- |
| 0      | Opcode/status                                 |
| 1–4    | Unsigned 32-bit argument, big endian          |
| 5–6    | Unsigned 16-bit argument/checksum, big endian |
| 7      | Sum of bytes 0–6 modulo 256                   |

Data-bearing replies use the 32-bit field for payload size and the 16-bit field
for the sum of payload bytes modulo 65536. Verify both header and payload.

## AlphaWord catalog and indexed raw downloads

Applet ID is `a000`. Query usage with command `1b`, argument `1`, trailing
applet ID. Require reply `59`: bytes 1–4 are the logical table size, bytes 5–6
are the file count **rather than a payload checksum**. No payload follows.
The independently reviewed Neo 3.15 `FileCreate` routine caps the global native
file table at 127 records. Reject counts above this supported limit rather than
wrapping the one-byte selector or touching special firmware IDs.

Scan indexes 1 through the reported count using `13`, argument = index, trailing
= applet ID. Accept `5a` only with a 40-byte payload and valid checksum. The normal
native create/delete paths renumber catalog IDs consecutively. An error within
the declared count, including `90`, aborts rather than presenting an incomplete
list as the full catalog. Re-query usage after scanning and reject a changed
count/size. Firmware profiles can filter indexed resolution while the count
covers the entire applet table; such a mismatch fails closed. Dormant multi-user
mode and cross-profile backup are not supported or enabled.

### Attribute record (decimal offsets)

| Offset | Meaning                                                           |
| ------ | ----------------------------------------------------------------- |
| 0–15   | NUL-terminated filename within 16-byte field; never parse past it |
| 16–22  | Password field; do not expose or retain it in the file model      |
| 23     | Opaque/uninitialized padding                                      |
| 24–27  | Minimum/reserved length, big endian; not allocated capacity       |
| 28–31  | Stored logical byte length, big endian                            |
| 32–35  | Flags, big endian; flag `04` participates in native text handling |
| 36–37  | Full file tag, big endian                                         |
| 38–39  | Opaque/uninitialized padding                                      |

The File-key tags for keys 1–8 are `2d 2c 04 0f 0e 0a 01 27`. Tag `00ff` is
unbound. Unknown tags are retained as metadata and displayed without a numbered
binding; they do not fail enumeration. The file's catalog index is its transfer
identity. A binding is optional display metadata. Duplicate names remain distinct.
The name's original bytes are retained as a hex identity key to distinguish
unsupported high bytes without guessing a character encoding.

### Matching metadata and content

The old numbered-slot implementation incorrectly paired indexed attributes
(`13`) with a File-key read (`12`). For AlphaWord, those selectors can identify
entirely different files. Command `12` only accepts keys 1–8 for the shipped
AlphaWord applet; increasing its index limit would not add named-file access.

Use indexed **raw** command `1c`, argument `(0x80000 * 256) + index`, trailing
applet ID, to retrieve the same catalog record queried by `13`. Re-read attributes
before starting and reject changed semantic metadata (name bytes, lengths, flags,
tag); export padding is not stable identity. This reduces stale/renumbered-index
errors, but is not a firmware snapshot lock or a content-version guarantee.

Require `53` and a reported total equal to the current raw logical length, at
most 512 KiB. Empty transfers need no chunk request. For each remaining chunk,
send `10` with zero arguments, require `4d`, reject zero/oversized counts, and
verify the payload checksum. A premature `4e` is a truncated transfer, not success.
Never return a partial download or retry a failed stream. Catalog loops have a 120-second deadline. Read/upload transfers have a size-aware
budget: max(120 seconds, 30 seconds + ceil(bytes/512) seconds), accommodating old
8-byte bulk devices. Each individual USB operation has a 10-second inactivity
bound, renewed on successful progress rather than a fixed whole-read deadline.
Known payloads are read in packet-aligned batches up to 16 endpoint packets or
1024 bytes. Header reads never request an unnecessarily large full-size batch,
which could wait forever for a ZLP on an old device.

Raw `1c` preserves stored native formatting/gap tokens; `12` can run a firmware
text conversion. The UI therefore labels its preview as stored bytes and its
`.raw` download as the stored format. Preview supports ASCII only, replaces NUL
with spaces, normalizes CR line endings, and marks unsupported bytes with U+FFFD.
It is not a verified plain-text decoder. Filenames include the catalog index,
so duplicate names and identical sanitized names remain distinct in a download.

Independent literal request vectors:

- Catalog usage: `1b 00 00 00 01 a0 00 bc`
- Indexed attributes for entry 9: `13 00 00 00 09 a0 00 bc`
- Indexed raw read of entry 9: `1c 08 00 00 09 a0 00 cd`
- Chunk request: `10 00 00 00 00 00 00 10`

Catalog/read operations use bootstrap, `1b`, `13`, `1c`, and `10`. The UI
reads the complete file and bounds only the rendered preview. The additional
applet and experimental write operations are specified in [transfers.md](transfers.md).

### Research and reproducible checks

The maintained workspace notes at `../../../betawise/research/usb/README.md`
(sections “File messages”, “File indexes”, and “40-byte file attribute record”)
correct older provisional assumptions about the name field and selectors.
Original Neo 3.15 addresses: usage `412700`, count `43c75e`, indexed resolver
`43b6f0`/`43c3e4`, create/table limit `43ad2e` (`43ad5a`), tag table `4495f9`,
attribute export `43c5ee`, raw-versus-normal branch `411d08`/`411db2`.

Run `python3 tools/rom/audit-neo-catalog.py` from this repository in the AlphaSmart
workspace, or supply the exact separately obtained ROM path. The script
hash-checks the Neo 3.15 fixture before checking reviewed instruction anchors.
No upstream source is linked, imported, or translated into the implementation.
No ROM or capture is bundled. This static check and the synthetic JS tests do
not establish physical-device or cross-firmware acceptance.

## Device information and plain-text downloads

The new `00` version record and separately verified File-key `12` export are
specified in [text-export.md](text-export.md). Indexed raw downloads remain the
backup path for numbered and named files.

The limited [AS3000 hardware check](../validation/hardware-check-2026-12-02.md) uses an 8-byte
IN endpoint at `81` and transport protocol `0220`; these differ from the Neo 3.15
descriptor example and are discovered/negotiated rather than hardcoded.
