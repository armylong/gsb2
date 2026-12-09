/*
 * huffman.h - canonical Huffman trees plus DEFLATE dynamic-tree headers.
 */
#ifndef ZARC_HUFFMAN_H
#define ZARC_HUFFMAN_H

#include <stdint.h>
#include "bitio.h"
#include "zarc.h"

#define ZC_MAX_LIT_SYMBOLS 286
#define ZC_MAX_DIST_SYMBOLS 30
#define ZC_MAX_CL_SYMBOLS 19

typedef struct ztree {
    uint16_t lens[ZC_MAX_LIT_SYMBOLS];
    uint16_t codes[ZC_MAX_LIT_SYMBOLS];
    uint16_t n;            /* number of symbols described by lens */
    int empty_allowed;     /* distance trees may describe no symbols */

    /* Precomputed fast-decode table.  For each code length L, symbols of
     * that length are stored in canonical order starting at off[L]; the
     * reversed wire code maps to an index within that run.  count[L] is
     * the number of symbols and first_rev[L] the smallest reversed code. */
    uint16_t count[ZC_MAX_CODE_LEN + 1];
    uint16_t off[ZC_MAX_CODE_LEN + 2];
    uint16_t sym_by_len[ZC_MAX_LIT_SYMBOLS];
    uint16_t rev_by_len[ZC_MAX_LIT_SYMBOLS]; /* reversed wire code per entry */
} ztree_t;

/* Build canonical codes from per-symbol code lengths.
 * Rejects incomplete / over-subscribed / over-long trees. */
int zc_tree_build(ztree_t *t, const uint8_t *lens, uint16_t n,
                  int empty_allowed);

/* Compute length-limited (max ZC_MAX_CODE_LEN bits) optimal code lengths
 * from symbol frequencies using the package-merge algorithm.  At least one
 * non-zero frequency is required. */
int zc_tree_lengths_from_freqs(const uint64_t *freq, uint16_t n,
                               uint8_t *lens);

void zc_tree_fixed_lit(ztree_t *t);
void zc_tree_fixed_dist(ztree_t *t);

/* Encode/decode one symbol (LSB-first reversed code on the wire). */
int zc_tree_encode(zwriter_t *w, const ztree_t *t, uint16_t sym);
int zc_tree_decode(zreader_t *r, const ztree_t *t, uint16_t *sym);

/* DEFLATE dynamic header: code-length alphabet run-length encoding. */
int zc_read_code_length_tables(zreader_t *r, ztree_t *lit, ztree_t *dist);
int zc_write_code_length_tables(zwriter_t *w, const ztree_t *lit,
                                const ztree_t *dist);

/* Extra-bit tables shared with the LZ block codec.
 * Length symbols are 257..285 (29 entries); distance symbols are 0..29. */
extern const uint8_t zc_len_extra[29];
extern const uint16_t zc_len_base[29];
extern const uint8_t zc_dist_extra[30];
extern const uint16_t zc_dist_base[30];

#endif /* ZARC_HUFFMAN_H */
