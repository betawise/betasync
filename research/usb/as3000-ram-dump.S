/* SmallROM RAM dump continuation, plain 68000.
 * Bus/address entry expects the 14-byte 68000 group-0 exception frame.
 * RTE restores SR and redirects PC; no assumption about the saved fault PC.
 * Find the dispatcher dynamically from its erase-wrapper call's self-pointer,
 * four-byte unique ROM signature and structural stack checks.
 * Scan at most 512 bytes, on word boundaries, within the current 64 KiB RAM
 * bank. Require exactly one match; no match/ambiguity stops without a reply.
 * Shared frame ABI verified against all three available SmallROM images;
 * this is not an arbitrary-ROM unwinder. Direct as3000_ram_dump entry still
 * requires SP at the validated dispatcher frame (16 locals + 24 saved regs).
 * ROM reset SSP selects AS3000 256 KiB or Neo 512 KiB bounds and dump size.
 * RAM[0..7] holds the detected byte count and RAMD tag in the upload area.
 * No protocol setup, USB loop, or installation code.
 */
/* Tests rebind these absolute operands without changing the instructions. */
#ifndef RAM_DUMP_ROM_BASE
#define RAM_DUMP_ROM_BASE 0x400000
#endif
#ifndef RAM_DUMP_SIZE_SLOT
#define RAM_DUMP_SIZE_SLOT 0
#endif
        .text
        .balign 2
        .globl as3000_ram_dump_bus_error
        .type as3000_ram_dump_bus_error,@function
        .long 0                 /* filled with RAM size before streaming */
        .ascii "RAMD"           /* size marker, part of the raw RAM image */
        .long as3000_ram_dump_bus_error
as3000_ram_dump_bus_error:
        move.l  %a0,-(%sp)
        lea     .Lbus_resume(%pc),%a0
        move.l  %a0,14(%sp)
        movea.l (%sp)+,%a0
        addq.l  #8,%sp
        rte
.Lbus_resume:
        bset    #7,0xfffff110      /* skipped worker write-protect cleanup */
        .globl as3000_ram_dump_find_frame
as3000_ram_dump_find_frame:
        movem.l %d0-%d1/%a0-%a3,-(%sp)
        /* Reviewed ROMs initialize SSP sixteen bytes below physical RAM end. */
        move.l  RAM_DUMP_ROM_BASE,%d1
        addi.l  #16,%d1
        cmpi.l  #0x40000,%d1
        beq     .Lsize_known
        cmpi.l  #0x80000,%d1
        bne     .Lreject
.Lsize_known:
        lea     24(%sp),%a1       /* pre-search SP, above exception frame */
        move.l  %a1,%d0
        btst    #0,%d0
        bne     .Lreject
        cmpi.l  #0x400,%d0
        bcs     .Lreject
        cmp.l   %d1,%d0
        bcc     .Lreject
        subq.l  #8,%d1           /* last valid length/cursor output pair */
        /* Never probe beyond this known RAM bank, including candidate args. */
        andi.l  #0xffff0000,%d0
        addi.l  #0x10000-80,%d0
        movea.l %d0,%a2
        lea     512(%a1),%a0
        cmpa.l  %a0,%a2
        bls     .Lbounded
        movea.l %a0,%a2
.Lbounded:
        suba.l  %a3,%a3           /* unique match, initially none */
.Lscan:
        cmpa.l  %a2,%a1
        bcc     .Lscanned
        move.l  (%a1),%d0         /* possible erase-wrapper return PC */
        btst    #0,%d0
        bne     .Lnext
        cmpi.l  #0x400010,%d0
        bcs     .Lnext
        cmpi.l  #0x410000,%d0
        bcc     .Lnext
        movea.l %d0,%a0
        cmpi.l  #0x48572f0e,-16(%a0) /* PEA (SP); MOVE.L A6,-(SP) */
        bne     .Lnext
        lea     20(%a1),%a0      /* dispatcher SP before argument pushes */
        cmpa.l  16(%a1),%a0      /* PEA (SP) must point here exactly */
        bne     .Lnext
        move.l  56(%a0),%d0      /* response-length output */
        btst    #0,%d0
        bne     .Lnext
        cmpi.l  #0x400,%d0
        bcs     .Lnext
        cmp.l   %d1,%d0          /* output + cursor fit this device's RAM */
        bhi     .Lnext
        cmp.l   32(%a0),%d0      /* caller's saved A4 is the same output */
        bne     .Lnext
        move.l  40(%a0),%d0      /* dispatcher's own caller return PC */
        btst    #0,%d0
        bne     .Lnext
        cmpi.l  #0x400000,%d0
        bcs     .Lnext
        cmpi.l  #0x410000,%d0
        bcc     .Lnext
        move.l  %a3,%d0
        bne     .Lreject         /* second validated match is ambiguous */
        lea     20(%a1),%a3
.Lnext:
        addq.l  #2,%a1
        bra     .Lscan
.Lscanned:
        move.l  %a3,%d0
        beq     .Lreject
        move.l  %a3,8(%sp)      /* A0 is scratch; restore other registers */
        movem.l (%sp)+,%d0-%d1/%a0-%a3
        movea.l %a0,%sp
        bra     .Ldump
.Lreject:
        movem.l (%sp)+,%d0-%d1/%a0-%a3
        .globl as3000_ram_dump_failed
as3000_ram_dump_failed:
.Lfailed:
        stop    #0x2700          /* no guessed unwind, USB reply, or retry */
        bra     .Lfailed
        .size as3000_ram_dump_bus_error,.-as3000_ram_dump_bus_error
        .globl as3000_ram_dump
        .type as3000_ram_dump,@function
as3000_ram_dump:
.Ldump:
        movea.l 56(%sp),%a0
        move.l  RAM_DUMP_ROM_BASE,(%a0)
        addi.l  #16,(%a0)         /* physical RAM end = response byte count */
        move.l  (%a0),RAM_DUMP_SIZE_SLOT /* first raw packet tells host size */
        clr.l   4(%a0)           /* adjacent stock IN cursor, all three ROMs */
        lea     16(%sp),%sp
        movem.l (%sp)+,%d2/%d7/%a2-%a4/%a6
        rts                      /* actual caller, no absolute ROM jump */
        .size as3000_ram_dump,.-as3000_ram_dump
        .section .note.GNU-stack,"",@progbits
