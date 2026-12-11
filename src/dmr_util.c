/*
 * dmr_util.c — 小端编解码、CRC32、有界字符串/十进制、缓冲字节源与槽。
 */
#include "dmr_internal.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/* ---------------- status ---------------- */

const char *dmr_status_str(int code)
{
    switch (code) {
    case DMR_OK:            return "ok";
    case DMR_EOF:           return "eof";
    case DMR_ERR_IO:        return "io";
    case DMR_ERR_TRUNCATED: return "truncated";
    case DMR_ERR_BAD_MAGIC:  return "bad_magic";
    case DMR_ERR_BAD_FRAME:  return "bad_frame";
    case DMR_ERR_CRC:        return "crc_mismatch";
    case DMR_ERR_BAD_RECORD: return "bad_record";
    case DMR_ERR_NOMEM:      return "out_of_memory";
    case DMR_ERR_USAGE:      return "usage";
    case DMR_ERR_PATH:        return "bad_path";
    default:                return "unknown";
    }
}

/* ---------------- little-endian ---------------- */

uint16_t dmr_le16(const uint8_t *p)
{
    return (uint16_t)(p[0] | ((uint16_t)p[1] << 8));
}

uint32_t dmr_le32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

uint64_t dmr_le64(const uint8_t *p)
{
    uint64_t v = 0;
    for (int i = 7; i >= 0; --i)
        v = (v << 8) | p[i];
    return v;
}

void dmr_put_le16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

void dmr_put_le32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

void dmr_put_le64(uint8_t *p, uint64_t v)
{
    for (int i = 0; i < 8; ++i)
        p[i] = (uint8_t)((v >> (8 * i)) & 0xFFu);
}

/* ---------------- CRC32 (IEEE, same as zlib/PNG) ---------------- */

static uint32_t crc_table[256];
static int crc_table_ready = 0;

static void crc_build_table(void)
{
    for (uint32_t i = 0; i < 256; ++i) {
        uint32_t c = i;
        for (int k = 0; k < 8; ++k)
            c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
        crc_table[i] = c;
    }
    crc_table_ready = 1;
}

uint32_t dmr_crc32_update(uint32_t crc, const void *p, size_t n)
{
    if (!crc_table_ready)
        crc_build_table();
    const uint8_t *b = (const uint8_t *)p;
    for (size_t i = 0; i < n; ++i)
        crc = crc_table[(crc ^ b[i]) & 0xFFu] ^ (crc >> 8);
    return crc;
}

uint32_t dmr_crc32_buf(const void *p, size_t n)
{
    return dmr_crc32_update(0xFFFFFFFFu, p, n) ^ 0xFFFFFFFFu;
}

/* ---------------- bounded strings ---------------- */

int dmr_put_str16(uint8_t *p, size_t cap, size_t *off, const char *s,
                  size_t max_bytes)
{
    size_t len = s ? strlen(s) : 0;
    if (len > max_bytes)
        len = max_bytes; /* callers pass fixed fields; truncation never happens
                          * for our own structs because sizes match caps */
    if (*off + 2 + len > cap)
        return DMR_ERR_USAGE;
    dmr_put_le16(p + *off, (uint16_t)len);
    *off += 2;
    if (len)
        memcpy(p + *off, s, len);
    *off += len;
    return DMR_OK;
}

int dmr_get_str16(const uint8_t *p, size_t end, size_t *off,
                  char *out, size_t out_cap)
{
    if (out_cap == 0)
        return DMR_ERR_BAD_RECORD;
    if (*off + 2 > end)
        return DMR_ERR_TRUNCATED;
    uint16_t len = dmr_le16(p + *off);
    *off += 2;
    if (*off + len > end)
        return DMR_ERR_TRUNCATED;
    if (len >= out_cap)
        return DMR_ERR_BAD_RECORD; /* 字段超出本组件定长缓冲 */
    memcpy(out, p + *off, len);
    out[len] = '\0';
    *off += len;
    return DMR_OK;
}

/* ---------------- exact decimal ---------------- */

int dmr_put_decimal(uint8_t *p, size_t cap, size_t *off, dmr_decimal_t d)
{
    if (*off + 9 > cap)
        return DMR_ERR_USAGE;
    dmr_put_le64(p + *off, (uint64_t)d.mantissa);
    p[*off + 8] = (uint8_t)d.exp;
    *off += 9;
    return DMR_OK;
}

int dmr_get_decimal(const uint8_t *p, size_t end, size_t *off,
                    dmr_decimal_t *out)
{
    if (*off + 9 > end)
        return DMR_ERR_TRUNCATED;
    out->mantissa = (int64_t)dmr_le64(p + *off);
    out->exp = (int8_t)p[*off + 8];
    *off += 9;
    if (out->exp < -18 || out->exp > 18)
        return DMR_ERR_BAD_RECORD;
    return DMR_OK;
}

