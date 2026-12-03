#!/usr/bin/env python3
"""Check reviewed Neo 3.21 USB anchors, without executing or modifying firmware.

This is a bounded static audit, not a universal applet/API absence proof or a
Windows binding test. Requires the separately obtained original ROM fixture.
"""
import argparse
import hashlib
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('rom', nargs='?', type=Path, default=(Path(__file__).resolve().parents[3] /
    'Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos'))
args = parser.parse_args()
raw = args.rom.read_bytes()
expected_hash = '32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0'
if hashlib.sha256(raw).hexdigest() != expected_hash:
    raise SystemExit('FAIL: unsupported ROM hash; no guessed addresses')

def at(address, count):
    offset = address - 0x410000
    if offset < 0 or offset + count > len(raw):
        raise SystemExit('FAIL: ROM anchor out of bounds')
    return raw[offset:offset + count]

def check(address, value):
    if at(address, len(bytes.fromhex(value))) != bytes.fromhex(value):
        raise SystemExit(f'FAIL: anchor {address:06x} differs')

# Normal direct descriptor: USB 1.0; device class 02; VID 081e / PID bd01;
# bcdDevice 0002; no serial number. USB fields are little endian.
check(0x44f716, '12 01 00 01 02 00 00 40 1e 08 01 bd 02 00 01 03 00 01')
check(0x44f745, '09 04 00 00 02 02 01 00 03')
# Request type masked by 60; only standard and class tables accepted.
check(0x44057c, '7c60 cc39 00013d06')
check(0x4405aa, '0680 0044f628')
check(0x4405b8, '0c06 0020 6628')
check(0x4405d8, '0680 0044f668')
check(0x4405e6, '4eb9 00421fe0 4879 004495c6')
check(0x440600, '6100 fe2c')  # vendor error route calls stall at 44042e
check(0x44f640, '0044083a')  # standard request 6: GET_DESCRIPTOR
# Device/configuration responses reference ROM directly; configuration is rebuilt.
check(0x44087c, '4879 0044f716')
check(0x4408c0, '287c 0044f745')
# String index branches cover only 0..4, then reject unsupported descriptors.
for address, value in [(0x440950, '0c07 0003'), (0x440956, '3e39 00013d08'),
                       (0x44095c, '4a07 660c'), (0x44096c, '0c07 0001 660c'),
                       (0x44097e, '0c07 0002 660c'), (0x440990, '0c07 0003 660c'),
                       (0x4409a2, '0c07 0004 660c'), (0x4409b4, '0c07 0022 6618'),
                       (0x4409d2, '0c07 0021 6614'), (0x4409ec, '4eb9 0044042e')]:
    check(address, value)
# USB reply routines are private, not the public 285-entry syscall table.
public = {int.from_bytes(at(0x44f15e + 4 * i, 4), 'big') for i in range(285)}
if public.intersection({0x440578, 0x44083a, 0x4404d6}):
    raise SystemExit('FAIL: unexpected public EP0 entry')
print('PASS: Neo 3.21 ROM hash and reviewed EP0 anchors')
print('Direct mode: 081e:bd01, bcdUSB=0100, bcdDevice=0002, class/subclass/protocol=02/01/00')
print('GET_DESCRIPTOR: fixed ROM data; reviewed string indices 0..4; EE reaches STALL')
print('Vendor request type: error/stall path, no vendor table at this dispatcher')
print('Scope: static anchors plus reviewed disassembly; no USB, LCD, flash or Windows changes')
