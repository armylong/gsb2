/*
 * selftest.c - library-internal correctness checks, exposed via the CLI.
 */
#include "zarc.h"
#include "util.h"
#include "fs.h"
#include "huffman.h"
#include "bitio.h"
#include "codec.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int check(int cond, const char *what, char *errbuf, size_t esz)
{
    if (!cond) {
        zc_seterr(errbuf, esz, "selftest failed: %s", what);
        return ZARC_E_INTERNAL;
    }
    return ZARC_OK;
}

static int test_crc(char *errbuf, size_t esz)
{
    /* Known CRC-32 vectors. */
    struct { const char *s; uint32_t crc; } vec[] = {
        { "", 0x00000000u },
        { "a", 0xE8B7BE43u },
        { "123456789", 0xCBF43926u },
        { "The quick brown fox jumps over the lazy dog", 0x414FA339u },
    };
    for (size_t i = 0; i < sizeof(vec) / sizeof(vec[0]); i++) {
        size_t len = strlen(vec[i].s);
        uint32_t c = zc_crc32_begin();
        c = zc_crc32_update(c, (const uint8_t *)vec[i].s, len);
        c = zc_crc32_finish(c);
        if (c != vec[i].crc) {
            zc_seterr(errbuf, esz, "crc mismatch on '%s'", vec[i].s);
            return ZARC_E_INTERNAL;
        }
    }
    return ZARC_OK;
}

static int test_bitio(char *errbuf, size_t esz)
{
    /* Write a known bit pattern and read it back. */
    FILE *f = tmpfile();
    if (!f)
        return ZARC_E_IO;
    zwriter_t w;
    zc_writer_init(&w, f);
    int rc;
    if ((rc = zc_writer_bits(&w, 0x16, 5)) != ZARC_OK ||
        (rc = zc_writer_bits(&w, 0x33, 6)) != ZARC_OK ||
        (rc = zc_writer_bits(&w, 0xABCD, 16)) != ZARC_OK ||
        (rc = zc_writer_finish(&w)) != ZARC_OK)
        return rc;

    long sz = ftell(f);
    rewind(f);
    zreader_t r;
    zc_reader_init(&r, f, (uint64_t)sz);
    uint32_t a, b, c;
    if ((rc = zc_reader_bits(&r, 5, &a)) != ZARC_OK ||
        (rc = zc_reader_bits(&r, 6, &b)) != ZARC_OK ||
        (rc = zc_reader_bits(&r, 16, &c)) != ZARC_OK)
        return rc;
    rc = check(a == 0x16 && b == 0x33 && c == 0xABCD,
               "bitio round trip", errbuf, esz);
    fclose(f);
    return rc;
}

static int test_huffman(char *errbuf, size_t esz)
{
    /* Frequencies produce a complete tree; encode then decode each symbol. */
    uint64_t freq[ZC_MAX_LIT_SYMBOLS] = {0};
    freq['a'] = 100;
    freq['b'] = 60;
    freq['c'] = 30;
    freq['d'] = 10;
    freq[256] = 1;

    uint8_t lens[ZC_MAX_LIT_SYMBOLS];
    int rc = zc_tree_lengths_from_freqs(freq, ZC_MAX_LIT_SYMBOLS, lens);
    if (rc != ZARC_OK)
        return rc;

    ztree_t t;
    rc = zc_tree_build(&t, lens, ZC_MAX_LIT_SYMBOLS, 0);
    if (rc != ZARC_OK)
        return rc;

    /* Kraft completeness. */
    uint32_t kraft = 0;
    for (int i = 0; i < ZC_MAX_LIT_SYMBOLS; i++)
        if (lens[i])
            kraft += 1u << (ZC_MAX_CODE_LEN - lens[i]);
    rc = check(kraft == (1u << ZC_MAX_CODE_LEN), "kraft equality",
               errbuf, esz);
    if (rc != ZARC_OK)
        return rc;

    /* Round trip every used symbol through the bit stream. */
    FILE *f = tmpfile();
    if (!f)
        return ZARC_E_IO;
    zwriter_t w;
    zc_writer_init(&w, f);
    const uint16_t syms[] = { 'a', 'b', 'c', 'd', 256 };
    for (size_t i = 0; i < sizeof(syms) / sizeof(syms[0]); i++) {
        rc = zc_tree_encode(&w, &t, syms[i]);
        if (rc != ZARC_OK)
            return rc;
    }
    if ((rc = zc_writer_finish(&w)) != ZARC_OK)
        return rc;

    long sz = ftell(f);
    rewind(f);
    zreader_t r;
    zc_reader_init(&r, f, (uint64_t)sz);
    for (size_t i = 0; i < sizeof(syms) / sizeof(syms[0]); i++) {
        uint16_t got;
        rc = zc_tree_decode(&r, &t, &got);
        if (rc != ZARC_OK)
            return rc;
        rc = check(got == syms[i], "huffman symbol round trip",
                   errbuf, esz);
        if (rc != ZARC_OK)
            return rc;
    }
    fclose(f);

    /* Incomplete trees must be rejected: a single len-1 code only fills
     * half the code space, and a single len-2 code fills one quarter. */
    ztree_t bt;
    uint8_t bad1[2] = {1, 0};
    uint8_t bad2[2] = {2, 0};
    rc = check(zc_tree_build(&bt, bad1, 2, 0) == ZARC_E_FORMAT,
               "incomplete tree rejected (single len1)", errbuf, esz);
    if (rc != ZARC_OK)
        return rc;
    rc = check(zc_tree_build(&bt, bad2, 2, 0) == ZARC_E_FORMAT,
               "incomplete tree rejected (single len2)", errbuf, esz);
    return rc;
}

