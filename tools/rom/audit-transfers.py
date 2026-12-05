#!/usr/bin/env python3
"""Read-only Neo 3.15 transfer anchors, complementing the isolated receiver probe."""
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
    # 14 is File-key-special; 1f falls into the indexed open path.
    0x41223e:'0c2f00140143 6650',0x4122ac:'4eb90043a876',
    # Bit 31 controls the initial truncate; zero calls FileSetLength(0).
    0x4123ba:'08120007 660a 42a7 4eb90043a640',
    # Commit uses current length + accepted block bytes, then closes and returns 51.
    0x4125b8:'4eb90043a53e',0x4125c0:'d0b90000045e',
    0x4125c8:'4eb90043a640',0x4125d0:'4eb90043a9a6',0x4125da:'48780051',
    # Receiver copies exact bytes, sums them, restores numeric handler, emits 43/8e.
    0x412b40:'2053 10d4 2688',0x412b4a:'d156',
    0x412b74:'23fc00410c820000047a',0x412b98:'48780043',0x412bb0:'4878008e',
    # Applet program advances flash cursor and clears staged count, returns 47.
    0x411540:'20390000045e d1b900000472 42b90000045e',0x411560:'48780047',
    # Finalize constructs reply 48 before registering the programmed metadata.
    0x41157c:'48780048',
}
for address,h in anchors.items():
    expected=bytes.fromhex(h)
    if b[address-0x410000:address-0x410000+len(expected)]!=expected:
        raise SystemExit(f'FAIL anchor {address:06x}')
print('PASS Neo 3.15 indexed-write/truncate/commit, receiver, program and finalize anchors')
print('Scope: reviewed static instructions, not filesystem/flash execution or physical USB qualification')
