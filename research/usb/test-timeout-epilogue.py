#!/usr/bin/env python3
"""CPU-only test of the handler epilogue; no ICE MMIO, RTE or device access."""
from pathlib import Path
import subprocess
import tempfile
ROOT = Path(__file__).resolve().parents[3]
C_SOURCE = '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\nextern unsigned char rom0[],rom1[],rom2[];\nstatic void check(unsigned char *p,unsigned char *expected,int sr) {\n register unsigned long d0 __asm__("d0")=(unsigned long)p;\n register unsigned long d1 __asm__("d1")=0x2311;\n __asm__ volatile("jsr test_timeout" : "+d"(d0),"+d"(d1) : : "a0","a1","d2","cc","memory");\n if(d0!=(unsigned long)expected || (d1&65535)!=sr) { printf("FAIL p=%p got=%lx expected=%p sr=%lx expected=%x\\n",p,d0,expected,d1,sr); exit(1); }\n}\nint main(void) {\n check(rom0+0x3078,rom0+0x3088,0x2315);\n check(rom0+0x2f16,rom0+0x2f22,0x2315);\n check(rom1+0x252a,rom1+0x253a,0x2315);\n check(rom1+0x23d8,rom1+0x23e4,0x2315);\n check(rom2+0x2582,rom2+0x2598,0x2315);\n unsigned char b[80] __attribute__((aligned(2)))={0};\n check(b,b,0x2311);\n unsigned char sig[]={0,15,66,64,0x66,8};\n memcpy(b+56,sig,6);check(b,b+60,0x2315);\n b[61]=0;check(b,b,0x2311);\n b[60]=0x67;b[61]=8;check(b,b,0x2311);\n check(b+1,b+1,0x2311);\n puts("PASS: actual assembly epilogue, five flash paths, final candidate, absent/invalid/odd inputs; saved SR bits preserved");\n}\n'
with tempfile.TemporaryDirectory(prefix='neo-timeout-') as directory:
    out = Path(directory)
    source = (ROOT / 'betasync/research/usb/find-direct-flag.S').read_text()
    start = source.index('        movea.l 46(%sp),%a0')
    end = source.index('.Lrestore:', start)
    body = source[start:end]
    (out/'test.S').write_text('.text\n.globl test_timeout\ntest_timeout:\n lea -50(%sp),%sp\n move.l %d0,46(%sp)\n move.w %d1,44(%sp)\n'+body+'.Lrestore:\n move.l 46(%sp),%d0\n move.w 44(%sp),%d1\n lea 50(%sp),%sp\n rts\n.section .note.GNU-stack,"",@progbits\n')
    (out/'test.c').write_text(C_SOURCE)
    paths = ['Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KROM.OS3KOS', 'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KNeoROM.OS3KOS', 'Ghidra/Alphasmart Neo/SmartApplets/smallos3kneorom.os3kos']
    (out/'roms.S').write_text('.section .rodata\n'+''.join(f'.balign 2\n.globl rom{i}\nrom{i}:\n.incbin "{ROOT/p}"\n' for i,p in enumerate(paths))+'.section .note.GNU-stack,"",@progbits\n')
    subprocess.run(['m68k-linux-gnu-gcc','-m68000','-O2','-static',str(out/'test.c'),str(out/'test.S'),str(out/'roms.S'),'-o',str(out/'test')],check=True)
    subprocess.run(['qemu-m68k',str(out/'test')],check=True)
