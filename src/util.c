/*
 * util.c - see util.h.
 */
#include "util.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

/* ---- CRC-32 ------------------------------------------------------------- */
static uint32_t crc_table[256];
static int crc_table_ready = 0;

static void crc32_init(void)
{
    for (uint32_t n = 0; n < 256; n++) {
        uint32_t c = n;
        for (int k = 0; k < 8; k++)
            c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
        crc_table[n] = c;
    }
    crc_table_ready = 1;
}

uint32_t zc_crc32_update(uint32_t crc, const uint8_t *buf, size_t len)
{
    if (!crc_table_ready)
        crc32_init();
    crc = ~crc;
    for (size_t i = 0; i < len; i++)
        crc = crc_table[(crc ^ buf[i]) & 0xFFu] ^ (crc >> 8);
    return ~crc;
}

uint32_t zc_crc32_begin(void) { return 0; }
uint32_t zc_crc32_finish(uint32_t crc) { return crc; }

/* ---- stream IO ---------------------------------------------------------- */
int zc_read_full(FILE *f, void *buf, size_t len)
{
    uint8_t *p = (uint8_t *)buf;
    while (len > 0) {
        size_t n = fread(p, 1, len, f);
        if (n == 0) {
            if (ferror(f))
                return ZARC_E_IO;
            return ZARC_E_TRUNCATED;
        }
        p += n;
        len -= n;
    }
    return ZARC_OK;
}

int zc_write_full(FILE *f, const void *buf, size_t len)
{
    const uint8_t *p = (const uint8_t *)buf;
    while (len > 0) {
        size_t n = fwrite(p, 1, len, f);
        if (n == 0)
            return ferror(f) ? ZARC_E_IO : ZARC_E_IO;
        p += n;
        len -= n;
    }
    return ZARC_OK;
}

/* ---- little-endian IO --------------------------------------------------- */
void zc_put_u16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v);
    p[1] = (uint8_t)(v >> 8);
}

void zc_put_u32(uint8_t *p, uint32_t v)
{
    for (int i = 0; i < 4; i++)
        p[i] = (uint8_t)(v >> (8 * i));
}

void zc_put_u64(uint8_t *p, uint64_t v)
{
    for (int i = 0; i < 8; i++)
        p[i] = (uint8_t)(v >> (8 * i));
}

uint16_t zc_get_u16(const uint8_t *p)
{
    return (uint16_t)(p[0] | ((uint16_t)p[1] << 8));
}

uint32_t zc_get_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

uint64_t zc_get_u64(const uint8_t *p)
{
    uint64_t v = 0;
    for (int i = 0; i < 8; i++)
        v |= (uint64_t)p[i] << (8 * i);
    return v;
}

/* ---- checked arithmetic ------------------------------------------------- */
int zc_add_u64(uint64_t a, uint64_t b, uint64_t *out)
{
    uint64_t s = a + b;
    if (s < a)
        return ZARC_E_LIMIT;
    *out = s;
    return ZARC_OK;
}

int zc_mul_u64(uint64_t a, uint64_t b, uint64_t *out)
{
    if (a != 0 && b > UINT64_MAX / a)
        return ZARC_E_LIMIT;
    *out = a * b;
    return ZARC_OK;
}

/* ---- error helpers ------------------------------------------------------ */
int zc_snprintf(char *dst, size_t size, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(dst, size, fmt, ap);
    va_end(ap);
    if (n < 0 || (size_t)n >= size)
        return ZARC_E_LIMIT;
    return ZARC_OK;
}

void zc_seterr(char *errbuf, size_t errbuf_size, const char *fmt, ...)
{
    if (!errbuf || errbuf_size == 0)
        return;
    va_list ap;
    va_start(ap, fmt);
    (void)vsnprintf(errbuf, errbuf_size, fmt, ap);
    va_end(ap);
    errbuf[errbuf_size - 1] = '\0';
}

const char *zarc_strerror(int code)
{
    switch (code) {
    case ZARC_OK:           return "ok";
    case ZARC_E_IO:         return "io error";
    case ZARC_E_MEMORY:     return "out of memory";
    case ZARC_E_TRUNCATED:  return "unexpected end of data";
    case ZARC_E_FORMAT:     return "malformed archive";
    case ZARC_E_CRC:        return "checksum mismatch";
    case ZARC_E_LIMIT:      return "resource limit exceeded";
    case ZARC_E_PATH:       return "unsafe path";
    case ZARC_E_USAGE:      return "bad arguments";
    case ZARC_E_INTERNAL:   return "internal error";
    default:                return "unknown error";
    }
}

void zarc_default_limits(zarc_limits_t *limits)
{
    if (!limits)
        return;
    limits->max_archive_size = ZARC_DEFAULT_MAX_ARCHIVE_SIZE;
    limits->max_total_uncompressed = ZARC_DEFAULT_MAX_TOTAL_UNCOMPRESSED;
    limits->max_total_compressed = ZARC_DEFAULT_MAX_TOTAL_COMPRESSED;
    limits->max_entry_size = ZARC_DEFAULT_MAX_ENTRY_SIZE;
    limits->max_compression_ratio = ZARC_DEFAULT_MAX_RATIO;
    limits->max_entries = ZARC_DEFAULT_MAX_ENTRIES;
    limits->max_path_len = ZARC_DEFAULT_MAX_PATH_LEN;
    limits->max_path_components = ZARC_DEFAULT_MAX_PATH_COMPONENTS;
}
