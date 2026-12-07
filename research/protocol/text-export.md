# Device information and native plain-text export

After connection BetaSync queries the main-ROM version record and installed
System metadata before loading the file catalog. Select a file to keep its raw
backup available, then use **Download text (.txt)** for a supported File-key text
export. The text button is disabled for unbound/named or non-text records.

## Device information

Command `00`, zero arguments, returns `40`, length 64 and the payload sum16,
followed by exactly 64 bytes. Header and payload checksums are mandatory; an
unexpected size, checksum or text encoding ends the session. The host does not
silently accept historical version-checksum anomalies. A separately qualified
firmware-specific exception would need independent evidence.

| Offset     | Meaning used by BetaSync                                               |
| ---------- | ---------------------------------------------------------------------- |
| `04`, `05` | Unsigned revision bytes, displayed in hexadecimal plus exact raw bytes |
| `06..18`   | Firmware name, bounded 19-byte ASCII field                             |
| `19..31`   | Build description, bounded 25-byte ASCII field                         |
| `32..3f`   | Hardware/extension diagnostics, retained as uninterpreted hex          |

Offsets are hexadecimal. In original Neo main ROM, `410df8` points to
`46ffc0`; `410e5c..410f1c` copies its first 50 bytes and synthesizes 14 more.
The tail must not be parsed as an extension of the build string or guessed to
be a serial number or a universally defined MAC address. Bytes `00..03` are not
claimed as a protocol version. The transport version displayed by the connection
view comes separately from the one-byte `01` startup query, not this record. Response `40` and size `40` are built at `410f26`.

Installed System identity/version is obtained separately using `04` inventory.
These records can disagree: the reviewed image's static revision bytes are
`03 11` (displayed as 3.11), while its System header version bytes are `03 15`
(displayed as 3.15). BetaSync formats both revisions in hexadecimal, shows both
with their source labels, and does not assume the two records must agree.
Requiring a listed System ID zero is a prerequisite, not proof of recovery-mode
or cross-firmware compatibility. This implementation targets the reviewed normal
main-ROM environment; SmallROM/recovery remains unsupported.

## Plain text versus raw backup

Raw backups still use indexed `1c`, preserving stored bytes, gap data and native
formatting. The `.raw` content held in the tab is unchanged by text export.
The two downloads have distinct buttons, extensions and MIME types.

Native text uses `12`, argument `(0x80000 * 256) + FileKey`, trailing applet ID
`a000`, followed by `53` and checksum-verified `10`/`4d` chunks. The converted
length is independent of stored length and is limited to 512 KiB. Empty output
needs no chunk request; premature end, zero/oversized chunks and checksum errors
fail. There are no write, attribute-update, settings, restart or erase commands.

The reviewed AlphaWord capability is header flag `40`; `411d1a` tests it.
For these applets, `12` selects **File keys 1–8**, not catalog indices. Before
and after reading, BetaSync rescans the complete catalog, requires exactly one
matching binding, and checks its catalog index and semantic metadata against the
selection. Duplicate bindings or renumbering fail rather than exporting another
file. These checks are not a snapshot lock and cannot detect every same-size
content edit during a transfer.

This release deliberately does not export named/unbound files through `12`,
temporarily rebind them, or strip apparent formatting bytes from raw storage.
The latter would require an independently qualified decoder that understands
editor gaps, forms and malformed streams. Raw backup works for all enumerated
files. A named file already bound to a File key is eligible regardless of its
catalog index; index 9 bound to F1 sends selector 1, not 9.

When native file flag `04` is set, `411dba..411df6` initializes the native text
scanner. `411f0e..412030` calls `TextScanRead` (`4291be`) with plain conversion,
skip-hidden enabled, skip-protected disabled, and form expansion disabled.
Formatting and opaque records are omitted, hidden regions excluded, protected
text retained, and editor gaps skipped. Inline forms are not expanded. This is
a readable derivative, not a lossless document serialization or restoration file.

The resulting **already-converted** bytes use the explicit Neo US repertoire,
then are encoded as UTF-8. CR becomes LF and native tab remains a tab. Native
byte `0a` is the downward-arrow glyph, not a host LF; escaped characters must
not be interpreted as formatting tokens a second time. Curly quotes, accented
letters and other glyphs use the workspace's human-reviewed correspondences,
not a guessed Windows/Mac decoder. Custom private-font encodings and other
language repertoires are not supported; the UI labels this as Neo US conversion.

The data facts in `src/neo-us.js` derive from
`../../../betawise/os3k/charsets/neo-us.txt` and its reviewed reference procedure.
The UTF-8 converter and wire client are independent implementations. No vendor
code, ROM, font bitmap or upstream host implementation is distributed.

## Reproduce validation

From the repository root:

```sh
npm test
python3 tools/rom/audit-device-text.py
python3 tools/emulator/check-text-export.py
```

The Python tools need the separately obtained Neo main/SmallROM fixtures and
workspace `../mame/neodiag`, with the SHA-256 identities in [settings.md](settings.md).
The conversion probe reuses the workspace's RAM fixture constructors from
`../betawise/research/syscalls/text/probe.lua.in`; it generates fresh, bounded,
PC-predicate-driven cases in a temporary directory and removes NVRAM/config.
It does not reuse a saved emulator session or inspect screens.

Initial feature result (2026-12-02): 97 host cases passed, including UI raw/text download separation,
version-record checksum/length failures, selector/index distinction, duplicate
and stale bindings, empty/multi-chunk output, and Neo US UTF-8 conversion.
Static anchors pass. Twelve original-ROM `TextScanRead` cases pass with explicit
output and output-boundary assertions: ordinary/empty, space/tab/hyphen conversion,
formatting, hidden/protected regions, opaque records, escaped literals, inline
forms and an actual gap descriptor. Guest RAM/registers are restored and
transient state removed. This validates the converter component; full numeric
USB dispatch, physical-device persistence, other firmware and browser/OS
interoperability are not established by these tests.
