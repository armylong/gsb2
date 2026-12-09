/*
 * util.h - CRC32, little-endian stream IO and checked arithmetic helpers.
 */
#ifndef ZARC_UTIL_H
#define ZARC_UTIL_H

#include <stdint.h>
#include <stdio.h>
#include "zarc.h"

/* IEEE CRC-32 (same polynomial as zip/gzip). */
uint32_t zc_crc32_update(uint32_t crc, const uint8_t *buf, size_t len);
uint32_t zc_crc32_begin(void);
uint32_t zc_crc32_finish(uint32_t crc);

/* Read exactly len bytes.  Returns ZARC_E_TRUNCATED on short reads. */
int zc_read_full(FILE *f, void *buf, size_t len);
/* Write exactly len bytes. */
int zc_write_full(FILE *f, const void *buf, size_t len);

/* Little-endian fixed-width readers/writers. */
void zc_put_u16(uint8_t *p, uint16_t v);
void zc_put_u32(uint8_t *p, uint32_t v);
void zc_put_u64(uint8_t *p, uint64_t v);
uint16_t zc_get_u16(const uint8_t *p);
uint32_t zc_get_u32(const uint8_t *p);
uint64_t zc_get_u64(const uint8_t *p);

/* Checked addition/multiplication: return ZARC_E_LIMIT on overflow. */
int zc_add_u64(uint64_t a, uint64_t b, uint64_t *out);
int zc_mul_u64(uint64_t a, uint64_t b, uint64_t *out);

/* snprintf with truncation reported as an error. */
int zc_snprintf(char *dst, size_t size, const char *fmt, ...);

/* Set a formatted message into the caller's error buffer (always NUL safe). */
void zc_seterr(char *errbuf, size_t errbuf_size, const char *fmt, ...);

#endif /* ZARC_UTIL_H */
