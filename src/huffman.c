/*
 * huffman.c - canonical Huffman coding, length-limited package-merge,
 *             DEFLATE dynamic-tree header read/write and bit-level decode.
 */
#include "huffman.h"
#include "util.h"

#include <stdlib.h>
#include <string.h>
#include <stdio.h>

/* DEFLATE length codes 257..285. */
const uint16_t zc_len_base[29] = {
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
};
const uint8_t zc_len_extra[29] = {
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
};

/* DEFLATE distance codes 0..29. */
const uint16_t zc_dist_base[30] = {
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
    8193, 12289, 16385, 24577
};
const uint8_t zc_dist_extra[30] = {
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
};

/* ------------------------------------------------------------------ */
/* canonical code construction / validation                           */
/* ------------------------------------------------------------------ */

int zc_tree_build(ztree_t *t, const uint8_t *lens, uint16_t n,
                  int empty_allowed)
{
    if (n > ZC_MAX_LIT_SYMBOLS)
        return ZARC_E_USAGE;
    memset(t, 0, sizeof(*t));
    t->n = n;
    t->empty_allowed = empty_allowed;

    uint32_t bl_count[ZC_MAX_CODE_LEN + 1] = {0};
    for (uint16_t i = 0; i < n; i++) {
        if (lens[i] > ZC_MAX_CODE_LEN)
            return ZARC_E_FORMAT;
        t->lens[i] = lens[i];
        bl_count[lens[i]]++;
    }
    if (bl_count[0] == n)
        return empty_allowed ? ZARC_OK : ZARC_E_FORMAT;

    /* Count used symbols.  A distance tree may legally contain exactly
     * one symbol (RFC 1951: single code of length 1, value 0), which is
     * not Kraft-complete on its own but decodes unambiguously. */
    unsigned used = 0;
    for (unsigned len = 1; len <= ZC_MAX_CODE_LEN; len++)
        used += bl_count[len];
    int single = (used == 1);

    /* Kraft inequality: a multi-symbol tree must be exactly complete. */
    if (!(empty_allowed && single)) {
        uint32_t kraft = 0;
        for (unsigned len = 1; len <= ZC_MAX_CODE_LEN; len++)
            kraft += bl_count[len] << (ZC_MAX_CODE_LEN - len);
        if (kraft != (1u << ZC_MAX_CODE_LEN))
            return ZARC_E_FORMAT;
    }

    /* Canonical code assignment (RFC 1951 algorithm).  Zero-length
     * symbols take no code space; the recurrence only starts at len 1. */
    uint32_t next_code[ZC_MAX_CODE_LEN + 1] = {0};
    uint32_t code = 0;
    next_code[1] = 0;
    for (unsigned bits = 2; bits <= ZC_MAX_CODE_LEN; bits++) {
        code = (code + bl_count[bits - 1]) << 1;
        next_code[bits] = code;
    }
    for (uint16_t i = 0; i < n; i++) {
        if (lens[i] != 0)
            t->codes[i] = (uint16_t)next_code[lens[i]]++;
    }

    /* Precompute the fast-decode tables.  Symbols of each length are
     * ordered by their reversed (wire) code, so the wire value minus the
     * first reversed code is a direct index into sym_by_len. */
    for (unsigned len = 1; len <= ZC_MAX_CODE_LEN; len++)
        t->count[len] = (uint16_t)bl_count[len];
    for (unsigned len = 1; len <= ZC_MAX_CODE_LEN; len++)
        t->off[len + 1] = (uint16_t)(t->off[len] + bl_count[len]);

    /* Gather (reversed code, symbol) pairs, then sort by reversed code so
     * each length bucket is contiguous and indexable. */
    struct { uint16_t rev; uint16_t sym; } pairs[ZC_MAX_LIT_SYMBOLS];
    uint16_t npairs = 0;
    for (uint16_t i = 0; i < n; i++) {
        if (lens[i] == 0)
            continue;
        unsigned len = lens[i];
        uint32_t canon = t->codes[i];
        uint32_t rev = 0;
        for (unsigned k = 0; k < len; k++)
            rev = (rev << 1) | ((canon >> k) & 1u);
        pairs[npairs].rev = (uint16_t)rev;
        pairs[npairs].sym = i;
        npairs++;
    }
    /* Insertion sort (n <= 286) by (code length, reversed code) so each
     * length bucket stays contiguous and is internally wire-ordered. */
    for (uint16_t i = 1; i < npairs; i++) {
        uint16_t rv = pairs[i].rev, sv = pairs[i].sym;
        unsigned lv = lens[sv];
        int16_t j = (int16_t)i - 1;
        while (j >= 0) {
            unsigned lj = lens[pairs[j].sym];
            if (lj < lv || (lj == lv && pairs[j].rev <= rv))
                break;
            pairs[j + 1] = pairs[j];
            j--;
        }
        pairs[j + 1].rev = rv;
        pairs[j + 1].sym = sv;
    }
    /* Fill the flat, per-length symbol and reversed-code tables. */
    for (uint16_t i = 0; i < npairs; i++) {
        t->sym_by_len[i] = pairs[i].sym;
        t->rev_by_len[i] = pairs[i].rev;
    }
    return ZARC_OK;
}

