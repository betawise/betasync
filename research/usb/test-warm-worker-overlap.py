#!/usr/bin/env python3
"""Explain the observed AS3000 0x0AAA47FF fault from stock updater bytes.

Static original-ROM regression only. No device writes or file-safety claim.
"""
from pathlib import Path
ROOT = Path(__file__).resolve().parents[3]
small = (ROOT/'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KROM.OS3KOS').read_bytes()
main = (ROOT/'betawise/tests/mame/asma3k/OS3KROM.OS3KOS').read_bytes()
# Caller supplies C1C; wrapper copies the original erase worker there.
assert small[0x26a4:0x26ae] == bytes.fromhex('487900000c1c610005aa')
assert small[0x2c5a:0x2c60] == bytes.fromhex('287c00402e42')
assert small[0x2c64:0x2c6a] == bytes.fromhex('247c004030b0')
worker = small[0x2e42:0x30b0]
table = 0x0d82
pointer = int.from_bytes(worker[table-0xc1c:table-0xc1c+4], 'big')
# Startup selector obtains the pointer from this table and reads pointer+14.
assert main[0x882a:0x8830] == bytes.fromhex('287c00000d82')
assert main[0x884a:0x8852] == bytes.fromhex('2074180030280014')
assert pointer == 0x0aaa47eb
assert pointer + 0x14 == 0x0aaa47ff
print('PASS: copied erase worker overwrites applet table[0] at 0xD82 with '
      '0x0AAA47EB; MainROM dereference +0x14 exactly reproduces 0x0AAA47FF')
