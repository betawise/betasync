# Neo recovery qualification

The file record is still 72 bytes, with pointer/length/saved/capacity at
00/04/08/0C, inline name at 34 and ID at 44. The addresses and text classes
are not model-wide constants. Explicit profiles avoid decoding every 512 KiB
image as the newest sampled firmware. Partial Neo images need a profile too.

| Profile     | Table | First payload | RAM floor / last record globals | Ceiling | Space / tab / layout | Form end |
| ----------- | ----- | ------------- | ------------------------------- | ------- | -------------------- | -------- |
| AS3000 3.01 | 1042  | 4558          | 354E / 3446                     | 3D800   | A1 / A3 / A4         | A9       |
| Neo 3.01    | 109A  | 69C0          | 35A6 / 349E                     | 7D800   | A1 / A3 / A4         | A9       |
| Neo 3.15    | 10D2  | 1509C         | 35DE / 34D6                     | 7B800   | 81 / 8D / 8F         | 9D       |

All addresses are hexadecimal. Neo 3.15 A1/A3/A4/A9 are ordinary glyphs, not
old control aliases. AD is a hyphen equivalent on both. Fixed/variable record
framing, B0 escapes, B1/B2 regions and A7 gaps are shared. Retaining stored form
markup is a recovery policy; it never evaluates expressions. Unknown/malformed
records remain flagged, and original raw bytes remain downloadable.

The explicit profiles are intentionally narrower than “all Neo firmware.”
Earlier research found A9 forms in 3.4/3.7, unlike 3.15. Neither those releases
nor 3.21 or localized variants are qualified by this regression. Do not label
such an image 3.15 merely because its RAM size is the same. Automatic detection
uses paired retained MainROM callback/font pointers. Known signatures select
the verified profile; unrecognized or contradictory Neo evidence opens the
advanced override. Choosing it resumes analysis without reading the file again.
No image is truncated or padded.

## Automatic identification

| Profile     | Retained address = value pairs (hex) |
| ----------- | ------------------------------------ |
| AS3000 3.01 | 4222 = 4CF7F2; 4226 = 4D0A26         |
| Neo 3.01    | 4344 = 5D38F0; 5712 = 5EFA50         |
| Neo 3.15    | 489A = 424906; 5C68 = 44AF8E         |

Both words must match. These are sampled MainROM signatures, not a guarantee
for every firmware or customized RAM state. The hash-pinned original-ROM probes
check them in actual RAM, including after the exercised Neo 3.15 SmallROM entry.
AS3000 signature values also survive in the supplied hardware dump. Text and
file-table plausibility alone do not identify a Neo text format: earlier
versions can share a layout with incompatible form delimiters.

The capture payload establishes RAM size/model through its existing RAMD marker.
The handoff preserves only that numeric size as a hint, not arbitrary product
names or version claims. The browser does not issue another USB query: a SmallROM
updater version is not the original MainROM version. Signature and size conflicts
fall back instead of silently choosing a decoder. Unknown Neo images and possible
partial Neo tables without a signature require the advanced override. For images
without Neo evidence, the AS3000 size-based fallback explicitly says the MainROM
version was not confirmed. Raw prefixes without a size marker can be ambiguous;
manual overrides remain available. Detection adds no device writes or network
uploads.

## Original-ROM checks

Run from the workspace root:

```sh
python3 betasync/tools/emulator/check-neo-recovery.py
python3 betasync/tools/emulator/check-neo-recovery.py --legacy
python3 betasync/tools/emulator/check-recovery-text.py
```

Requires local `mame/neodiag`, `mame/mame`, and the hash-pinned private firmware
fixtures referenced by the runners. These inputs are not distributed. Host
checks run with `npm test` in betasync; Node 22 is used by CI.

Both Neo runs execute the original plain reader on ten independently authored
cases, comparing exact bytes, return count, stack restoration and the untouched
output-buffer boundary. Cases cover changed control positions, literal old/new
codes, gaps, B0 escapes, opaque records, hidden text, forms and extended glyphs.
The JavaScript reader is compared against the same independent expectations.

Each run seeds 60 adjacent, independently known file allocations with native
editing gaps, then checks start addresses, decoded text and gap counts using
the production recovery scanner. The records are a synthetic RAM fixture, not
files uploaded through Manager or written by the stock editor.

The 3.15 run then executes original MainROM connected-updater entry at 4125E2
and stops at SmallROM's first USB poll (40302C). All file-arena bytes must remain
identical, and all 60 files must recover afterward, including damaged headers.
It uses the already-connected entry fixture documented in
[the entry impact trace](neo-smallrom-entry-impact.txt). It does not emulate the
power-on chord/password or a full USB capture/production-dumper round trip.
The 3.01 run checks the native reader and table fixture only; it does not claim
an older SmallROM entry qualification.

Neo masks conservatively exclude the known 3.15 protocol scratch ranges even
when bytes happen to remain plausible. The mask is based on the recorded entry
and known transport writes, not a complete physical capture footprint. Older
SmallROM, different host traffic and arbitrary earlier uploads can overwrite
additional metadata or payload. In particular, the 3.01 mask is not an exact
measured footprint for that firmware. Review boundaries and retain the BIN.

All runs use disposable flash/config/RAM in TemporaryDirectory, bounded CPU
state predicates and RAM assertions. No screen or model oracle, physical USB,
user session, private document or retained raw evidence is involved.

2026-12-06: Neo 3.15 and 3.01 native conversion and 60-allocation checks passed;
3.15 entry preserved the complete payload arena and all 60 readable files.
