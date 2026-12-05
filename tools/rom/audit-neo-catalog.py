#!/usr/bin/env python3
"""Read-only reviewed Neo 3.15 catalog anchors; not a USB/runtime qualification."""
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
    # Usage: query logical table size, then return the file-count byte in reply 59.
    0x41271c:'487800fd',0x412730:'4eb90043c75e',0x412746:'48780059',
    0x43c75e:'2239000035ec e789 068100000fd2 2041 10280004 4e75',
    # Raw 1c bypasses File-key tag lookup, and resolves the indexed profile file.
    0x411d08:'0c2f001c0143 6746',0x411d4a:'4eb90043b660',0x411d72:'4eb90043b6f0',
    0x411db2:'0c2f001c0143 674e',
    0x4495f9:'002d2c040f0e0a0127',
    # Native create caps the total record table at 127 and renumbers group IDs.
    0x43ad5a:'727f b081 6506',0x43b01a:'7e01 6012',0x43b024:'d047 37400044',
    # File resolver scans 72-byte records by their explicit ID, not File-key tag.
    0x43c57c:'302c0044 b047 6604',0x43c588:'49ec0048',
}
for a,h in anchors.items():
    expected=bytes.fromhex(h)
    if b[a-0x410000:a-0x410000+len(expected)]!=expected:
        raise SystemExit(f'FAIL anchor {a:06x}')
print('PASS reviewed Neo 3.15 count, index/raw-read, binding-tag and table-bound anchors')
print('Scope: hash-gated static instructions; no USB, device/session changes or screen oracle')
