/*
 * lz.c - LZ77 hash-chain tokenizer and per-block encode/decode.
 */
#include "lz.h"
#include "util.h"

#include <stdlib.h>
#include <string.h>
#include <stdio.h>

/* ------------------------------------------------------------------ */
/* hash chains over the sliding window                                */
/* ------------------------------------------------------------------ */

#define ZC_HASH_BITS 15
#define ZC_HASH_SIZE (1u << ZC_HASH_BITS)
#define ZC_HASH_MASK (ZC_HASH_SIZE - 1u)
#define ZC_NO_POS UINT32_MAX

static uint32_t hash3(const uint8_t *p)
{
    uint32_t h = (uint32_t)p[0] << 10 ^ (uint32_t)p[1] << 5 ^ p[2];
    h = (h * 2654435761u) >> (32 - ZC_HASH_BITS);
    return h & ZC_HASH_MASK;
}

void zc_lz_init(zc_lz_state_t *st)
{
    memset(st->ring, 0, sizeof(st->ring));
    st->ring_len = 0;
    for (uint32_t i = 0; i < ZC_HASH_SIZE; i++)
        st->head[i] = ZC_NO_POS;
    for (uint32_t i = 0; i < ZC_WINDOW_SIZE; i++)
        st->prev[i] = ZC_NO_POS;
    st->total_in = 0;
}

static uint32_t ring_idx(uint64_t total_pos)
{
    return (uint32_t)(total_pos % ZC_WINDOW_SIZE);
}

static const uint8_t *ring_ptr(zc_lz_state_t *st, uint64_t total_pos)
{
    return st->ring + ring_idx(total_pos);
}

/* Compare up to max_len bytes of history at global pos against block data
 * starting at block_off; handles wrap-around of the ring. */
static uint32_t ring_compare(zc_lz_state_t *st, uint64_t hist_pos,
                             const uint8_t *block, size_t block_off,
                             size_t block_len, uint32_t max_len)
{
    uint32_t matched = 0;
    while (matched < max_len) {
        uint8_t a = *ring_ptr(st, hist_pos + matched);
        uint8_t b;
        size_t boff = block_off + matched;
        if (boff < block_len)
            b = block[boff];
        else
            b = *ring_ptr(st, st->total_in + (boff - block_len));
        if (a != b)
            break;
        matched++;
    }
    return matched;
}

/* Insert block[0..ins) bytes into the window and update chains. */
static void ring_insert(zc_lz_state_t *st, const uint8_t *block,
                        size_t ins, size_t block_len)
{
    for (size_t i = 0; i < ins; i++) {
        uint32_t idx = (uint32_t)(st->total_in % ZC_WINDOW_SIZE);
        st->ring[idx] = block[i];
        if (st->ring_len < ZC_WINDOW_SIZE)
            st->ring_len++;
        if (i + 2 < block_len) {
            uint32_t h = hash3(block + i);
            /* Chain the new node to the previous occupant of this hash.
             * prev[] stores the predecessor's global position so chain
             * walks never rely on ambiguous ring-slot arithmetic. */
            st->prev[idx] = st->head[h];
            st->head[h] = (uint32_t)st->total_in;
        } else {
            st->prev[idx] = ZC_NO_POS;
        }
        st->total_in++;
    }
}

/* ------------------------------------------------------------------ */
/* tokenizer                                                          */
/* ------------------------------------------------------------------ */

static int level_chain_limit(int level)
{
    static const int limits[10] = {0, 4, 8, 16, 32, 64, 96, 128, 192, 256};
    if (level < 0) level = 0;
    if (level > 9) level = 9;
    return limits[level];
}

