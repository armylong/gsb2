/*
 * bitio.h - bounded LSB-first bit reader/writer (DEFLATE bit ordering).
 *
 * The reader is given an exact byte budget for the compressed substream and
 * can never read past it: refill requests are clamped to the remaining
 * budget, and a read past the end returns ZARC_E_TRUNCATED instead of
 * touching bytes that belong to the next archive entry.
 */
#ifndef ZARC_BITIO_H
#define ZARC_BITIO_H

#include <stdint.h>
#include <stdio.h>
#include "zarc.h"

#define ZC_READER_BUF_SIZE 4096u
#define ZC_WRITER_BUF_SIZE 4096u
#define ZC_MAX_CODE_LEN 15u

typedef struct zreader {
    FILE *f;
    uint8_t buf[ZC_READER_BUF_SIZE];
    size_t buf_pos;
    size_t buf_len;
    uint64_t remaining;      /* substream bytes not yet pulled from f */
    uint64_t consumed;       /* total bytes pulled from f */
    uint32_t acc;
    int bits;                /* valid bits currently in acc */
    int error;               /* sticky error code */
    uint32_t *crc_acc;       /* optional: CRC over every raw byte pulled */
} zreader_t;

/* Bind f as a compressed substream of exactly substream_size bytes. */
void zc_reader_init(zreader_t *r, FILE *f, uint64_t substream_size);
/* Pull one raw byte through the bounded buffer. */
int zc_reader_byte(zreader_t *r, uint8_t *out);
/* Read n (1..16) LSB-first bits. */
int zc_reader_bits(zreader_t *r, unsigned n, uint32_t *out);
/* Discard the partial byte so subsequent reads start on a byte boundary. */
int zc_reader_align(zreader_t *r);
/* Verify the full substream was consumed (up to the last byte boundary). */
int zc_reader_finish(zreader_t *r);

typedef struct zwriter {
    FILE *f;
    uint8_t buf[ZC_WRITER_BUF_SIZE];
    size_t buf_pos;
    uint32_t acc;
    int bits;
    int error;
    uint64_t bytes_out;     /* complete bytes handed to the sink */
    uint32_t *crc_acc;      /* optional: CRC over every raw byte emitted */
} zwriter_t;

void zc_writer_init(zwriter_t *w, FILE *f);
int zc_writer_bits(zwriter_t *w, uint32_t value, unsigned n);
int zc_writer_align(zwriter_t *w);          /* zero-pad to byte boundary */
int zc_writer_raw(zwriter_t *w, const uint8_t *data, size_t len);
int zc_writer_finish(zwriter_t *w);         /* align + flush buffer */

#endif /* ZARC_BITIO_H */
