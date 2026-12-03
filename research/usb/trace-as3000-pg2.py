"""Reproduce the AS3000 3.01 static PG2/ICE investigation (read-only).

Run from the workspace root: python3 betasync/research/usb/trace-as3000-pg2.py
Requires m68k-linux-gnu-objdump and the stock ROM files under mame/roms/asma3k.
No emulator, device, saved session or generated evidence archive is used.
Results: PG2-high entry 4C8C6C has one explicit ROM reference, the jump at
4FFF92. No explicit caller of that stub was found. SerialReset/Configure
drive PG2 low. SmallROM reset writes ICEMCR=8 and ICEMSR=7. No dedicated
serial ICE setup was found. Computed addresses, downloaded code and external
callers are not excluded by this static search; physical pin purpose is unknown.
"""
from pathlib import Path
import hashlib
import re
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[3]
ROM = ROOT / 'mame/roms/asma3k'


def disassemble(path, base):
    return subprocess.check_output([
        'm68k-linux-gnu-objdump', '-D', '-b', 'binary', '-m', 'm68k:68000',
        f'--adjust-vma={base}', str(path),
    ], text=True)


def main():
    full = ROM / 'os3krom.os3kos'
    small = ROM / 'smallos3krom.os3kos'
    for path in (full, small):
        print(path.relative_to(ROOT), hashlib.sha256(path.read_bytes()).hexdigest())
    with tempfile.TemporaryDirectory(prefix='as3000-pg2-') as directory:
        extension = Path(directory) / 'extension.bin'
        extension.write_bytes(full.read_bytes()[0x40000:])
        listings = [disassemble(full, 0x4c0000), disassemble(small, 0x400000),
                    disassemble(extension, 0x404000)]
    print('\nExplicit references to PG2-high routine/stub and ICE registers:')
    pattern = re.compile(r'0x(?:4c8c6c|4fff92|fffffd0[02468ace])\b', re.I)
    for listing in listings:
        for line in listing.splitlines():
            if pattern.search(line):
                print(line)
    print('\nPG2-high routine:')
    for line in listings[0].splitlines():
        match = re.match(r'\s*([0-9a-f]+):', line)
        if match and 0x4c8c6c <= int(match[1], 16) <= 0x4c8cb6:
            print(line)
    print('\nRaw absolute address literals (file offsets, not proven code references):')
    for path in (full, small):
        data = path.read_bytes()
        for address in (0x4c8c6c, 0x4fff92):
            needle = address.to_bytes(4, 'big')
            offsets = [hex(i) for i in range(len(data)) if data.startswith(needle, i)]
            print(path.name, hex(address), offsets)
    print('\nStatic search only: indirect/external callers and generic writes remain unresolved.')


if __name__ == '__main__':
    main()
