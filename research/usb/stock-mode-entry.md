# Stock Neo USB entry: keys, applets and updater state

Investigation: 2026-12-01. **No stock Neo key/state route to normal direct USB
mode was recovered.** A relevant shortcut does exist: Ctrl+Command+U selects
System applet 0 (the updater frontend), but that selection does not switch the
USB identity. The normal attachment loop initializes keyboard mode regardless
of foreground applet. This is static ROM/applet analysis, not a physical-device
or emulator keystroke acceptance pass, and not a proof against every computed
path in every firmware revision.

The important distinction is between selecting the applet that implements the
Manager/updater protocol and changing the USB controller's exposed identity.
Both are needed for a browser client. An updater screen or a direct-message
handler existing in an applet establishes neither USB enumeration nor access
from WebUSB.

## Inputs and scope

The audit hash-gates Neo 3.15 and Neo 3.01 against
`../abi-audit/rom-inventory.json`, plus the following original vendor images:

| Image                                         |  Entry | SHA-256                                                            |
| --------------------------------------------- | -----: | ------------------------------------------------------------------ |
| Neo AlphaWord Plus 3.04                       | `0094` | `a8ae516734a0e0b2e19d51ffb7dff3893074ca733fa40207cbff7ead1433f29e` |
| Extracted NEO Manager 3.9.3 Control Panel 1.7 | `1f30` | `503e2aaa9ebdb85b7a693d0c75f8e1687da6cef16411cc27d66915cbae28c3f6` |
| Neo Calculator                                | `0168` | `580b066bb82f55f902313f5363d51ed12bc2497f3c0a8ff8bf650d5b04d89ea4` |

Calculator in the extracted Manager distribution is byte-identical to the local
Neo Calculator. Addresses below are runtime addresses in Neo 3.15 unless noted;
applet addresses are file-relative. Neo 3.01 was checked for the corresponding
mode-flag writes, initialization and report tables, not given the same complete
applet/shortcut analysis. Small ROM and other regional/revision images are not
covered by this new audit. Existing upstream Small ROM observations are not
normal AlphaWord-file-service acceptance.

## Hypotheses and findings

### A system key shortcut might start direct USB

`SystemHandleEvents` (slot 151 / A25C, `418794`) delegates common shortcuts to
`418272`. Ghidra does not recover its sparse jump tables automatically. Decoding
the actual tables at `41831e` (23 entries) and `4183bc` (22 entries) gives physical
key word `c024`: Ctrl (`8000`) + Command (`4000`) + U (`24`). Shift and Alt
normalization occurs before the table lookup. The first, conditionally active
table routes it to the common suppression arm `41837a`; the ordinary table
routes it to `4184b2`. Thus this is a conditional normal-event shortcut, not an
unconditional power-on recovery chord.

The `4184b2` arm closes the current applet with message `1a`, commits file
state, sets current/selected applet indices to 0 (`4184f6`/`4184f8`), installs
applet 0's entry/A5, and calls `410070` to restart the foreground event loop.
It does not write the USB mode flag or reset the USB controller into direct
mode. Selecting System 0, including by a no-normal-applet fallback, is therefore
insufficient evidence of direct USB.

System applet entry `4100a0`, message `19`, initializes the updater and registers
callback `410b26`. That callback installs packet handler `410b60`, sets updater
status `0444=5`, and updates its UI. It does not set the USB mode flag. Its key
message `21` recognizes Escape (`48`) for exit; there is no mode-switch key in
that arm. Main startup `417062`, foreground initialization `417914`, initialization
helper `4171d2`, common event handling and USB attachment dispatch `417d0e`
were also inspected. No additional direct-mode entry was recovered there.

### An attachment state might bypass the keyboard identity

Normal USB keyboard loop `41ca36` explicitly clears byte `13cf9` at `41cac2`,
before delivering foreground applet attach message `30001`. Descriptor handler
`44083a` selects the direct device descriptor at `44f716` only when this byte is
1 (`44086e`), and uses the same predicate for its configuration/interface
descriptor (`4408a2`). The direct descriptor identifies `081e:bd01`; the normal
keyboard descriptor identifies `081e:bd04`.

The loop enters direct service `440d7e` at `41cdee` only after
`(13cf9 & ef) == 1` (`41cdaa` onward). It sends `3000c` to close the keyboard
session first. Its `move.b #1,13cf9` at `41cdbc` normalizes an **already direct**
state; it cannot initiate entry. Suspension uses bit 4 separately and does not
set direct-mode bit 0. The other two aligned immediate byte writes of 1 to this
global are `440c66` and `440cfa`, both inside the host-report recognizer.

