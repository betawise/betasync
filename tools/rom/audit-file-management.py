#!/usr/bin/env python3
"""Hash-gated original Neo attribute apply/create and non-reclaiming flash removal anchors."""
import hashlib
from pathlib import Path
b=(Path(__file__).resolve().parents[3]/'Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos').read_bytes()
if hashlib.sha256(b).hexdigest()!='32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0':raise SystemExit('Unsupported ROM fixture')
anchors={
 0x43c67c:'6100fd66', # resolve indexed native record
 0x43c6a0:'6100e68c', # create absent record using name/reservation/length
 0x43c718:'4eb90043672a',0x43c726:'4eb90043672a', # name and password copies
 0x43c730:'276c00200020',0x43c736:'376c00240046', # flags and tag
 0x4110a6:'13d000000491',0x4110ac:'423900000490', # retain adjacent byte, clear active marker
 0x4110da:'61001c3e',0x4110fe:'42b46800', # program marker, remove live directory pointer
 0x41309a:'61000270',0x4130a8:'d7ec0004', # validate even inactive records, advance by image size
 0x413334:'4a2f0017', # active-marker check is conditional on caller flag
}
for address,h in anchors.items():
 expected=bytes.fromhex(h)
 if b[address-0x410000:address-0x410000+len(expected)]!=expected:raise SystemExit(f'FAIL anchor {address:06x}')
print('PASS original Neo metadata creation/preservation and flash tombstone/append anchors')
print('Static scope only; no physical USB, flash programming, erase or saved state')
