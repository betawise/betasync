# Applet settings editor and INI backups

BetaSync reads settings for an installed applet, displays their advertised types
and values, and edits a reviewed subset of preferences. Select **Load applets**,
then **Settings** on the desired row. Reading and `.ini` export are available
without enabling experimental writes. Password values are not retained in the
settings model, rendered, exported or restorable.

## Current editing scope

A setting-shaped record can invoke an action. In particular, AlphaWord's
`8003` is “Delete all files”; System `400f` resets the font. These are not
ordinary values suitable for unattended restoration. BetaSync uses a host-side
allowlist, independent of a backup's claimed mode or label:

- System ID `0000`: Auto Repeat `4001`, Sticky Keys `4002`, Keyboard Layout
  `4003`, Idle Time `4004`, Slow Keys `4005`, Slow Key Delay `4006`, Transfer Speed
  `4009`, IR Transfer Speed `400a`, Printer Selection `400c`, Startup SmartApplet
  `400e`, Two Button On `4010`, and Speech Enabled `4011`.
- AlphaWord-compatible ID `a000`: Cursor Style `100f`.
- Beamer ID `a006`: Permit Send `8000`, Warn if overwriting clipboard `8001`,
  and Send to Palm device as ALPHAWORD file `8002`.
- KeyWords ID `a004`, classic and wireless: Turn Require correct shift key OFF
  `8004`, Turn Home Row confirmation ON `8005`, spaces between sentences `8006`,
  and Require sequential lessons `8007`. Wireless also advertises Enable student
  offline mode `8009`. Labels retain the applet's wording: Yes on the shift-OFF
  option disables the shift requirement. Offline mode appears only if advertised.

Types must also match the reviewed handler: ranges use `0102`, options `0103`,
and Startup SmartApplet `8002`. Beamer/KeyWords preferences also use `0103`. Other applets and settings remain inspectable
but read-only. Password types `0105`/`c001` and ID `400b` are always redacted.
The `7000..7fff` special System-routing namespace is not writable. Maximum file
length/reservation controls and password-protection toggles are not replayed.
The policy assumes the trusted installed applet implements the reviewed ID
contract; it is not an authentication mechanism for arbitrary installed code.

Option changes must belong to the advertised choice list. Range changes must
be unsigned integers inside the advertised bounds; bounds/choices are never
editable. Startup applet IDs must refer to the current installed inventory.
Unknown record types are metadata-only, not a guessed hex editor.

### Why the editor cannot enable everything by type

The protocol supplies field identities, labels, types, choices and bounds. These
are enough to construct generic controls and validate their representation.
They do not describe side effects, dependencies, authentication requirements,
atomicity or whether replay is meaningful. KeyWords `0103/8000` (delete students)
and `0103/8003` (reset goals) have exactly the same option shape as its ordinary
preferences. A backup must never turn those into automatic restore operations.

Beamer `8003` (require master password) stays a read-only security control.
KeyWords custom WPM/error goals `8001/8002` and test level `8008` also stay
read-only: their handlers update override flags or initiate student-update work.
They require a separately implemented workflow, rather than replaying unrelated
fields together. The UI explains these exclusions beside the affected records.

Calculator and AlphaQuiz, plus the inspected Accelerated Reader, Responder,
MathFacts and Wireless File Transfer images, advertise no static settings table
(header offset `0c` is zero). This does not prove they have no internal
preferences or dynamic settings protocol. No new editable IDs are inferred for
them; unsupported applets retain the generic read-only behavior.

## Backup and restore

**Download settings .ini** produces a UTF-8, version-1 BetaSync backup. Its
`[betasync]` section contains version, applet ID/name and the exact metadata
fingerprint from the installed applet header. An incompatible applet/version
is refused rather than guessed by name.

Each setting section is named `[setting.TYPE.ID]`, with four hex digits for
both type and ID. Editable records contain a numeric `value`; labels are JSON
quoted, so a label containing an INI newline cannot introduce a new section.
For example, a portion of a System backup might be:

```ini
[setting.0103.4001]
label="Auto Repeat"
mode=editable
value=4097
```