static int test_paths(char *errbuf, size_t esz)
{
    zarc_limits_t lim;
    zarc_default_limits(&lim);

    struct { const char *p; int ok; } cases[] = {
        { "a/b/c", 1 },
        { "file.txt", 1 },
        { "d/", 0 },
        { "/abs", 0 },
        { "../escape", 0 },
        { "a/../b", 0 },
        { "a/./b", 0 },
        { "a//b", 0 },
        { "a\\b", 0 },
        { "", 0 },
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        int got = zc_validate_relpath((const uint8_t *)cases[i].p,
                                      (uint32_t)strlen(cases[i].p), &lim);
        int want = cases[i].ok ? ZARC_OK : ZARC_E_PATH;
        if (got != want &&
            (!cases[i].ok && got != ZARC_E_LIMIT)) {
            zc_seterr(errbuf, esz, "path check wrong for '%s'",
                      cases[i].p);
            return ZARC_E_INTERNAL;
        }
    }
    return ZARC_OK;
}

static int test_codec_roundtrip(char *errbuf, size_t esz)
{
    /* Mix highly compressible and random-ish data. */
    static const size_t N = 200000;
    uint8_t *data = (uint8_t *)malloc(N);
    if (!data)
        return ZARC_E_MEMORY;
    uint32_t seed = 12345;
    for (size_t i = 0; i < N; i++) {
        seed = seed * 1103515245u + 12345u;
        uint8_t rnd = (uint8_t)(seed >> 16);
        data[i] = (i < N / 2) ? (uint8_t)('A' + (i % 4)) : rnd;
    }

    FILE *in = tmpfile();
    FILE *packed = tmpfile();
    FILE *out = tmpfile();
    if (!in || !packed || !out) {
        free(data);
        return ZARC_E_IO;
    }
    if (fwrite(data, 1, N, in) != N) {
        free(data);
        return ZARC_E_IO;
    }
    rewind(in);

    zwriter_t w;
    zc_writer_init(&w, packed);
    uint32_t crc1 = 0, crc2 = 0;
    uint64_t csize = 0;
    int rc = zc_compress_stream(in, N, &w, 6, &crc1, &csize,
                                errbuf, esz);
    if (rc != ZARC_OK)
        goto done;

    rewind(packed);
    zreader_t r;
    zc_reader_init(&r, packed, csize);
    zc_file_sink_t sink;
    zc_file_sink_init(&sink, out, N);
    zc_sink_t s = { &sink, zc_file_sink_write };
    rc = zc_decompress_stream(&r, csize, N, &s, NULL, errbuf, esz);
    if (rc != ZARC_OK)
        goto done;
    crc2 = sink.crc;

    rc = check(sink.written == N, "codec byte count", errbuf, esz);
    if (rc != ZARC_OK)
        goto done;
    rc = check(crc1 == crc2, "codec crc", errbuf, esz);
    if (rc != ZARC_OK)
        goto done;

    rewind(out);
    uint8_t *back = (uint8_t *)malloc(N);
    if (!back) { rc = ZARC_E_MEMORY; goto done; }
    if (fread(back, 1, N, out) != N) {
        free(back);
        rc = ZARC_E_IO;
        goto done;
    }
    rc = check(memcmp(back, data, N) == 0, "codec byte identity",
               errbuf, esz);
    free(back);

done:
    free(data);
    if (in) fclose(in);
    if (packed) fclose(packed);
    if (out) fclose(out);
    return rc;
}

int zarc_selftest(char *errbuf, size_t esz)
{
    int rc;
    if ((rc = test_crc(errbuf, esz)) != ZARC_OK) return rc;
    if ((rc = test_bitio(errbuf, esz)) != ZARC_OK) return rc;
    if ((rc = test_huffman(errbuf, esz)) != ZARC_OK) return rc;
    if ((rc = test_paths(errbuf, esz)) != ZARC_OK) return rc;
    if ((rc = test_codec_roundtrip(errbuf, esz)) != ZARC_OK) return rc;
    return ZARC_OK;
}