/* ------------------------------------------------------------------ */
/* length-limited Huffman code lengths                                */
/*                                                                    */
/* Follows zlib's trees.c gen_bitlen/gen_codes approach: build a      */
/* minimum-redundancy tree with a two-entry heap tracked through      */
/* parent/child arrays, then read depths and clamp them to the        */
/* maximum code length by propagating the overflow upward.            */
/* ------------------------------------------------------------------ */

#define ZC_MAX_BITS ZC_MAX_CODE_LEN

int zc_tree_lengths_from_freqs(const uint64_t *freq, uint16_t n,
                               uint8_t *lens)
{
    memset(lens, 0, n);

    /* Gather the symbols that actually occur, in frequency order via
     * a simple selection (n <= 286, so O(n^2) is acceptable and keeps
     * the code dependency-free). */
    uint16_t syms[ZC_MAX_LIT_SYMBOLS];
    uint64_t fv[ZC_MAX_LIT_SYMBOLS];
    uint16_t m = 0;
    for (uint16_t i = 0; i < n; i++) {
        if (freq[i] != 0) {
            syms[m] = i;
            fv[m] = freq[i];
            m++;
        }
    }
    if (m == 0)
        return ZARC_E_USAGE;
    if (m == 1) {
        lens[syms[0]] = 1;
        return ZARC_OK;
    }
    /* Sort by ascending frequency (insertion sort; ties by symbol). */
    for (uint16_t i = 1; i < m; i++) {
        uint64_t kf = fv[i];
        uint16_t ks = syms[i];
        int16_t j = (int16_t)i - 1;
        while (j >= 0 && (fv[j] > kf || (fv[j] == kf && syms[j] > ks))) {
            fv[j + 1] = fv[j];
            syms[j + 1] = syms[j];
            j--;
        }
        fv[j + 1] = kf;
        syms[j + 1] = ks;
    }

    /*
     * Build the Huffman tree with the two-queue algorithm.  Queue 1 holds
     * the original leaves (already frequency-sorted), queue 2 receives the
     * internal nodes in non-decreasing weight order; each step takes the
     * two lightest nodes across both queues.  n <= 286 so the linear
     * scans are cheap, and the construction always yields a full tree.
     */
    size_t nodes = (size_t)2 * m;
    uint64_t *weight = (uint64_t *)calloc(nodes, sizeof(uint64_t));
    uint16_t *dad = (uint16_t *)calloc(nodes, sizeof(uint16_t));
    if (!weight || !dad) {
        free(weight);
        free(dad);
        return ZARC_E_MEMORY;
    }
    for (uint16_t k = 0; k < m; k++)
        weight[k] = fv[k];

    uint16_t *q1 = (uint16_t *)malloc(nodes * sizeof(uint16_t));
    uint16_t *q2 = (uint16_t *)malloc(nodes * sizeof(uint16_t));
    if (!q1 || !q2) {
        free(weight); free(dad); free(q1); free(q2);
        return ZARC_E_MEMORY;
    }
    size_t q1h = 0, q1t = 0, q2h = 0, q2t = 0;
    for (uint16_t k = 0; k < m; k++)
        q1[q1t++] = k;                       /* leaves, frequency-sorted */

    /* Remove and return the lightest node from the head of either queue. */
    #define ZC_TAKE(OUT) do {                                         \
        int from1;                                                    \
        if (q1h == q1t) from1 = 0;                                   \
        else if (q2h == q2t) from1 = 1;                              \
        else from1 = (weight[q1[q1h]] <= weight[q2[q2h]]);           \
        if (from1) (OUT) = q1[q1h++]; else (OUT) = q2[q2h++];        \
    } while (0)

    uint16_t next = m;
    uint16_t root = 0;
    for (;;) {
        uint16_t a, b;
        ZC_TAKE(a);
        if (q1h == q1t && q2h == q2t) { root = a; break; }
        ZC_TAKE(b);
        uint16_t par = next++;
        weight[par] = weight[a] + weight[b];
        dad[a] = par;
        dad[b] = par;
        q2[q2t++] = par;                     /* internal nodes stay sorted */
    }

    /* Assign raw depths by walking from each leaf up to the root. */
    uint8_t *depth = (uint8_t *)calloc(m, sizeof(uint8_t));
    if (!depth) {
        free(weight); free(dad); free(q1); free(q2);
        return ZARC_E_MEMORY;
    }
    uint8_t max_depth = 0;
    for (uint16_t k = 0; k < m; k++) {
        uint16_t cur = k;
        unsigned d = 0;
        while (cur != root) {
            cur = dad[cur];
            d++;
            if (d > 255) {
                free(weight); free(dad); free(q1); free(q2); free(depth);
                return ZARC_E_INTERNAL;
            }
        }
        depth[k] = (uint8_t)d;
        if (d > max_depth) max_depth = (uint8_t)d;
    }
    free(q1);
    free(q2);

    memset(lens, 0, n);

    if (max_depth <= ZC_MAX_BITS) {
        /* The unrestricted Huffman tree already fits the depth limit:
         * use its optimal depths directly (it is Kraft-complete). */
        for (uint16_t k = 0; k < m; k++)
            lens[syms[k]] = depth[k];
    } else {
        /* Depth limit exceeded.  Build a guaranteed-complete bounded tree
         * by repeatedly splitting a leaf at the shallowest level, starting
         * from one root leaf until exactly m leaves exist.  Each split
         * adds one leaf, so the count is conserved; m <= 286 < 2^MAX
         * guarantees we finish without exceeding the depth limit. */
        unsigned bl_count[ZC_MAX_BITS + 1];
        memset(bl_count, 0, sizeof(bl_count));
        bl_count[0] = 1;
        unsigned count = 1;
        while (count < m) {
            int d = 0;
            while (d < (int)ZC_MAX_BITS && bl_count[d] == 0)
                d++;
            if (d >= (int)ZC_MAX_BITS) {
                free(weight); free(dad); free(depth);
                return ZARC_E_INTERNAL;
            }
            bl_count[d]--;
            bl_count[d + 1] += 2;     /* one leaf splits into two children */
            count++;
        }
        /* Shortest lengths go to the highest-frequency symbols. */
        uint16_t pos = 0;
        for (unsigned len = 1; len <= ZC_MAX_BITS; len++) {
            for (unsigned k = 0; k < bl_count[len]; k++) {
                if (pos >= m) {
                    free(weight); free(dad); free(depth);
                    return ZARC_E_INTERNAL;
                }
                lens[syms[pos++]] = (uint8_t)len;
            }
        }
        if (pos != m) {
            free(weight); free(dad); free(depth);
            return ZARC_E_INTERNAL;
        }
    }

    free(weight);
    free(dad);
    free(depth);

    /* Final invariant: the result must be a complete prefix code. */
    uint64_t target_k = (uint64_t)1 << ZC_MAX_BITS;
    uint64_t kraft = 0;
    for (uint16_t i = 0; i < n; i++)
        if (lens[i] != 0)
            kraft += (uint64_t)1 << (ZC_MAX_BITS - lens[i]);
    if (kraft != target_k)
        return ZARC_E_INTERNAL;
    return ZARC_OK;

    #undef ZC_TAKE
}

