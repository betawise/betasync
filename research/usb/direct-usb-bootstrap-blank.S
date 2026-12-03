/* Blank-interval fast-path candidate; GNU plain-68000 assembly, linked at zero.
 * Compared with direct-usb-bootstrap.S, the ordinary stage-2 trace path saves
 * no registers. It interposes vector 10 and restores the stock pointer on exit.
 * Resident origin is 120 (above the reviewed used vector range through 11F).
 * Mutable code: hook PC immediate and ownership-check word patched to RTE.
 * Stage 1 steps over the reviewed SmallROM LCD initializer with an RTS
 * trampoline, and executes the exact restart RAM-clear loop without tracing.
 * Both optimizations retain the firmware work and preserve returned state.
 * On first A-line dispatch, stage 2 stops polling vector ownership: the
 * reviewed startup has completed vector registration by then. Later direct
 * vector replacement is unsupported; keep the older candidate for that case.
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
        .globl direct_usb_aline_handler, old_aline_vector, resident_code_end
        .globl direct_usb_aline_return, trace_owner_check
        .globl skip_return_pc, direct_usb_skip_return, direct_usb_clear_return
        .globl direct_usb_skip_call_return, direct_usb_skip_resume_return
        .equ TRACE_VECTOR,0x24
        .equ SMALL_BEGIN,0x400000
        .equ SMALL_END,0x408000
        .org 8,0
        .long find_direct_flag
        .org 0x120,0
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
        cmpa.w  #0x418,%a4
        bne.s   .Ldiscover_classify
.Ltry_fast_clear:
        movem.l %d0/%a0,-(%sp)
        movea.l 10(%sp),%a0
        cmpa.l  #SMALL_BEGIN,%a0
        bcs.s   .Lclear_not_native
        cmpa.l  #SMALL_END,%a0
        bcc.s   .Lclear_not_native
        cmpi.l  #0x429cb9fc,(%a0)
        bne.s   .Lclear_not_native
        cmpi.w  #0x65f6,8(%a0)
        bne.s   .Lclear_not_native
        move.l  SMALL_BEGIN,%d0
        subi.l  #0x10000,%d0
        cmp.l   4(%a0),%d0
        bne.s   .Lclear_not_native
.Lnative_clear:
        clr.l   (%a4)+
        cmpa.l  %d0,%a4
        bcs.s   .Lnative_clear
        lea     10(%a0),%a0
        move.l  %a0,10(%sp)
        andi.w  #0xfff0,8(%sp)
        ori.w   #4,8(%sp)       /* final CMPA: Z=1, NVC=0; preserve X */
        movem.l (%sp)+,%d0/%a0
direct_usb_clear_return:
        rte
.Lclear_not_native:
        movem.l (%sp)+,%d0/%a0
.Ldiscover_classify:
        cmpi.l  #SMALL_END,2(%sp)
        bcc.s   .Ldiscover_main_range
        cmpi.w  #0x40,2(%sp)
        bne.s   .Ldiscover_fast_return
        cmpi.w  #0x644,4(%sp)
        beq.w   .Lskip_lcd
        cmpi.w  #0x7c0,4(%sp)
        beq.w   .Lskip_lcd
direct_usb_discover_return:
.Ldiscover_fast_return:
        rte
.Ldiscover_main_range:
        cmpi.l  #0x600000,2(%sp)
        bcc.w   .Ldiscover_abort
        tst.b   4(%sp)
        bne.s   .Ldiscover_fast_return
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
        cmpi.w  #0x7000,(%a0)+
        bne.s   .Lscan_tail
        cmpi.w  #0x1039,(%a0)
        bne.s   .Lscan_tail
        subq.l  #2,%a0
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
.Lscan_tail:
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
        cmpi.w  #0x4239,(%a0)+
        bne.s   .Lclear_next
        cmpa.l  (%a0),%a2
        bne.s   .Lclear_next
        bset    #1,%d3
        bne.s   .Labort
        lea     4(%a0),%a3        /* A0 now points at CLR operand */
