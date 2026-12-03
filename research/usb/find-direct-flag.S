/* MC68VZ328 / plain 68000 bus-error handler, GNU assembler, no calls.
 * Entry: A0 = readable ROM start, A1 = exclusive end (both even).
 * Requires the ordinary 14-byte 68000 bus-error frame on SSP:
 *   +0 special status, +2 access address, +6 instruction register,
 *   +8 saved SR, +10 saved PC.
 * Saved PC must point into the readable copied erase worker, at/before its
 * timeout constant. Epilogue scans the next 64 bytes for 000F4240 followed
 * by BNE.S, optionally with ADD.L D3,D1 between them. It redirects saved PC
 * to that BNE and sets saved Z, entering the native timeout cleanup.
 * No match leaves the frame unchanged; this does not repair arbitrary faults.
 * On a unique signature, arms an instruction-read ICE bus breakpoint at the
 * actual MOVE.B opcode. No USB RAM writes. Failure leaves ICE untouched.
 * All interrupted registers preserved; saved SR changes only by setting Z.
 * ICEMACR retains the discovered instruction address (RAM operand at +2).
 * Requires an installed level-7 handler and EMUIRQ unmasked. Takes over ICE.
 * Level-7 handler must clear CEN and acknowledge BBIRQ for one-shot use.
 * ROM must already be mapped; nested faults during scanning are unsupported.
 * ICE register layout is for VZ328; other DragonBall models need review.
 */
        .text
        .balign 2
        .globl find_direct_flag
        .type find_direct_flag,@function
find_direct_flag:
        movem.l %d0-%d3/%a0-%a4,-(%sp)
        move.l  %a0,%d1
        move.l  %a1,%d2
        or.l    %d2,%d1
        btst    #0,%d1
        bne.s   .Lfail
        cmpa.l  %a0,%a1
        bcs.s   .Lfail
        move.l  %a1,%d1
        sub.l   %a0,%d1
        cmpi.l  #28,%d1
        bcs.s   .Lfail
        suba.l  #28,%a1             /* final candidate, including full signature */
        moveq   #0,%d3             /* match count */
.Lscan:
        /* Include MOVEQ #0,D0, ensuring the CMP.L uses a zero-extended byte. */
        cmpi.l  #0x70001039,(%a0)
        bne.s   .Lnext
        cmpi.l  #0x08800004,8(%a0)
        bne.s   .Lnext
        cmpi.l  #0x7201b081,12(%a0)
        bne.s   .Lnext
        cmpi.w  #0x6600,16(%a0)    /* BNE.W, displacement is variable */
        bne.s   .Lnext
        cmpi.l  #0x13fc0001,20(%a0)
        bne.s   .Lnext
        move.l  4(%a0),%d1
        cmp.l   24(%a0),%d1        /* both operands must name the same byte */
        bne.s   .Lnext
        cmpi.l  #0x400,%d1         /* exclude vectors / unsupported RAM */
        bcs.s   .Lnext
        cmpi.l  #0x80000,%d1
        bcc.s   .Lnext
        tst.l   %d3
        bne.s   .Lambiguous
        moveq   #1,%d3
        lea     2(%a0),%a2         /* actual MOVE.B opcode, no PC adjustment */
.Lnext:
        addq.l  #2,%a0
        cmpa.l  %a1,%a0
        bls.s   .Lscan
        move.l  %d3,%d0
        beq.s   .Lfail
        bra.s   .Larm
.Lambiguous:
.Lfail:
        bra.s   .Lreturn
.Larm:
        ori.w   #0x0700,%sr         /* mask ordinary IRQs during setup */
        move.w  #0x0048,0xfffffd0c  /* SWEN,HMDIS; comparator/interrupt off */
        move.l  %a2,0xfffffd00      /* ICEMACR: actual read instruction */
        clr.l   0xfffffd04          /* ICEMAMR: exact address */
        move.w  #3,0xfffffd08       /* ICEMCCR: read + instruction cycle */
        clr.w   0xfffffd0a          /* ICEMCMR: compare both RW and PD */
        move.w  #4,0xfffffd0e       /* ICEMSR: acknowledge stale BBIRQ only */
        move.w  #0x005d,0xfffffd0c  /* SWEN,BBIEN,HMDIS,SB,CEN; PBEN=0 */
.Lreturn:
        /* Nine saved registers = 36 bytes; original bus frame follows.
         * Saved SR = SP+44, saved PC = SP+46. Search independent of ROM-scan
         * success so a failed discovery can still abort the erase operation.
         * Caller must ensure these 64 bytes are readable worker RAM.
         */
        movea.l 46(%sp),%a0
        move.l  %a0,%d0
        btst    #0,%d0
        bne.s   .Lrestore
        moveq   #28,%d2            /* candidate offsets 0..56, step 2 */
.Ltimeout_scan:
        cmpi.l  #0x000f4240,(%a0)
        bne.s   .Ltimeout_next
        lea     4(%a0),%a1
        cmpi.w  #0xd283,(%a1)      /* optional ADD.L D3,D1 (Intel) */
        bne.s   .Ltimeout_branch
        addq.l  #2,%a1
.Ltimeout_branch:
        move.w  (%a1),%d0
        move.w  %d0,%d1
        andi.w  #0xff00,%d1
        cmpi.w  #0x6600,%d1        /* BNE */
        bne.s   .Ltimeout_next
        tst.b   %d0               /* zero denotes word displacement */
        beq.s   .Ltimeout_next
        move.l  %a1,46(%sp)
        ori.w   #4,44(%sp)         /* saved Z=1: BNE falls through */
        bra.s   .Lrestore
.Ltimeout_next:
        addq.l  #2,%a0
        dbra    %d2,.Ltimeout_scan
.Lrestore:
        movem.l (%sp)+,%d0-%d3/%a0-%a4
        addq.l  #8,%sp             /* discard bus-error-only frame fields */
        rte                        /* restore saved SR and continuation PC */
        /* Two unused padding bytes today; backward .org fails if code grows
         * beyond the 256-byte budget. No execution falls through RTE. */
        .org find_direct_flag+256,0
        .size find_direct_flag,.-find_direct_flag
        .section .note.GNU-stack,"",@progbits
