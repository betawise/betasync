# Reproducible validation

Run `npm test` with Node.js 18 or later. No packages, network, device, firmware,
saved Neo sessions, or screenshot/model oracle are required. Tests use independently
authored synthetic wire examples and a fake WebUSB device. They exercise exact
command bytes, bootstrap, count-bounded catalogs, named files above index eight, independent File-key bindings,
filename/password boundaries, changing catalogs, stale selections, empty/multi-chunk reads,
checksums, zero/oversized chunks, concurrency, short packet accumulation, tail
preservation, partial writes, USB stalls, unplug errors, and timeouts.

Result (2026-12-02): all 121 host protocol/transport/INI/UI cases passed. They include
applet pagination and downloads, image validation, immutable one-use write plans,
raw replacement, block/program ordering, space/inventory changes, interrupted
writes, and exact readback mismatches. The UI integration fixture executes the
production UI, session and WebUSB transport against a synthetic device, including
recovery-download gating, settings backup/import/apply, and an unplug event during
a write. It is not a browser
layout or physical-device test.

The hash-gated catalog and transfer ROM-anchor audits passed. The original Neo
3.15 receiver passed three isolated MAME cases (good/bad checksums and fragmented
input) with exact RAM/counter/header assertions. Run it with:

```sh
python3 tools/rom/audit-neo-catalog.py
python3 tools/rom/audit-transfers.py
python3 tools/emulator/check-block-receiver.py
python3 tools/rom/audit-settings.py
python3 tools/emulator/check-settings.py
python3 tools/rom/audit-builtin-settings.py
python3 tools/emulator/check-builtin-settings.py
python3 tools/rom/audit-device-text.py
python3 tools/emulator/check-text-export.py
python3 tools/backups/check-archive.py
python3 tools/rom/audit-file-management.py
python3 tools/emulator/check-file-management.py
```

These optional tools require separately obtained ROM fixtures; the receiver test
also needs the workspace's `../mame/neodiag` build. Its scratch RAM, registers,
config and NVRAM are disposable and restored/removed; no LCD or screenshot oracle
is used. It does not program flash or execute a complete native file replacement.
Two isolated original-System settings callback cases also passed: preference
write/read/restore and the two-byte startup ID. See [the transfer specification](../protocol/transfers.md)
and [settings specification](../protocol/settings.md) for fixture identities and scope.
The built-in applet probe also passed 24 isolated original-code cases: both
choices of 12 reviewed preference occurrences across Beamer and classic/wireless
KeyWords. It checks exact state-byte changes and an otherwise unchanged 12 KiB
applet-state region in disposable RAM; this is not lifecycle/persistence or USB
acceptance. The host suite exercises each variant's INI and stage/apply/readback,
including refusal to replay deletion, reset, security and coupled workflows.

The device/text static audit passed, and 12 original-ROM TextScanRead cases
passed in disposable RAM (gap, formatting, hidden/protected, forms, escaped
literals and ordinary conversions). Host/UI tests verify device information and
separate text/raw downloads, selector identity checks, bad records/checksums and
unsupported unbound exports. See [text-export.md](../protocol/text-export.md) for exact scope.

Bulk backup/file-management host and UI cases pass. ZIP output passes Python's
independent standard reader. Four original-ROM metadata/create/export/tombstone
component cases pass in disposable RAM, and their static anchors pass; see
[backups and file management](../protocol/backups-and-files.md) and
[replacement research](../protocol/applet-replacement.md). No flash removal/erase/compaction
was exercised in those component probes. Physical metadata writes were later
checked on the AS3000 as described below.

JavaScript syntax checks passed. Browser accessibility inspection confirmed the
SmartApplet section, disabled-by-default experimental controls and preparation
buttons while disconnected. The existing local server served current source.
The initial feature checks did not use hardware. The later limited AS3000 check
verified native-adapter ROM ZIPs against independent originals, actual WebUSB RAM
backup, disposable file metadata changes and reconnect after preflight rejection.
Full content/applet writes, Neo variants and power-loss acceptance remain pending.

## Browser and hardware acceptance

1. Run `npm start`, then visit `http://127.0.0.1:4173` in a Chromium browser with
   WebUSB support. Confirm unsupported browsers have a clear disabled connection
   action. Check desktop and narrow layouts, keyboard focus, and status feedback.
2. Use a dedicated test Neo with disposable documents. Prepare direct USB mode
   using an existing trusted native tool, then close it. Normal keyboard mode is
   not activated by this version. Never use a user's saved session as a fixture.
3. Connect and compare the full catalog against a known fixture manifest. Include
   more than eight files, named files, duplicate/sanitized names, and a File-key
   binding whose catalog index differs from the key number. Compare metadata and
   raw contents for the same indexed record. Retrieve empty, ASCII, multiline, high-byte, and multi-chunk
   fixtures. Compare downloaded bytes against independently prepared fixture
   hashes using a local deterministic tool. High-byte preview must show its stated
   limitation; raw bytes must match exactly, including native formatting tokens.
4. Unplug during a read, cancel the chooser, deny access, repeat connect/disconnect,
   and attempt a refresh after an error. No partial download may become available;
   a protocol error must require reconnection. Test a blocked/owned bulk interface
   and verify actionable connection requirements are shown.
5. Read the applet inventory, download a regular applet and System, and compare
   bytes with independently prepared images/hashes. Include more than seven
   installed entries. System must be downloadable but never installable.
6. On the disposable Neo only, enable experimental uploads, select an existing
   file and a valid native raw fixture, and prepare replacement. Verify preparation
   sends no write commands and displays the destination/size. Keep the offered
   recovery download. Replace with empty, short and multi-block fixtures, and
   compare exact raw readback and metadata. Test a changed target after preparation
   and disconnect mid-write; no automatic retry/rollback or success may appear.
7. Install a known-good regular test applet with a new ID. Independently compare
   the resulting image, catalog and prior applet/document contents. Exercise
   existing-ID refusal and insufficient space before writes. Program/finalize
   failure and power interruption require an established recovery procedure on
   dedicated test hardware; do not use a user's device as that fixture.
8. Load System, AlphaWord, Beamer and KeyWords settings. Export an INI and verify no password
   values appear. Import a known backup without applying; confirm type/ID/value
   validation and read-only action handling. On disposable hardware, prepare and
   apply a reviewed preference, retain the prior INI, and independently verify
   native persistence and unaffected settings after reconnect/restart. Exercise
   partial failure and ignored-value readback.
9. Download both bulk archives. Verify every expected current-profile namespace
   and image against independent bytes. ROM ZIP must exclude System; separate
   System download must still work. Test an empty namespace and changes/errors
   mid-backup; never offer partial archives as complete.
10. On disposable hardware, create an empty file, rename it and bind/unbind a key.
    Preserve the recovery ZIP; verify password, reservation, flags and all existing
    AlphaWord contents before/after reconnect/restart. Test occupied-key refusal,
    insufficient space and interrupted stage/apply with no retries.
11. Verify reads leave contents unchanged and intended writes affect the expected
    destination. Record browser/OS/firmware/controller versions and activation path.

Limited physical AS3000 acceptance has now run; see [the 2026-12-02 hardware check](hardware-check-2026-12-02.md). Neo and power-loss qualification remain pending. If emulator LCD verification is added,
follow the workspace AGENTS.md: deterministic local readers/bitmap assertions,
independent cursor/controller checks, disposable RAM/flash, and no model vision.
Keep fixtures/procedures and a brief result; do not archive generated evidence by
default.