The complete-ROM literal-reference search finds only one pointer to recognizer
`440b8e`, in HID request table entry 9 at `44f68c`; only one pointer to direct
loop `440d7e`, in the call at `41cdee`. No private direct helper is exported as
a syscall in the prior native USB audit. Literal/immediate scans are supporting
evidence, not an exhaustive exclusion of aliasing or computed calls. The
reviewed indirect references include the direct loop's pointer to the mode
byte at `440e74` and descriptor/session state, not just absolute byte writes.

Neo 3.01 has the corresponding mode byte `5955`: initial clear `5cc168`,
already-direct normalization `5cc438`, and report-completion writes `5e856e`
and `5e8602`. Its recognizer is `5e8496`.

### AlphaWord, Control Panel or Calculator might request a switch

- AlphaWord entry `0094` routes keyboard USB messages through its shared text
  transfer services. The firmware editor transfer handler's Send arm produces
  text reply 6; the USB loop converts that to HID input reports. Escape produces
  a dialog/cancel reply. Attach replies `11`/`12` suppress the default screen;
  they do not change mode. The `8844` direct/Get Utility handler is used **after**
  direct USB has been established, not an entry mechanism. See
  [native USB](../../../betawise/research/usb/native-usb.md) and [Get Utility](../../../betawise/research/usb/alphaword-direct.md).
- Control Panel 1.7 entry `1f30` forwards transport messages to `45ea` only in
  its active transfer state. That helper handles `600xx` printer-transfer
  messages; it supplies no keyboard-to-direct switch. Its ordinary focus/menu
  handlers use common system event services. The reviewed main and AlphaWord
  settings menus have no direct USB mode setting. See
  [Control Panel inventory](../../../betawise/research/control-panel/README.md).
- Calculator entry `0168` handles initialize/focus (`18`/`19`) and has a separate
  top-byte message handler `0208` for calculation services. `300xx` and `400xx`
  have a zero top byte and do not match its `18`/`19` arms. Its foreground loop
  at `0366` supplies no direct-mode switch.

None of these three files contains a literal pointer to either examined mode
global or to the Neo 3.15 recognizer/direct-loop/controller-switch helpers.
That check alone would not prove absence; the handler inspection above is the
additional evidence. Applet message/reply values are not USB setup requests.

### The recognizer might accept a sequence of physical Neo keys

The four five-byte sequences at `44f6a8` (Neo 3.01: `5f198c`) are:

```text
e0 e1 e2 e3 e4
01 02 04 03 07
f0 f1 f2 f3 f4
07 03 01 04 02
```

`440b8e` reads each byte from EP0 output payload `13d16`. The control request
dispatcher `440578` reaches it through HID/class table entry 9 (`SET_REPORT`),
after the EP0 data stage has filled that buffer. It is not called by the Neo
key dispatcher. Physical native keys are instead read by `423068`, copied to
`39fa/39fb`, and sent to applet messages `3001e/3001f` (or busy/suspend variants).
These paths do not feed those native key bytes into the report recognizer.

There is also no alternative vendor-request arm in this inspected dispatcher:
`440578` masks the request type with `60`, dispatches standard (`00`) and class
(`20`) requests, and reports an error for other types. Relabelling the known
class request as a vendor request would not reach the recognizer. Standard
SET_CONFIGURATION and HID SET_PROTOCOL are distinct handlers, not another
recovered mode-switch mechanism.

The two low-valued sequences fit ordinary Num/Caps/Scroll LED bits. This offers
a **host-side** investigation lead: can built-in OS facilities deliver exactly
those LED reports without installing neotools? It does not establish a manual
lock-key sequence. For example `01 -> 02` changes two bits, and intermediate
reports can break recognition; host policy, duplicate reports and LED routing
must be measured. Browser delivery is also a separate permission question.
Only the `e0..e4` sequence has the cited upstream physical-device validation;
the alternate sequences here are statically recognized, not physically tested.

## Reproduce

Run from workspace root; the audit reads only local original images:

```sh
python3 betasync/research/usb/audit-stock-entry.py
```

Result: **PASS** for both ROM anchor sets, decoded Ctrl+Command+U tables,
System callback anchors and all three applet identities/private-pointer scans.
The script does not execute a browser, open USB, run firmware, or validate a
screen. It is an anchor checker, not a whole-program reachability proof.

For manual instruction review, use GNU m68k objdump with the proper image base:

```sh
m68k-linux-gnu-objdump -D -b binary -m m68k:68000 --adjust-vma=0x410000 \
  'Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos' > /tmp/neo-stock.dis
```

