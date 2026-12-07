# Limited physical AS3000 check — 2026-12-02

Result: applet backup, logical RAM backup and disposable file-management checks
passed on the user's AS3000. This is one device, not Neo or all-firmware
certification. No physical flash install/remove/erase, content replacement,
restart or power-loss test was performed. Screens were not a test oracle.

## Device and scope

- Direct USB `081e:bd01`, device revision `0001`, interface 0/class `02/01/00`.
- Bulk IN `81`, OUT `01`, both 8-byte packets. Transport negotiation `0220`.
- Version record: `System 3`, revision bytes `03 01` (3.01), build
  `Nov 09 2005, 11:48:02`. Installed System metadata separately reports 3.00.
- Original AlphaWord catalog: eight 512-byte files, bound to File 1–8.
- User explicitly designated File 8 disposable for the binding test. All other
  existing files were read-only. A new empty index 9 was used for creation/rename.

The native runner imports production `NeoSession`, `WebUSBTransport` and ZIP
code. A Python/stdio `USBDevice`-shaped adapter performs actual USB calls. It is
read-only by default; exercise mode permits only 40-byte attribute transactions
on the new scratch index and designated File 8. It rejects content and flash
writes, and verifies the permitted empty-scratch / binding-only attribute shapes.
This adapter is a qualification tool, not a production browser fallback/server.

The final browser check used actual WebUSB on the local BetaSync page, reused
its existing device permission, connected, listed all nine files and downloaded
a RAM ZIP. That ZIP is **byte-identical** to the native-adapter post-test RAM ZIP.
The browser was disconnected afterward, releasing its USB claim. ROM ZIP and
file-management hardware steps used the native adapter, not browser controls.

## Verified results

| Image reference under `/tmp/applets` |   Size | SHA-256 of exact archived/reference bytes                          |
| ------------------------------------ | -----: | ------------------------------------------------------------------ |
| `DebugTool.OS3KApp`                  |   8260 | `9eeef362d5001cb0b81829c657dab027c4a1cf490694120cf7bb922cc03ce74b` |
| `MicroPython.OS3KApp`                | 224200 | `55dcdb003e1ed1d98a0460ea35d4f29d2c03aef9fd660ebf4a1c46f48cd946d8` |
| `AlphaWordPlus.OS3KApp`              | 101596 | `22fc6a9b7ab96b332965074d81e88a61574c82bd118cd0a5122ff17eda348515` |

All three ROM archive entries match independently retrieved/original installed
references byte-for-byte. Standard ZIP CRC/directory validation passes. System
is excluded. RAM manifests explicitly record that System, Debugging Tool and
MicroPython expose no file namespace (`1b` returns `90` on this device); all eight
accessible original AlphaWord files are present.

The physical sequence passed empty-file creation, rename to `BS Test Renamed`,
assignment to File 8, unbinding, and restoration of the original File 8 assignment.
Production readback checked all AlphaWord contents and semantic attributes after
each successful mutation. Independent Python ZIP comparison then established
that **all eight original files retain exact bytes and public metadata**, and
that applet inventory is unchanged. Native/private attribute checks also preserve
passwords; the public archives deliberately omit passwords.

The user subsequently deleted the empty, unbound `BS Test Renamed`, catalog
index 9, through AlphaWord Plus on the device. A fresh read-only RAM backup
confirmed exactly the original eight files remain, with byte-identical contents
and unchanged public metadata (including File-key bindings). Applet inventory
is unchanged and both ZIP CRC checks pass. The verification session released USB.
BetaSync itself does not implement deletion. Pre-cleanup browser RAM ZIP SHA-256:
`ae9383caf36fe9fc161d7b2c0e13fd498b3404e8c6c518824793693fddb36168`.

## Failure handling and compatibility fixes

- Initial browser startup timed out. Explicit transport-version negotiation,
  avoiding redundant selection of an already-active alternate, and reuse of an
  existing single-device grant were added. The final actual WebUSB connection
  and RAM ZIP download pass. This does not isolate every original timeout cause.
