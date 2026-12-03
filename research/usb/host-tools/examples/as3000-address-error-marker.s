/* AS3000 MC68328/68000 address-error frame only; same SmallROM as marker.s.
 * Inline LCD marker, with D0/D1/A0 preservation and 8-byte extended-frame removal.
 * Returns to the stacked PC unchanged: does NOT repair or skip a fault.
 * Requires initialized LCD and a valid supervisor stack.
 */
        .text
        .globl handler
handler:
        movem.l %d0-%d1/%a0,-(%sp)
        pea     1.w
        pea     1.w
        pea     1.w
        pea     0x80.w
        jsr     0x40088c
        move.l  #0x2a,(%sp)
        clr.l   4(%sp)
        jsr     0x40088c
        lea     16(%sp),%sp
        movem.l (%sp)+,%d0-%d1/%a0
        addq.l  #8,%sp
        rte
