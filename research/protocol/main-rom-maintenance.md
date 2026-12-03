# Main-ROM receive gate, provisioning and block upload

Static review of the hash-gated Neo main ROM used by `tools/rom/audit-transfers.py`
(SHA-256 `32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0`).
These are updater wire opcodes, not similarly numbered applet lifecycle messages.
No physical provisioning or receive-disable commands were sent.

## `19`: updater receive enable

The dispatcher branch `412636` sets RAM byte `0890` to whether the header's
16-bit trailing field is nonzero, then replies `57`. This is a boolean setter,
not an invert/toggle operation. Initialization `412c82` sets the byte to one;
the insufficient-RAM applet-install path at `4114b0` clears it.

The meaningful read is `41094a`, in the `00050005` event branch: zero skips
incoming-data processing. Nonzero permits processing and the indirect call via
`047a`, the current command/payload receiver, at `410984`. Thus “updater receive
enable” describes the observed effect. A broader product-level reason for
exposing this control to the host is not established. It is not a persistent
user preference. Disabling it through this route may also prevent an ordinary
following command from re-enabling it; recovery behavior was not exercised.

## `20`: program hardware identity in SmallROM

The handler at `4128a4` first calls the native service with selector `0900` and
requires its output to equal one. The exact model/capability represented by this
gate is not established. It constructs eight bytes: fixed `00 15`, four bytes
from the header argument, then two bytes from its trailing field. The native UI
strings include “Set MAC Address” and “Write MAC to SmallROM”.

Helper `412a5e` compares this value against RAM `089a` and the eight bytes at
`400418`. It permits a changed value only when each requested bit can be
programmed without setting a cleared flash bit: `(old & requested) == requested`.
It calls the flash programming helper at `412d1a` for that SmallROM address.
The unchanged/success result replies `20`; programming failure replies `8c`,
and incompatible changes or a failed capability gate reply `94`.

This is persistent hardware-ID/MAC provisioning, not USB descriptors, a host
network setting, or a document operation. The vendor DLL export
`rlAsUSBUpdaterSetMACAddress` sends six caller bytes in these argument fields;
its getter extracts the final eight bytes of the `00` version response. That
naming does not establish that every firmware variant exposes a network MAC.

## `02`: receive a staged block

Branch `410f44` requires the current destination pointer at `0452` to be nonzero
(otherwise reply `93`). It clears the running checksum `045a`, stores the
header's trailing word as expected checksum `045c`, and joins `411b32`.
That code records destination end = current pointer + argument length, records
the length, selects raw receiver `412b20` through `047a`, and replies `42`.

The following bytes are payload, not new command headers. The receiver copies
bytes to the active RAM destination and sums them; completion restores the
numeric command dispatcher and returns `43` or checksum rejection `8e`.
Copying occurs before checksum validation. The block receiver is shared by file, attribute/settings and applet workflows.
Settings staging (`0d`) enters it directly, rather than requiring another `02`.
Their setup selects the destination.
It neither accepts an arbitrary destination address in this packet nor itself
programs an applet into flash. Applet block programming is a separate `0b`
operation. BetaSync bounds its upload blocks to 1–1024 bytes.

## Reproduce the static review

Use GNU `m68k-linux-gnu-objdump -D -b binary -m m68k:68000
--adjust-vma=0x410000` with bounded start/stop addresses on the fixture. The
opcode jump table is at `410d70`; signed 16-bit entries are relative to that
address. Entries `02`, `19`, `20` resolve to the branches above. See
[transfer validation](transfers.md) for the independent receiver tests and
[device information](text-export.md) for version-record interpretation.

## Destination storage

There is no universal 2 KiB receive buffer. Applet begin (`411222`) and attribute
stage (`4127f0`) set `0452` to `0490`. Settings staging (`411b20`) uses the same
address and explicitly bounds the incoming size to `0400` (1024) bytes. The
receive-enable byte is immediately afterward at `0890`, so this scratch region
is `0490..088f`, 1 KiB. Applet block programming resets the receive pointer to
`0490` at `411552`.

File-write setup differs: `4124be` calls native file helper `43a81c`, which
returns the file record's data pointer; `4124c8` stores it into `0452` and may
advance it by an existing-length offset (`4124ce..4124de`). Thus file payloads
can land directly in the file's allocated RAM, not in the shared scratch buffer.
The later finalize updates file length and closes it; it is not a generic copy
from scratch into the file. A failed checksum can already have changed file RAM.