int zc_lz_tokenize(zc_lz_state_t *st, const uint8_t *block, size_t len,
                   int level, ztok_t *tokens, size_t *ntokens)
{
    size_t n = 0;
    size_t i = 0;
    int chain_limit = level_chain_limit(level);
    int lazy = (level >= 3);
    int good_len = (level >= 6) ? 64 : 32;

    ztok_t pending;
    int have_pending = 0;
    uint32_t stop_at = (uint32_t)chain_limit;

    while (i < len) {
        size_t best_len = ZC_MIN_MATCH - 1;
        uint64_t best_pos = 0;

        if (i + 2 < len && st->ring_len >= ZC_MIN_MATCH - 1) {
            uint32_t h = hash3(block + i);
            uint64_t cand = st->head[h];
            int tries = 0;
            uint32_t max_match = (uint32_t)(len - i);
            if (max_match > ZC_MAX_MATCH)
                max_match = ZC_MAX_MATCH;
            stop_at = (max_match >= (uint32_t)good_len)
                          ? (uint32_t)chain_limit
                          : (uint32_t)(chain_limit / 2 + 1);

            while (cand != ZC_NO_POS && (uint32_t)tries < stop_at) {
                if (cand >= st->total_in)
                    break;
                uint64_t dist64 = st->total_in - cand;
                if (dist64 > st->ring_len || dist64 > ZC_WINDOW_SIZE)
                    break;
                uint32_t m = ring_compare(st, cand, block, i, len,
                                          max_match);
                if (m > best_len) {
                    best_len = m;
                    best_pos = cand;
                    if (m >= max_match)
                        break;
                }
                /* Chain walk via stored global predecessor position. */
                uint32_t slot = (uint32_t)(cand % ZC_WINDOW_SIZE);
                uint32_t pred = st->prev[slot];
                if (pred == ZC_NO_POS || pred >= cand)
                    break;
                cand = pred;
                tries++;
            }
        }

        if (best_len >= ZC_MIN_MATCH) {
            /* Lazy matching: see whether the next position matches longer. */
            if (lazy && have_pending && i + 1 < len &&
                best_len < ZC_MAX_MATCH) {
                size_t n2_len = best_len;
                if (i + 3 < len && st->ring_len >= ZC_MIN_MATCH - 1) {
                    uint32_t h2 = hash3(block + i + 1);
                    uint64_t c2 = st->head[h2];
                    int t2 = 0;
                    uint32_t mm2 = (uint32_t)(len - (i + 1));
                    if (mm2 > ZC_MAX_MATCH) mm2 = ZC_MAX_MATCH;
                    while (c2 != ZC_NO_POS && (uint32_t)t2 < stop_at) {
                        uint64_t d2 = st->total_in + 1 - c2;
                        if (d2 > st->ring_len || d2 > ZC_WINDOW_SIZE)
                            break;
                        uint32_t m2 = ring_compare(st, c2, block, i + 1,
                                                   len, mm2);
                        if (m2 > n2_len) n2_len = m2;
                        if (n2_len >= mm2) break;
                        uint32_t slot2 = (uint32_t)(c2 % ZC_WINDOW_SIZE);
                        uint32_t pred2 = st->prev[slot2];
                        if (pred2 == ZC_NO_POS || pred2 >= c2)
                            break;
                        c2 = pred2;
                        t2++;
                    }
                }
                if (n2_len > best_len) {
                    tokens[n++] = pending;
                    have_pending = 0;
                    ring_insert(st, block + i, 1, len - i);
                    i++;
                    continue;
                }
            }

            if (have_pending) {
                tokens[n++] = pending;
                have_pending = 0;
            }
            ztok_t t;
            t.value = (uint16_t)best_len;   /* raw length; fixed up below */
            /* total_in already equals the current byte's global position
             * because every preceding byte was inserted into the window. */
            t.dist = (uint16_t)(st->total_in - best_pos);
            tokens[n++] = t;
            size_t advance = best_len;
            if (advance > len - i)
                advance = len - i;
            ring_insert(st, block + i, advance, len - i);
            i += advance;
        } else {
            if (have_pending) {
                tokens[n++] = pending;
                have_pending = 0;
            }
            pending.value = block[i];
            pending.dist = 0;
            have_pending = 1;
            ring_insert(st, block + i, 1, len - i);
            i++;
        }
    }
    if (have_pending)
        tokens[n++] = pending;

    /* Match tokens keep their raw match length (3..258) in .value;
     * the symbol and extra bits are derived at encode time. */
    *ntokens = n;
    return ZARC_OK;
}

