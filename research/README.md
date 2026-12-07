# BetaSync research

This directory records interoperability research, implementation constraints,
and reproducible validation. For installation and everyday use, see the
[project README](../README.md).

- [Usage details, limits and local development](usage-and-limits.md)

## USB firmware research

- [USB investigations and rejected SmallROM bootstrap](usb/README.md)

## Protocol and storage

- [Protocol facts and sources](protocol/protocol.md)
- [Transfer protocol and write limitations](protocol/transfers.md)
- [Main-ROM receive gate and provisioning](protocol/main-rom-maintenance.md)
- [Bulk backups and file management](protocol/backups-and-files.md)
- [Device information and text conversion](protocol/text-export.md)
- [Settings format and reviewed preferences](protocol/settings.md)
- [Applet replacement and flash reclamation](protocol/applet-replacement.md)

## Compatibility

- [Windows WinUSB descriptor feasibility](compatibility/windows-winusb.md)

## Planning

- [Transfer and synchronization roadmap](planning/product.md)
- [Interface organization and references](planning/interface.md)

## Validation

- [Reproducible validation](validation/testing.md)
- [Limited AS3000 hardware check, 2026-12-02](validation/hardware-check-2026-12-02.md)

Tools may require separately obtained firmware and workspace-local dependencies;
those inputs are not distributed with BetaSync. Synthetic host tests require
neither firmware nor hardware. Keep generated captures and backups outside the
repository, and use disposable data for write tests.
