#!/usr/bin/env python3
"""Compare a raw AS3000 RAM stream with the address-aligned DEAD marker.

Usage: python3 betasync/research/usb/analyze-as3000-marked-ram.py /tmp/bytes.bin
Read-only; accepts a growing/partial capture and reports its coverage explicitly.
Matching marker bytes do not prove that an address was never written.
"""
from pathlib import Path
import argparse
import hashlib

ROOT = Path(__file__).resolve().parents[3]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dump', type=Path)
    args = parser.parse_args()
    data = args.dump.read_bytes()  # one immutable analysis snapshot
    if len(data) > 0x40000:
        parser.error('capture exceeds 256 KiB; expected unframed RAM starting at zero')
    print(f'Captured {len(data):#x}/0x40000 bytes; '
          f'{"complete" if len(data) == 0x40000 else "PARTIAL"}')
    print('SHA256', hashlib.sha256(data).hexdigest())
    changed = [a for a in range(0x400, len(data))
               if data[a] != (0xDE if a % 2 == 0 else 0xAD)]
    runs = []
    for address in changed:
        if runs and runs[-1][1] == address:
            runs[-1][1] += 1
        else:
            runs.append([address, address + 1])
    print(f'{len(changed)} bytes differ from marker in {len(runs)} exact runs:')
    for start, end in runs:
        print(f'  {start:06X}..{end-1:06X} ({end-start} bytes)')
    regions = [
        ('Applet ROM pointers', 0xD82, 0xE02),
        ('Applet IDs', 0xE02, 0xE42),
        ('Applet RAM sizes', 0xE42, 0xEC2),
        ('Applet array at EC2', 0xEC2, 0xF42),
        ('Reserved file headers', 0x1042, 0x3442),
        ('A5 base array', 0x34CE, 0x354E),
        ('Applet RAM floor', 0x354E, 0x3552),
        ('Directory/applet cookies', 0x3566, 0x356A),
        ('File/applet arena', 0x4558, 0x3D800),
        ('High RAM / stack', 0x3D800, 0x40000),
    ]
    for name, start, end in regions:
        count = sum(start <= a < end for a in changed)
        covered = max(0, min(end, len(data)) - start)
        print(f'{name}: {start:06X}..{end-1:06X}, '
              f'{count} differing bytes; coverage {covered}/{end-start}')
    slots = sorted({(a - 0x1042) // 0x48 for a in changed
                    if 0x1042 <= a < 0x3442})
    print('Differing reserved file-header slots (zero based):', slots)
    small = (ROOT / 'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KROM.OS3KOS').read_bytes()
    if hashlib.sha256(small).hexdigest() != '479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874':
        raise ValueError('unexpected SmallROM fixture')
    worker = small[0x2E42:0x30B0]
    if len(data) >= 0xE8A:
        print('Exact original erase worker at C1C..E89:',
              data[0xC1C:0xE8A] == worker)
        print('Applet ROM pointer slot zero:', data[0xD82:0xD86].hex())
    # Recognize this device capture's retained frame chain, rather than treating
    # arbitrary high-RAM contents as an exception frame.
    def u32(address):
        return int.from_bytes(data[address:address+4], 'big')
    if (len(data) == 0x40000 and u32(0x3FEF4) == 0x402C8A
            and u32(0x3FF18) == 0x4026AE
            and data[0x3FED0:0x3FED4] == bytes.fromhex('12bc2700')):
        print('Recognized retained fault frame at 3FECA:')
        print(f'  fault address={u32(0x3FECC):08X}, '
              f'replaced saved PC={u32(0x3FED4):08X}')
        print('  pre-exception SP=3FED8; dispatcher depth=3FF2C; delta=84')
        print('  worker saves 28 + return 4 + arguments 12 + '
              'wrapper saves 20 + return 4 + arguments 16 = 84')
    print('Below 0x400 is unmarked. This is a live stream, not an atomic snapshot.')


if __name__ == '__main__':
    main()