/* ------------------------------------------------------------------ */
/* symbol mapping tables                                              */
/* ------------------------------------------------------------------ */

int zc_length_to_symbol(uint16_t length, uint16_t *sym, uint32_t *extra,
                        unsigned *extra_bits)
{
    if (length < ZC_MIN_MATCH || length > ZC_MAX_MATCH)
        return ZARC_E_INTERNAL;
    for (int s = 0; s < 29; s++) {
        uint16_t top = zc_len_base[s] +
                       (uint16_t)((1u << zc_len_extra[s]) - 1u);
        if (length <= top) {
            *sym = (uint16_t)(257 + s);
            *extra = length - zc_len_base[s];
            *extra_bits = zc_len_extra[s];
            return ZARC_OK;
        }
    }
    return ZARC_E_INTERNAL;
}

int zc_distance_to_symbol(uint16_t dist, uint16_t *sym, uint32_t *extra,
                          unsigned *extra_bits)
{
    if (dist == 0 || dist > ZC_WINDOW_SIZE)
        return ZARC_E_INTERNAL;
    for (int s = 0; s < 30; s++) {
        uint16_t top = zc_dist_base[s] +
                       (uint16_t)((1u << zc_dist_extra[s]) - 1u);
        if (dist <= top) {
            *sym = (uint16_t)s;
            *extra = dist - zc_dist_base[s];
            *extra_bits = zc_dist_extra[s];
            return ZARC_OK;
        }
    }
    return ZARC_E_INTERNAL;
}

/* ------------------------------------------------------------------ */
/* block encode                                                       */
/* ------------------------------------------------------------------ */

static int encode_stored(zwriter_t *w, const uint8_t *block, size_t len,
                         int is_final, uint64_t *bytes_written)
{
    int rc;
    if ((rc = zc_writer_bits(w, (uint32_t)is_final, 1)) != ZARC_OK ||
        (rc = zc_writer_bits(w, ZC_BTYPE_STORED, 2)) != ZARC_OK ||
        (rc = zc_writer_align(w)) != ZARC_OK)
        return rc;
    if (len > 0xFFFF)
        return ZARC_E_INTERNAL;
    uint8_t hdr[4];
    uint16_t l = (uint16_t)len;
    zc_put_u16(hdr, l);
    zc_put_u16(hdr + 2, (uint16_t)~l);
    uint64_t before = w->bytes_out;
    if ((rc = zc_writer_raw(w, hdr, 4)) != ZARC_OK ||
        (len > 0 && (rc = zc_writer_raw(w, block, len)) != ZARC_OK))
        return rc;
    *bytes_written = w->bytes_out - before + 1; /* +1: header bits byte */
    return ZARC_OK;
}

static int encode_huffman(zwriter_t *w, const ztok_t *tokens, size_t ntokens,
                          const ztree_t *lit, const ztree_t *dist,
                          int btype, int is_final)
{
    int rc;
    if ((rc = zc_writer_bits(w, (uint32_t)is_final, 1)) != ZARC_OK ||
        (rc = zc_writer_bits(w, (uint32_t)btype, 2)) != ZARC_OK)
        return rc;
    if (btype == ZC_BTYPE_DYNAMIC &&
        (rc = zc_write_code_length_tables(w, lit, dist)) != ZARC_OK)
        return rc;

    for (size_t k = 0; k < ntokens; k++) {
        if (tokens[k].dist == 0) {
            if ((rc = zc_tree_encode(w, lit, tokens[k].value)) != ZARC_OK)
                return rc;
            continue;
        }
        uint16_t lsym, dsym;
        uint32_t lextra, dextra;
        unsigned lbits, dbits;
        if ((rc = zc_length_to_symbol(tokens[k].value, &lsym, &lextra,
                                      &lbits)) != ZARC_OK ||
            (rc = zc_tree_encode(w, lit, lsym)) != ZARC_OK)
            return rc;
        if (lbits > 0 &&
            (rc = zc_writer_bits(w, lextra, lbits)) != ZARC_OK)
            return rc;
        if ((rc = zc_distance_to_symbol(tokens[k].dist, &dsym, &dextra,
                                        &dbits)) != ZARC_OK ||
            (rc = zc_tree_encode(w, dist, dsym)) != ZARC_OK)
            return rc;
        if (dbits > 0 &&
            (rc = zc_writer_bits(w, dextra, dbits)) != ZARC_OK)
            return rc;
    }
    return zc_tree_encode(w, lit, 256);
}

