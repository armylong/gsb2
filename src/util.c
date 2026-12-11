/* Small shared helpers: CRC32C, endian, hashing, time, diagnostics. */
#include "lb.h"

#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>

#if defined(__aarch64__)
#include <arm_acle.h>
#define LB_HAVE_CRC32C_HW 1
#endif
#if defined(__x86_64__)
#include <nmmintrin.h>
#define LB_HAVE_CRC32C_HW 1
#endif

static uint32_t crc_table[256];
static int crc_ready;

static void crc_init(void)
{
    uint32_t i, j, c;
    for (i = 0; i < 256; i++) {
        c = i;
        for (j = 0; j < 8; j++)
            c = (c & 1) ? (c >> 1) ^ 0x82F63B78u : c >> 1;
        crc_table[i] = c;
    }
    crc_ready = 1;
}

static uint32_t crc_sw(uint32_t c, const uint8_t *p, size_t len)
{
    while (len--)
        c = crc_table[(c ^ *p++) & 0xFF] ^ (c >> 8);
    return c;
}

/* CRC32C over [p, p+len) with the running value in "already inverted" form. */
static uint32_t crc_raw(uint32_t c, const uint8_t *p, size_t len)
{
    if (!crc_ready)
        crc_init();
#if defined(__aarch64__)
    while (len && ((uintptr_t)p & 7u)) {
        c = crc_table[(c ^ *p++) & 0xFF] ^ (c >> 8);
        len--;
    }
    while (len >= 8) {
        uint64_t v;
        memcpy(&v, p, 8);
        c = (uint32_t)__crc32cd((uint64_t)c, v);
        p += 8;
        len -= 8;
    }
    return crc_sw(c, p, len);
#elif defined(__x86_64__) && defined(__SSE4_2__)
    while (len >= 8) {
        uint64_t v;
        memcpy(&v, p, 8);
        c = (uint32_t)_mm_crc32_u64(c, v);
        p += 8;
        len -= 8;
    }
    return crc_sw(c, p, len);
#else
    return crc_sw(c, p, len);
#endif
}

uint32_t lb_crc32c(uint32_t seed, const void *data, size_t len)
{
    return ~crc_raw(~seed, (const uint8_t *)data, len);
}

uint32_t lb_crc32c_zero_u32(const void *data, size_t len, size_t zero_off)
{
    const uint8_t *p = (const uint8_t *)data;
    uint32_t c = ~0u;
    size_t pre;
    if (zero_off > len)
        zero_off = len;
    pre = zero_off;
    c = crc_raw(c, p, pre);
    {
        static const uint8_t zeros[4] = { 0, 0, 0, 0 };
        size_t post = len - pre;
        size_t zlen = post < 4 ? post : 4;
        c = crc_raw(c, zeros, zlen);
        if (post > zlen)
            c = crc_raw(c, p + pre + zlen, post - zlen);
    }
    return ~c;
}

uint64_t lb_hash64_update(uint64_t seed, const void *data, size_t len)
{
    const uint8_t *p = (const uint8_t *)data;
    uint64_t h = seed;
    size_t i;
    for (i = 0; i < len; i++) {
        h ^= p[i];
        h *= 0x100000001b3ull;
    }
    return h;
}

uint64_t lb_hash64(const void *data, size_t len)
{
    uint64_t h = lb_hash64_update(0xcbf29ce484222325ull, data, len);
    h ^= h >> 33;
    h *= 0xff51afd7ed558ccdull;
    h ^= h >> 33;
    return h;
}

/* ------------------------------------------------------------------ */

void lb_diags_init(lb_diag_list *l)
{
    memset(l, 0, sizeof(*l));
}

void lb_diags_free(lb_diag_list *l)
{
    free(l->v);
    memset(l, 0, sizeof(*l));
}

void lb_diags_clear(lb_diag_list *l)
{
    l->n = 0;
    l->dropped = 0;
}

