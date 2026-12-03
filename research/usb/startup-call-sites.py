#!/usr/bin/env python3
"""Generate conservative even-address control-flow breakpoints in staged flash.

Embedded data can produce extra sites; only executed breakpoints enter evidence.
No linear-disassembler boundary assumptions, guest code patches or guest T.
"""
import json
from pathlib import Path


def generate(flash, out, restart, endpoint):
    sites = {}
    def add(pc, kind, **fields):
        row = sites.setdefault(pc, {'kinds': []})
        if kind not in row['kinds']:
            row['kinds'].append(kind)
        row.update(fields)
    def word(pc):
        offset = pc - 0x400000
        return int.from_bytes(flash[offset:offset+2], 'big')
    def ea_length(op):
        mode, reg = (op >> 3) & 7, op & 7
        if mode in (0, 1, 2, 3, 4): return 2
        if mode in (5, 6): return 4
        return 6 if reg == 1 else 4
    for offset in range(0, len(flash)-6, 2):
        pc = 0x400000 + offset
        op = word(pc)
        if op & 0xffc0 == 0x4e80:
            length = ea_length(op)
            add(pc, 'call', op=op, length=length)
            add(pc+length, 'continuation')
        elif op & 0xff00 == 0x6100:
            length = 4 if op & 255 == 0 else 2
            add(pc, 'call', op=op, length=length)
            add(pc+length, 'continuation')
        elif op & 0xffc0 == 0x4ec0:
            add(pc, 'jump', op=op, length=ea_length(op))
        elif op in (0x4e75, 0x4e73, 0x4e77):
            add(pc, {0x4e75:'rts', 0x4e73:'rte', 0x4e77:'rtr'}[op], op=op)
        elif op & 0xf000 == 0xa000:
            add(pc, 'aline', op=op, length=2)
            add(pc+2, 'continuation')
        # MOVEA.[WL] EA,A7; EXG involving A7; MOVE USP,A7.
        if op & 0xffc0 in (0x2e40, 0x3e40) or op == 0x4e6f or (
                ((op & 0xf1f8 == 0xc148 and (op & 7 == 7 or (op>>9)&7 == 7)) or (op & 0xf1f8 == 0xc188 and op & 7 == 7))):
            length = 6 if op == 0x2e7c else ea_length(op)
            add(pc, 'sp_assign', op=op, length=length,
                absolute_sp_reset=op in (0x2e7c, 0x3e7c))
            add(pc+length, 'sp_after')
    # Native wrappers copy flash workers into scratch RAM at 0x490. Observe
    # their actual runtime opcodes too, rather than inferring an RTS from arrival.
    for pc in range(0x490,0x1000,2):add(pc,'ram_code')
    add(restart, 'start')
    add(endpoint, 'endpoint')
    (out/'call-sites.json').write_text(json.dumps({f'{pc:08X}':row for pc,row in sorted(sites.items())},indent=2)+'\n')
    regs = ['sp','sr'] + [f'a{i}' for i in range(7)] + [f'd{i}' for i in range(8)]
    expressions = regs + ['d@sp','d@(sp+2)']
    rows = []
    for pc in sorted(sites):
        actual=expressions+([f'w@{pc:x}',f'd@{pc+2:x}'] if pc<0x400000 else [])
        fmt = f'FLOW {pc:08X} ' + ' '.join(['%X']*len(actual)) + '\\n'
        finish='save hit.bin,0,4;' if pc==endpoint else ''
        rows.append(f'bpset {pc:x},1,{{logerror "{fmt}",'+','.join(actual)+';'+finish+'g}')
    (out/'call-sites.cmd').write_text('\n'.join(rows)+'\n')
    return len(sites)