/* Build frequency tables for the two alphabets from a token stream. */
static void build_freqs(const ztok_t *tokens, size_t ntokens,
                        uint64_t *lit_freq, uint64_t *dist_freq)
{
    memset(lit_freq, 0, ZC_MAX_LIT_SYMBOLS * sizeof(uint64_t));
    memset(dist_freq, 0, ZC_MAX_DIST_SYMBOLS * sizeof(uint64_t));
    lit_freq[256] = 1;                          /* EOB */
    for (size_t k = 0; k < ntokens; k++) {
        if (tokens[k].dist == 0) {
            lit_freq[tokens[k].value]++;
        } else {
            uint16_t lsym, dsym;
            uint32_t le, de;
            unsigned lb, db;
            if (zc_length_to_symbol(tokens[k].value, &lsym, &le, &lb) ==
                    ZARC_OK &&
                zc_distance_to_symbol(tokens[k].dist, &dsym, &de, &db) ==
                    ZARC_OK) {
                lit_freq[lsym]++;
                dist_freq[dsym]++;
            }
        }
    }
}

int zc_block_encode(zwriter_t *w, zc_lz_state_t *st,
                    const uint8_t *block, size_t len,
                    int level, int is_final, uint64_t *bytes_written)
{
    if (len > ZC_BLOCK_SIZE)
        return ZARC_E_INTERNAL;

    /* Level 0, or an empty block: stored blocks need no Huffman tree, which
     * also avoids constructing a degenerate single-symbol lit tree. */
    if (level == 0 || len == 0) {
        return encode_stored(w, block, len, is_final, bytes_written);
    }

    ztok_t *tokens = (ztok_t *)malloc((len + 1) * sizeof(ztok_t));
    if (!tokens)
        return ZARC_E_MEMORY;
    size_t ntokens = 0;
    int rc = zc_lz_tokenize(st, block, len, level, tokens, &ntokens);
    if (rc != ZARC_OK) {
        free(tokens);
        return rc;
    }

    /* Keep the frequency/length/tree working set on the heap: the two
     * ztree objects plus their tables are several kilobytes each, so stack
     * allocating them risked overflowing a small thread stack. */
    uint64_t *lit_freq = (uint64_t *)calloc(ZC_MAX_LIT_SYMBOLS,
                                            sizeof(uint64_t));
    uint64_t *dist_freq = (uint64_t *)calloc(ZC_MAX_DIST_SYMBOLS,
                                             sizeof(uint64_t));
    uint8_t *lit_lens = (uint8_t *)calloc(ZC_MAX_LIT_SYMBOLS, 1);
    uint8_t *dist_lens = (uint8_t *)calloc(ZC_MAX_DIST_SYMBOLS, 1);
    ztree_t *lit = (ztree_t *)malloc(sizeof(ztree_t));
    ztree_t *dist = (ztree_t *)malloc(sizeof(ztree_t));
    if (!lit_freq || !dist_freq || !lit_lens || !dist_lens || !lit || !dist) {
        free(tokens); free(lit_freq); free(dist_freq);
        free(lit_lens); free(dist_lens); free(lit); free(dist);
        return ZARC_E_MEMORY;
    }

    build_freqs(tokens, ntokens, lit_freq, dist_freq);

    rc = zc_tree_lengths_from_freqs(lit_freq, ZC_MAX_LIT_SYMBOLS, lit_lens);
    if (rc != ZARC_OK) goto out_encode;

    int dist_used = 0;
    for (int i = 0; i < ZC_MAX_DIST_SYMBOLS; i++)
        if (dist_freq[i] != 0) { dist_used = 1; break; }
    if (dist_used) {
        rc = zc_tree_lengths_from_freqs(dist_freq, ZC_MAX_DIST_SYMBOLS,
                                        dist_lens);
        if (rc != ZARC_OK) goto out_encode;
    }

    rc = zc_tree_build(lit, lit_lens, ZC_MAX_LIT_SYMBOLS, 0);
    if (rc != ZARC_OK) goto out_encode;
    rc = zc_tree_build(dist, dist_lens, ZC_MAX_DIST_SYMBOLS, 1);
    if (rc != ZARC_OK) goto out_encode;

    uint64_t before = w->bytes_out;
    rc = encode_huffman(w, tokens, ntokens, lit, dist,
                        ZC_BTYPE_DYNAMIC, is_final);
out_encode:
    free(tokens); free(lit_freq); free(dist_freq);
    free(lit_lens); free(dist_lens); free(lit); free(dist);
    if (rc != ZARC_OK)
        return rc;
    *bytes_written = w->bytes_out - before;
    if (w->bits > 0)
        *bytes_written += 1;             /* pending partial byte */
    return ZARC_OK;
}

