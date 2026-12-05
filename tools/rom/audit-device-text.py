#!/usr/bin/env python3
"""Hash-gated original Neo version-record and native File-key plain-export anchors."""
import hashlib
from pathlib import Path
path=Path(__file__).resolve().parents[3]/'Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos'
b=path.read_bytes()
if hashlib.sha256(b).hexdigest()!='32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0':raise SystemExit('Unsupported ROM fixture')
# The static version reply and installed System metadata are distinct records.
assert b[0x3ffc4:0x3ffc6] == bytes.fromhex('03 11')
assert b[0x39602:0x39606] == bytes.fromhex('c0 ff ee ad')
assert b[0x3963e:0x39641] == bytes.fromhex('03 15 20')
anchors={
 0x410df8:'2cbc0046ffc0', # static version prefix
 0x410e5c:'0caf00000032012c', # first 50 bytes
 0x410f14:'0caf00000040012c', # 64-byte record
 0x410f26:'4878004048780040', # response 40, length 40 hex
 0x411d1a:'082800060013', # applet File-key capability bit
 0x411d22:'0c2f00080141', # key selector upper bound
 0x411dba:'48780004', # native-text file flag
 0x429484:'06810044c7e0', # native character classes
 0x4294c4:'7a20',0x4294c8:'7a09',0x4294cc:'7a2d', # plain equivalents
 0x4294fc:'1a2b0001', # escaped literal body
}
for address,h in anchors.items():
 expected=bytes.fromhex(h)
 if b[address-0x410000:address-0x410000+len(expected)]!=expected:raise SystemExit(f'FAIL anchor {address:06x}')
print('PASS original Neo version-record bounds and native text-conversion anchors')
print('Static evidence only; no USB, saved state, firmware writes or screen inference')
