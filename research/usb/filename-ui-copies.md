# Filename copies across power-on SmallROM entry

2026-12-03: nine disposable AS3000 System 3.01 cases passed. No usable filename
or extent backup survived the tested path. File Manager's ID-only index did
survive. This extends the [connected-entry experiment](filename-copies.md).

## Results

Each case begins with 60 uniquely named, nonempty files. Cases cover a baseline,
AlphaWord's file list positioned on IDs 13/14/43/55, and File Manager's rename
dialog preloaded with each of those four names. IDs equal physical slots in
these fixtures; slot zero is the clipboard.

| State                                                   | Names/extent copies outside original records                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| AlphaWord list, target visible                          | Name present in LCD DDRAM; no complete name copy in CPU RAM                        |
| File Manager list                                       | Selected name at stack `3FF38` and in LCD DDRAM                                    |
| File Manager rename dialog, still open                  | Selected name at stack `3FF8C` and in LCD DDRAM                                    |
| Power-on password prompt                                | Those stack/LCD name copies are gone                                               |
| Password accepted, waiting for cable                    | No extra complete names or eight-byte name fragments                               |
| USB initialized, enumerated, Manager handshake complete | No surviving extra names or matching extent tuples; primary names 13/14/43 damaged |

All nine cases reach the genuine stock chord/password path and pass all five
native password comparisons. Primary names remain complete at the password
prompt and cable-wait stage. USB initialization first damages name 13;
enumeration/handshake leaves names 13, 14 and 43 damaged. Name 55 survives this
specified path. This does not contradict the separate measured slot-55 damage
after recovery traffic: upload/erase/bus-error/dump traffic is not replayed here.

No matching 72-byte record, 16-byte `(start, length, saved length, capacity)`
tuple, or eight-byte `(start, length)` pair for the affected files was found
outside the primary table after reset/entry. The output also lists untyped
32-bit matches for record addresses, data starts and logical lengths; those
are references or possible scalar coincidences, not authenticated copies of
file metadata. It prints original/current extent values at each phase so
primary damage is distinguishable from a missing secondary copy. In the
baseline, slot 14's data start changes from `36958` to USB scratch pointer
`00C1C` during initialization. After handshake its original length/saved-length/
capacity `(142, 142, 512)` reads `(2147483790, 589825, 0)`. None of the searched
secondary locations supplies the original start/length pair.

One intentional partial index remains in File Manager applet RAM: 60 sequential
16-bit file IDs at `3C818`, plus the selected index. It survives the password,
waiting, initialization and handshake stages in all four rename cases. This
was checked against the current built applet's `g_state` layout and complete
ID sequence. It records neither names nor allocation addresses/lengths and
cannot replace the damaged file records.

AlphaWord Ctrl-S on an already named file displays a saved confirmation. The
rename cases therefore use the workspace File Manager's actual rename dialog,
which preloads the current name through FileAccessName; they do not pretend
that AlphaWord's saved confirmation is a rename UI. The dialog remains open
when reset is requested; no rename is committed.

## Reproduce

From the AlphaSmart workspace root:

```sh
make -C betawise/os3k
make -C betawise/applets/FileManager
python3 betasync/research/usb/check-filename-ui-copies.py
```

Select a subset by naming cases, for example:

```sh
python3 betasync/research/usb/check-filename-ui-copies.py list13 rename13 rename14
```

Requires GNU m68k tools, the built `mame-usb/asma3k` and its
`scripts/alphasmart/usbip.py`, Python 3, and private fixtures in
`mame/roms/asma3k`. The emulator must support socket operation 7 (VBUS without
bus reset), operation 2 (bus reset) and normal control/bulk transactions.
Loopback sockets are required; there is no physical USB or external network
service. MainROM, SmallROM and AlphaWord SHA-256 identities are pinned in the
runner. It prints ROM, File Manager, emulator, USB bridge and Lua identities.

Every case creates fresh temporary flash, RAM, configuration and captures.
Flash contains the original main/SmallROM, stock AlphaWord and the built File
Manager. Cold initialization confirmations use the native keyboard. Once
AlphaWord is ready, the harness leaves it through the applet chooser before
preparing the fixture, so no live editor descriptor must survive compaction.

Native FileClose/global snapshot compacts the initial files. Native name,
create and write APIs rename the initial eight and create another 52 files;
file N receives `100 + 3*N` ASCII payload bytes. A temporary RAM-floor bound
keeps allocations below `30000`; allocation bounds are asserted. The injected
call stack/code/input live above that bound and below applet RAM. Registers,
scratch RAM and the original floor are restored before re-entering AlphaWord.
No synthetic file headers or direct UI-state edits are used.

The preparation observer samples the unmasked idle boundary. The exported
68000 PC includes instruction prefetch: after the reviewed `STOP #2000`, resume
at the actual post-sleep `RTS` (`4D12C2`), not the exported PC (`4D12C4`, the
next function). ROM bytes are checked. Resuming at the exported address would
incorrectly disable interrupts and invalidate native UI/timer behavior.

UI actions use physical matrix fields. Stable controller DDRAM plus native
idle predicates sequence redraws; hardware cursor flags acknowledge applet
selection when DDRAM itself does not change. File Manager's ID/name display
and rename input must agree with the requested target. DDRAM is inspected
locally with the established AS3000 mappings for custom glyph bytes 0..3;
there are no screenshots or model/vision calls.

## Entry and scan coverage

With the selected UI still open, the harness holds Right Shift + Comma + Period

- Slash and requests an emulator machine reset. The driver retains SRAM;
  firmware starts through its ordinary reset vector. This models a retained-RAM
  power-on/reset, not battery removal or an electrical power-decay test. No PC
  jump to SmallROM, forced password success, or firmware instruction patch is
  used for entry. The autoboot script has a guard against reinstallation after
  reset. Host debugger observations require the native password routine and
  exactly five successful comparisons, with key releases between letters.

Captures are taken before reset, at the password prompt, after ERNIE at the
cable-wait screen, after native USB initialization, and after enumeration and
handshake. The local host first attaches VBUS without prematurely asserting
reset; it then performs bus reset, descriptor reads, address/configuration
setup, verifies direct VID:PID `081E:BD01`, verifies Manager protocol `0220`,
and sends framing reset/System selection with exact `Switched` response.
No flash-program, restart, upload or erase command is sent. Persisted flash
must remain byte-identical.

Python scans all 256 KiB of CPU RAM at every byte alignment for all 60 full
15-byte names and first/last eight-byte fragments. It separately scans both
controllers' full DDRAM, distinguishing display copies from CPU RAM. It scans
original records and extent patterns for every table slot changed by the
specified entry, plus 13/14/43/55 explicitly. Full matching names and fragments
at their original locations are distinguished from extra copies. The File
Manager index is verified separately; it is not mislabeled a full table copy.

Each native call and input phase uses an ordered state predicate and bounded
frame deadline; host phases also have bounded deadlines. USB bridge packet
polling waits for actual controller state. Unknown responses and timeouts fail
the experiment. Reports/captures/logs are disposable, removed automatically,
and not archived. The concise result above is the retained summary.

These exact-pattern scans do not exclude shorter, transformed, compressed or
other applet-specific representations, nor remnants from other prior editing
histories. They qualify this AS3000 fixture and traffic sequence, not Neo,
physical hardware, later recovery commands or a general recovery guarantee.
