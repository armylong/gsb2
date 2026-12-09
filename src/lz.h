/*
 * lz.h - LZ77 tokenizer and per-block DEFLATE-style codec.
 *
 * Blocks are at most ZC_BLOCK_SIZE input bytes; the 32 KiB match window
 * (zc_lz_state.ring) persists across blocks of the same file.
 */
#ifndef ZARC_LZ_H
#define ZARC_LZ_H

#include <stdint.h>
#include "bitio.h"
#include "huffman.h"
#include "zarc.h"

#define ZC_WINDOW_SIZE 32768u
#define ZC_BLOCK_SIZE 32768u
#define ZC_MAX_MATCH 258u
#define ZC_MIN_MATCH 3u

typedef struct ztok {
    uint16_t value;   /* <256 literal; 256 EOB; else length symbol (257..285) */
    uint16_t dist;    /* absolute back-reference distance when value>=257 */
} ztok_t;

typedef struct zc_lz_state {
    uint8_t ring[ZC_WINDOW_SIZE];   /* sliding history, latest byte at tail */
    uint32_t ring_len;              /* valid bytes, up to ZC_WINDOW_SIZE */
    uint32_t head[1u << 15];        /* hash head; UINT32_MAX = empty       */
    uint32_t prev[ZC_WINDOW_SIZE];  /* predecessor global pos, ring-indexed */
    uint64_t total_in;              /* bytes ever inserted into the window */
} zc_lz_state_t;

void zc_lz_init(zc_lz_state_t *st);

/* Tokenize block[0..len) into tokens_out (caller guarantees enough room:
 * one token per input byte plus one EOB). */
int zc_lz_tokenize(zc_lz_state_t *st, const uint8_t *block, size_t len,
                   int level, ztok_t *tokens_out, size_t *ntokens);

/* Block types, mirroring DEFLATE btype values. */
enum { ZC_BTYPE_STORED = 0, ZC_BTYPE_FIXED = 1, ZC_BTYPE_DYNAMIC = 2 };

/* Encode one block.  is_final marks the last block of the file.
 * On return *bytes_written holds the substream size produced. */
int zc_block_encode(zwriter_t *w, zc_lz_state_t *st,
                    const uint8_t *block, size_t len,
                    int level, int is_final, uint64_t *bytes_written);

/* Output sink for the decoder: receives each produced byte.
 * The concrete sink types (file/count) live in codec.h. */
typedef struct zc_sink {
    void *ctx;
    int (*write)(void *ctx, const uint8_t *data, size_t len);
} zc_sink_t;

/* Decode one block starting at the reader's current position.
 * *final_out receives the BFINAL flag; *produced the output byte count. */
int zc_block_decode(zreader_t *r, zc_lz_state_t *st,
                    const zc_sink_t *sink,
                    int *final_out, size_t *produced);

/* Map a length/distance value to its DEFLATE symbol + extra bits. */
int zc_length_to_symbol(uint16_t length, uint16_t *sym, uint32_t *extra,
                        unsigned *extra_bits);
int zc_distance_to_symbol(uint16_t dist, uint16_t *sym, uint32_t *extra,
                          unsigned *extra_bits);

#endif /* ZARC_LZ_H */
