# AS3000 RAM recovery page

Two independent pages sit alongside normal BetaSync: `capture.html` obtains and
saves RAM over WebUSB; `recovery.html` browses RAM images and extracts candidates.
No dependencies, build, cloud storage, or network requests for analysis. The
analysis profile is AS3000 System 3.01 with 256 KiB RAM; Neo analysis layouts
are not supported. Capture saves 256 KiB on AS3000 and 512 KiB on Neo.

## Small ROM entry and capture

The capture page presents the reviewed AS3000 entry sequence: power on holding
Right Shift + Comma + Period + Slash, release at `Enter Small ROM Password:`,
and type ERNIE slowly with each key released. The ROM accepts five keys without
Enter. Expect `Small ROM Updater:` with `Waiting for USB or AlphaHub connection.`,
then `Connected to computer via USB.` after connecting the USB cable.
These strings come from SmallROM 4037DB, 40380F/403823 and 40384B/40385E; chord
checks are at 400B12 and password recognition at 400B5A/4036E6.

Use a WebUSB-capable Chromium browser on localhost/HTTPS. The AS3000 must expose
its direct bulk interface (`081e:bd01`, eight-byte IN packets). The page discovers
endpoint numbers and uses BetaSync's WebUSB transport. Opening the USB interface itself sends no commands. Before uploading, capture
now matches the default USB REPL handshake: `3F FF 00 72 65 73 65 74`, then
`3F 53 77 74 63 68 00 00`, requiring the literal `Switched` response. This resets
protocol framing and selects System/updater; it does not reboot the CPU or
clear RAM. The capture sequence then calls **command02, then command17**, in
`src/recovery/capture-commands.js`. Command `02` uploads `RAM_DUMP_PAYLOAD`, waiting for READY `42` before the
payload and ACK `43` afterward. The image includes the bus-error vector and RAM
dump handler. Command `17` uses `RAM_DUMP_TRIGGER` (value `30000000`, argument
`0001`) to enter that handler. This recovery-specific response is captured as
raw RAM without header detection or checksum interpretation. `command02` must consume its own ACKs/payload
responses; `command17` should start the stream without consuming RAM bytes.
The hooks receive the open transport, AbortSignal, and status callback. There
are no guessed command fields in the UI. See [the handler contract](as3000-ram-dump.md). The handler uses bounded,
unique dispatcher-frame discovery rather than a fixed stack unwind or ROM
return address. A rejected lookup stops without a response; the host times out
and the device remains in a terminal STOP loop. A hardware reset or CPU power-cycle escapes it; ON may provide that hardware
transition, but its behavior here (including under USB power) is unverified.
Restarting firmware can modify retained RAM. Discovery is checked
against all three available SmallROMs. The worker derives RAM size from the
reviewed ROM reset SSP; actual Neo bus-error triggering and USB delivery are
not yet tested on hardware.

The first eight raw RAM bytes contain the detected byte count followed by ASCII
`RAMD`, in the already-overwritten uploaded vector area. The receiver validates
these bytes and retains them in the dump. Capture accumulates reads until
exactly 262,144 bytes on AS3000 or 524,288 on Neo, with 15-second per-transfer
inactivity and a ten-minute total deadline. Empty reads, stalls, disconnects and
cancellation stop without retry or restart. Every delivered chunk remains
available; partial images are exact prefixes and never zero-padded. Progress
shows counts, rate and estimated remaining time. No recovery analysis runs on
the capture page.

A raw `.bin` download is automatically offered after completion or interruption
with received bytes. Choose ZIP beforehand to get an automatic stored ZIP with
`ram.bin`, SHA-256, completeness and capture metadata. This uses the existing
small ZIP writer, without dependencies. Manual raw/ZIP buttons remain available
if automatic downloads are blocked. ZIP failures fall back to raw bytes.

`Browse this RAM image` is available for AS3000 captures only. It opens the image browser and passes a copy directly with
same-origin, source- and token-checked postMessage. No browser storage or server
is involved. If a popup is blocked, save and open the image manually instead.
The image browser can also work entirely independently with raw files or either
type of stored BetaSync RAM ZIP.

## Image browsing and preservation