/* ------------------------------------------------------------------ */
/* fixed DEFLATE trees                                                 */
/* ------------------------------------------------------------------ */

void zc_tree_fixed_lit(ztree_t *t)
{
    uint8_t lens[ZC_MAX_LIT_SYMBOLS];
    memset(lens, 0, sizeof(lens));
    for (int i = 0; i < 144; i++) lens[i] = 8;
    for (int i = 144; i < 256; i++) lens[i] = 9;
    for (int i = 256; i < 280; i++) lens[i] = 7;
    for (int i = 280; i < 286; i++) lens[i] = 8;
    (void)zc_tree_build(t, lens, ZC_MAX_LIT_SYMBOLS, 0);
}

void zc_tree_fixed_dist(ztree_t *t)
{
    uint8_t lens[ZC_MAX_DIST_SYMBOLS];
    for (int i = 0; i < ZC_MAX_DIST_SYMBOLS; i++)
        lens[i] = 5;
    (void)zc_tree_build(t, lens, ZC_MAX_DIST_SYMBOLS, 1);
}

/* ------------------------------------------------------------------ */
/* encode / decode one symbol                                          */
/* ------------------------------------------------------------------ */

int zc_tree_encode(zwriter_t *w, const ztree_t *t, uint16_t sym)
{
    if (sym >= t->n || t->lens[sym] == 0)
        return ZARC_E_INTERNAL;
    /* Canonical code is stored MSB-first; DEFLATE transmits it reversed. */
    unsigned len = t->lens[sym];
    uint32_t code = t->codes[sym];
    uint32_t rev = 0;
    for (unsigned i = 0; i < len; i++)
        rev = (rev << 1) | ((code >> i) & 1u);
    return zc_writer_bits(w, rev, len);
}

