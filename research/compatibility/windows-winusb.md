# Automatic Windows WinUSB binding: feasibility investigation

Investigated 2026-12-02. **Plausible with a custom device-side USB control engine;
not available by adding a descriptor array to an ordinary stock-ROM applet.**
BetaSync stays WebUSB-first. No firmware, USB device, Windows registry, driver
binding, or user's saved session was changed in this investigation.

## Windows-side requirements

Microsoft supports firmware-directed installation of the built-in WinUSB driver.
A Microsoft OS 1.0 implementation needs an OS string at index `EE` advertising a
vendor request code, an extended compatible-ID descriptor reporting `WINUSB`,
and extended properties registering a stable device-interface GUID. These are
EP0 control responses, available during enumeration before a browser connects.
They are independent of the later application protocol. See
[Microsoft's WinUSB installation description](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/automatic-installation-of-winusb).

OS 1.0 is a sensible first prototype because it avoids the additional BOS
capability path used by OS 2.0. Windows 10/11 support both descriptor generations.
See [OS descriptor support](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/microsoft-defined-usb-descriptors)
and [OS 2.0 specification](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/microsoft-os-2-0-descriptors-specification).

## Findings in original Neo 3.15

The independently obtained input image is
`Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos`, SHA-256
`32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0`,
loaded at `410000`. All addresses below are hexadecimal runtime addresses.

| Site              | Reviewed behavior                                                                                 | Consequence                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `44f716`          | Direct device descriptor: `bcdUSB=0100`, device class `02`, VID:PID `081e:bd01`, `bcdDevice=0002` | USB version and Windows descriptor-discovery behavior need attention, not just extra strings.                               |
| `44f745`          | Direct interface bytes `09 04 00 00 02 02 01 00 03`                                               | Stock class/subclass/protocol is `02/01/00`, not vendor class `ff`. BetaSync's initial interface filter has been corrected. |
| `44083a`          | GET_DESCRIPTOR selects fixed ROM data; device reply references `44f716`                           | No reviewed public descriptor-registration API.                                                                             |
| `44089c`–`44094c` | Configuration data rebuilt from ROM fragments in scratch buffer at pointer `13cfe`                | Replacing that buffer's contents once is not a persistent override.                                                         |
| `440950`–`4409f6` | String cases only 0 through 4; index `EE` reaches STALL at `44042e`                               | Stock descriptor handler cannot provide the Microsoft OS string.                                                            |
| `440578`          | Only standard and HID/class request tables; vendor request type enters error/stall path           | Adding the OS string alone would still leave the feature requests unsupported.                                              |

Microsoft's documented enumeration flow skips the OS-string query for devices
reporting `bcdUSB=0100` or `0110`. A prototype should therefore evaluate a
USB-2.0-compliant **full-speed** personality advertising `0200`; this does not
require high-speed transfers. Changing a version field alone is not USB
compliance or acceptance evidence. The cited flow describes Windows 7-era hub
behavior; current Windows 10/11 discovery must be measured too.
[Microsoft USB enumeration explanation](https://techcommunity.microsoft.com/blog/microsoftusbblog/how-does-usb-stack-enumerate-a-device/270685/)

The existing workspace research in
`../../../betawise/research/usb/native-usb.md` establishes that `400xx` callbacks
carry ordinary bulk bytes. They do not receive SETUP requests or descriptor
queries. Its companion `focus-ownership.md` records a RAM-resident Neo 3.15
custom USB engine running in disposable MAME state. That is a useful starting
point for a custom control engine, not a working WinUSB implementation or a
physical-board qualification. No permanent flash patch is necessarily required.

## Recommended device design

Start with a focus-scoped BetaWriter USB service or a dedicated applet owning
USB for the entire transfer session:

1. Quiesce the existing personality and acquire the controller with a qualified,
   firmware-specific ownership/restoration path. Keep the stock peripheral poll
   out of the custom session; replacing an interrupt callback alone is inadequate.
2. Serve standard device/configuration descriptors and the OS 1.0 descriptors
   through its own EP0 engine. Use a vendor-specific interface for the new
   personality and a stable application-owned interface GUID. The Windows OS
   string signature is `MSFT100` in UTF-16LE. Compatible-ID requests use vendor IN
   with index `0004`; extended properties use index `0005` and the interface
   recipient. Bound replies by `wLength`, handle short header probes, and implement
   normal EP0 packet/status/stall/reset behavior. Descriptor fields are little
   endian even though the m68k CPU and existing numeric file protocol are big
   endian. Final packet layouts must be checked against the OS 1.0 specification.
3. Keep ownership and those responses alive across application reads and any
   protocol-level applet selection. A helper that switches to the stock direct
   loop and exits loses custom EP0 handling. In particular, BetaSync currently
   sends `?Swtch` to System 0; a new service needs a compatible bridge or a separate
   session adapter, not an assumption that stock updater ownership can take over.
4. Disconnect and restore the original USB/firmware state when leaving the
   service, including detach, reset, timeout, and acquisition-failure paths.

If using a distinct USB identity, obtain an appropriate VID/PID assignment;
none is allocated here. Do not arbitrarily claim a new AlphaSmart PID. Reusing
stock identity also requires explicit compatibility testing with Neo Manager.

[OS 1.0 format reference](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/microsoft-os-1-0-descriptors-specification)

## Windows caching and old installations

Windows caches OS-descriptor support against VID/PID/device revision. A prior
negative response can suppress later probes for the same identity. A planned
revision change or an isolated clean Windows test environment is necessary to
separate firmware behavior from cached results. A new revision must remain
stable for that personality, not change randomly on every connection.
[Microsoft's cache description](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/microsoft-defined-usb-descriptors)

Also test machines with Neo Manager installed: an existing hardware-ID-specific
driver package can outrank the generic compatible-ID match. Automatic WinUSB
binding on a clean PC does not establish automatic migration on an existing
installation. There is no need to replace the normal HID keyboard binding.
[Windows driver selection](https://learn.microsoft.com/en-us/windows-hardware/drivers/install/overview-of-the-driver-selection-process)

## Reproduction and acceptance

From the workspace root:

```sh
python3 betasync/tools/rom/audit-neo-winusb.py
# Or supply the separately obtained, exact Neo 3.15 ROM path explicitly.
python3 betasync/tools/rom/audit-neo-winusb.py /path/to/os3kneorom.os3kos
cd betasync
npm test
```

For manual disassembly, use GNU m68k binutils on the original fixture:

```sh
m68k-linux-gnu-objdump -D -b binary -m m68k:68000 --adjust-vma=0x410000 --start-address=0x440578 --stop-address=0x44060a 'Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos'
m68k-linux-gnu-objdump -D -b binary -m m68k:68000 --adjust-vma=0x410000 --start-address=0x44083a --stop-address=0x4409f8 'Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos'
```

Result: hash-gated static audit PASS, disassembly reviewed, and all 18 BetaSync
protocol/transport tests PASS, including stock class-02 acceptance and rejection
of unrelated class-02 interfaces. These are anchors for the stated analysis,
not proof of all computed firmware paths or all Neo ROMs. No LCD is evaluated.
ROM bytes, raw dumps and generated evidence are not bundled or archived here.

Next acceptance work is an EP0 prototype, first against deterministic USB SETUP
fixtures in disposable emulator state, then on a dedicated Neo and clean Windows
10/11 installations. Require observed OS-descriptor queries, automatic loading
of `winusb.sys`, registered interface GUID, browser discovery, and byte-verified
file reads without Zadig, a custom INF, or a host helper. Repeat after reboot,
reconnect, suspend/resume, with an old Manager driver installed, and on each
supported ROM/controller family. Prototype teardown must restore normal device
operation. **No Windows automatic-binding or physical-device pass is claimed.**
