# Applet replacement, tombstones and compaction research

Investigated 2026-12-02 against the hash-gated original Neo main ROM
`os3kneorom.os3kos`, SHA-256
`32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0`.
Absolute addresses below use load base `410000`. No removal, erase, applet
replacement or flash compactor is exposed by BetaSync as a result of this work.

## What removal actually frees

The `05` dispatcher path addresses an internal applet slot, not a paginated
inventory row or applet ID. At `411092..4110da`, it prepares a changed activation
marker at image header `+10`, retains the adjacent byte and calls the flash
programmer `412d1a`. Only after success does `4110ee..411112` return the applet's
base RAM allocation to the RAM floor and clear the live directory pointers.
This invalidates the image for live registration without erasing its span.

The append-position finder `41307a` walks the image area beginning at the pointer
in `0e8a`. It validates record structure through `41330c` with the active-marker
requirement disabled, then advances by image length (`4130a8`). A tombstoned image
still has a valid signature, length, entry and footer, so it is skipped just like
an active record. The returned position does not reclaim the tombstone.

Begin-install `06` calls this finder, checks tail capacity, and checks that every
byte in the proposed span is `ff` (`411174..411246`; see the dispatcher excerpt
at `.research-work/usb-protocol/evidence/neo-updater.c.txt`). Adequate RAM or a
free directory slot is not sufficient: the target flash span must be erased.
Command `1a` similarly reports remaining tail space rather than adding reclaimed
sizes for removed images.

Consequently **remove then append can replace an ID while erased tail space and
slots remain**, but it consumes another full image span. It is not in-place
replacement or garbage collection. Eventually the stock broad applet erase
(`11`, `41208c..4121ee`) and subsequent rewrite are needed to reclaim that area.
The erase path resets directory state and is not a narrow per-applet recovery
command. BetaSync's current installer continues to require a new ID, and refuses
an existing ID or insufficient/non-erased space without attempting removal/erase.

## Reproducible evidence

```sh
python3 tools/rom/audit-file-management.py
python3 tools/emulator/check-file-management.py
```

The static audit checks marker programming/live-pointer removal and scanner
advance anchors in the exact original image. The isolated original scanner case
places two valid image records in disposable **RAM**, one active and one with
its active marker cleared, then an erased span. `41307a` returns the position
beyond both images. This executes the original scanner, not flash programming,
removal or a whole USB transaction. The same disposable runner checks the file
metadata helpers; it uses no LCD oracle or saved user session.

## A device-side compactor needs more than a RAM-resident mover

A dedicated device-side applet could improve the experience, but graceful
power-loss recovery is a separate design requirement. The following are research
requirements, not an implemented or proven algorithm:

1. Establish exact erase-sector boundaries, programmer/controller variants,
   boot scan rules, protected System/SmallROM boundaries, and installed-image
   relocation/registration rules. A record boundary need not be an erase boundary.
2. Run code, dependencies, interrupt handling and USB transport from qualified
   unaffected memory while erasing/programming. Moving the active applet can
   invalidate code pointers, font/data references and directory state.
3. Preserve live applets, their file namespaces, user RAM data and settings. The
   new bulk ZIPs are not enough for a complete restore: they omit settings and
   passwords, and logical backups do not include tombstones or physical layout.
4. Reserve persistent scratch/journal capacity; record verified source and
   destination identities and progress before destroying a source sector. RAM
   scratch alone is lost on power failure. Validate image bytes and activation
   ordering before committing the replacement location.
5. Define how boot/recovery finds and resumes an incomplete operation. A journal
   that only the now-unbootable compactor understands is insufficient. Stock
   firmware must tolerate intermediate layouts, or a separately qualified
   persistent recovery component must be reachable without intact application
   flash. SmallROM availability by itself does not prove the proposed recovery
   protocol or that browser reconnection will work.
6. Fault-inject interruption at every erase/program/journal/activation boundary
   on disposable state, then qualify real hardware with a demonstrated recovery
   path. A browser disconnect and a loss of device power are different cases.

Before implementing a user-facing replacement workflow, finish the internal-slot
mapping, lifecycle/file-preservation and failure/recovery qualification. Before
implementing compaction, establish the persistent recovery design and available
scratch flash. No claim of power-fail safety follows merely from executing the
mover in RAM or retaining a host backup.