int zc_tree_decode(zreader_t *r, const ztree_t *t, uint16_t *sym)
{
    /* An empty tree has no decodable symbols; reject immediately. */
    if (t->off[ZC_MAX_CODE_LEN + 1] == 0)
        return ZARC_E_FORMAT;

    /* Walk the LSB-first wire bits.  Reversed codes within one length are
     * not numerically contiguous in general, so match the exact reversed
     * value against the (wire-ordered) bucket.  Buckets are small, so the
     * linear scan is cheap and keeps the decoder simple and correct. */
    uint32_t wire = 0;
    for (unsigned len = 1; len <= ZC_MAX_CODE_LEN; len++) {
        uint32_t bit;
        int rc = zc_reader_bits(r, 1, &bit);
        if (rc != ZARC_OK)
            return rc;
        wire |= bit << (len - 1);

        uint16_t cnt = t->count[len];
        if (cnt == 0)
            continue;

        uint16_t base = t->off[len];
        for (uint16_t k = 0; k < cnt; k++) {
            if (t->rev_by_len[base + k] == wire) {
                *sym = t->sym_by_len[base + k];
                return ZARC_OK;
            }
        }
    }
    return ZARC_E_FORMAT;
}

/* ------------------------------------------------------------------ */
/* DEFLATE dynamic-tree headers                                       */
/* ------------------------------------------------------------------ */

static const uint8_t cl_order[ZC_MAX_CL_SYMBOLS] = {
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15
};

static const uint8_t cl_extra[ZC_MAX_CL_SYMBOLS] = {
    [16] = 2, [17] = 3, [18] = 7
};
static const uint16_t cl_base[ZC_MAX_CL_SYMBOLS] = {
    [16] = 3, [17] = 3, [18] = 11
};