/* ------------------------------------------------------------------ */
/* block decode                                                       */
/* ------------------------------------------------------------------ */

static int sink_put(const zc_sink_t *sink, uint8_t b)
{
    return sink->write(sink->ctx, &b, 1);
}

static int decode_stored(zreader_t *r, const zc_sink_t *sink,
                         zc_lz_state_t *st, size_t *produced)
{
    int rc = zc_reader_align(r);
    if (rc != ZARC_OK)
        return rc;
    uint8_t hdr[4];
    for (int i = 0; i < 4; i++) {
        if ((rc = zc_reader_byte(r, &hdr[i])) != ZARC_OK)
            return rc;
    }
    uint16_t len = zc_get_u16(hdr);
    uint16_t nlen = zc_get_u16(hdr + 2);
    if ((uint16_t)~len != nlen)
        return ZARC_E_FORMAT;

    uint8_t chunk[1024];
    uint16_t left = len;
    while (left > 0) {
        uint16_t take = left > sizeof(chunk) ? (uint16_t)sizeof(chunk)
                                             : left;
        for (uint16_t i = 0; i < take; i++) {
            uint8_t b;
            if ((rc = zc_reader_byte(r, &b)) != ZARC_OK)
                return rc;
            chunk[i] = b;
        }
        if ((rc = sink->write(sink->ctx, chunk, take)) != ZARC_OK)
            return rc;
        for (uint16_t i = 0; i < take; i++) {
            st->ring[(uint32_t)(st->total_in % ZC_WINDOW_SIZE)] = chunk[i];
            st->total_in++;
        }
        if (st->ring_len < ZC_WINDOW_SIZE) {
            uint32_t add = take;
            if (add > ZC_WINDOW_SIZE - st->ring_len)
                add = ZC_WINDOW_SIZE - st->ring_len;
            st->ring_len += add;
        }
        *produced += take;
        left = (uint16_t)(left - take);
    }
    return ZARC_OK;
}

/* Emit a validated back-reference, byte by byte (overlapping copies). */
static int emit_match(zc_lz_state_t *st, const zc_sink_t *sink,
                      uint32_t dist, uint16_t length, size_t *produced)
{
    if (dist == 0 || dist > st->ring_len || dist > ZC_WINDOW_SIZE)
        return ZARC_E_FORMAT;
    int rc;
    for (uint16_t i = 0; i < length; i++) {
        uint64_t src = st->total_in - dist;
        uint8_t b = st->ring[(uint32_t)(src % ZC_WINDOW_SIZE)];
        if ((rc = sink_put(sink, b)) != ZARC_OK)
            return rc;
        st->ring[(uint32_t)(st->total_in % ZC_WINDOW_SIZE)] = b;
        st->total_in++;
        if (st->ring_len < ZC_WINDOW_SIZE)
            st->ring_len++;
        (*produced)++;
    }
    return ZARC_OK;
}

