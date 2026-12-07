# AS3000 filename and file-table copy experiment

2026-12-03: three disposable AS3000 System 3.01 emulator runs passed.
**No second file table or complete file record was found.** A native creation
stack remnant and a caller-requested name buffer were found; only the latter
survived the tested SmallROM entry.

For native UI and power-on chord/password coverage, see the
[follow-up experiment](filename-ui-copies.md).

## Reproduce

From the AlphaSmart workspace root:

```sh
python3 betasync/research/usb/check-filename-copies.py
```

Requires Python 3, `mame/mame` with its Lua/debugger interface, and private
`mame/roms/asma3k` ROM fixtures. The runner pins the main ROM SHA-256 to
`732dca63399d883071ce41cc07ad352fa19c506b7b8c307ace16d5c53e6f8708` and SmallROM to
`479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874`.
Each run uses fresh temporary NVRAM/config and removes all RAM captures/logs
on exit. No physical device, user session, screenshot or model oracle is used.

`filename-copies.lua` waits for a MainROM A-line handler and MainROM execution,
then seeds a synthetic empty clipboard/namespace using the established native
file fixture layout. It sets the active namespace directly; this is not an
AlphaWord UI session. Original FileCreate (public slot 122) creates 60 empty
files with deterministic unique 15-byte ASCII names and 512-byte allocations.
The harness asserts sequential IDs and exact inline names, then clears its
name-input buffer. Names exist in the Lua host but are never embedded in guest
code. The clipboard occupies slot zero; file ID N occupies table slot N here.

Three independent paths enter SmallROM:

1. Immediately after creation, preserving native stack residue.
2. After reading all 60 names through original FileAccessName (slot 124),
   reusing and retaining the same 16-byte caller output buffer.
3. After those reads, explicitly clearing that output buffer as a control.

Each path invokes stock SmallROM entry `400420` with arguments `(3, 0)` and
SR `2700`, using guest SP `3F000`. Its original connected-USB initialization
executes through `402032` and `400EBE(1)`. A debugger breakpoint stops at
`4010FC`, the first initialized USB-loop predicate after the `40001` event
wrapper returns. Assertions require receive pointer `1432=C1C` and USB state
`141F=1`. No firmware instruction is patched. The harness redirects PC only
at that endpoint. Every syscall/entry wait uses an ordered predicate with a
180-frame deadline; the host also bounds each emulator process.

At every phase Python scans all 262,144 RAM bytes at every byte alignment for:

- Each complete 15-byte name and its first/last eight bytes.
- Every named file's exact 72-byte pre-entry and current record.
- The exact pre-entry 61-record table, including the clipboard.

Partial-name matches inside complete matches are suppressed. Surviving partial
names at their original addresses are reported separately, not called mirrors.
The probe asserts the results below rather than silently accepting new hits.

## Results

| Observation                              | Before SmallROM                | After SmallROM                                 |
| ---------------------------------------- | ------------------------------ | ---------------------------------------------- |
| Primary names                            | All 60 complete                | 57 complete; IDs 13, 14 and 43 damaged         |
| Creation-only incidental copy            | Last filename at stack `3EFC4` | Gone                                           |
| Explicit FileAccessName output, retained | Last filename at `38200`       | Survives at `38200`                            |
| Explicit output, cleared control         | No extra full names            | No extra full names                            |
| Extra exact file records                 | None                           | None                                           |
| Exact original table                     | Only at `1042`                 | No complete match; slots 13, 14 and 43 changed |

Name reads overwrite the earlier creation-stack copy. After entry, eight-byte
pieces survive inside the original damaged names at `146D` (ID 14 suffix)
and `1C8E` (ID 43 prefix); these are not additional copies. No other searched
name fragments were found. No original or current record appeared anywhere
outside its primary slot in any captured phase.

This establishes an incidental stack copy and deliberate API output storage,
not a maintained directory backup. The retained output is fixture-chosen RAM;
it does not prove AlphaWord keeps such a buffer or that it can recover any of
the damaged names. The files are empty because the question concerns metadata.

Scope is this synthetic native-file namespace and connected SmallROM entry.
It does not exercise the power-on chord/password route, native file-list or
rename dialogs, USB catalog exports, upload/erase/dump traffic, Neo firmware,
or every historical operation that might leave stale copies. Exact scans do
not rule out transformed, shorter, or structurally different representations.