int zc_read_code_length_tables(zreader_t *r, ztree_t *lit, ztree_t *dist)
{
    uint32_t hlit, hdist, hclen;
    int rc;
    if ((rc = zc_reader_bits(r, 5, &hlit)) != ZARC_OK ||
        (rc = zc_reader_bits(r, 5, &hdist)) != ZARC_OK ||
        (rc = zc_reader_bits(r, 4, &hclen)) != ZARC_OK)
        return rc;

    uint16_t nlit = (uint16_t)(hlit + 257);
    uint16_t ndist = (uint16_t)(hdist + 1);
    uint16_t ncl = (uint16_t)(hclen + 4);
    if (nlit > ZC_MAX_LIT_SYMBOLS || ndist > ZC_MAX_DIST_SYMBOLS)
        return ZARC_E_FORMAT;

    uint8_t cl_lens[ZC_MAX_CL_SYMBOLS];
    memset(cl_lens, 0, sizeof(cl_lens));
    for (uint16_t i = 0; i < ncl; i++) {
        uint32_t v;
        if ((rc = zc_reader_bits(r, 3, &v)) != ZARC_OK)
            return rc;
        cl_lens[cl_order[i]] = (uint8_t)v;
    }

    ztree_t cl_tree;
    rc = zc_tree_build(&cl_tree, cl_lens, ZC_MAX_CL_SYMBOLS, 0);
    if (rc != ZARC_OK)
        return rc;

    uint16_t total = (uint16_t)(nlit + ndist);
    uint8_t all_lens[ZC_MAX_LIT_SYMBOLS + ZC_MAX_DIST_SYMBOLS];
    memset(all_lens, 0, sizeof(all_lens));

    uint16_t pos = 0;
    uint8_t prev = 0;
    while (pos < total) {
        uint16_t sym;
        if ((rc = zc_tree_decode(r, &cl_tree, &sym)) != ZARC_OK)
            return rc;
        if (sym < 16) {
            all_lens[pos++] = (uint8_t)sym;
            prev = (uint8_t)sym;
        } else {
            uint32_t extra;
            if ((rc = zc_reader_bits(r, cl_extra[sym], &extra)) != ZARC_OK)
                return rc;
            uint16_t repeat = (uint16_t)(cl_base[sym] + extra);
            if (repeat == 0 || (uint32_t)pos + repeat > total)
                return ZARC_E_FORMAT;
            if (sym == 16) {
                if (pos == 0)
                    return ZARC_E_FORMAT;
                memset(all_lens + pos, prev, repeat);
            } else {
                memset(all_lens + pos, 0, repeat);
                prev = 0;
            }
            pos += repeat;
        }
    }

    rc = zc_tree_build(lit, all_lens, nlit, 0);
    if (rc != ZARC_OK)
        return rc;
    if (lit->lens[256] == 0)
        return ZARC_E_FORMAT;             /* EOB must be encodable */
    rc = zc_tree_build(dist, all_lens + nlit, ndist, 1);
    if (rc != ZARC_OK)
        return rc;
    return ZARC_OK;
}

/* One code-length RLE token.  sym is 0..18; repeat carries the decoded
 * run length (for sym 16/17/18) and is ignored for plain literals. */
typedef struct cl_token {
    uint8_t sym;
    uint16_t repeat;
} cl_token_t;

/* Turn a code-length sequence into DEFLATE RLE tokens.
 * Rules: sym<16 emits one literal length; 16 repeats the previous non-RLE
 * length 3..6 times; 17 emits 3..10 zeros; 18 emits 11..138 zeros. */
static int build_cl_tokens(const uint8_t *lens, uint16_t n,
                           cl_token_t *tokens, uint16_t *ntokens)
{
    uint16_t out = 0;
    uint16_t i = 0;
    while (i < n) {
        uint8_t v = lens[i];
        uint16_t run = 1;
        while (i + run < n && lens[i + run] == v)
            run++;

        if (v == 0) {
            uint16_t left = run;
            while (left >= 11) {
                uint16_t take = left > 138 ? 138 : left;
                tokens[out++] = (cl_token_t){18, take};
                left = (uint16_t)(left - take);
            }
            if (left >= 3) {
                tokens[out++] = (cl_token_t){17, left};
            } else {
                for (uint16_t k = 0; k < left; k++)
                    tokens[out++] = (cl_token_t){0, 0};
            }
        } else {
            /* Emit the first copy as a literal, then RLE the remainder. */
            tokens[out++] = (cl_token_t){v, 0};
            uint16_t left = (uint16_t)(run - 1);
            while (left >= 3) {
                uint16_t take = left > 6 ? 6 : left;
                tokens[out++] = (cl_token_t){16, take};
                left = (uint16_t)(left - take);
            }
            while (left > 0) {
                tokens[out++] = (cl_token_t){v, 0};
                left--;
            }
        }
        i = (uint16_t)(i + run);
    }
    *ntokens = out;
    return ZARC_OK;
}

