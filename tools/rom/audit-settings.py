#!/usr/bin/env python3
"""Hash-gated Neo 3.21 settings transport/System callback instruction anchors."""
import argparse
import hashlib
from pathlib import Path
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('rom',nargs='?',type=Path,default=Path(__file__).resolve().parents[3]/
               'Ghidra/Alphasmart Neo/SmartApplets/os3kneorom.os3kos')
b=p.parse_args().rom.read_bytes()
if hashlib.sha256(b).hexdigest()!='32fe55bb50c1b58326bd303f14973b8402ddf8bf6662b210e4d5e9f931c7e6c0':
    raise SystemExit('FAIL unsupported ROM hash')
anchors={
    0x41022e:'082c00030001', # reset resource cursor
    0x410236:'2cbc0044968a', # System resource table
    0x4102a0:'082c00010001', # labels do not receive dynamic-value substitution
    0x4102aa:'082c00000001', # current values
    0x41050c:'30b9000035e6', # startup ID is a 16-bit copy
    0x411ad2:'4878004b', # read settings payload response
    0x411ae0:'0c9200000400', # 1024-byte staging limit
    0x411afe:'0c2f000d0143', # settings stage opcode
    0x411b20:'23fc0000049000000452', # destination staging RAM
    0x411b54:'23fc00412b200000047a', # existing checksum receiver
    0x411b62:'48780042', # ready
    0x411c04:'4eb900427b08', # length-delimited TLV parser
    0x411c0e:'303c7000',0x411c1a:'303c7fff', # system-routed special IDs
    0x411c30:'4878001d',0x411c48:'4878001d', # System versus applet apply callback
}
for address,h in anchors.items():
    expected=bytes.fromhex(h)
    if b[address-0x410000:address-0x410000+len(expected)]!=expected:
        raise SystemExit(f'FAIL anchor {address:06x}')
print('PASS original Neo 3.21 settings cursor, flags, staging/apply and startup-width anchors')
print('Static scope only; no USB, firmware writes, settings changes or screen inference')
