/*
 * crc32.c — CRC-32/ISO-HDLC（多项式 0xEDB88320 反射，与 zlib/PNG 一致）
 *
 * 流式约定：running 为内部寄存器，初值 0xFFFFFFFF；
 * 最终 CRC = running ^ 0xFFFFFFFF。
 */
#include "ruga_internal.h"

static uint32_t crc_table[256];
static int      crc_table_ready = 0;

static void crc_init(void) {
    for (uint32_t i = 0; i < 256; ++i) {
        uint32_t c = i;
        for (int k = 0; k < 8; ++k)
            c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
        crc_table[i] = c;
    }
    crc_table_ready = 1;
}

uint32_t ruga_crc32_stream(uint32_t running, const void *data, size_t len) {
    if (!crc_table_ready) crc_init();
    const uint8_t *p = (const uint8_t *)data;
    for (size_t i = 0; i < len; ++i)
        running = crc_table[(running ^ p[i]) & 0xffu] ^ (running >> 8);
    return running;
}

uint32_t ruga_crc32(const void *data, size_t len) {
    uint32_t r = ruga_crc32_stream(0xffffffffu, data, len);
    return r ^ 0xffffffffu;
}
