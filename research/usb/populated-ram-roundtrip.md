# Populated AS3000 dump diagnosis and round-trip procedure

The supplied 256 KiB dump has SHA-256
`568df5d6fd4884f84f50785787c722485e61177fb07da30feb854f477b48ff58`.
Its file arena contains only `00`, `8F`, `A4` and `A7`: there are no ASCII
letters to recover there. The original dump and source directory are unchanged.

## Diagnosed load failure

The installed `/home/kirk/.local/bin/neotools` loads a different code version
from this workspace. Its CLI reads a file with `open(path, 'rb')`; the installed
converter iterates that byte buffer but looks up each element in a dictionary
keyed by Unicode characters. Every integer misses and falls back to byte zero,
including UTF-8 continuation bytes, spaces and line endings. Its formatter
inserts `8F` once per 24 input bytes. This was reproduced offline using the
installed converter, without connecting to a device.

Against the independent source directory, 19 named streams exactly match that
bad conversion after excluding native A7 gaps and A4 layout markers. Two streams
whose names were damaged have the same exact signature for uniquely sized
source candidates; that is an inferred association, not recovered filenames.
The large named stream matches a truncated prefix of its source's bad encoding.
Three source files are not accounted for in this dump. The reproduction tool
reports the individual results without copying source text into recovered data:

```sh
node betasync/research/usb/analyze-populated-ram.mjs \
  /tmp/as3000-ram.bin /tmp/Hannah /tmp/as3000-sample-analysis.json
```

The original AS3000 ROM also passes NUL, `80` and `8F` through plain conversion.
They are not padding delimiters. Removing them would silently invent text.
A7 gaps and A4 layout markers can be omitted, but doing so cannot reconstruct
letters already replaced during loading. A NUL glyph can be legitimate (the US
repertoire calls it a filled square); the diagnostic reports NUL/no-ASCII data
rather than declaring every NUL a corrupt byte.

## Recovery reader changes

Stored length, allocated capacity, gap bytes and decoded native text bytes are
separate quantities. An empty file can have a 512-byte stored extent consisting
entirely of A7 and export zero text bytes. The reader now shows those quantities
separately and retains original extents for raw/allocation downloads. It reports
NUL/no-readable-ASCII streams globally and in selected-file evidence.

Extended glyph rendering is explicit: the conservative default annotates bytes
without a selected mapping; the optional US repertoire matches neotools' default
character map. It is applied only after AS3000 control parsing. Thus AS3000 A1,
A3 and AD retain their own conversion rules, while Neo-only 81/8D/8F are not
silently deleted. Raw/.text8 bytes never depend on the Unicode display profile.
The selected profile is recorded in recovery ZIP provenance. Recovery also
retains stored form markup by default in the browser, without evaluating it.
The original native plain-export policy omits that envelope; the option remains
available. The corpus comparison caught this distinction in a document whose
form instructions were otherwise missing from readable recovery output.

## Corrected load procedure

The installed executable has **not** been modified. Use the corrected workspace
version explicitly; do not run the bare installed `neotools` for another load:

```sh
PYTHONPATH=/home/kirk/Projects/Alphasmart/neotools python3 -m neotools.main files write \
  --text-profile as3000 '/path/to/document.txt' 'Document'
```

This command writes the requested file, so choose a disposable/backed-up target.
It decodes UTF-8 before conversion, rejects wrong input types and unsupported
Unicode, omits Neo-only wrapping hints, and requires exact raw USB readback
while still in updater mode. It does not silently substitute the supplied source
for a bad readback. Existing raw/binary applet input is still read as bytes.

Before a recovery test, verify one short distinctive document first. Check the
writing on the device and verify the readback, not just its name or stored byte
count. Then retain source files separately, enter SmallROM normally, perform the
capture, and compare decoded output against those independent sources. Opening
files can add/move A7 editing gaps and layout controls; compare decoded text
rather than expecting their editor-storage representation to remain identical.
Do not regenerate expected data from a failing capture.