/* Emit a precomputed RLE token stream. */
static int emit_cl_tokens(zwriter_t *w, const ztree_t *cl,
                          const cl_token_t *tokens, uint16_t ntokens)
{
    for (uint16_t k = 0; k < ntokens; k++) {
        uint8_t sym = tokens[k].sym;
        int rc = zc_tree_encode(w, cl, sym);
        if (rc != ZARC_OK)
            return rc;
        if (sym >= 16) {
            uint16_t base = cl_base[sym];
            unsigned bits = cl_extra[sym];
            rc = zc_writer_bits(w, tokens[k].repeat - base, bits);
            if (rc != ZARC_OK)
                return rc;
        }
    }
    return ZARC_OK;
}

int zc_write_code_length_tables(zwriter_t *w, const ztree_t *lit,
                                const ztree_t *dist)
{
    /* Effective symbol counts, dropping unused trailing symbols. */
    uint16_t nlit = 257;
    for (uint16_t i = ZC_MAX_LIT_SYMBOLS; i > 257; i--) {
        if (lit->lens[i - 1] != 0) { nlit = i; break; }
    }
    uint16_t ndist = 0;
    for (uint16_t i = ZC_MAX_DIST_SYMBOLS; i > 0; i--) {
        if (dist->lens[i - 1] != 0) { ndist = i; break; }
    }
    /* RFC 1951 always carries at least one distance code length; an empty
     * distance tree is signalled by HDIST=0 with a single zero length. */
    uint16_t ndist_emit = ndist == 0 ? 1 : ndist;

    uint8_t seq[ZC_MAX_LIT_SYMBOLS + ZC_MAX_DIST_SYMBOLS];
    memset(seq, 0, sizeof(seq));
    /* ztree_t.lens is uint16_t; copy element-wise into the byte stream. */
    for (uint16_t i = 0; i < nlit; i++)
        seq[i] = (uint8_t)lit->lens[i];
    for (uint16_t i = 0; i < ndist_emit; i++)
        seq[nlit + i] = (i < ndist) ? (uint8_t)dist->lens[i] : 0;
    uint16_t total = (uint16_t)(nlit + ndist_emit);

    /* One token array drives both frequency counting and emission. */
    cl_token_t tokens[ZC_MAX_LIT_SYMBOLS + ZC_MAX_DIST_SYMBOLS + 16];
    uint16_t ntokens = 0;
    int rc = build_cl_tokens(seq, total, tokens, &ntokens);
    if (rc != ZARC_OK)
        return rc;

    uint64_t freq[ZC_MAX_CL_SYMBOLS];
    memset(freq, 0, sizeof(freq));
    for (uint16_t k = 0; k < ntokens; k++)
        freq[tokens[k].sym]++;

    uint8_t cl_lens[ZC_MAX_CL_SYMBOLS];
    rc = zc_tree_lengths_from_freqs(freq, ZC_MAX_CL_SYMBOLS, cl_lens);
    if (rc != ZARC_OK)
        return rc;
    ztree_t cl;
    rc = zc_tree_build(&cl, cl_lens, ZC_MAX_CL_SYMBOLS, 0);
    if (rc != ZARC_OK)
        return rc;

    /* ncl: the first ncl order-slots cover every used CL symbol. */
    uint16_t ncl = 4;
    for (uint16_t k = 0; k < ZC_MAX_CL_SYMBOLS; k++) {
        if (cl_lens[cl_order[k]] != 0 && k + 1 > ncl)
            ncl = (uint16_t)(k + 1);
    }

    if ((rc = zc_writer_bits(w, nlit - 257, 5)) != ZARC_OK ||
        (rc = zc_writer_bits(w, ndist_emit - 1, 5)) != ZARC_OK ||
        (rc = zc_writer_bits(w, ncl - 4, 4)) != ZARC_OK)
        return rc;
    for (uint16_t k = 0; k < ncl; k++) {
        if ((rc = zc_writer_bits(w, cl_lens[cl_order[k]], 3)) != ZARC_OK)
            return rc;
    }
    return emit_cl_tokens(w, &cl, tokens, ntokens);
}
