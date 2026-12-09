/*
 * fuzz_tlv.c - dependency-free differential fuzzing for the TLV codec.
 *
 * Generates random byte streams and valid TLV trees, applies single- and
 * multi-byte mutations, and asserts that under ASan/UBSan/LSan:
 *   1. the parser never crashes and never returns a document on error;
 *   2. every accepted document re-emits byte-identical output;
 *   3. the re-emitted output parses again into an equal node count;
 *   4. every allocation is released (LSan).
 *
 * Usage: ./fuzz_tlv [iterations]   (default 200000)
 */
#include "tlv.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t rng;

static uint64_t rnd(void)
{
    rng ^= rng << 13;
    rng ^= rng >> 7;
    rng ^= rng << 17;
    return rng;
}

/* ------------------------------------------------------------------ */
/* Random valid TLV generator                                          */
/* ------------------------------------------------------------------ */

static size_t gen_tlv(uint8_t *buf, size_t cap, unsigned depth)
{
    size_t n = 0;
    uint8_t cls = (uint8_t)(rnd() & 3);
    uint32_t tag;
    switch (rnd() % 3) {
    case 0:  tag = (uint32_t)(rnd() % 30); break;        /* short tag */
    case 1:  tag = 31 + (uint32_t)(rnd() % 500); break;  /* high tag  */
    default: tag = TLV_DEFAULT_MAX_TAGNUM;               /* max tag   */
    }

    bool want_container = depth < 20 && (rnd() % 4 == 0);
    if (want_container) {
        uint8_t body[6000];
        size_t bl = 0;
        unsigned kids = (unsigned)(rnd() % 5);
        for (unsigned i = 0; i < kids && bl < sizeof(body) - 256; ++i)
            bl += gen_tlv(body + bl, sizeof(body) - bl, depth + 1);

        uint8_t first = (uint8_t)((cls << 6) | 0x20);
        if (tag <= 0x1E)
            first |= (uint8_t)tag;
        else
            first |= 0x1F;
        buf[n++] = first;
        if (tag > 0x1E) {
            uint8_t tmp[5]; size_t k = 0;
            uint32_t v = tag;
            tmp[k++] = (uint8_t)(v & 0x7F); v >>= 7;
            while (v) { tmp[k++] = (uint8_t)(v & 0x7F); v >>= 7; }
            for (size_t i = k; i > 0; --i)
                buf[n++] = (uint8_t)(tmp[i - 1] | (i > 1 ? 0x80 : 0));
        }
        if (bl < 0x80) {
            buf[n++] = (uint8_t)bl;
        } else {
            uint8_t tmp[8]; size_t k = 0; size_t v = bl;
            while (v) { tmp[k++] = (uint8_t)(v & 0xFF); v >>= 8; }
            buf[n++] = (uint8_t)(0x80 | k);
            for (size_t i = k; i > 0; --i)
                buf[n++] = tmp[i - 1];
        }
        if (n + bl > cap) { /* refuse oversized, caller treats as empty */
            return 0;
        }
        memcpy(buf + n, body, bl);
        n += bl;
        return n;
    }

    size_t vl = rnd() % 64;
    if (1 + 16 + vl > cap)
        return 0;
    uint8_t first = (uint8_t)(cls << 6);
    if (tag <= 0x1E)
        first |= (uint8_t)tag;
    else
        first |= 0x1F;
    buf[n++] = first;
    if (tag > 0x1E) {
        uint8_t tmp[5]; size_t k = 0;
        uint32_t v = tag;
        tmp[k++] = (uint8_t)(v & 0x7F); v >>= 7;
        while (v) { tmp[k++] = (uint8_t)(v & 0x7F); v >>= 7; }
        for (size_t i = k; i > 0; --i)
            buf[n++] = (uint8_t)(tmp[i - 1] | (i > 1 ? 0x80 : 0));
    }
    if (vl < 0x80) {
        buf[n++] = (uint8_t)vl;
    } else {
        buf[n++] = 0x81;
        buf[n++] = (uint8_t)vl;
    }
    for (size_t i = 0; i < vl; ++i)
        buf[n++] = (uint8_t)rnd();
    return n;
}

static int exercise(const uint8_t *buf, size_t n)
{
    tlv_doc *doc = NULL;
    tlv_status st = tlv_parse(buf, n, NULL, &doc);
    if (st != TLV_OK) {
        if (doc != NULL) {
            printf("LEAK/CONTRACT: error %s but document returned\n",
                   tlv_strerror(st));
            return 1;
        }
        return 0;
    }
    if (!doc) {
        printf("CONTRACT: OK status with NULL document\n");
        return 1;
    }

    uint8_t *re = NULL;
    size_t rl = 0;
    if (tlv_emit(tlv_root(doc), NULL, &re, &rl) != TLV_OK) {
        printf("INVARIANT: emit failed for accepted document\n");
        tlv_doc_free(doc);
        return 1;
    }
    if (rl != n || memcmp(re, buf, n) != 0) {
        printf("INVARIANT: re-emission differs (in=%zu out=%zu)\n", n, rl);
        tlv_buffer_free(re);
        tlv_doc_free(doc);
        return 1;
    }

    tlv_doc *doc2 = NULL;
    if (tlv_parse(re, rl, NULL, &doc2) != TLV_OK ||
        tlv_node_count(doc2) != tlv_node_count(doc)) {
        printf("INVARIANT: re-parse mismatch\n");
        tlv_doc_free(doc2);
        tlv_buffer_free(re);
        tlv_doc_free(doc);
        return 1;
    }

    tlv_doc_free(doc2);
    tlv_buffer_free(re);
    tlv_doc_free(doc);
    return 0;
}

int main(int argc, char **argv)
{
    size_t iters = 200000;
    if (argc > 1)
        iters = (size_t)strtoull(argv[1], NULL, 10);

    rng = 0x123456789ABCDEF0ULL;
    uint8_t buf[8192];

    for (size_t it = 0; it < iters; ++it) {
        size_t n;
        switch (it % 4) {
        case 0: /* valid tree */
            n = gen_tlv(buf, sizeof(buf), 0);
            if (n == 0)
                continue;
            break;
        case 1: /* pure garbage */
            n = rnd() % 400;
            for (size_t i = 0; i < n; ++i)
                buf[i] = (uint8_t)rnd();
            break;
        case 2: { /* truncated valid prefix */
            n = gen_tlv(buf, sizeof(buf), 0);
            if (n > 1)
                n = rnd() % n;
            break;
        }
        default: { /* mutated valid tree */
            n = gen_tlv(buf, sizeof(buf), 0);
            if (n == 0)
                continue;
            unsigned mutations = 1 + (unsigned)(rnd() % 4);
            for (unsigned m = 0; m < mutations; ++m) {
                size_t p = (size_t)(rnd() % n);
                switch (rnd() % 3) {
                case 0: buf[p] = (uint8_t)rnd(); break;
                case 1: buf[p] ^= (uint8_t)(1u << (rnd() % 8)); break;
                default: buf[p] = 0x80 | (buf[p] & 0x7F); break;
                }
            }
            break;
        }
        }

        if (exercise(buf, n)) {
            printf("FAILED at iteration %zu, n=%zu\n", it, n);
            return 1;
        }
    }

    printf("fuzz ok: %zu iterations, no invariant violations\n", iters);
    return 0;
}