int dmr_decimal_format(const dmr_decimal_t *d, char *buf, size_t cap)
{
    if (cap == 0)
        return -1;
    buf[0] = '\0';

    int negative = d->mantissa < 0;
    uint64_t mag = negative ? (uint64_t)(-(d->mantissa + 1)) + 1
                            : (uint64_t)d->mantissa;
    char m[24];
    size_t ml = 0;
    if (mag == 0)
        m[ml++] = '0';
    else {
        char rev[24];
        size_t rn = 0;
        while (mag) {
            rev[rn++] = (char)('0' + mag % 10);
            mag /= 10;
        }
        while (rn)
            m[ml++] = rev[--rn];
    }

    char out[80];
    size_t on = 0;
    if (negative)
        out[on++] = '-';

    int exp = d->exp;
    if (exp >= 0) {
        if (on + ml + (size_t)exp + 1 > sizeof(out))
            return -1;
        memcpy(out + on, m, ml);
        on += ml;
        for (int i = 0; i < exp; ++i)
            out[on++] = '0';
    } else {
        int frac = -exp;
        if (frac > 18)
            return -1;
        if (ml > (size_t)frac) {
            size_t intpart = ml - (size_t)frac;
            if (on + ml + 2 > sizeof(out))
                return -1;
            memcpy(out + on, m, intpart);
            on += intpart;
            out[on++] = '.';
            memcpy(out + on, m + intpart, (size_t)frac);
            on += (size_t)frac;
        } else {
            if (on + 2 + (size_t)frac + ml > sizeof(out))
                return -1;
            out[on++] = '0';
            out[on++] = '.';
            for (int i = 0; i < frac - (int)ml; ++i)
                out[on++] = '0';
            memcpy(out + on, m, ml);
            on += ml;
        }
    }
    out[on] = '\0';
    if (on >= cap)
        return -1;
    memcpy(buf, out, on + 1);
    return (int)on;
}

/* ---------------- diagnostics ---------------- */

void dmr_diag_set(dmr_diagnostic_t *d, int code, uint64_t offset,
                  uint64_t resume_offset, uint32_t segment,
                  uint16_t frame_type, const char *source,
                  const char *fmt, ...)
{
    d->code = code;
    d->offset = offset;
    d->resume_offset = resume_offset;
    d->segment = segment;
    d->frame_type = frame_type;
    if (source) {
        strncpy(d->source, source, sizeof(d->source) - 1);
        d->source[sizeof(d->source) - 1] = '\0';
    } else {
        d->source[0] = '\0';
    }
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(d->message, sizeof(d->message), fmt, ap);
    va_end(ap);
}

/* ---------------- buffered reader ---------------- */

void dmr_br_init(dmr_br_t *br, dmr_byte_source_t src)
{
    memset(br, 0, sizeof(*br));
    br->src = src;
}

uint64_t dmr_br_tell(const dmr_br_t *br)
{
    return br->off + br->idx - br->pb_len;
}

static int br_refill(dmr_br_t *br)
{
    if (br->eof || br->io_err)
        return 0;
    size_t n = 0;
    int rc = br->src.read(&br->src, br->buf, sizeof(br->buf), &n);
    if (rc < 0) {
        br->io_err = errno ? errno : EIO;
        return -1;
    }
    if (n == 0) {
        br->eof = 1;
        return 0;
    }
    br->off += br->len; /* previous buffer fully consumed (idx==len) */
    br->len = n;
    br->idx = 0;
    return (int)n;
}

size_t dmr_br_read(dmr_br_t *br, uint8_t *dst, size_t n)
{
    size_t got = 0;
    while (got < n) {
        if (br->pb_len > 0) {
            size_t take = br->pb_len < n - got ? br->pb_len : n - got;
            memcpy(dst + got, br->pb, take);
            memmove(br->pb, br->pb + take, br->pb_len - take);
            br->pb_len -= take;
            got += take;
            continue;
        }
        size_t avail = br->len - br->idx;
        if (avail > 0) {
            size_t take = avail < n - got ? avail : n - got;
            memcpy(dst + got, br->buf + br->idx, take);
            br->idx += take;
            got += take;
            continue;
        }
        if (br->eof || br->io_err)
            break;
        if (br_refill(br) < 0)
            break;
    }
    return got;
}

int dmr_br_read_exact(dmr_br_t *br, uint8_t *dst, size_t n)
{
    size_t got = dmr_br_read(br, dst, n);
    if (got == n)
        return DMR_OK;
    return br->io_err ? DMR_ERR_IO : DMR_ERR_TRUNCATED;
}