int zc_block_decode(zreader_t *r, zc_lz_state_t *st,
                    const zc_sink_t *sink,
                    int *final_out, size_t *produced)
{
    uint32_t bfinal, btype;
    int rc;
    if ((rc = zc_reader_bits(r, 1, &bfinal)) != ZARC_OK ||
        (rc = zc_reader_bits(r, 2, &btype)) != ZARC_OK)
        return rc;
    *final_out = (int)bfinal;
    *produced = 0;

    if (btype == ZC_BTYPE_STORED)
        return decode_stored(r, sink, st, produced);

    /* Heap-allocate the decode trees to keep the per-block stack small. */
    ztree_t *lit = (ztree_t *)malloc(sizeof(ztree_t));
    ztree_t *dist = (ztree_t *)malloc(sizeof(ztree_t));
    if (!lit || !dist) {
        free(lit);
        free(dist);
        return ZARC_E_MEMORY;
    }
    if (btype == ZC_BTYPE_FIXED) {
        zc_tree_fixed_lit(lit);
        zc_tree_fixed_dist(dist);
    } else if (btype == ZC_BTYPE_DYNAMIC) {
        rc = zc_read_code_length_tables(r, lit, dist);
        if (rc != ZARC_OK) {
            free(lit);
            free(dist);
            return rc;
        }
    } else {
        free(lit);
        free(dist);
        return ZARC_E_FORMAT;               /* btype 3 is reserved */
    }

    for (;;) {
        uint16_t sym;
        if ((rc = zc_tree_decode(r, lit, &sym)) != ZARC_OK) {
            free(lit); free(dist);
            return rc;
        }
        if (sym < 256) {
            if ((rc = sink_put(sink, (uint8_t)sym)) != ZARC_OK) {
                free(lit); free(dist);
                return rc;
            }
            st->ring[(uint32_t)(st->total_in % ZC_WINDOW_SIZE)] =
                (uint8_t)sym;
            st->total_in++;
            if (st->ring_len < ZC_WINDOW_SIZE)
                st->ring_len++;
            (*produced)++;
            continue;
        }
        if (sym == 256) {
            free(lit);
            free(dist);
            return ZARC_OK;
        }
        if (sym > 285) {
            free(lit); free(dist);
            return ZARC_E_FORMAT;
        }

        unsigned li = sym - 257;
        uint32_t lextra = 0;
        if (zc_len_extra[li] > 0 &&
            (rc = zc_reader_bits(r, zc_len_extra[li], &lextra)) != ZARC_OK) {
            free(lit); free(dist);
            return rc;
        }
        uint32_t length = zc_len_base[li] + lextra;
        if (length < ZC_MIN_MATCH || length > ZC_MAX_MATCH) {
            free(lit); free(dist);
            return ZARC_E_FORMAT;
        }

        uint16_t dsym;
        if ((rc = zc_tree_decode(r, dist, &dsym)) != ZARC_OK) {
            free(lit); free(dist);
            return rc;
        }
        if (dsym >= ZC_MAX_DIST_SYMBOLS) {
            free(lit); free(dist);
            return ZARC_E_FORMAT;
        }
        uint32_t dextra = 0;
        if (zc_dist_extra[dsym] > 0 &&
            (rc = zc_reader_bits(r, zc_dist_extra[dsym], &dextra))
                != ZARC_OK) {
            free(lit); free(dist);
            return rc;
        }
        uint64_t d64 = (uint64_t)zc_dist_base[dsym] + dextra;
        if (d64 == 0 || d64 > ZC_WINDOW_SIZE) {
            free(lit); free(dist);
            return ZARC_E_FORMAT;
        }
        rc = emit_match(st, sink, (uint32_t)d64, (uint16_t)length, produced);
        if (rc != ZARC_OK) {
            free(lit); free(dist);
            return rc;
        }
    }
}
