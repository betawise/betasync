/* RAM-only trace startup bridge, GNU plain-68000 assembler, linked at zero.
 * Full 0x400-byte upload supported; vector 8 enters the bus-error bridge.
 * Bus-error entry needs no register inputs. Its 14-byte frame must name a
 * readable erase-worker continuation with the timeout marker in the next 64 B.
 * Stage 1 follows execution out of SmallROM (400000..408000), validates the
 * entered main image's header, and discovers the USB mode byte and its clear.
 * Stage 2 bridges A-lines with traced stock dispatch, sets mode immediately
 * after that clear, clears saved T and restores vector 9. No ICE hardware is used.
 * Supported layouts: the three reviewed AS3000/Neo main and SmallROM images.
 * No ROM writes. No nested faults, existing trace, or hardware resets supported.
 * Requires stock A-line dispatch to discard its ordinary six-byte frame.
 * Persistent stage-2 tracing is intentionally unbounded until the USB hook.
 * Both trace stages record the exception frame's saved PC at 0x3FC..0x3FF
 * (big-endian longword). This is the next PC, not the preceding instruction.
 */
        .text
        .globl direct_usb_image_start, resident_start, resident_end
direct_usb_image_start:
        .globl find_direct_flag, direct_usb_discover, direct_usb_trace_handler
        .globl trace_pc, trace_mode, old_trace_vector
        .globl trace_budget, last_trace_pc, direct_usb_discover_return
        .globl direct_usb_discover_full_return, direct_usb_trace_return
        .equ TRACE_VECTOR,0x24
        .equ SMALL_BEGIN,0x400000
        .equ SMALL_END,0x408000
        .org 8,0
        .long find_direct_flag
        .org 0x200,0
resident_start:
find_direct_flag:
        movem.l %d0-%d2/%a0-%a1,-(%sp) /* saved SR +28, PC +30 */
        btst    #7,28(%sp)         /* leave an existing tracer alone */
        bne.s   .Lbus_restore
        movea.l 30(%sp),%a0
        move.l  %a0,%d0
        btst    #0,%d0
        bne.s   .Lbus_restore
        moveq   #28,%d2           /* offsets 0..56; at most 64 readable bytes */
.Ltimeout:
        cmpi.l  #1000000,(%a0)
        bne.s   .Ltimeout_next
        lea     4(%a0),%a1
        cmpi.w  #0xd283,(%a1)     /* optional Intel ADD.L D3,D1 */
        bne.s   .Lbranch
        addq.l  #2,%a1
.Lbranch:
        cmpi.b  #0x66,(%a1)
        bne.s   .Ltimeout_next
        tst.b   1(%a1)
        beq.s   .Ltimeout_next
        move.l  %a1,30(%sp)
        ori.w   #0x8004,28(%sp)   /* BNE falls through; start CPU tracing */
        lea     old_trace_vector(%pc),%a0
        move.l  TRACE_VECTOR.w,(%a0)+
        move.l  #0x100000,(%a0)   /* bounded discovery trace count */
        move.l  #direct_usb_discover,TRACE_VECTOR.w
        bra.s   .Lbus_restore
.Ltimeout_next:
        addq.l  #2,%a0
        dbra    %d2,.Ltimeout
.Lbus_restore:
        movem.l (%sp)+,%d0-%d2/%a0-%a1
        addq.l  #8,%sp
        rte

/* Common discovery path uses no guest registers. The exception frame itself
 * supplies the next PC; only a plausible header needs the eight-register save.
 * RTE restores the interrupted CCR, so these tests may freely change live flags.
 */
direct_usb_discover:
        move.l  2(%sp),0x3fc.w
        subq.l  #1,trace_budget.w
        beq.w   .Ldiscover_abort
        cmpi.l  #SMALL_END,2(%sp)
        bcs.s   .Ldiscover_fast_return
        cmpi.l  #0x600000,2(%sp)
        bcc.w   .Ldiscover_abort
        /* PC bytes +4..+5 are its low word. A zero high byte means
         * the PC is in this 64 KiB block's first 256 bytes. */
        tst.b   4(%sp)
        bne.s   .Ldiscover_fast_return
        bra.s   .Ldiscover_header_candidate
direct_usb_discover_return:
.Ldiscover_fast_return:
        rte
.Ldiscover_header_candidate:
        movem.l %d0-%d3/%a0-%a3,-(%sp) /* saved SR +32, PC +34 */
        move.l  34(%sp),%d0
        clr.w   %d0
        movea.l %d0,%a0
        moveq   #-1,%d2
        cmp.l   (%a0),%d2
        bne.w   .Ldiscover_return
.Lheader:
        cmp.l   0x50(%a0),%d0     /* first segment's destination is this header */
        bne.w   .Labort
        move.l  0x54(%a0),%d1
        cmpi.l  #0x40000,%d1
        beq.s   .Llength_ok
        cmpi.l  #0x60000,%d1
        bne.w   .Labort
