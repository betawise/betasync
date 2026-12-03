#!/usr/bin/env python3
"""Offline actual-worker CPU tests and stock sender contract checks. No USB."""
from pathlib import Path
import hashlib
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
ROM = ROOT / 'Ghidra/Alphasmart 3000/SmartApplets/SMALLOS3KROM.OS3KOS'
rom = ROM.read_bytes()
assert hashlib.sha256(rom).hexdigest() == '479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874'
# Caller passes cursor by value, remaining-count output by pointer. After the
# callback it invokes the stock IN pump, which uses the UPDATED global cursor.
assert rom[0x14ca:0x14d0] == bytes.fromhex('2f3900001426')
assert rom[0x14d0:0x14d6] == bytes.fromhex('487900001422')
assert rom[0x14fe:0x1502] == bytes.fromhex('6100ff12')
assert rom[0x1438:0x1442] == bytes.fromhex('0000000863047e086006')
assert rom[0x1454:0x1460] == bytes.fromhex('2f13487800044eb9004019b2')
assert rom[0x1464:0x146c] == bytes.fromhex('70001007d1939194')

# Reviewed MOVE.B fault-site stack (instruction CF0, immediate CF2): dispatcher 16-byte args, wrapper saves
# five registers and pushes three args, worker saves seven registers.
assert rom[0x269e:0x26ae] == bytes.fromhex('48572f0e2f0c487900000c1c610005aa')
assert rom[0x2c56:0x2c5a] == bytes.fromhex('48e7013a')
assert rom[0x2c76:0x2c8a] == bytes.fromhex('204f2f280024204f2f280024204f2f2800244e96')
assert rom[0x2e42:0x2e46] == bytes.fromhex('48e71d1a')
assert rom[0x2c5a:0x2c60] == bytes.fromhex('287c00402e42')  # copy source
assert rom[0x2c64:0x2c6a] == bytes.fromhex('247c004030b0')  # copy end
assert rom[0x2c6a:0x2c76] == bytes.fromhex('2c6f0018600216dcb9ca65fa')
assert 0xc1c + (0x402f16 - 0x402e42) == 0xcf0
assert rom[0x2f16:0x2f1a] == bytes.fromhex('12bc00d0')  # MOVE.B #$D0,(A1)
assert rom[0x2f18:0x2f1a] == bytes.fromhex('00d0')  # immediate, not opcode
assert rom[0x2f1a:0x2f20] == bytes.fromhex('223c000f4240')  # next instruction
# MOVEM predecrement masks count saved longwords. Reviewed wrapper/worker
# paths above have no locals or other SP changes before this instruction.
wrapper_saves = int.from_bytes(rom[0x2c58:0x2c5a], 'big').bit_count() * 4
worker_saves = int.from_bytes(rom[0x2e44:0x2e46], 'big').bit_count() * 4
assert (wrapper_saves, worker_saves) == (20, 28)
assert 16 + 4 + wrapper_saves + 12 + 4 + worker_saves == 84

adapter = r'''
.text
.globl invoke, test_return
invoke:
 movem.l %d2-%d7/%a2-%a6,-(%sp)
 lea -60(%sp),%sp
 lea 108(%sp),%a6
 move.w 114(%sp),8(%sp)
 lea reply,%a2
 lea length,%a0
 move.l %a0,56(%sp)
 lea test_return,%a0
 move.l %a0,40(%sp)
 jmp as3000_ram_dump
test_return:
 lea 16(%sp),%sp
 movem.l (%sp)+,%d2-%d7/%a2-%a6
 rts
.section .note.GNU-stack,"",@progbits
'''
c = r'''
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
uint32_t state[2], rom_vectors[2], reported_size, ram_size;
#define length state[0]
#define cursor state[1]
__asm__(".globl length\n.set length,state\n.globl cursor\n.set cursor,state+4");
unsigned char reply[8];
extern void invoke(uint32_t, uint32_t);
static void check(uint32_t start, uint32_t count) {
 cursor=0x12345678; length=0xabcdef; memset(reply,0xa5,8);
 invoke(start,count);
 if(cursor!=0 || length!=ram_size || reported_size!=ram_size || reply[0]!=0xa5) {
  fprintf(stderr,"FAIL %x %x: cursor=%x length=%x\n",start,count,cursor,length);
  exit(1);
 }
}
extern void pump(void);
uint8_t ready;
uint32_t packets, finished;
void status(void) {}
void send_packet(uint32_t endpoint, uint32_t address, uint32_t count) {
 if(endpoint!=4 || address!=packets*8 || count!=8 || packets>=ram_size/8) abort();
 ++packets;
}
void finish(void) { ++finished; }
int main(void) {
 for(ram_size=0x40000;ram_size<=0x80000;ram_size*=2) {
  rom_vectors[0]=ram_size-16;
  packets=finished=0;
  check(0,0); check(1,7); check(0x40000,65535); check(0xffffffff,0xffffffff);
  for(unsigned i=0;i<ram_size/8;++i) pump();
  if(packets!=ram_size/8 || cursor!=ram_size || length!=0 || finished) abort();
  pump();
  if(finished!=1 || packets!=ram_size/8) abort();
  printf("PASS: actual worker and stock sender complete %u bytes in %u eight-byte packets\n",ram_size,packets);
 }
}

'''
with tempfile.TemporaryDirectory(prefix='as3000-dump-') as directory:
    out = Path(directory)
    (out/'adapter.S').write_text(adapter)
    (out/'test.c').write_text(c)
    # Execute the original ROM IN pump with only absolute RAM/MMIO/callback
    # addresses rebound to test symbols. Internal branches remain byte exact.
    pump = bytearray(rom[0x1412:0x1494])
    replacements = {
        0x4017e8: 'status', 0x4019b2: 'send_packet', 0x4021ba: 'finish',
        0x141f: 'ready', 0x1422: 'length', 0x1425: 'length+3', 0x1426: 'cursor',
    }
    assembly = '.text\n.globl pump\npump:\n'
    offset = 0
    while offset < len(pump):
        operand = int.from_bytes(pump[offset:offset+4], 'big')
        if operand in replacements:
            assembly += '.long ' + replacements[operand] + '\n'
            offset += 4
        else:
            assembly += '.byte ' + str(pump[offset]) + '\n'
            offset += 1
    assembly += '.section .note.GNU-stack,"",@progbits\n'
    (out/'pump.S').write_text(assembly)
    subprocess.run([
        'm68k-linux-gnu-gcc', '-m68000', '-static', '-O2',
        '-DRAM_DUMP_ROM_BASE=rom_vectors', '-DRAM_DUMP_SIZE_SLOT=reported_size',
        str(out/'test.c'), str(out/'adapter.S'), str(out/'pump.S'),
        str(Path(__file__).with_name('as3000-ram-dump.S')), '-o', str(out/'test')
    ], check=True)
    subprocess.run(['qemu-m68k', str(out/'test')], check=True)