This is a section example, not a complete importable backup. Export first to
obtain the identity metadata. Decimal or `0x` hex values are accepted on import.
Read-only records use informational `observed` values, where understood, with
no restorable `value`. Unknown types contain metadata only. Password sections
have `mode=redacted` and no value. This is a preference backup, not a complete
secret-bearing image of native settings.

**Load proposed changes** validates the entire INI before changing the editor.
It rejects duplicate keys/sections, unknown identities/fields, attempts to make
read-only/redacted entries editable, invalid numbers and incompatible metadata.
It does not issue a write. Partial backups may propose a subset of supported
preferences; unchanged values are ignored. Informational observations are never
replayed. No network service or browser persistence is used.

To apply, enable experimental write controls, choose **Prepare settings changes**,
review the exact preference changes, and request the prior-settings INI recovery
download. Then use **Apply settings changes** in the shared review panel. A
recovery download being offered does not prove the browser saved it; keep a copy.
The session rechecks values, bounds, choices, widths, applet metadata and inventory
both during preparation and immediately before applying. Readback must match
all reviewed changes and leave other supported preferences unchanged.

Application is not atomic. An interruption or ignored setting can leave partial
changes even when the command was acknowledged. Errors close the session without
automatic retry or rollback; the prior-settings backup remains downloadable from
the tab until reload. Physical USB settings writes remain unqualified.

## Wire reconstruction

The implementation is independent of upstream source. Research references:
`../../../betawise/research/syscalls/applet/messages.md`,
`../../../betawise/os3k/os3k_applet.h`, original Neo 3.15 System handlers and the
Manager dispatcher. Community protocol research is credited in the README.

| Operation                  | Request                                              | Response                                              |
| -------------------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| Read/reset settings cursor | `0c`, argument `15`, trailing applet ID              | `4b`, payload size and sum16, then records            |
| Continue cursor            | `0c`, argument `7`, same applet ID                   | Same; continue until explicit terminator              |
| Stage changed settings     | `0d`, argument payload size (<=1024), trailing sum16 | `42`; send payload directly; receive unsolicited `43` |
| Apply staged records       | `0e`, zero argument, trailing target applet ID       | `4c`; then perform independent settings readback      |

The settings staging path is distinct from `02` file/applet uploads. Neither
`02` nor an `ff` completion command is sent here. The apply loop is length
delimited; outgoing changes do **not** append a zero-length terminator.

Records are `[type:u16, id:u16, length:u16, payload, odd-length padding]`, all
numeric fields big endian. Read pages are bounded to 1016 bytes, 64 pages,
1024 records and a 120-second loop deadline. Individual USB timeouts remain in
force. Truncated records, missing padding, invalid shapes, repeated identities,
empty/no-progress pages and absent termination fail. A zero-type/zero-ID/zero-
length record terminates a complete read. Packet boundaries are not record or
page boundaries; the transport accumulates short USB reads.

Initial flags `15` request reset/current values plus the ordinary metadata
handling flags; subsequent `7` retains the current cursor. Resetting on every
page would repeat the first page. Firmware can retain one record that did not
fit the previous page. Entire enumeration is serialized; another applet is not
queried between pages. System labels supplement applet labels only after the
System stream completes. Flag meanings can be applet-specific: unexpected
behavior fails the bounded scan rather than reporting a partial catalog.

Supported shape decoding:

| Type           | Shape                                                        |
| -------------- | ------------------------------------------------------------ |
| `0001`, `0106` | Label / description text                                     |
| `0104`         | Display-only text                                            |
| `0101`         | One u32, currently read-only                                 |
| `0102`         | Current, minimum, maximum u32 values (12 bytes)              |
| `0103`         | Current u16 followed by permitted u16 choices                |
| `8002`         | Applet ID, preserving the advertised two- or four-byte width |
| `0105`, `c001` | Secret, immediately redacted                                 |

The stock System resource table advertises Startup SmartApplet as **two bytes**.
The original handler at `41050c` performs a word copy. A blanket four-byte
encoding from an earlier host parser is therefore not a valid universal contract.