.Llength_ok:
        add.l   %d0,%d1
        /* Supported SmallROM reset SSP distinguishes the 256 KiB SRAM model.
         * This is a layout guard, not generic flash-capacity discovery.
         */
        move.l  SMALL_BEGIN,%d2
        andi.l  #0x40000,%d2
        lsl.l   #2,%d2
        addi.l  #0x500000,%d2
        cmp.l   %d2,%d1
        bhi.w   .Labort
        movea.l %d1,%a1
        suba.l  #28,%a1
        moveq   #0,%d3            /* bit 0 USB signature, bit 1 mode clear */
.Lscan:
        cmpi.l  #0x70001039,(%a0)
        bne.s   .Lnext
        cmpi.l  #0x08800004,8(%a0)
        bne.s   .Lnext
        cmpi.l  #0x7201b081,12(%a0)
        bne.s   .Lnext
        cmpi.w  #0x6600,16(%a0)
        bne.s   .Lnext
        cmpi.l  #0x13fc0001,20(%a0)
        bne.s   .Lnext
        move.l  4(%a0),%d0
        cmp.l   24(%a0),%d0
        bne.s   .Lnext
        cmpi.l  #0x400,%d0
        bcs.s   .Lnext
        cmpi.l  #0x40000,%d0      /* shared minimum SRAM extent */
        bcc.s   .Lnext
        bset    #0,%d3
        bne.w   .Labort           /* reject ambiguous mode signatures */
        movea.l %d0,%a2           /* mode byte, independently of the hook PC */
        movea.l %a0,%a3           /* limit the clear search to before this loop */
.Lnext:
        addq.l  #2,%a0
        cmpa.l  %a1,%a0
        bls.w   .Lscan
        tst.b   %d3
        beq.s   .Labort
        /* The clear precedes the load signature, so find it in a second pass.
         * Require exactly one preceding CLR.B abs.l targeting the mode byte;
         * the later direct-session cleanup also clears it and is not our hook.
         */
        move.l  34(%sp),%d0
        clr.w   %d0
        movea.l %d0,%a0
        movea.l %a3,%a1
.Lclear_scan:
        cmpi.w  #0x4239,(%a0)
        bne.s   .Lclear_next
        cmpa.l  2(%a0),%a2
        bne.s   .Lclear_next
        bset    #1,%d3
        bne.s   .Labort
        lea     6(%a0),%a3        /* trace frame after CLR, before USB reconnect */
.Lclear_next:
        addq.l  #2,%a0
        cmpa.l  %a1,%a0
        bls.s   .Lclear_scan
        subq.b  #3,%d3
        bne.s   .Labort
        lea     trace_pc(%pc),%a0
        move.l  %a3,(%a0)+
        move.l  %a2,(%a0)
        move.l  #direct_usb_trace_handler,TRACE_VECTOR.w
.Ldiscover_return:
        movem.l (%sp)+,%d0-%d3/%a0-%a3
direct_usb_discover_full_return:
        rte
.Labort:
        movem.l (%sp)+,%d0-%d3/%a0-%a3
.Ldiscover_abort:
        bclr    #7,(%sp)
        move.l  old_trace_vector(%pc),TRACE_VECTOR.w
        bra.w   .Ldiscover_fast_return

direct_usb_trace_handler:
        move.l  %a0,-(%sp)
        movea.l 6(%sp),%a0
        move.l  %a0,0x3fc.w
        cmpa.l  trace_pc(%pc),%a0
        beq.s   .Lhit
        /* STOP or an SR restore may clear saved T. Keep stage 2 active
         * until the USB hook; leave all other saved SR bits unchanged.
         */
        ori.w   #0x8000,4(%sp)
        /* A-line entry clears T. Instead RTE into the stock dispatcher with
         * T set and the ORIGINAL trace frame beneath the new RTE frame.
         * It sees precisely the SR/PC frame an A-line would have supplied,
         * then discards it normally. No syscall decode or PC increment here.
         */
        cmpi.w  #0xa000,(%a0)
        bcs.s   .Ltrace_return
        cmpi.w  #0xb000,(%a0)
        bcc.s   .Ltrace_return
        movea.l (%sp)+,%a0
        subq.l  #6,%sp
        move.w  6(%sp),(%sp)
        move.l  0x28.w,2(%sp)
        rte
.Lhit:
        movea.l trace_mode(%pc),%a0
        move.b  #1,(%a0)
        andi.w  #0x7fff,4(%sp)
        move.l  old_trace_vector(%pc),TRACE_VECTOR.w
.Ltrace_return:
        movea.l (%sp)+,%a0
direct_usb_trace_return:
        rte

trace_pc:        .long 0
trace_mode:      .long 0
old_trace_vector:.long 0
trace_budget:    .long 0
        .org 0x3fc,0
last_trace_pc:   .long 0
resident_end:
        .org 0x400,0
        .globl direct_usb_image_end
direct_usb_image_end:
        .section .note.GNU-stack,"",@progbits
