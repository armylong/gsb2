#ifndef TIDE_CRC_H
#define TIDE_CRC_H

#include <stddef.h>
#include <stdint.h>

/* CRC32 (IEEE 802.3, 多项式 0xEDB88320 反射形式) */
uint32_t tide_crc32(const void *data, size_t len);
uint32_t tide_crc32_update(uint32_t crc, const void *data, size_t len);

#endif
