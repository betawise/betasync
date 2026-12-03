/* AS3000 SmallROM 3.01 only. LCD must already be initialized.
 * Writes '*' at upper-left using private ROM LCD writer 0x40088c.
 * Requires supervisor mode and a valid even stack with an RTS return address.
 * Clobbers D0, D1, A0 and condition codes; leaves LCD address counter advanced.
 * Arguments to writer: byte value, command flag, busy-wait flag, controller flag.
 */
        .text
        .globl marker
marker:
        pea     1.w                  /* first controller */
        pea     1.w                  /* wait until ready */
        pea     1.w                  /* command */
        pea     0x80.w               /* DDRAM address zero */
        jsr     0x40088c
        move.l  #0x2a,(%sp)          /* '*' */
        clr.l   4(%sp)               /* data, rather than command */
        jsr     0x40088c
        lea     16(%sp),%sp
        rts