For Ghidra, use a fresh disposable project and Java-home directory and the
existing `Dump.java` procedure in [the protocol notes](../../../betawise/research/usb/README.md). Reviewed
function starts are `4100a0 4109ca 410b26 417062 4171d2 417914 417d0e 418272
418794 41ca36 44015a 440578 44083a 440b8e`; import at `410000` with
`68000:BE:32:default`, no automatic analysis. For AlphaWord import at zero and
dump `94`; Control Panel `1f30 45ea 250e 1e7a`; Calculator `168 208 366`.
Independently decode the sparse jump tables and inspect their arms; a truncated
decompilation is not evidence that those arms do nothing.

No physical device, user file, saved RAM session or installed applet was changed.
Raw disassemblies/decompilations were generated under `/tmp/neo-stock-usb` and
are disposable. No screenshots or model-based display validation were used.

## Connected-key follow-up

The post-attachment path was checked separately with original Neo 3.15 firmware
and isolated original applet routines in MAME, using only disposable RAM/flash.
This executes the key routines actually used by the connected path; it is not
a whole installed-app USB session or physical-cable acceptance test.

The keyboard loop passes literal zero to `GetKey` at `41d1ea`/`41d1ec`.
`GetKey` (`423068`) tests this argument at `42309e`; zero skips the call to
`SystemHandleEvents(8,key)` at `4230ae`. This bypasses the complete ordinary
shortcut dispatcher, including Ctrl+Command+U and Applets. Idle keyboard scanning
through `42344a` services the matrix/event queue rather than calling that normal
shortcut dispatcher. Keys are instead delivered to the snapshotted foreground
callback, with replies 0/2 queued for host HID output.

AlphaWord's idle shared-transfer handler returns unhandled for U/Applets, then
the applet calls its fallback at `5cce`. Decoding its sparse table at `5d6a`
gives physical keys `01 04 0a 0c 0e 0f 26 27 2c 2d 3c`, not U (`24`) or
Applets (`29`). The U/Applets fallback returns reply 0 with no output buffer,
so these are forwarded as native host keyboard events instead of invoking
the Neo's usual shortcuts. While a text transfer is active, consumption of a
key can differ; this does not restore the ordinary shortcut dispatcher.

There **are** local AlphaWord USB key actions. The File 1–8 arms match modifier
mask `7000` (Command+Alt after Alt normalization) when host-state byte A5+143
is nonzero, or `4000` (Command) when it is zero. They select/reinitialize an
AlphaWord file via the helper at `25dc`, not another applet or USB identity.
The editor transfer handler separately handles Send and Escape/cancel. These
branches were inspected statically, not dynamically certified against real
files in this follow-up. The important result is narrower than “all shortcuts
are disabled”: **ordinary system shortcuts are bypassed, but applet-specific
USB key behavior exists.**

Reproduce the bounded runtime probes from workspace root:

```sh
python3 betasync/research/usb/run-connected-key-probe.py /tmp/neo-connected-keys-new
```

Use an empty output directory. Required tools are the existing `mame/neodiag`
Neo binary and GNU m68k GCC/binutils. The runner hash-checks the original input
images, builds a RAM-only probe, stages fresh NVRAM/flash, and preserves/restores
RAM/register state around its calls. Interrupts are masked during isolated
calls. It does not evaluate the LCD or use a model oracle.

Result: **PASS**, five cases:

- Original `GetKey(0)`: all 65,536 possible 16-bit event words returned unchanged,
  queue/last-key assertions passed, selected applet and USB mode unchanged.
- Original AlphaWord `5cce` idle fallback: 3,072 U/Applets events, including
  every high-byte modifier combination across down/up, busy and suspended
  message variants; reply 0, no queued buffer, applet/mode unchanged.
- Original System entry: the same 3,072 events; reply 1 (consumed), no buffer,
  applet/mode unchanged.
- Original Control Panel entry with printer-transfer state inactive: the same
  3,072 events; reply 0, no buffer, applet/mode unchanged.
- Original Calculator entry: the same 3,072 events; reply 0, no buffer,
  applet/mode unchanged.

The callback fixtures are deliberately narrow. AlphaWord fallback testing does
not claim full entry/attach lifecycle coverage; the route to it is established
by the reviewed entry/shared-transfer code. Control Panel's active printer
transfer, other applets/firmware, held-at-attach keys and preconnection states
are not runtime coverage of these five cases. Raw logs/builds are disposable
under the specified `/tmp` directory.

## Consequence for accessibility

Ctrl+Command+U is useful for identifying the stock updater frontend, but is not
a demonstrated substitute for Alpha USB when establishing WebUSB access. The
remaining concrete alternatives are testing the exact stock host request under
current WebUSB permissions, investigating OS-generated LED reports, or providing
a small native host switcher. A stock device-side shortcut that directly selects
the communication identity remains **unfound**, rather than disproved for all
firmware/hardware. Recovery/Small ROM entry must not be advertised as equivalent
to normal file access without separate qualification.