- An initial large applet read reached the fixed two-minute overall deadline.
  No partial archive was offered. USB reads/writes now have renewed per-operation
  inactivity bounds, not fixed whole-read/write deadlines. Known payload reads
  use packet-aligned batches up to 16 packets/1024 bytes, while headers remain
  exact-sized. A size-aware, generous overall read/upload guard remains. Regression
  cases cover continuing activity, short packets and tails on 8-byte endpoints.
- Non-file applets returned `90` to initial usage queries. These are recorded in
  `unavailableNamespaces` and rechecked at backup completion. AlphaWord remains
  mandatory; missing/erroring discovered file namespaces still abort an archive.
- The test adapter initially rejected unspecified padding after a NUL password.
  That interrupted attribute staging before apply. BetaSync closed the failed
  session and reported an uncertain staging write, without retry or rollback.
  An explicit diagnostic reset/drain received the firmware's checksum-rejection
  reply `8e`. Fresh readback proved the proposed rename had **not** been applied.
  The guard was corrected to inspect the meaningful password, and fresh plans
  resumed the test. This was not an automatic retry of the failed write.
- A physical occupied-File-1 request was refused before staging. The failed
  session released USB; a fresh connection succeeded and final RAM bytes match.
- Synthetic timeout/stall/unplug/checksum/stale-plan/collateral-edit cases pass.
  No destructive physical write interruption or loss of power was attempted.

## Reproduce

Retain independent reference images, use only designated disposable file data,
and close other USB clients. The fresh exercise fixture must have exactly eight
original files, disposable File 8 at index 8, and no pre-existing `BS Test` file.
The runner refuses to blindly repeat creation if the scratch file already exists.
No saved emulator session is used.

```sh
# Read-only physical archives (requires native USB permissions and PyUSB).
node tools/hardware/hardware-check.mjs --output /tmp/betasync-read-only
python3 tools/backups/verify-applet-backup.py /tmp/betasync-read-only/rom.zip --references /tmp/applets

# Fresh disposable fixture only: backup, create index 9, use/restore File 8.
node tools/hardware/hardware-check.mjs --output /tmp/betasync-files --exercise --scratch-index 9 --disposable-index 8
python3 tools/backups/compare-ram-backups.py /tmp/betasync-files/ram-before-exercise.zip /tmp/betasync-files/ram-after-exercise.zip --scratch-index 9

# After deleting only the scratch document through AlphaWord Plus:
node tools/hardware/hardware-check.mjs --output /tmp/betasync-cleanup-check-20261202 --ram-only
python3 tools/backups/verify-scratch-cleanup.py /home/kirk/Downloads/betasync-ram-backup.zip /tmp/betasync-cleanup-check-20261202/ram.zip

npm test
```

`--ram-only` avoids repeating ROM reads. `--resume --baseline ORIGINAL_JSON` is
restricted to the characterized interrupted-first-rename state; it verifies the
empty scratch file's original name before creating any new plan. It is not a
generic recovery/rollback option. The low-level handshake probe's `--drain-reset`
was used only for known interrupted **attribute staging** with no apply command.
Do not treat reset bytes as universally safe after an interrupted content write:
firmware can still be receiving payload data.

Run artifacts (disposable, not bundled or copied into the repository; temporary
paths from earlier stages may have been cleaned):

- ROM ZIP: `/tmp/betasync-hardware-20261202-current-alt/rom.zip`
- Original RAM ZIP: `/tmp/betasync-hardware-20261202-file-tests/ram-before-exercise.zip`
- Final RAM ZIP: `/tmp/betasync-hardware-20261202-file-tests-resumed/ram-after-exercise.zip`
- Actual browser download: `/home/kirk/Downloads/betasync-ram-backup.zip`
- Post-cleanup RAM ZIP: `/tmp/betasync-cleanup-check-20261202/ram.zip`

Raw packet logs/screenshots are not retained. Reference inputs, maintained
runners, exact comparisons and this summary are the reproducible evidence.
