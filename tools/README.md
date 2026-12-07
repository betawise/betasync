# Development tools

Run commands from the BetaSync repository root. See
[validation procedures](../research/validation/testing.md) for fixtures and scope.

| Directory              | Purpose                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------- |
| [rom/](rom/)           | Static firmware audits and protocol anchors; requires separately obtained ROMs.       |
| [emulator/](emulator/) | Isolated original-code checks and their Lua probes; requires MAME and ROM fixtures.   |
| [hardware/](hardware/) | Explicit physical USB checks, the guarded native adapter, and handshake diagnostics.  |
| [backups/](backups/)   | ZIP validation and independent backup comparisons; the archive check needs no device. |

Examples:

```sh
python3 tools/rom/audit-neo-catalog.py
python3 tools/emulator/check-block-receiver.py
python3 tools/backups/check-archive.py
```

Hardware tools access real devices. Close other USB clients, use disposable data
for write tests, and follow the [hardware procedure](../research/validation/hardware-check-2026-12-02.md).
Generated backups and captures belong outside the repository.