int lb_diags_add(lb_diag_list *l, lb_diag_code code, int fatal,
                 uint64_t first_uncertain_offset, uint64_t physical_page,
                 uint64_t declared_page, uint64_t missing_first,
                 uint64_t missing_last, const char *fmt, ...)
{
    lb_diag d;
    va_list ap;
    if (!l)
        return 0;
    if (l->n >= LB_MAX_DIAGS) {
        l->dropped++;
        return -1;
    }
    memset(&d, 0, sizeof(d));
    d.code = code;
    d.fatal = fatal;
    d.first_uncertain_offset = first_uncertain_offset;
    d.physical_page = physical_page;
    d.declared_page = declared_page;
    d.missing_first = missing_first;
    d.missing_last = missing_last;
    va_start(ap, fmt);
    vsnprintf(d.detail, sizeof(d.detail), fmt, ap);
    va_end(ap);
    if (l->n == l->cap) {
        size_t nc = l->cap ? l->cap * 2 : 32;
        lb_diag *nv = (lb_diag *)realloc(l->v, nc * sizeof(*nv));
        if (!nv)
            return -1;
        l->v = nv;
        l->cap = nc;
    }
    l->v[l->n++] = d;
    return 0;
}

const char *lb_diag_code_name(lb_diag_code code)
{
    switch (code) {
    case LB_DIAG_NONE: return "none";
    case LB_DIAG_TRUNCATED: return "truncated";
    case LB_DIAG_BAD_MAGIC: return "bad-magic";
    case LB_DIAG_UNSUPPORTED_VERSION: return "unsupported-version";
    case LB_DIAG_VERSION_CONFLICT: return "version-conflict";
    case LB_DIAG_LENGTH_CONFLICT: return "length-conflict";
    case LB_DIAG_CHECKSUM: return "checksum";
    case LB_DIAG_PAGE_GAP: return "page-gap";
    case LB_DIAG_PAGE_BACKWARDS: return "page-backwards";
    case LB_DIAG_PAGE_UNKNOWN: return "page-unknown";
    case LB_DIAG_PAGE_MISMATCH: return "page-mismatch";
    case LB_DIAG_RECORD_INVALID: return "record-invalid";
    case LB_DIAG_ORDER: return "record-order";
    case LB_DIAG_INDEX_MISMATCH: return "index-mismatch";
    case LB_DIAG_HEADER_BAD: return "header-bad";
    case LB_DIAG_IO: return "io";
    case LB_DIAG_NO_DATA: return "no-data";
    }
    return "?";
}

/* ------------------------------------------------------------------ */

int64_t lb_floor_div(int64_t a, int64_t b)
{
    int64_t q = a / b;
    if ((a % b != 0) && ((a < 0) != (b < 0)))
        q--;
    return q;
}

int64_t lb_interpreted_day(const lb_record *r)
{
    return lb_floor_div(r->abs_time + (int64_t)r->tz_off_min * 60, 86400);
}

int lb_format_utc(int64_t epoch, char out[static 32])
{
    time_t t = (time_t)epoch;
    struct tm tmv;
#if defined(_WIN32)
    if (gmtime_s(&tmv, &t) != 0)
        return -1;
#else
    if (!gmtime_r(&t, &tmv))
        return -1;
#endif
    if (strftime(out, 32, "%Y-%m-%dT%H:%M:%SZ", &tmv) == 0)
        return -1;
    return 0;
}

int lb_format_local(int64_t epoch, int32_t tz_off_min, char out[static 32])
{
    time_t t = (time_t)(epoch + (int64_t)tz_off_min * 60);
    struct tm tmv;
#if defined(_WIN32)
    if (gmtime_s(&tmv, &t) != 0)
        return -1;
#else
    if (!gmtime_r(&t, &tmv))
        return -1;
#endif
    if (strftime(out, 32, "%Y-%m-%dT%H:%M:%S", &tmv) == 0)
        return -1;
    return 0;
}

uint64_t lb_now_epoch(void)
{
    return (uint64_t)time(NULL);
}
