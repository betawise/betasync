/* Isolated original-ROM/stock-applet key paths; no cable or screen oracle. */
#include <stdint.h>
#define U8(a) (*(volatile uint8_t *)(a))
#define U16(a) (*(volatile uint16_t *)(a))
#define U32(a) (*(volatile uint32_t *)(a))
struct request { uint32_t length, input, capacity, produced, output; };
_Static_assert(sizeof(struct request) == 20, "firmware USB request ABI");
typedef void (*handler)(uint32_t, struct request *, volatile uint32_t *);
static const uint32_t messages[] = {0x3001e,0x3001f,0x3011e,0x3011f,0x3021e,0x3021f};

void probe(void)
{
    volatile uint32_t *r = (volatile uint32_t *)0x74000;
    uint32_t kind = U32(0x74040), count = 0;
    r[0] = 0; r[1] = 0; r[2] = 0;
    if (kind == 0) {
        for (uint32_t key = 0; key < 65536; ++key) {
            U16(0x5c90) = 1; U16(0x5c94) = 0; U16(0x5c96) = key;
            uint16_t got = ((uint16_t (*)(uint32_t))0x423068)(0);
            if (got != key || U16(0x5c90) || U16(0x5c94) != 1 ||
                U32(0x5d20) != key || U8(0x13cf9) || U32(0x35e2) != 1 ||
                U32(0x35ec) != 1) {
                r[1] = key; r[2] = got; return;
            }
            ++count;
        }
    } else {
        handler call = (handler)U32(0x74044);
        __asm__ volatile("move.l #0x6b000,%%a5" ::: "a5");
        struct request req;
        req.length=2; req.input=0x74100; req.capacity=1024;
        req.produced=0; req.output=0x75000;
        /* All high-byte combinations for U and Applets, down/up/busy/suspend. */
        for (uint32_t mi = 0; mi < 6; ++mi)
            for (uint32_t high = 0; high < 256; ++high)
                for (uint32_t which = 0; which < 2; ++which) {
                    uint16_t key = (high << 8) | (which ? 0x29 : 0x24);
                    if (mi & 1) key |= 0x80;
                    U16(0x74100) = key;
                    U32(0x74110) = 0xdeadbeef;
                    req.produced = 0;
                    call(messages[mi], &req, (volatile uint32_t *)0x74110);
                    uint32_t reply = U32(0x74110);
                    if (reply != (kind == 2 ? 1u : 0u) || req.produced ||
                        U8(0x13cf9) || U32(0x35e2) != 1 || U32(0x35ec) != 1) {
                        r[1] = key; r[2] = reply; r[3] = messages[mi]; return;
                    }
                    ++count;
                }
    }
    r[1] = count; r[0] = 0x50415353;
}
