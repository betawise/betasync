/* AS3000 destructive RAM-footprint diagnostic; GNU plain-68000 assembly.
 *
 * Assemble/link at zero: the entry is at RAM address 0x200. Invoke with JSR
 * from a controlled supervisor-mode diagnostic with tracing off. Success
 * jumps to SmallROM's reset PC; only a rejected invocation returns with RTS.
 * No vectors or entry trampoline are added.
 *
 * Writes 0xDEAD words to [0x400,0x40000), including the old stack and return
 * address. Only the initial mode checks can return, before painting begins.
 * Once painting starts there are no stack accesses or returning calls.
 * On success it replaces SP with the
 * initial SSP read from flash at 0x400000, then jumps through flash 0x400004.
 * Reviewed AS3000 vectors: SSP=0x3FFF0, reset PC=0x40042A.
 *
 * Destroys live firmware state and files. Use only disposable test RAM.
 * The marker baseline is complete at as3000_mark_ram_handoff, before SmallROM
 * executes; the upload/call itself also writes RAM. D0=-1 on rejection, with
 * no RAM writes. Clobbers D0, D1, A0, SR and (on success) SP.
 * Masks interrupts while painting; handoff SR=0x2700 matches reset entry.
 * This is a software reset-entry jump, not a hardware peripheral reset or a
 * forced updater selection: SmallROM may subsequently hand off to MainROM.
 * RAM below 0x400 (including vectors and this code) is left unchanged.
 *
 * Reproduce without accessing a device (outputs are disposable):
 *   m68k-linux-gnu-as -m68000 -o /tmp/as3000-mark-ram.o as3000-mark-ram.S
 *   m68k-linux-gnu-ld -Ttext=0 -e as3000_mark_ram \
 *       -o /tmp/as3000-mark-ram.elf /tmp/as3000-mark-ram.o
 *   m68k-linux-gnu-objdump -d /tmp/as3000-mark-ram.elf
 *   m68k-linux-gnu-objcopy -O binary /tmp/as3000-mark-ram.elf /tmp/as3000-mark-ram.bin
 * Binary has zero padding before 0x200; loading the entire binary at zero
 * overwrites vectors. Insert only [as3000_mark_ram,as3000_mark_ram_end) into
 * an existing payload at offset 0x200 if vectors must be preserved.
 */
        .text
        .equ RAM_BEGIN,0x400
        .equ RAM_END,0x40000
        .equ SMALLROM_VECTORS,0x400000
        .org 8,0
        .long as3000_mark_ram
        .org 0x200,0
        .globl as3000_mark_ram,as3000_mark_ram_handoff,as3000_mark_ram_end
as3000_mark_ram:
        move.w  %sr,%d1
        btst    #13,%d1
        beq.s   .Lreject
        btst    #15,%d1
        bne.s   .Lreject
        ori.w   #0x0700,%sr
        movea.l #RAM_BEGIN,%a0
.Lpaint:
        move.w  #0xdead,(%a0)+
        cmpa.l  #RAM_END,%a0
        bcs.s   .Lpaint
as3000_mark_ram_handoff:
        move.w  #0x2700,%sr
        movea.l SMALLROM_VECTORS+4,%a0
        movea.l SMALLROM_VECTORS,%sp
        jmp     (%a0)
.Lreject:
        moveq   #-1,%d0
        rts
as3000_mark_ram_end:
        .if (as3000_mark_ram_end-as3000_mark_ram) > 0x200
        .error "RAM marker overlaps the region it paints"
        .endif
        .org 0x400,0
