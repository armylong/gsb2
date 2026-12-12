/* tide_crc.c — CRC32 (IEEE 802.3), 表占用 1KB, 增量式可流式计算 */
#include "tide_crc.h"

static uint32_t crc_table[256];
static int crc_table_ready = 0;

static void crc_init_table(void) {
    for (uint32_t i = 0; i < 256; i++) {
        uint32_t c = i;
        for (int k = 0; k < 8; k++)
            c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
        crc_table[i] = c;
    }
    crc_table_ready = 1;
}

uint32_t tide_crc32_update(uint32_t crc, const void *data, size_t len) {
    if (!crc_table_ready)
        crc_init_table();
    const uint8_t *p = (const uint8_t *)data;
    crc = ~crc;
    while (len--)
        crc = crc_table[(crc ^ *p++) & 0xFFu] ^ (crc >> 8);
    return ~crc;
}

uint32_t tide_crc32(const void *data, size_t len) {
    return tide_crc32_update(0, data, len);
}
