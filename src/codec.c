/*
 * codec.c - see codec.h.
 */
#include "codec.h"
#include "util.h"

#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------ */
/* compression                                                        */
/* ------------------------------------------------------------------ */

int zc_compress_stream(FILE *in, uint64_t input_size, zwriter_t *w,
                       int level, uint32_t *crc, uint64_t *csize_out,
                       char *errbuf, size_t errbuf_size)
{
    /* The LZ state is large (sliding window plus hash chains); keep it on
     * the heap so deeply nested call chains never overflow the stack. */
    zc_lz_state_t *st = (zc_lz_state_t *)malloc(sizeof(zc_lz_state_t));
    if (!st)
        return ZARC_E_MEMORY;
    zc_lz_init(st);

    uint8_t *block = (uint8_t *)malloc(ZC_BLOCK_SIZE);
    if (!block) {
        free(st);
        return ZARC_E_MEMORY;
    }

    uint32_t crc_acc = zc_crc32_begin();
    uint64_t left = input_size;
    int rc = ZARC_OK;

    /* Window positions are tracked in 32-bit slots; cap a single stream. */
    if (input_size > (uint64_t)UINT32_MAX - (uint64_t)ZC_WINDOW_SIZE) {
        zc_seterr(errbuf, errbuf_size, "single file exceeds 4 GiB limit");
        free(block);
        return ZARC_E_LIMIT;
    }

    while (left > 0 || input_size == 0) {
        size_t want = left > ZC_BLOCK_SIZE ? ZC_BLOCK_SIZE : (size_t)left;
        if (want > 0) {
            rc = zc_read_full(in, block, want);
            if (rc != ZARC_OK) {
                zc_seterr(errbuf, errbuf_size, "read error while packing");
                break;
            }
            crc_acc = zc_crc32_update(crc_acc, block, want);
        }
        int is_final = (want == left);
        uint64_t produced = 0;
        rc = zc_block_encode(w, st, block, want, level, is_final,
                             &produced);
        if (rc != ZARC_OK)
            break;
        left -= want;
        if (is_final)
            break;
    }

    free(block);
    free(st);
    if (rc == ZARC_OK) {
        rc = zc_writer_finish(w);
        if (rc != ZARC_OK)
            zc_seterr(errbuf, errbuf_size, "write error while packing");
    }
    if (rc == ZARC_OK) {
        *crc = zc_crc32_finish(crc_acc);
        *csize_out = w->bytes_out;
    }
    return rc;
}

/* ------------------------------------------------------------------ */
/* sinks                                                              */
/* ------------------------------------------------------------------ */

void zc_file_sink_init(zc_file_sink_t *s, FILE *f, uint64_t cap)
{
    s->f = f;
    s->written = 0;
    s->cap = cap;
    s->crc = zc_crc32_begin();
}

int zc_file_sink_write(void *ctx, const uint8_t *data, size_t len)
{
    zc_file_sink_t *s = (zc_file_sink_t *)ctx;
    if (len > s->cap - s->written)
        return ZARC_E_LIMIT;
    if (len > 0) {
        int rc = zc_write_full(s->f, data, len);
        if (rc != ZARC_OK)
            return rc;
    }
    s->crc = zc_crc32_update(s->crc, data, len);
    s->written += len;
    return ZARC_OK;
}

void zc_count_sink_init(zc_count_sink_t *s, uint64_t cap)
{
    s->written = 0;
    s->cap = cap;
    s->crc = zc_crc32_begin();
}

int zc_count_sink_write(void *ctx, const uint8_t *data, size_t len)
{
    zc_count_sink_t *s = (zc_count_sink_t *)ctx;
    if (len > s->cap - s->written)
        return ZARC_E_LIMIT;
    s->crc = zc_crc32_update(s->crc, data, len);
    s->written += len;
    return ZARC_OK;
}

uint32_t zc_sink_crc(const zc_sink_t *sink)
{
    if (sink->write == zc_file_sink_write)
        return ((const zc_file_sink_t *)sink->ctx)->crc;
    return ((const zc_count_sink_t *)sink->ctx)->crc;
}

uint64_t zc_sink_written(const zc_sink_t *sink)
{
    if (sink->write == zc_file_sink_write)
        return ((const zc_file_sink_t *)sink->ctx)->written;
    return ((const zc_count_sink_t *)sink->ctx)->written;
}

/* ------------------------------------------------------------------ */
/* decompression                                                      */
/* ------------------------------------------------------------------ */

int zc_decompress_stream(zreader_t *r, uint64_t csize,
                         uint64_t claimed_size, const zc_sink_t *sink,
                         uint32_t *crc_out,
                         char *errbuf, size_t errbuf_size)
{
    if (r == NULL)
        return ZARC_E_USAGE;

    zc_lz_state_t *st = (zc_lz_state_t *)malloc(sizeof(zc_lz_state_t));
    if (!st)
        return ZARC_E_MEMORY;
    zc_lz_init(st);

    uint64_t produced_total = 0;
    int blocks = 0;
    int rc = ZARC_OK;

    for (;;) {
        if (++blocks > 1000000) {
            zc_seterr(errbuf, errbuf_size, "too many blocks");
            rc = ZARC_E_LIMIT;
            break;
        }
        int is_final = 0;
        size_t produced = 0;
        rc = zc_block_decode(r, st, sink, &is_final, &produced);
        if (rc != ZARC_OK) {
            if (rc == ZARC_E_LIMIT)
                zc_seterr(errbuf, errbuf_size,
                          "output exceeds declared size (zip bomb?)");
            else if (errbuf && errbuf_size)
                zc_seterr(errbuf, errbuf_size,
                          "compressed stream is corrupt");
            break;
        }
        produced_total += produced;
        if (produced_total > claimed_size) {
            zc_seterr(errbuf, errbuf_size,
                      "output exceeds declared size (zip bomb?)");
            rc = ZARC_E_LIMIT;
            break;
        }
        if (is_final)
            break;
    }

    if (rc == ZARC_OK) {
        if (produced_total != claimed_size) {
            zc_seterr(errbuf, errbuf_size,
                      "size mismatch: produced %llu, declared %llu",
                      (unsigned long long)produced_total,
                      (unsigned long long)claimed_size);
            rc = ZARC_E_FORMAT;
        } else {
            rc = zc_reader_finish(r);
            if (rc != ZARC_OK)
                zc_seterr(errbuf, errbuf_size,
                          "compressed substream length mismatch");
        }
    }
    if (rc == ZARC_OK && crc_out) {
        /* Sink already accumulated the CRC; caller reads it from the sink. */
        *crc_out = 0;
    }
    (void)csize;
    free(st);
    return rc;
}