## Reproduce emulator qualification

```sh
python3 betasync/research/usb/check-ram-roundtrip.py /tmp/Hannah \
  --report /tmp/as3000-roundtrip-validation.json
npm --prefix betasync test
python3 betasync/tools/emulator/check-recovery-text.py
PYTHONPATH=neotools python3 -m pytest \
  neotools/tests/unit/text_conversion/test_as3000.py -q
```

The integration runner uses fresh temporary flash/RAM/config, original AS3000
System 3.01/SmallROM/AlphaWord, and `mame-usb/asma3k` with the local socket USB
model. The emulator flash share does not implement NOR read-identification
mode, so the fixture observes actual command writes and supplies the reviewed
accepted Intel ID `89998999` only while ID mode is selected. This is a hardware
identity fixture, not a ROM/code patch or a complete flash-programming model.
It is installed after reset so it survives memory-space rebuilding. Without
this fixture the stock worker aborts with `8C` before the intended bus error.
It calls the workspace neotools file-transfer implementation through a
socket-only adapter: it never invokes USB discovery or connects to hardware.
The corrected AS3000 encoder supplies the payloads; expected plain bytes and
Unicode text are derived separately from the source files. Original-ROM literal
cases independently validate control parsing and extended byte pass-through.
The US repertoire comparison establishes encoded text round trips, not the
rendering of every extended glyph on every physical/custom font.

The runner cold-boots normally, enumerates the original main-ROM HID device,
uses the native HID-report sequence to enter direct mode, uploads each source
through the actual file protocol, and checks checksum-verified raw readback.
It disconnects and opens File 3 through AlphaWord's physical key, checking a
known source prefix in local controller DDRAM. It then holds the stock chord,
resets with retained RAM, releases the chord, and supplies ERNIE with five
successful native comparisons and key releases. There are no injected file
headers, native-call stubs, guessed screen glyphs or firmware patches.

After SmallROM enumeration, the actual production assembly payload is uploaded
with command 02. The test checks the actual RAM bytes against the linked
payload before triggering, rather than trusting upload ACKs alone. The first
response must immediately be the exact RAMD size marker, not a normal error ACK. Command 17 triggers the emulator's real bus error and the
production continuation streams all 262,144 bytes. The exact RAMD size marker,
full byte count and bounded transfer deadline are required. The reusable
recovery scanner must recover each expected file's start/stored length from the
pre-entry table and match independently expected native plain bytes and Unicode
source text, with stored form markup included and the neotools US repertoire
explicitly selected. The test includes the damaged metadata slots; it does not overwrite
the dump with the pre-entry table. Persisted flash must remain unchanged.

All state/captures/logs and reference-text intermediates are temporary and
removed on exit. An optional report retains only hashes, sizes and assertion
results. The socket model can be slow, so progress is reported every 32 KiB and
the host has a separate bounded RAM-stream deadline. No screenshots, vision
model, saved user session or physical device participates.

The added host tests cover UTF-8 versus binary CLI input, rejected byte-to-text
conversion, AS3000 escaping, and failed verification after successful ACKs.
The older Hypothesis-based conversion suite requires the optional `hypothesis`
dependency, which is not present in this environment.

The optional `--checkpoint` / `--seed` switches support temporary iteration on
an already USB-verified emulator image, with source hashes and slot identities
checked. They are diagnostic shortcuts; the final qualification uses fresh boot
and upload in a single run. Do not use a saved user session as that seed.

## Validation result (2026-12-03)

A fresh cold boot, normal USB upload/readback of all 25 reference files,
power-on chord/password entry, and complete production RAM capture passed.
All 25 recovered native streams and all 25 Unicode exports matched their
independent sources exactly, including the largest document and stored form
markup. The supplied original dump retained its original SHA-256. BetaSync's
11 test files and seven focused neotools tests passed; 18 original-ROM text
conversion cases also passed. The NOR identification fixture described above
remains an explicit limitation of emulator qualification.