The image browser scans only when a user opens a raw/ZIP image or accepts the
capture handoff. It has no WebUSB controls or capture-command dependency.
Its richer recovery ZIP includes exact `ram.bin`, SHA-256, expected/received
counts, completeness, source details, inference evidence, selected extent
choices, raw/readable/native-byte candidate exports, full allocation tails,
and manual ranges. Opening a stored ZIP checks RAM CRC and repeats analysis;
it does not trust or execute archived analysis. Other compressed ZIP formats
are unsupported; extract `ram.bin` first. An archive may contain private writing
and raw metadata. USB RAM is a live stream, not an atomic snapshot.

## Reconstruction

The scanner leaves input RAM unchanged. File records begin at `1042`, stride
`48` hex. File/app RAM begins at `4558`; a plausible retained floor at `354E`
constrains the upper boundary, otherwise `3D800` is used. A plausible last-record
pointer at `3446` supports, but does not dictate, the candidate inventory.

Slots are in physical allocation order. Neighbor starts and capacities can
reconstruct missing starts/ends, including measured SmallROM damage to slot 14.
Start repair also considers upper-word corruption with retained low-word
agreement. Logical-length options retain the low word and enumerate fitting
upper words in 65,536-byte increments. An endpoint at an A7-gap end is additional
evidence, not proof. Full allocations remain downloadable if exact EOF is
unknown. Conflicting or reconstructed metadata is labeled inferred.

The copied erase-worker signature detects the measured SmallROM overwrite
footprint. The user can force or disable that mask. Tainted fields are excluded
from direct trust; the untouched slot-14 length low word remains usable. This
mask describes the measured path, not every possible SmallROM action.

Across the entire candidate arena, content carving finds ASCII text and validated
native framed records/gaps independently of headers. Even plausible headers do
not suppress fragments in their allocations or presumed tails; exact duplicates
of a candidate file extent are omitted. Fragments have no asserted
file ownership or exact boundaries. The first 512 fragments are listed; further
omissions are counted, and raw RAM remains accessible through manual ranges.
Carving is deliberately conservative: arbitrary non-ASCII, binary and heavily
damaged documents can be missed. Syntactically valid text/slack can also create
false positives. Manual address ranges permit independent inspection.

Sequential file IDs are supporting evidence, but the scanner does not fabricate
original IDs without established applet/user ownership. Flash catalog rebuilding
and writes back to the device are outside this page's scope.

## Native text conversion

`src/recovery/decode.js` follows the reviewed AS3000 main ROM (SHA-256
`732dca63399d883071ce41cc07ad352fa19c506b7b8c307ace16d5c53e6f8708`):
character classes at `4EA8FE`, plain dispatch at `4D5786`, forward walker at
`4D7A46`. In particular AS3000 uses **A1 space, A3 tab, AD hyphen**, unlike the
Neo control-byte positions. A4 layout markers and native gap/format/opaque
records are omitted; B0 literals are unwrapped; B1/B2 update region flags;
AS3000 forms use A8..A9. Native plain export omits them; recovery can retain
the stored markup without expression evaluation (enabled by default in the
browser). Raw storage remains independently downloadable.

Recovery includes hidden writing by default. Uncheck that option to use the
native plain export's hidden-region policy; protected text remains. `.text8`
preserves resulting native eight-bit output, while `.txt` maps CR to LF and
annotates glyphs with no verified AS3000 Unicode mapping. Native byte 0A is not
silently treated as a host newline. Raw storage remains separately available.

Malformed tokens are annotated and scanning resumes rather than following an
untrusted length. This deliberately differs from firmware behavior on invalid
input. Gaps are inferred from A7 runs, not a trusted editor descriptor. Native
forms and opaque payloads remain recoverable in raw files even when omitted
from readable text. Stored bytes, excluded gap bytes and decoded native-text
bytes are shown separately: a gap-only 512-byte file has zero text bytes. NUL
glyph/no-ASCII diagnostics expose suspect stored content rather than erasing
zero bytes or guessing the missing letters. The optional neotools US glyph
profile maps extended text after AS3000 parsing; conservative annotations
remain available for unknown/custom fonts. No universal file-start or EOF sentinel is assumed.

## Reproduce checks

From `betasync`:

```sh
npm test
python3 tools/emulator/check-recovery-text.py
```

