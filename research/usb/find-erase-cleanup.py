#!/usr/bin/env python3
"""Static cleanup signatures within the actual copied SmallROM erase workers."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PROFILES = [
    ('AS3000', 'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KROM.OS3KOS', 0x2e42, 0x30b0),
    ('Neo 3.01', 'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KNeoROM.OS3KOS', 0x2304, 0x2562),
    ('Neo 3.15', 'Ghidra/Alphasmart Neo/SmartApplets/smallos3kneorom.os3kos', 0x23f6, 0x25b8),
]
SIGNATURES = [
    ('D1', bytes.fromhex('2044101008c00007108020014cdf58b84e75')),
    ('D6', bytes.fromhex('1038f11008c0000711c0f11020064fef00104cdf58fc4e75')),
]

if __name__ == '__main__':
    for name, path, start, end in PROFILES:
        blob = (ROOT / path).read_bytes()[start:end]
        hits = [(offset, reg) for reg, sig in SIGNATURES
                for offset in range(0, len(blob) - len(sig) + 1, 2)
                if blob[offset:offset + len(sig)] == sig]
        assert len(hits) == 1, (name, hits)
        offset, reg = hits[0]
        print(f'PASS {name}: worker length {len(blob):X}, cleanup +{offset:X}, '
              f'ROM {0x400000 + start + offset:06X}; set interrupted {reg}=-1')
