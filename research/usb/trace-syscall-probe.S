/* Test-only trace observer at 0x300. No screen or device I/O. */
.text
.globl trace_probe
trace_probe:
 movem.l %d0/%a0,-(%sp)
 addq.l #1,0x380
 move.l 10(%sp),%d0
 move.l %d0,0x384
 move.w 8(%sp),0x388
 movem.l (%sp)+,%d0/%a0
 rte
.section .note.GNU-stack,"",@progbits
