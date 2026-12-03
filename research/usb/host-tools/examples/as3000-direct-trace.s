/* Experimental AS3000 SmallROM -> main-ROM direct USB bootstrap.
 * Entry: 68000 bus/address exception handler, supervisor mode, 14-byte frame.
 * Source: uploaded writable RAM, even address, outside 0x200..0x3ff.
 * Profile: SmallROM SHA256 479adbe2f873da053046a749f95d2c86eeada23df442237a613b09e9780fd874.
 * Main-ROM scan range is AS3000-specific. This is NOT a generic Neo payload.
 * No NOR commands, hardware RESET instruction, or direct mode-global writes.
 * On a unique match, copy resident code to 0x200, install vector 9, request
 * SmallROM software restart, and set T in the interrupted context's saved SR.
 * On no/ambiguous match, return without installing or requesting restart.
 * installer_status (in the uploaded image): 1=armed, 2=no match, 3=ambiguous.
 * Existing T must be clear; original vector 9 is restored on the one-shot hit.
 * Never retain an active trace across a hardware/watchdog reset (which clears T).
 */
        .text
        .balign 2
        .globl bootstrap, resident, resident_end, trace_handler
        .globl trace_pc, old_trace_vector, installer_status
        .equ RESIDENT_BASE, 0x200
        .equ TRACE_VECTOR, 0x24
        .equ RESTART_FLAG, 0x1c96
        .equ ROM_BEGIN, 0x4c0000
        .equ ROM_END, 0x500000

bootstrap:
        movem.l %d0-%d3/%a0-%a3,-(%sp) /* 32 bytes; saved SR now SP+40 */
        lea     installer_status(%pc),%a3
        move.w  #2,(%a3)
        moveq   #0,%d3               /* match count */
        movea.l #ROM_BEGIN,%a0
        movea.l #ROM_END-28,%a1      /* final legal candidate */
scan:
        /* MOVEQ #0,D0; MOVE.B abs.l,D0; BCLR #4,D0;
         * MOVEQ #1,D1; CMP.L D1,D0; BNE.W ...;
         * MOVE.B #1,the_same_abs.l
         */
        cmpi.l  #0x70001039,(%a0)
        bne.s   next
        cmpi.l  #0x08800004,8(%a0)
        bne.s   next
        cmpi.l  #0x7201b081,12(%a0)
        bne.s   next
        cmpi.w  #0x6600,16(%a0)
        bne.s   next
        cmpi.l  #0x13fc0001,20(%a0)
        bne.s   next
        move.l  4(%a0),%d0
        cmp.l   24(%a0),%d0
        bne.s   next
        /* The matching byte must be in AS3000 SRAM, outside the vector page. */
        cmpi.l  #0x418,%d0
        bcs.s   next
        cmpi.l  #0x40000,%d0
        bcc.s   next
        addq.l  #1,%d3
        lea     16(%a0),%a2         /* stacked PC immediately before BNE */
next:
        addq.l  #2,%a0
        cmpa.l  %a1,%a0
        bls.s   scan
        tst.l   %d3
        beq.s   return_fault
        move.w  #3,(%a3)
        cmpi.l  #1,%d3
        bne.s   return_fault
        lea     trace_pc(%pc),%a0
        move.l  %a2,(%a0)
        lea     old_trace_vector(%pc),%a0
        move.l  TRACE_VECTOR.w,(%a0)
        lea     resident(%pc),%a0
        movea.l #RESIDENT_BASE,%a1
        move.w  #resident_end-resident-1,%d0
copy:
        move.b  (%a0)+,(%a1)+
        dbra    %d0,copy
        move.l  #RESIDENT_BASE+trace_handler-resident,TRACE_VECTOR.w
        move.w  #1,(%a3)
        move.b  #1,RESTART_FLAG.w   /* handled after current packet returns */
        ori.w   #0x8000,40(%sp)    /* RTE resumes with tracing enabled */
return_fault:
        movem.l (%sp)+,%d0-%d3/%a0-%a3
        addq.l  #8,%sp             /* bus/address frame only */
        rte
installer_status:
        .word   0

        .balign 2
resident:
trace_handler:
        /* Trace has the ordinary 6-byte frame: SR at 0, PC at 2. */
        move.l  %a0,-(%sp)
        movea.l trace_pc(%pc),%a0
        cmpa.l  6(%sp),%a0
        bne.s   trace_return
        andi.w  #0x7fff,4(%sp)     /* remove T from saved SR */
        ori.w   #4,4(%sp)          /* set only Z among the condition codes */
        move.l  old_trace_vector(%pc),TRACE_VECTOR.w
trace_return:
        movea.l (%sp)+,%a0
        rte
trace_pc:
        .long   0
old_trace_vector:
        .long   0
resident_end:
        .if resident_end-resident > 0x200
        .error "resident exceeds reserved vector-page tail"
        .endif
