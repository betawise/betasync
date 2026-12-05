#!/usr/bin/env python3
"""Locate the private USB mode byte in the three inventoried main ROMs.

Read-only static check; no device, emulator, saved RAM or network access.
The instruction signature is verified for these images, not a public ROM ABI.
"""
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PATTERN = re.compile(
    rb'\x10\x39(.{4})'                 # move.b absolute-long,d0
    rb'\x08\x80\x00\x04'              # bclr #4,d0 (ignore suspend)
    rb'\x72\x01\xb0\x81'              # moveq #1,d1; cmp.l d1,d0
    rb'\x66\x00..'                     # bne.w
    rb'\x13\xfc\x00\x01\1',          # move.b #1,same absolute-long
    re.S,
)
EXPECTED = {'as3000': 0x4523, 'neo_3_01': 0x5955, 'neo_3_15': 0x13cf9}


def locate(blob):
    matches = [m for m in PATTERN.finditer(blob) if m.start() % 2 == 0]
    if len(matches) != 1:
        raise ValueError(f'expected one mode predicate, found {len(matches)}')
    match = matches[0]
    address = int.from_bytes(match[1], 'big')
    if not 0 < address < 0x80000:
        raise ValueError('mode operand outside supported RAM range')
    # Independently require initialization and both descriptor predicates.
    assert blob.count(bytes.fromhex('4239') + match[1]) >= 1
    assert blob.count(bytes.fromhex('0c390001') + match[1]) == 2
    assert blob.count(bytes.fromhex('13fc0001') + match[1]) == 3
    return match.start(), address


if __name__ == '__main__':
    inventory = json.loads((ROOT / 'betawise/research/abi-audit/rom-inventory.json').read_text())
    for record in inventory:
        blob = (ROOT / record['path']).read_bytes()
        assert hashlib.sha256(blob).hexdigest() == record['sha256']
        offset, address = locate(blob)
        assert address == EXPECTED[record['name']]
        print(f"PASS {record['name']}: RAM 0x{address:08X}, predicate "
              f"0x{record['base'] + offset:08X}; unique signature, clear, "
              'two descriptor tests, three set sites')