The emulator check needs the workspace MAME binary/AS3000 ROM fixtures and shared
RAM fixture constructor. It executes the original AS3000 TextScanRead with 18
independently authored byte cases, checks output bytes and the output boundary,
then compares JavaScript against those same expectations. Temporary RAM/config/
NVRAM are discarded; no saved session, physical USB, screens, or model oracle.

2026-12-03 result: native and JavaScript outputs match all 18 cases. Host checks
cover neighbor reconstruction, upper-word corruption (including an in-range
pointer), alternative lengths, orphan carving, partial images, streaming and
cancellation, recovery upload ACKs and ordered setup, automatic complete/partial
downloads, authenticated in-memory handoff, raw/text/native download separation, ZIP reopening,
and manual bounds. The complete marked hardware dump detects SmallROM and yields
zero false recovery candidates. Browser visual QA was unavailable because the
preview tool failed before opening a tab. Physical WebUSB capture in this page
and recovery accuracy on populated damaged user images remain untested.

## Populated-file follow-up

The supplied populated hardware dump exposed an installed neotools bytes/str
load bug, independently reproduced against its source files. See the
[diagnosis and corrected load/round-trip procedure](populated-ram-roundtrip.md).
The new integration runner uses actual original-firmware USB file transfers,
raw readback, native power-on chord/password, and the production RAM dumper,
with a declared NOR-identification hardware fixture. No user session or physical
device participates in that regression. Readable recovery retains stored form
markup without evaluation when requested, and records its Unicode glyph policy.

## Guided capture and image review

Capture now presents the power-on chord, password, and USB connection as
separate steps. The first screen links directly to opening an existing BIN.
Capture progress appears directly under the capture button and remains visible
after completion. A capture automatically downloads a raw backup named
`alphasmart-3000-ram-YYYYMMDDhhmmss.bin` using local capture time; partial captures
include their received size. The next button transfers a copy to the image
walker. Neo captures remain downloadable but cannot enter the AS3000 walker.

Opening an image starts a single-candidate review in physical address order.
Confirm, skip, previous, and jump controls preserve access to all candidates.
Boundary details show this ending and the next beginning. Overlap and touching
alphabetic fragments are review cues only, never automatic boundary changes.
The user can edit byte bounds and explicitly carry an end forward as the next
candidate's start. Original RAM is never changed. The pages use BIN backups and individual file
downloads only; there are no ZIP controls. Review decisions remain in the
current page session.

Reproduce with `npm test` from betasync. UI regressions exercise ordered capture
steps, timestamped complete/partial downloads, opening an image directly,
confirm/skip/back, explicit boundary propagation, invalid-range rejection, and
BIN backup preservation. Deterministic fixtures cover word-fragment hints and prevent
joining text across a gap. Browser visual preview was unavailable during this
iteration; these checks exercise the DOM event handlers locally.

## Neo image support follow-up

The walker now accepts explicit Neo 3.01 and 3.15 profiles and 512 KiB image
handoffs. Their file-table addresses, arena ceilings, conversion controls and
form terminators differ. See [Neo recovery qualification](neo-recovery.md) for
reproduction, measured results and the limits of the SmallROM-entry fixture.
The current Node 22 suite passes 172 tests, including profile selection,
partial images, unchanged raw downloads, 512 KiB handoff and acknowledgment.

## Voluntary failure reports

Capture/recovery errors and empty scans open a help disclosure with a GitHub
recovery-report form. Users may instead reply to the Reddit announcement.
Reports ask for model/firmware/profile, browser/OS, symptoms, capture size and
completeness, prior readability and loading history. No image bytes, filenames,
document text, error strings or browser metadata are inserted into the issue
URL or transmitted automatically. Empty output is not treated as proof of
random RAM: profile mismatches, incomplete capture and earlier load failures
remain possible explanations. BIN sharing is optional, with explicit public
content cautions and a request to agree on a method before sharing.

## Automatic device/format selection

Supported retained MainROM signatures now select the recovery profile without
requiring a manual choice. Capture handoff retains the numeric RAM-size hint;
no extra USB query or updater-to-MainROM version assumption is introduced.
Unknown/conflicting Neo evidence opens an advanced override. See the signature
table and fallback limits in [Neo recovery qualification](neo-recovery.md).
