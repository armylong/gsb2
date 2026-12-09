/*
 * bitio.c - see bitio.h.
 */
#include "bitio.h"
#include "util.h"

#include <string.h>

/* ============================== reader ================================ */

void zc_reader_init(zreader_t *r, FILE *f, uint64_t substream_size)
{
    r->f = f;
    r->buf_pos = 0;
    r->buf_len = 0;
    r->remaining = substream_size;
    r->consumed = 0;
    r->acc = 0;
    r->bits = 0;
    r->error = ZARC_OK;
    r->crc_acc = NULL;
}

static int reader_refill(zreader_t *r)
{
    if (r->error)
        return r->error;
    if (r->buf_pos < r->buf_len)
        return ZARC_OK;
    if (r->remaining == 0) {
        r->error = ZARC_E_TRUNCATED;
        return r->error;
    }

    size_t want = ZC_READER_BUF_SIZE;
    if ((uint64_t)want > r->remaining)
        want = (size_t)r->remaining;

    size_t got = fread(r->buf, 1, want, r->f);
    if (got == 0) {
        r->error = ferror(r->f) ? ZARC_E_IO : ZARC_E_TRUNCATED;
        return r->error;
    }
    r->buf_pos = 0;
    r->buf_len = got;
    r->remaining -= got;
    r->consumed += got;
    if (r->crc_acc)
        *r->crc_acc = zc_crc32_update(*r->crc_acc, r->buf, got);
    return ZARC_OK;
}

int zc_reader_byte(zreader_t *r, uint8_t *out)
{
    int rc = reader_refill(r);
    if (rc != ZARC_OK)
        return rc;
    *out = r->buf[r->buf_pos++];
    return ZARC_OK;
}

int zc_reader_bits(zreader_t *r, unsigned n, uint32_t *out)
{
    if (n == 0) { *out = 0; return ZARC_OK; }
    if (n > 16)
        return ZARC_E_USAGE;
    if (r->error)
        return r->error;

    while (r->bits < (int)n) {
        uint8_t b;
        int rc = zc_reader_byte(r, &b);
        if (rc != ZARC_OK) {
            r->error = rc;
            return rc;
        }
        r->acc |= (uint32_t)b << r->bits;
        r->bits += 8;
    }
    uint32_t mask = (n == 16u) ? 0xFFFFFFFFu : ((1u << n) - 1u);
    uint32_t v = r->acc & mask;
    r->acc >>= n;
    r->bits -= (int)n;
    *out = v;
    return ZARC_OK;
}

int zc_reader_align(zreader_t *r)
{
    if (r->error)
        return r->error;
    int drop = r->bits & 7;
    r->acc >>= drop;
    r->bits -= drop;
    return ZARC_OK;
}

int zc_reader_finish(zreader_t *r)
{
    if (r->error)
        return r->error;
    /* Every substream byte must have been pulled.  A few unconsumed bits
     * in the final buffered byte are the normal zero padding after the
     * last byte-aligned block, so they are accepted. */
    if (r->remaining != 0 || r->buf_pos != r->buf_len)
        return ZARC_E_FORMAT;             /* substream bytes left over */
    return ZARC_OK;
}

/* ============================== writer ================================ */

void zc_writer_init(zwriter_t *w, FILE *f)
{
    w->f = f;
    w->buf_pos = 0;
    w->acc = 0;
    w->bits = 0;
    w->error = ZARC_OK;
    w->bytes_out = 0;
    w->crc_acc = NULL;
}

static int writer_flush_buf(zwriter_t *w)
{
    if (w->error)
        return w->error;
    if (w->buf_pos == 0)
        return ZARC_OK;
    if (w->crc_acc)
        *w->crc_acc = zc_crc32_update(*w->crc_acc, w->buf, w->buf_pos);
    int rc = zc_write_full(w->f, w->buf, w->buf_pos);
    if (rc != ZARC_OK) {
        w->error = rc;
        return rc;
    }
    w->buf_pos = 0;
    return ZARC_OK;
}

static int writer_emit_byte(zwriter_t *w, uint8_t b)
{
    if (w->buf_pos == ZC_WRITER_BUF_SIZE) {
        int rc = writer_flush_buf(w);
        if (rc != ZARC_OK)
            return rc;
    }
    w->buf[w->buf_pos++] = b;
    w->bytes_out++;
    return ZARC_OK;
}

int zc_writer_bits(zwriter_t *w, uint32_t value, unsigned n)
{
    if (n == 0)
        return ZARC_OK;
    if (n > 16 || w->error)
        return n > 16 ? ZARC_E_USAGE : w->error;

    w->acc |= (value & ((n == 16u) ? 0xFFFFFFFFu : ((1u << n) - 1u)))
              << w->bits;
    w->bits += (int)n;
    while (w->bits >= 8) {
        int rc = writer_emit_byte(w, (uint8_t)(w->acc & 0xFFu));
        if (rc != ZARC_OK)
            return rc;
        w->acc >>= 8;
        w->bits -= 8;
    }
    return ZARC_OK;
}

int zc_writer_align(zwriter_t *w)
{
    if (w->bits > 0) {
        int rc = writer_emit_byte(w, (uint8_t)(w->acc & 0xFFu));
        if (rc != ZARC_OK)
            return rc;
        w->acc = 0;
        w->bits = 0;
    }
    return ZARC_OK;
}

int zc_writer_raw(zwriter_t *w, const uint8_t *data, size_t len)
{
    if (w->error)
        return w->error;
    if (w->bits != 0)
        return ZARC_E_USAGE;             /* raw output requires alignment */
    int rc = writer_flush_buf(w);        /* keep small payloads buffered */
    if (rc != ZARC_OK)
        return rc;
    rc = zc_write_full(w->f, data, len);
    if (rc != ZARC_OK) {
        w->error = rc;
        return rc;
    }
    if (w->crc_acc)
        *w->crc_acc = zc_crc32_update(*w->crc_acc, data, len);
    w->bytes_out += len;
    return ZARC_OK;
}

int zc_writer_finish(zwriter_t *w)
{
    int rc = zc_writer_align(w);
    if (rc != ZARC_OK)
        return rc;
    return writer_flush_buf(w);
}
