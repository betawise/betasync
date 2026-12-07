# Bulk downloads and file management

## Download all

The connection view offers two independent, read-only ZIP downloads:

- **RAM files:** indexed raw files from each installed applet's current-profile
  namespace, including named/unbound AlphaWord documents and other applet data.
  Paths are `files/APPLET_ID/INDEX.raw`; names need not be unique or valid host
  paths. `manifest.json` retains public metadata, native name bytes as `nameKey`,
  source inventory, sizes and per-entry CRC-32. Each USB payload is checksum
  verified, and all namespace catalogs/inventory are rechecked before download. Non-AlphaWord
  applets that explicitly reject the initial usage query with `90` are listed in
  `unavailableNamespaces` in the manifest and rechecked at completion; no file
  data is claimed for them. AlphaWord remains mandatory, and errors in any already
  discovered namespace abort the backup.
- **ROM/app images:** each installed **non-System** applet, named by applet ID.
  System is excluded even though it appears in the source inventory. Use the
  existing **Download System** button on its inventory row for that separate
  operation. Removed/tombstoned images, unused flash and SmallROM are not included.

These are logical protocol backups, not physical RAM/flash dumps. Settings,
file passwords and opaque attribute padding are not archived. RAM archives contain
raw storage rather than automatic plain-text derivatives. No automatic archive
restore or flash reconstruction is implemented. Existing per-file raw restore
and separate settings `.ini` workflows remain available.

A failure aborts the whole archive; no partial ZIP is offered as a complete
backup. Catalog checks are not a snapshot lock: same-size content changes during
a bulk download can escape metadata checks. The ZIP writer uses standard stored
entries, UTF-8 filenames, CRC-32 and a central directory, with a 32 MiB aggregate
limit and no ZIP64. Archives are assembled locally with no packages or service.

## File keys, rename and creation

A **File-key assignment** (binding) associates a document with a physical File
1–8 key on the Neo. It is separate from the document's catalog index and name.
An unbound document remains in the named-file list. Changing a binding does not
move the file's bytes or make its catalog index equal the key number.

With experimental writes enabled, select a document, edit its name and assignment,
then **Prepare file changes**. Creation has its own name/assignment controls and
**Prepare new file** button. Both require downloading an AlphaWord recovery ZIP
and a separate reviewed apply action. The offered archive contains every current
AlphaWord raw file and public metadata; download initiation cannot prove it was
saved. Keep the file outside the browser tab.

Names currently require 1–15 printable ASCII characters and no surrounding
spaces. Case-insensitive duplicate names are refused. A requested occupied key
is refused; explicitly unbind its current document first. BetaSync never silently
steals a binding or tries to implement a multi-step atomic swap. Unknown tag values
and unterminated native attribute strings are not editable through this workflow.

Creation makes an **empty AlphaWord text file**, reservation 512 bytes, flags `04`,
empty password, and either unbound tag `00ff` or the selected File-key tag. It does
not upload `.txt` data. Raw content can be restored through the existing separately
reviewed replacement workflow. Reported RAM must leave at least 1024 bytes at
preparation and immediately before creation; that is a conservative check, not
an allocation guarantee.

The independently reviewed AlphaWord metadata path requires installed ID `a000`
and header capability bit `40`. Preparation records that exact applet metadata,
backs up all AlphaWord contents and attributes, and sends no stage/apply command.
The apply plan is private, immutable and one-use. It rechecks the applet and every
AlphaWord file byte/semantic attribute before issuing a mutating request.

## Attribute transaction

| Step                      | Wire operation                                                           |
| ------------------------- | ------------------------------------------------------------------------ |
| Stage destination         | `1d`, argument catalog index, trailing `a000` → `5b`                     |
| Supply 40-byte attributes | `02`, size 40 and sum16 → `42`; payload → unsolicited `43`               |
| Apply/create              | `1e`, same index/applet → `5c`                                           |
| Verify                    | Complete indexed AlphaWord catalog, attributes and raw contents readback |

There is no `14`, `1f` or `15` content write in an empty creation or rename/binding
transaction. The native apply helper `43c660` calls `43ad2e` to create an absent
record; existing-record application preserves logical content length. Creation
uses the next index (`count+1`) and refuses a full namespace. The firmware also
has a global native record-table cap, so another namespace can still cause a
native creation rejection even if AlphaWord alone has fewer than 127 files.

For an existing record, BetaSync copies the freshly exported 40-byte record and
changes only name and tag. Passwords are held privately and preserved, never
rendered or included in the recovery archive. Flags, reservation, logical length
and other bytes are preserved. Identity checks ignore unstable name/password
padding and export holes while comparing actual password bytes privately.

Readback requires exact target name/password/reservation/length/flags/tag,
unchanged target content and unchanged contents/semantic attributes for all other
AlphaWord files. It does not establish that data in other applet namespaces is
unchanged. Creation/attribute application is not atomic. A native error can leave
partially applied metadata; failure closes the session, marks the write uncertain
and does not retry or roll back. The recovery archive remains offered until tab
reload. Physical-device persistence and interruption acceptance remain pending.

## Validation

From the BetaSync root:

```sh
npm test
python3 tools/backups/check-archive.py
python3 tools/rom/audit-file-management.py
python3 tools/emulator/check-file-management.py
```

The original-ROM tools use the main/SmallROM SHA-256 fixtures documented in
[settings.md](settings.md), plus workspace `../mame/neodiag`. They load fresh
NVRAM/config, preserve/restore guest RAM and registers, and remove temporary state.
No screenshots, model inference, saved user session, physical USB or actual flash
programming are used. All operation tests use ordered PC-return predicates with
bounded deadlines.

Result (2026-12-02): host tests pass for archive scope/System exclusion, namespace
changes, exact metadata preservation, creation, collision/stale-plan refusal,
ignored/failed staging and collateral content changes. Python's independent ZIP
reader verifies CRC, central directory and empty/binary entries. Four isolated
original-ROM cases pass: apply rename/binding preserving content/password,
attribute export, empty creation/export preserving the original file, and an
append scan past a synthetic tombstoned image. Static anchors pass. These are
component checks, not full USB/firmware lifecycle or hardware acceptance.
