/*
 * codec.h - file-level streaming compression/decompression driver.
 *
 * A file is a sequence of DEFLATE-style blocks sharing one 32 KiB window.
 * The decoder streams through a bounded substream reader and never
 * allocates output proportional to the claimed size: all output flows
 * through a sink while a hard byte cap is enforced.
 */
#ifndef ZARC_CODEC_H
#define ZARC_CODEC_H

#include <stdint.h>
#include <stdio.h>
#include "bitio.h"
#include "lz.h"
#include "zarc.h"

/* Compress exactly input_size bytes from in into the bit writer.
 * Updates *crc over the plaintext and *csize_out with emitted bytes. */
int zc_compress_stream(FILE *in, uint64_t input_size, zwriter_t *w,
                       int level, uint32_t *crc, uint64_t *csize_out,
                       char *errbuf, size_t errbuf_size);

/* A bounded output sink (zc_sink_t) is defined in lz.h. */

/* File sink: streams into an open FILE and counts bytes/crc. */
typedef struct zc_file_sink {
    FILE *f;
    uint64_t written;
    uint64_t cap;
    uint32_t crc;
} zc_file_sink_t;

void zc_file_sink_init(zc_file_sink_t *s, FILE *f, uint64_t cap);
int zc_file_sink_write(void *ctx, const uint8_t *data, size_t len);

/* Counting sink: discards output but verifies size/crc (used by --test). */
typedef struct zc_count_sink {
    uint64_t written;
    uint64_t cap;
    uint32_t crc;
} zc_count_sink_t;

void zc_count_sink_init(zc_count_sink_t *s, uint64_t cap);
int zc_count_sink_write(void *ctx, const uint8_t *data, size_t len);

/* Return the plaintext CRC accumulated by either sink type. */
uint32_t zc_sink_crc(const zc_sink_t *sink);
uint64_t zc_sink_written(const zc_sink_t *sink);

/* Decompress a substream of exactly csize bytes from the reader.
 * claimed_size is trusted only after the caller's budget/ratio checks;
 * the sink cap must equal claimed_size so one extra byte is fatal. */
int zc_decompress_stream(zreader_t *r, uint64_t csize,
                         uint64_t claimed_size, const zc_sink_t *sink,
                         uint32_t *crc_out,
                         char *errbuf, size_t errbuf_size);

#endif /* ZARC_CODEC_H */