.Lclear_next:
        cmpa.l  %a1,%a0
        bls.s   .Lclear_scan
        subq.b  #3,%d3
        bne.s   .Labort
        move.l  %a3,trace_pc.w
        move.l  %a2,trace_mode.w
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

/* Register-free ordinary trace path. The compare immediate is patched once
 * by discovery while this handler is not executing. Plain 68000 has no I-cache.
 */
direct_usb_trace_handler:
        move.l  2(%sp),0x3fc.w
.Lhook_compare:
        cmpi.l  #0,0x3fc.w
        .set trace_pc,.Lhook_compare+2
        beq.s   .Lhit
        ori.w   #0x8000,(%sp)
        /* Reattach after stock ROM vector initialization/direct replacement.
         * Arbitrary third-party handlers that chain back into this wrapper
         * are outside the supported contract (recapturing one could cycle).
         */
trace_owner_check:
        cmpi.l  #direct_usb_aline_handler,0x28.w
        beq.s   .Ltrace_fast_return
        tst.l   0x28.w
        beq.s   .Ltrace_fast_return
        /* The ROM writes (A4=28), then immediately CMPIs the readback.
         * Let that compare execute before changing the vector again. Only
         * this rare maintenance path saves A0 or reads an opcode.
         */
        move.l  %a0,-(%sp)
        movea.l 6(%sp),%a0
        cmpi.w  #0x0c94,(%a0)
        beq.s   .Laline_maintenance_return
        move.l  0x28.w,old_aline_vector.w
        move.l  #direct_usb_aline_handler,0x28.w
.Laline_maintenance_return:
        movea.l (%sp)+,%a0
.Ltrace_fast_return:
direct_usb_trace_return:
        rte
.Lhit:
        move.l  %a0,-(%sp)
        movea.l trace_mode(%pc),%a0
        move.b  #1,(%a0)
        andi.w  #0x7fff,4(%sp)
        cmpi.l  #direct_usb_aline_handler,0x28.w
        bne.s   .Lrestore_trace
        move.l  old_aline_vector(%pc),0x28.w
.Lrestore_trace:
        move.l  old_trace_vector(%pc),TRACE_VECTOR.w
        movea.l (%sp)+,%a0
        rte

/* Hardware A-line entry already supplies the original six-byte frame.
 * RTE into the stock dispatcher with a copy of its saved SR, preserving T
 * rather than enabling tracing for callers that arrived with T clear.
 */
direct_usb_aline_handler:
        /* In the reviewed startup paths the first A-line is after the ROM's
         * final vector registration. Further ownership polling is redundant.
         */
        move.w  #0x4e73,trace_owner_check.w
        subq.l  #6,%sp
        move.w  6(%sp),(%sp)
        move.l  old_aline_vector(%pc),2(%sp)
direct_usb_aline_return:
        rte
/* Step over the reviewed SmallROM LCD initializer, not its work. On Neo,
 * 400644 also catches the stack-neutral GPIO tail (CLR.B, CLR.B, MOVEQ, RTS).
 * Its
 * original RTS returns here; restore returned flags/registers and rearm T.
 */
.Lskip_lcd:
        move.l  6(%sp),skip_return_pc.w
        move.l  #direct_usb_skip_return,6(%sp)
        andi.w  #0x7fff,(%sp)
direct_usb_skip_call_return:
        rte
direct_usb_skip_return:
        subq.l  #6,%sp
        move.w  %sr,(%sp)
        ori.w   #0x8000,(%sp)
        move.l  skip_return_pc(%pc),2(%sp)
direct_usb_skip_resume_return:
        rte

resident_code_end:
trace_mode:      .long 0
old_trace_vector:.long 0
trace_budget:    .long 0
old_aline_vector:.long 0
skip_return_pc:  .long 0
        .org 0x3fc,0
last_trace_pc:   .long 0
resident_end:
        .org 0x400,0
        .globl direct_usb_image_end
direct_usb_image_end:
        .section .note.GNU-stack,"",@progbits
