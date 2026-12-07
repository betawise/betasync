# RAM-preserving restart diagnostic, 2026-12-02

**Device-rejected path:** the no-clear variant faults in MainROM applet
selection after the updater overwrites its table. Do not treat this as a
file-preserving installation method. Reverting to bulk clearing is also not
certified to preserve user files. See the exact overlap regression below.

The device still showed a long blank interval and applet initialization with
`direct-usb-bootstrap-warm.S`. The prior retained-session acceptance started at
a synthetic worker continuation and assumed valid existing MainROM cookies and
applet tables. It did not replay entry to SmallROM or its upload/erase work.
That is not proof that the same state survives the actual device updater path.

AS3000 static evidence: SmallROM erase wrapper 402C56 copies worker 402E42..4030B0
to its caller's RAM work area. Its caller at 402698 passes 0x0C1C. The resulting
0x0C1C..0x0E8A writes overlap MainROM's applet table at 0x0D82 and related arrays.
The standard upload buffer also starts at 0x146C. Unchanged flash alone does not
establish intact MainROM RAM. No direct absolute SmallROM references to AS3000
cookies 0x3564/0x3566/0x3568 were found in the inspected image; this does not
exclude indirect buffer writes. Other possibilities are a missed clear match,
already-invalid cookies, or MainROM choosing to invalidate the state afterward.

`direct-usb-bootstrap-warm-probe.S` keeps the recognized clear bypass and adds
snapshots at 0x3E0..0x3F7. It omits LCD suspension to make room, so no speed claim
is made for this build. It does not force initialization cookies valid. A fake
valid cookie could cause firmware to reuse damaged applet tables.

After testing, inspect these big-endian values in DebugTool:

| Address | Size | Meaning                                                                |
| ------- | ---- | ---------------------------------------------------------------------- |
| 0x3E0   | long | `424F4F54` (BOOT): handler armed; `4B454550` (KEEP): clear intercepted |
| 0x3E4   | word | AS3000 0x3564 cookie just before bypass                                |
| 0x3E6   | word | AS3000 0x3566 system cookie before bypass; warm value `0D89`           |
| 0x3E8   | word | AS3000 0x3568 applet cookie before bypass; warm value `2675`           |
| 0x3EA   | word | Original 0x418 sentinel; `BDDF` requests MainROM cold initialization   |
| 0x3EC   | long | Matched clear-loop PC                                                  |
| 0x3F0   | word | 0x3566 cookie at MainROM discovery                                     |
| 0x3F2   | word | 0x3568 cookie at MainROM discovery                                     |
| 0x3F4   | long | MainROM discovery PC                                                   |

BOOT plus discovered MainROM means no clear interception was recorded. KEEP
proves a matched clear bypass. Invalid cookies before the bypass mean merely
retaining RAM cannot select warm initialization. Valid cookies with sentinel
BDDF mean MainROM deliberately invalidates them. Valid values in both snapshots
with later initialization require following subsequent MainROM validation.
The diagnostic region is payload-owned space below the clear's start at 0x418. 0x3FC remains the
last traced next-PC. Total upload is still 1024 bytes, resident origin 0x120.
Cookie addresses in the diagnostic are AS3000-specific; they do not steer boot.

Build:

```sh
m68k-linux-gnu-gcc -m68000 -c betasync/research/usb/direct-usb-bootstrap-warm-probe.S -o /tmp/direct-usb-warm-probe.o
m68k-linux-gnu-ld -Ttext=0 -e find_direct_flag /tmp/direct-usb-warm-probe.o -o /tmp/direct-usb-warm-probe.elf
m68k-linux-gnu-objcopy -O binary -j .text /tmp/direct-usb-warm-probe.elf /tmp/direct-usb-bootstrap-warm-probe.bin
```

Verification so far: 12 clear/preserve CPU cases across all three ROMs passed,
including both X states and reject/midloop paths. The positive cases independently
check the expected probe snapshots, unchanged clear-range bytes and exact guard
contents. Three-ROM full-upload integration through the real clear/restart tail
also passed native A-line calls, STOP rearming and the early USB-mode hook.

The AS3000 completed-session runs use the same available repository applet
hashes documented in `fingerprinted-lcd-call.md`. For the ordinary retained
fixture use `--restart-clear --full-upload --applets DIRECTORY --variant as3000
--hook-after-init --assembly betasync/research/usb/direct-usb-bootstrap-warm-probe.S`.
Add `--invalidate-warm-cookies` to deliberately zero the fixture's two cookies
before boot. This switch mutates only disposable test RAM; it is not part of
the payload. The runner checks diagnostic KEEP/matched PC/MainROM PC and the
recorded cookie values independently of whether MSG_INIT executes.

The unused-looking area 0x400..0x417 must not be used as a probe buffer.
MainROM 4D1032 compares data at 0x404 against a ROM marker and can display the
lithium-battery/data-change prompt if it differs. A development probe exposed
that dependency; the delivered record is instead inside payload padding.

Completed AS3000 acceptance with the delivered payload-owned record:

- Retained session: PASS; no MSG_INIT, retained live vectors, native A-line and
  direct-mode checks. Snapshot: KEEP, initial 26750D89, applet/sentinel 26750000,
  matched loop 00402262, MainROM cookies 0D892675, discovery PC 004C007A.
- Invalid-cookie fixture: PASS; all three applets received MSG_INIT despite the
  confirmed clear bypass, then native A-line/direct-mode checks passed. Snapshot:
  KEEP, initial 26750000, applet/sentinel 00000000, matched loop 00402262,
  MainROM cookies 00000000, discovery PC 004C007A.

Thus the skip alone cannot guarantee warm initialization. The actual device's
record is required to distinguish a missed match from invalid retained state.
The test prompt-answer cache is reset between cold preparation and warm test,
so identical firmware prompts can receive their normal test-only native key
response in both phases. Firmware code/cookies are not patched by the probe.

Delivered SHA-256: `b67d86050eb8f20812ab237a34825e13128cd46fc56f2f6a9feb618a8253f8e8`.

Final payload-owned-record integration also passed all three ROMs, independently
checking KEEP, original matched loop PC and MainROM discovery PC after the USB
hook. Neo cookie words are diagnostic raw RAM only; their semantic cookie
addresses are not asserted to be the AS3000 addresses used by this probe.

## Exact device-fault attribution

The reported address error at 0x0AAA47FF, next instruction 0x4C8850, matches
the stock erase-worker copy exactly. SmallROM copies 402E42..4030B0 to RAM
0C1C..0E8A even with no user upload to that buffer. Worker bytes from ROM
402FA8 land at RAM 0D82, MainROM applet table slot zero, as 0AAA47EB. MainROM
4C884A loads that slot and 4C884E reads a word at pointer+14, yielding precisely
0AAA47FF. This proves corrupted retained applet metadata, not an unrelated
tracer fault. It does not establish whether file data survived.

Reproduce the static original-ROM check with
`python3 betasync/research/usb/test-warm-worker-overlap.py`. Future installation
acceptance must replay actual SmallROM entry/traffic/worker execution, reconstruct
required volatile metadata through a verified firmware path, and compare
preexisting file contents and metadata before/after on disposable state. The
synthetic continuation tests did not exercise the corruption.
