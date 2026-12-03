/* MC68VZ328 dedicated ICE bus-break interrupt handler, plain 68000.
 * Requires the ordinary six-byte IRQ frame and the scanner's validated
 * MOVE.B abs.l,D0 instruction address in ICEMACR. Other level-7 sources must
 * be dispatched elsewhere or disabled; this entry assumes our BBIRQ.
 * Disable comparator, acknowledge BBIRQ, assign mode=1 and D0=1, then RTE.
 * A0 and all other registers preserved. Saved PC and SR left untouched.
 * No controller reset, instruction replay, PC recording or timing checks.
 */
        .text
        .balign 2
        .globl direct_usb_ice_handler
        .type direct_usb_ice_handler,@function
direct_usb_ice_handler:
        move.l  %a0,-(%sp)
        andi.w  #0xfffe,0xfffffd0c  /* ICEMCR.CEN=0: one shot */
        move.w  #4,0xfffffd0e       /* acknowledge BBIRQ (write one to clear) */
        movea.l 0xfffffd00,%a0      /* ICEMACR: matched MOVE.B instruction */
        movea.l 2(%a0),%a0         /* its absolute RAM operand */
        move.b  #1,(%a0)           /* exact direct-mode state, not OR */
        movea.l (%sp)+,%a0
        moveq   #1,%d0             /* supply the loaded value */
        rte                        /* saved PC and SR unchanged */
        .size direct_usb_ice_handler,.-direct_usb_ice_handler
        .section .note.GNU-stack,"",@progbits