Original Neo 3.15 anchors: System settings read/write `410226` / `410564`, resource
cursor reset `41022e`, static-label handling `4102a0`, current-value handling
`4102aa`, resource table `44968a`, wire response `411ad2`, staging `411ada`, and
record application/routing `411bea..411c6e`. The `4c` acknowledgment does not
establish that individual applet callbacks accepted the requested values.

## Reproducible validation

From the BetaSync repository root:

```sh
npm test
python3 tools/rom/audit-settings.py
python3 tools/emulator/check-settings.py
python3 tools/rom/audit-builtin-settings.py
python3 tools/emulator/check-builtin-settings.py
```

The optional Python checks require separately obtained, hash-gated Neo 3.15 main
and SmallROM fixtures and the workspace's `../mame/neodiag`, as described in
[testing.md](../validation/testing.md). They do not open a physical USB device.

Result (2026-12-02): host protocol/INI/UI tests and static anchors pass. Two
isolated original-ROM callback cases pass in disposable MAME RAM: change/read/
restore Auto Repeat through normal callbacks, and confirm the two-byte startup
value. All guest RAM/registers are preserved around the probe and temporary
NVRAM/config removed. No LCD/model oracle, file/flash write, or saved session is
used. These are not full wire-settings, native UI or physical-device acceptance.

## Built-in applet evidence

The main System ROM and the separately distributed stock `.os3kapp` images are
distinct fixtures. The new preference policy was reconstructed from the latter's
resource tables and original 68k handlers; no vendor implementation is included
in BetaSync. Addresses below are **image-relative offsets**, not System ROM
addresses. The audit hash-gates the complete images before checking tables.

| Image             | Table   | Settings write path             | Preference state relative to A5                            |
| ----------------- | ------- | ------------------------------- | ---------------------------------------------------------- |
| Beamer            | `7e88`  | entry `94`, dispatch `384..3f6` | `8000→5`, `8001→4`, `8002→3`                               |
| KeyWords classic  | `1ed84` | inner handler `100..2fa`        | `8004→be9`, `8005→2c`, `8006→bf7`, `8007→bf8`              |
| KeyWords wireless | `2d100` | inner handler `1a8..3cc`        | `8004→41c`, `8005→416`, `8006→429`, `8007→42a`, `8009→42d` |

Beamer maps `1001/1002` to byte `1/0`. KeyWords shift-OFF maps them to `0/1`;
home-row, sequential and offline map to `1/0`. Sentence spacing maps
`1003/1004` to byte `1/2`. Classic deletion calls out at `144..14a`; reset at
`19c..1e6` changes multiple goal and override fields. Test-level handling at
`28e..2f0` calls additional work and updates student state. Wireless has
corresponding deletion/reset/test paths at `1e4..202`, `246..296`, `360..3c8`.
Beamer's password control writes a separate flag at `3e6..3f6`.

Fixture SHA-256 values (under `../Ghidra/Alphasmart Neo/SmartApplets`):

- `beamer.os3kapp`: `03899b453770f021b07a99fa002f501bc7d97dc1aa8cf32f32c7076680f389ce`
- `keywords.os3kapp`: `8bb0594035691ae59e3c971e0b558fafeb6cfca60ad68e32d78f1477383b503d`
- `keywordswireless.os3kapp`: `13605aa1d4822f3c6b04f1f0cb3fe21758ac1558d1dabb071bf5358eb9afacae`

Result (2026-12-02): 24 isolated original-code cases passed, covering both choices
of all 12 preference occurrences across three images. The probe loads original
code into disposable RAM, calls Beamer's normal message entry or KeyWords' inner
settings-write handler, and checks the expected byte plus every other byte in a
12 KiB applet-state region. It preserves/restores guest RAM and registers; fresh
NVRAM/config are removed. This checks local handler effects, not resource
pagination, persistent storage, full applet lifecycle, native UI, or physical USB.
Synthetic tests additionally cover INI preview, full stage/apply/readback, and
refusal of action/security/coupled records for all three variants.