int dmr_br_u8(dmr_br_t *br, uint8_t *out)
{
    uint8_t b[1];
    if (dmr_br_read_exact(br, b, 1) != DMR_OK)
        return DMR_ERR_TRUNCATED;
    *out = b[0];
    return DMR_OK;
}

int dmr_br_u16(dmr_br_t *br, uint16_t *out)
{
    uint8_t b[2];
    int rc = dmr_br_read_exact(br, b, sizeof b);
    if (rc != DMR_OK)
        return rc;
    *out = dmr_le16(b);
    return DMR_OK;
}

int dmr_br_u32(dmr_br_t *br, uint32_t *out)
{
    uint8_t b[4];
    int rc = dmr_br_read_exact(br, b, sizeof b);
    if (rc != DMR_OK)
        return rc;
    *out = dmr_le32(b);
    return DMR_OK;
}

int dmr_br_u64(dmr_br_t *br, uint64_t *out)
{
    uint8_t b[8];
    int rc = dmr_br_read_exact(br, b, sizeof b);
    if (rc != DMR_OK)
        return rc;
    *out = dmr_le64(b);
    return DMR_OK;
}

void dmr_br_unread4(dmr_br_t *br, const uint8_t b[4])
{
    /* Only used right after a magic match found by byte scan, when the
     * pushback area is empty. Store the four magic bytes for re-reading. */
    memcpy(br->pb, b, 4);
    br->pb_len = 4;
}

/* ---------------- concrete sources / sinks ---------------- */

int dmr_fd_source_read(dmr_byte_source_t *self, uint8_t *buf, size_t cap,
                       size_t *n)
{
    int fd = *(const int *)self->ctx;
    ssize_t r;
    do {
        r = read(fd, buf, cap);
    } while (r < 0 && errno == EINTR);
    if (r < 0)
        return -1;
    *n = (size_t)r; /* 管道上有多少返回多少, 不等待凑满缓冲 */
    return 0;
}

int dmr_memory_source_read(dmr_byte_source_t *self, uint8_t *buf, size_t cap,
                           size_t *n)
{
    dmr_memory_source_t *m = (dmr_memory_source_t *)self->ctx;
    size_t avail = m->len - m->pos;
    size_t take = avail < cap ? avail : cap;
    if (take)
        memcpy(buf, m->data + m->pos, take);
    m->pos += take;
    *n = take;
    return 0;
}

int dmr_chunk_source_read(dmr_byte_source_t *self, uint8_t *buf, size_t cap,
                          size_t *n)
{
    dmr_chunk_source_t *c = (dmr_chunk_source_t *)self->ctx;
    size_t budget = c->chunk ? c->chunk : 1;
    size_t want = cap < budget ? cap : budget;
    size_t avail = c->len - c->pos;
    size_t take = avail < want ? avail : want;
    if (take)
        memcpy(buf, c->data + c->pos, take);
    c->pos += take;
    *n = take;
    return 0;
}

int dmr_file_sink_write(dmr_sink_t *self, const void *buf, size_t n)
{
    FILE *f = (FILE *)self->ctx;
    if (n == 0)
        return 0;
    if (fwrite(buf, 1, n, f) != n)
        return -1;
    return 0;
}

int dmr_mem_sink_write(dmr_sink_t *self, const void *buf, size_t n)
{
    dmr_mem_sink_t *m = (dmr_mem_sink_t *)self->ctx;
    if (n == 0)
        return 0;
    if (m->len + n > m->cap) {
        size_t nc = m->cap ? m->cap : 4096;
        while (nc < m->len + n)
            nc *= 2;
        if (nc < m->len + n)
            return -1;
        uint8_t *p = (uint8_t *)realloc(m->data, nc);
        if (!p)
            return -1;
        m->data = p;
        m->cap = nc;
    }
    memcpy(m->data + m->len, buf, n);
    m->len += n;
    return 0;
}

dmr_byte_source_t dmr_memory_source_init(dmr_memory_source_t *m)
{
    dmr_byte_source_t s;
    s.ctx = m;
    s.read = dmr_memory_source_read;
    return s;
}

dmr_byte_source_t dmr_chunk_source_init(dmr_chunk_source_t *c, size_t chunk)
{
    c->chunk = chunk ? chunk : 1;
    dmr_byte_source_t s;
    s.ctx = c;
    s.read = dmr_chunk_source_read;
    return s;
}

dmr_sink_t dmr_mem_sink_init(dmr_mem_sink_t *m)
{
    memset(m, 0, sizeof(*m));
    dmr_sink_t s;
    s.ctx = m;
    s.write = dmr_mem_sink_write;
    return s;
}

uint8_t *dmr_mem_sink_take(dmr_mem_sink_t *m, size_t *out_len)
{
    uint8_t *p = m->data;
    if (out_len)
        *out_len = m->len;
    m->data = NULL;
    m->len = m->cap = 0;
    return p;
}
