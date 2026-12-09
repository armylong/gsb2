/*
 * test_tlv.c - exhaustive unit tests for the canonical TLV codec.
 *
 * Every malformed-input case states the exact expected error code; the
 * whole suite is intended to run under ASan + UBSan + LSan.
 */
#include "tlv.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_tests;
static int g_fails;

#define CHECK(cond)                                                       \
    do {                                                                  \
        ++g_tests;                                                        \
        if (!(cond)) {                                                    \
            ++g_fails;                                                    \
            printf("  FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);      \
        }                                                                 \
    } while (0)

#define EXPECT_STATUS(expr, want)                                         \
    do {                                                                  \
        tlv_status _s = (expr);                                           \
        ++g_tests;                                                        \
        if (_s != (want)) {                                               \
            ++g_fails;                                                    \
            printf("  FAIL %s:%d: %s => %s (want %s)\n", __FILE__,        \
                   __LINE__, #expr, tlv_strerror(_s),                     \
                   tlv_strerror(want));                                   \
        }                                                                 \
    } while (0)

/* ------------------------------------------------------------------ */
/* Small wire-format helpers (independent of the library)              */
/* ------------------------------------------------------------------ */

typedef struct {
    uint8_t *p;
    size_t   len;
    size_t   cap;
} wb;

static void wb_init(wb *b)
{
    b->cap = 256;
    b->len = 0;
    b->p = (uint8_t *)malloc(b->cap);
}
static void wb_free(wb *b) { free(b->p); }

static void wb_need(wb *b, size_t n)
{
    if (b->len + n > b->cap) {
        while (b->len + n > b->cap)
            b->cap *= 2;
        b->p = (uint8_t *)realloc(b->p, b->cap);
    }
}
static void wb_byte(wb *b, uint8_t x) { wb_need(b, 1); b->p[b->len++] = x; }
static void wb_raw(wb *b, const void *p, size_t n)
{
    wb_need(b, n);
    memcpy(b->p + b->len, p, n);
    b->len += n;
}
static void wb_tag(wb *b, uint8_t cls, bool constructed, uint32_t tag)
{
    if (tag <= 0x1E) {
        wb_byte(b, (uint8_t)(((unsigned)cls << 6) |
                             (constructed ? 0x20 : 0) | (unsigned)tag));
        return;
    }
    wb_byte(b, (uint8_t)(((unsigned)cls << 6) |
                         (constructed ? 0x20 : 0) | 0x1F));
    uint8_t tmp[5];
    size_t n = 0;
    uint32_t v = tag;
    tmp[n++] = (uint8_t)(v & 0x7F);
    v >>= 7;
    while (v) { tmp[n++] = (uint8_t)(v & 0x7F); v >>= 7; }
    for (size_t i = n; i > 0; --i)
        wb_byte(b, (uint8_t)(tmp[i - 1] | (i > 1 ? 0x80 : 0)));
}
static void wb_len(wb *b, size_t len)
{
    if (len < 0x80) { wb_byte(b, (uint8_t)len); return; }
    uint8_t tmp[8];
    size_t n = 0;
    size_t v = len;
    while (v) { tmp[n++] = (uint8_t)(v & 0xFF); v >>= 8; }
    wb_byte(b, (uint8_t)(0x80 | n));
    for (size_t i = n; i > 0; --i)
        wb_byte(b, tmp[i - 1]);
}
static void wb_prim(wb *b, uint8_t cls, uint32_t tag,
                    const void *v, size_t n)
{
    wb_tag(b, cls, false, tag);
    wb_len(b, n);
    wb_raw(b, v, n);
}

static const uint8_t HEX[] = "0123456789abcdef";
static void dump_hex(const uint8_t *p, size_t n, char *out)
{
    for (size_t i = 0; i < n; ++i) {
        out[2 * i] = HEX[p[i] >> 4];
        out[2 * i + 1] = HEX[p[i] & 0xF];
    }
    out[2 * n] = 0;
}

/* ------------------------------------------------------------------ */
/* 1. Builder round trip + byte-identity of parse -> re-emit           */
/* ------------------------------------------------------------------ */

#define TAG_ENVELOPE   (TLV_TAG_APP_BASE + 1)   /* constructed root    */
#define TAG_TICKET     (TLV_TAG_APP_BASE + 2)   /* constructed inner   */
#define TAG_SIGNER     (TLV_TAG_APP_BASE + 3)   /* constructed         */
#define TAG_SIGNATURE  (TLV_TAG_APP_BASE + 4)   /* primitive bytes     */
#define TAG_SERIAL     (TLV_TAG_APP_BASE + 5)   /* primitive int       */
#define TAG_FLAGS      (TLV_TAG_APP_BASE + 6)   /* repeated context tag */

static tlv_status build_credential(uint8_t **out, size_t *out_len)
{
    tlv_builder *b = tlv_builder_new();
    if (!b)
        return TLV_ERR_NOMEM;

    tlv_status st = TLV_OK;
    const uint8_t sig[] = {0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x11, 0x22, 0x33};
    const char issuer[] = "acme-issuer";
    const char subject[] = "ticket-holder-42";

    st = tlv_builder_begin(b, TLV_CLASS_APPLICATION, TAG_ENVELOPE);
    if (st == TLV_OK)
        st = tlv_builder_int(b, TLV_CLASS_UNIVERSAL, TLV_TAG_INT, 123456789LL);
    if (st == TLV_OK)
        st = tlv_builder_string(b, TLV_CLASS_UNIVERSAL, TLV_TAG_STRING,
                                (const uint8_t *)issuer, strlen(issuer));
    if (st == TLV_OK)
        st = tlv_builder_begin(b, TLV_CLASS_APPLICATION, TAG_TICKET);
    if (st == TLV_OK)
        st = tlv_builder_string(b, TLV_CLASS_UNIVERSAL, TLV_TAG_STRING,
                                (const uint8_t *)subject, strlen(subject));
    if (st == TLV_OK)
        st = tlv_builder_int(b, TLV_CLASS_UNIVERSAL, TLV_TAG_INT, -42);
    if (st == TLV_OK)
        st = tlv_builder_begin(b, TLV_CLASS_APPLICATION, TAG_SIGNER);
    if (st == TLV_OK)
        st = tlv_builder_bool(b, TLV_CLASS_UNIVERSAL, TLV_TAG_BOOL, true);
    if (st == TLV_OK)
        st = tlv_builder_bool(b, TLV_CLASS_UNIVERSAL, TLV_TAG_BOOL, false);
    if (st == TLV_OK)
        st = tlv_builder_end(b);                       /* signer */
    if (st == TLV_OK)
        st = tlv_builder_primitive(b, TLV_CLASS_APPLICATION, TAG_SIGNATURE,
                                   sig, sizeof(sig));
    if (st == TLV_OK)
        st = tlv_builder_end(b);                       /* ticket */

    /* repeated context-tagged flags */
    for (int i = 0; i < 3 && st == TLV_OK; ++i)
        st = tlv_builder_int(b, TLV_CLASS_CONTEXT, TAG_FLAGS, i);

    if (st == TLV_OK)
        st = tlv_builder_end(b);                       /* envelope */
    if (st == TLV_OK)
        st = tlv_builder_finish(b, out, out_len);

    tlv_builder_free(b);
    return st;
}

static void test_roundtrip(void)
{
    printf("[roundtrip] nested credential build/parse/re-emit\n");

    uint8_t *wire = NULL;
    size_t   wire_len = 0;
    EXPECT_STATUS(build_credential(&wire, &wire_len), TLV_OK);
    CHECK(wire && wire_len > 0);

    tlv_doc *doc = NULL;
    EXPECT_STATUS(tlv_parse(wire, wire_len, NULL, &doc), TLV_OK);
    CHECK(doc != NULL);
    CHECK(tlv_root(doc)->constructed);
    CHECK(tlv_root(doc)->tag == TAG_ENVELOPE);
    /* envelope + int + string + ticket(string, int, signer(2 bools),
     * signature) + 3 flags = 13 nodes in total. */
    CHECK(tlv_node_count(doc) == 13);

    /* Paths address nodes below the root, so TAG_ENVELOPE is not listed. */
    const tlv_node *serial =
        tlv_path_find(doc, (uint32_t[]){TLV_TAG_INT}, 1);
    CHECK(serial != NULL);
    int64_t serial_v = 0;
    EXPECT_STATUS(tlv_as_int(serial, &serial_v), TLV_OK);
    CHECK(serial_v == 123456789LL);

    const tlv_node *neg =
        tlv_path_find(doc,
                      (uint32_t[]){TAG_TICKET, TLV_TAG_INT}, 2);
    CHECK(neg != NULL);
    int64_t neg_v = 0;
    EXPECT_STATUS(tlv_as_int(neg, &neg_v), TLV_OK);
    CHECK(neg_v == -42);

    const tlv_node *sig =
        tlv_path_find(doc,
                      (uint32_t[]){TAG_TICKET, TAG_SIGNATURE}, 2);
    CHECK(sig != NULL);
    const uint8_t *bp = NULL;
    size_t bl = 0;
    EXPECT_STATUS(tlv_as_bytes(sig, &bp, &bl), TLV_OK);
    CHECK(bl == 8 && bp[0] == 0xDE && bp[3] == 0xEF);

    /* missing path */
    CHECK(tlv_path_find(doc, (uint32_t[]){9999u}, 1) == NULL);

    /* repeated tags via find_all */
    const tlv_node *matches[8] = {0};
    size_t cap = 8;
    EXPECT_STATUS(tlv_path_find_all(
                      doc, (uint32_t[]){TAG_FLAGS}, 1,
                      matches, &cap),
                  TLV_OK);
    CHECK(cap == 3);
    int64_t f0 = 0, f2 = 0;
    EXPECT_STATUS(tlv_as_int(matches[0], &f0), TLV_OK);
    EXPECT_STATUS(tlv_as_int(matches[2], &f2), TLV_OK);
    CHECK(f0 == 0 && f2 == 2);

    /* booleans */
    const tlv_node *signer =
        tlv_path_find(doc,
                      (uint32_t[]){TAG_TICKET, TAG_SIGNER}, 2);
    CHECK(signer && signer->nchildren == 2);
    bool bv = false;
    EXPECT_STATUS(tlv_as_bool(signer->children[0], &bv), TLV_OK);
    CHECK(bv == true);
    EXPECT_STATUS(tlv_as_bool(signer->children[1], &bv), TLV_OK);
    CHECK(bv == false);

    /* canonical re-emission must be byte-identical */
    uint8_t *re = NULL;
    size_t   re_len = 0;
    EXPECT_STATUS(tlv_emit(tlv_root(doc), NULL, &re, &re_len), TLV_OK);
    CHECK(re_len == wire_len);
    CHECK(re && memcmp(re, wire, wire_len) == 0);
    if (re_len != wire_len || !re || memcmp(re, wire, wire_len)) {
        char h1[512], h2[512];
        dump_hex(wire, wire_len, h1);
        dump_hex(re, re_len, h2);
        printf("    wire: %s\n    emit: %s\n", h1, h2);
    }

    tlv_buffer_free(re);
    tlv_doc_free(doc);
    tlv_buffer_free(wire);
}

/* ------------------------------------------------------------------ */
/* 2. High-tag-number forms and long-form lengths round-trip           */
/* ------------------------------------------------------------------ */

static void test_high_tag_and_long_length(void)
{
    printf("[roundtrip] high tag numbers and long-form lengths\n");

    uint8_t payload[300];
    for (size_t i = 0; i < sizeof(payload); ++i)
        payload[i] = (uint8_t)(i * 7 + 1);

    wb b;
    wb_init(&b);
    wb_tag(&b, TLV_CLASS_CONTEXT, true, 0x1234);      /* high tag container */
    wb_len(&b, 0);                                    /* replaced below */
    wb_free(&b);

    wb_init(&b);
    wb inner;
    wb_init(&inner);
    wb_prim(&inner, TLV_CLASS_PRIVATE, 0x1FFFFF, payload, sizeof(payload));
    wb_prim(&inner, TLV_CLASS_CONTEXT, 30, (const uint8_t *)"", 0);
    wb_tag(&b, TLV_CLASS_CONTEXT, true, 0x1234);
    wb_len(&b, inner.len);
    wb_raw(&b, inner.p, inner.len);

    tlv_doc *doc = NULL;
    EXPECT_STATUS(tlv_parse(b.p, b.len, NULL, &doc), TLV_OK);
    CHECK(doc && tlv_root(doc)->tag == 0x1234);
    CHECK(tlv_root(doc)->nchildren == 2);
    CHECK(tlv_root(doc)->children[0]->tag == 0x1FFFFF);
    CHECK(tlv_root(doc)->children[0]->data_len == sizeof(payload));
    CHECK(tlv_root(doc)->children[1]->data_len == 0);

    uint8_t *re = NULL;
    size_t re_len = 0;
    EXPECT_STATUS(tlv_emit(tlv_root(doc), NULL, &re, &re_len), TLV_OK);
    CHECK(re_len == b.len && memcmp(re, b.p, b.len) == 0);

    tlv_buffer_free(re);
    tlv_doc_free(doc);
    wb_free(&inner);
    wb_free(&b);
}

/* ------------------------------------------------------------------ */
/* 3. Canonical-encoding rejection suite                               */
/* ------------------------------------------------------------------ */

static void parse_expect(const char *name, const uint8_t *p, size_t n,
                         tlv_status want)
{
    tlv_doc *doc = NULL;
    tlv_status st = tlv_parse(p, n, NULL, &doc);
    ++g_tests;
    if (st != want) {
        ++g_fails;
        printf("  FAIL %s: got %s, want %s\n", name,
               tlv_strerror(st), tlv_strerror(want));
    }
    CHECK(doc == NULL);   /* error path must never hand back a document */
}

static void test_canonical_rejections(void)
{
    printf("[canonical] non-canonical encodings rejected\n");

    /* 3.1 length leading zero: 0x82 0x00 0x01 instead of 0x01 */
    {
        uint8_t w[] = {0x03, 0x82, 0x00, 0x01, 0xAA};
        parse_expect("length leading zero", w, sizeof(w),
                     TLV_ERR_LENGTH_ENCODING);
    }
    /* 3.2 non-minimal long length: value 1 encoded as 0x81 0x01 */
    {
        uint8_t w[] = {0x03, 0x81, 0x01, 0xAA};
        parse_expect("non-minimal length", w, sizeof(w),
                     TLV_ERR_LENGTH_ENCODING);
    }
    /* 3.3 indefinite length 0x80 */
    {
        uint8_t w[] = {0x23, 0x80, 0x00};
        parse_expect("indefinite length", w, sizeof(w),
                     TLV_ERR_LENGTH_ENCODING);
    }
    /* 3.4 reserved 0xFF length octet */
    {
        uint8_t w[] = {0x03, 0xFF};
        parse_expect("reserved length 0xFF", w, sizeof(w),
                     TLV_ERR_LENGTH_ENCODING);
    }
    /* 3.5 high-tag leading zero: 0x1F 0x80 0x01 */
    {
        uint8_t w[] = {0x1F, 0x80, 0x01, 0x00};
        parse_expect("high-tag leading zero", w, sizeof(w),
                     TLV_ERR_TAG_ENCODING);
    }
    /* 3.6 high-tag value representable in short form (tag 5) */
    {
        uint8_t w[] = {0x1F, 0x05, 0x00};
        parse_expect("high-tag non-minimal", w, sizeof(w),
                     TLV_ERR_TAG_ENCODING);
    }
    /* 3.7 truncated high-tag continuation */
    {
        uint8_t w[] = {0x1F, 0x82};
        parse_expect("truncated high tag", w, sizeof(w),
                     TLV_ERR_TRUNCATED);
    }
    /* 3.8 tag number overflow beyond 32 bits: 5 continuation octets */
    {
        uint8_t w[] = {0x1F, 0x90, 0x80, 0x80, 0x80, 0x01, 0x00};
        parse_expect("32-bit tag overflow", w, sizeof(w),
                     TLV_ERR_TAG_ENCODING);
    }
    /* 3.9 tag over configured limit (0x1FFFFF default) */
    {
        /* 0x200000 -> continuation bytes 88 80 80 00 */
        uint8_t w[] = {0x1F, 0x88, 0x80, 0x80, 0x00, 0x00};
        parse_expect("tag over limit", w, sizeof(w), TLV_ERR_TAG_NUM);
    }
    /* 3.10 truncated value */
    {
        uint8_t w[] = {0x04, 0x05, 'h', 'e'};
        parse_expect("truncated value", w, sizeof(w),
                     TLV_ERR_LENGTH_RANGE);
    }
    /* 3.11 truncated length field */
    {
        uint8_t w[] = {0x04, 0x82, 0x01};
        parse_expect("truncated length", w, sizeof(w),
                     TLV_ERR_TRUNCATED);
    }
    /* 3.12 length wraparound / huge declared length */
    {
        uint8_t w[] = {0x04, 0x88, 0xFF, 0xFF, 0xFF, 0xFF,
                       0xFF, 0xFF, 0xFF, 0xFF, 0x00};
        parse_expect("huge declared length", w, sizeof(w),
                     TLV_ERR_LENGTH_RANGE);
    }
    /* 3.13 length field > 8 octets */
    {
        uint8_t w[] = {0x04, 0x89, 0x01};
        parse_expect("9-octet length", w, sizeof(w),
                     TLV_ERR_LENGTH_TOO_LONG);
    }
    /* 3.14 trailing bytes after root: a complete second root-level TLV */
    {
        uint8_t w[] = {0x02, 0x01, 0x01, 0x02, 0x01, 0x00};
        parse_expect("trailing bytes", w, sizeof(w),
                     TLV_ERR_TRAILING_BYTES);
    }
    /* 3.15 empty input */
    {
        parse_expect("empty input", (const uint8_t *)"", 0,
                     TLV_ERR_TRUNCATED);
    }
    /* 3.16 constructed container truncated mid-child */
    {
        /* container len 4, child says len 3 but only 2 octets present */
        uint8_t w[] = {0x30, 0x04, 0x04, 0x03, 0xAA, 0xBB};
        parse_expect("truncated container", w, sizeof(w),
                     TLV_ERR_LENGTH_RANGE);
    }
    /* 3.17 child escapes parent boundary (overlapping/overlong view) */
    {
        /* parent len 2 covers only the child header; the child declares a
         * 3-octet value that is fully present in the input but escapes the
         * parent's declared boundary. */
        uint8_t w[] = {0x30, 0x02, 0x04, 0x03, 0xAA, 0xBB, 0xCC};
        parse_expect("child escapes container", w, sizeof(w),
                     TLV_ERR_CONTAINER);
    }
    /* 3.18 garbage inside a constructed container: the only content byte
     * starts a TLV whose length overruns the container boundary. */
    {
        uint8_t w[] = {0x30, 0x01, 0x04, 0x05, 1, 2, 3, 4, 5};
        parse_expect("non-TLV container content", w, sizeof(w),
                     TLV_ERR_CONTAINER);
    }
    /* 3.19 invalid UTF-8: overlong 2-byte slash */
    {
        uint8_t w[] = {0x0C, 0x02, 0xC0, 0xAF};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        const uint8_t *s = NULL; size_t n = 0;
        EXPECT_STATUS(tlv_as_string(tlv_root(doc), &s, &n),
                      TLV_ERR_UTF8);
        tlv_doc_free(doc);
    }
    /* 3.20 invalid UTF-8: surrogate U+D800 */
    {
        uint8_t w[] = {0x0C, 0x03, 0xED, 0xA0, 0x80};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        const uint8_t *s = NULL; size_t n = 0;
        EXPECT_STATUS(tlv_as_string(tlv_root(doc), &s, &n),
                      TLV_ERR_UTF8);
        tlv_doc_free(doc);
    }
    /* 3.21 invalid UTF-8: truncated multibyte */
    {
        uint8_t w[] = {0x0C, 0x01, 0xE2};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        const uint8_t *s = NULL; size_t n = 0;
        EXPECT_STATUS(tlv_as_string(tlv_root(doc), &s, &n),
                      TLV_ERR_UTF8);
        tlv_doc_free(doc);
    }
    /* 3.22 builder rejects invalid UTF-8 up front */
    {
        tlv_builder *b = tlv_builder_new();
        uint8_t bad[] = {0xFF, 0xFE};
        EXPECT_STATUS(tlv_builder_string(b, TLV_CLASS_UNIVERSAL,
                                         TLV_TAG_STRING, bad, sizeof(bad)),
                      TLV_ERR_UTF8);
        tlv_builder_free(b);
    }
    /* 3.23 bool with illegal content octet */
    {
        uint8_t w[] = {0x01, 0x01, 0x01};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        bool bv;
        EXPECT_STATUS(tlv_as_bool(tlv_root(doc), &bv),
                      TLV_ERR_BOOL_ENCODING);
        tlv_doc_free(doc);
    }
    /* 3.24 non-minimal integer: 0x00 0x7F (should be single 0x7F) */
    {
        uint8_t w[] = {0x02, 0x02, 0x00, 0x7F};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        int64_t iv;
        EXPECT_STATUS(tlv_as_int(tlv_root(doc), &iv),
                      TLV_ERR_INT_ENCODING);
        tlv_doc_free(doc);
    }
    /* 3.25 integer over 8 octets */
    {
        uint8_t w[] = {0x02, 0x09, 0x00, 1, 2, 3, 4, 5, 6, 7, 8};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        int64_t iv;
        EXPECT_STATUS(tlv_as_int(tlv_root(doc), &iv),
                      TLV_ERR_INT_ENCODING);
        tlv_doc_free(doc);
    }
    /* 3.26 empty integer */
    {
        uint8_t w[] = {0x02, 0x00};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        int64_t iv;
        EXPECT_STATUS(tlv_as_int(tlv_root(doc), &iv),
                      TLV_ERR_INT_ENCODING);
        tlv_doc_free(doc);
    }
    /* 3.27 type mismatch: typed accessor on a constructed node */
    {
        uint8_t w[] = {0x30, 0x00};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        bool bv; int64_t iv;
        const uint8_t *bp; size_t bl;
        EXPECT_STATUS(tlv_as_bool(tlv_root(doc), &bv), TLV_ERR_TYPE);
        EXPECT_STATUS(tlv_as_int(tlv_root(doc), &iv), TLV_ERR_TYPE);
        EXPECT_STATUS(tlv_as_bytes(tlv_root(doc), &bp, &bl), TLV_ERR_TYPE);
        tlv_doc_free(doc);
    }
}

/* ------------------------------------------------------------------ */
/* 4. Resource budgets: depth, nodes, work, message size               */
/* ------------------------------------------------------------------ */

static void test_budgets(void)
{
    printf("[budgets] depth / node / work / message caps\n");

    /* 4.1 depth: 40 genuinely nested containers, limit 8 */
    {
        /* Each level: tag 0x30 + 1-byte length = 2 * remaining octets. */
        uint8_t wire[80];
        size_t n = 0;
        for (int i = 0; i < 40; ++i) {
            wire[n++] = 0x30;
            wire[n++] = (uint8_t)(2 * (39 - i));
        }
        tlv_limits L = tlv_default_limits;
        L.max_depth = 8;
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(wire, n, &L, &doc), TLV_ERR_DEPTH);
    }

    /* 4.1b same nesting accepted with a generous depth limit */
    {
        uint8_t wire[80];
        size_t n = 0;
        for (int i = 0; i < 40; ++i) {
            wire[n++] = 0x30;
            wire[n++] = (uint8_t)(2 * (39 - i));
        }
        tlv_limits L = tlv_default_limits;
        L.max_depth = 45;
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(wire, n, &L, &doc), TLV_OK);
        CHECK(tlv_node_count(doc) == 40);
        tlv_doc_free(doc);
    }

    /* 4.2 node limit: 200 sibling ints inside one container */
    {
        wb b;
        wb_init(&b);
        const size_t kids = 200;
        wb_byte(&b, 0x30);
        wb_len(&b, kids * 3);
        for (size_t i = 0; i < kids; ++i)
            wb_raw(&b, (const uint8_t *)"\x02\x01\x01", 3);

        tlv_limits L = tlv_default_limits;
        L.max_nodes = 50;
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(b.p, b.len, &L, &doc),
                      TLV_ERR_NODE_LIMIT);
        wb_free(&b);
    }

    /* 4.3 work budget: tiny budget rejects a normal document */
    {
        uint8_t w[] = {0x30, 0x03, 0x02, 0x01, 0x7F};
        tlv_limits L = tlv_default_limits;
        L.max_work = 1;
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), &L, &doc),
                      TLV_ERR_WORK_LIMIT);
    }

    /* 4.4 message size cap */
    {
        uint8_t w[] = {0x04, 0x05, 1, 2, 3, 4, 5};
        tlv_limits L = tlv_default_limits;
        L.max_message_size = 4;
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), &L, &doc),
                      TLV_ERR_LENGTH_RANGE);
    }

    /* 4.5 same document parses when limits are generous */
    {
        uint8_t w[] = {0x30, 0x03, 0x02, 0x01, 0x7F};
        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, sizeof(w), NULL, &doc), TLV_OK);
        int64_t iv = 0;
        const tlv_node *child = tlv_child(tlv_root(doc), TLV_TAG_INT);
        CHECK(child != NULL);
        EXPECT_STATUS(tlv_as_int(child, &iv), TLV_OK);
        CHECK(iv == 127);
        tlv_doc_free(doc);
    }
}

/* ------------------------------------------------------------------ */
/* 5. Integer canonical encoding edge values                           */
/* ------------------------------------------------------------------ */

static void test_integer_edges(void)
{
    printf("[types] integer canonical edges\n");
    const int64_t vals[] = {
        0, 1, -1, 127, 128, -128, -129, 255, 256,
        32767, 32768, -32768, -32769,
        2147483647LL, (int64_t)-2147483648LL,
        INT64_MAX, INT64_MIN
    };
    for (size_t i = 0; i < sizeof(vals) / sizeof(vals[0]); ++i) {
        tlv_builder *b = tlv_builder_new();
        uint8_t *w = NULL; size_t wl = 0;
        EXPECT_STATUS(tlv_builder_int(b, TLV_CLASS_UNIVERSAL,
                                      TLV_TAG_INT, vals[i]), TLV_OK);
        EXPECT_STATUS(tlv_builder_finish(b, &w, &wl), TLV_OK);
        tlv_builder_free(b);

        tlv_doc *doc = NULL;
        EXPECT_STATUS(tlv_parse(w, wl, NULL, &doc), TLV_OK);
        int64_t got = 0;
        EXPECT_STATUS(tlv_as_int(tlv_root(doc), &got), TLV_OK);
        CHECK(got == vals[i]);
        tlv_doc_free(doc);
        tlv_buffer_free(w);
    }

    /* builder/parser agree with hand-computed DER octets */
    struct { int64_t v; const uint8_t *enc; size_t n; } cases[] = {
        { 0,    (const uint8_t *)"\x02\x01\x00", 3 },
        { 127,  (const uint8_t *)"\x02\x01\x7f", 3 },
        { 128,  (const uint8_t *)"\x02\x02\x00\x80", 4 },
        { -1,   (const uint8_t *)"\x02\x01\xff", 3 },
        { -128, (const uint8_t *)"\x02\x01\x80", 3 },
        { -129, (const uint8_t *)"\x02\x02\xff\x7f", 4 },
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
        tlv_builder *b = tlv_builder_new();
        uint8_t *w = NULL; size_t wl = 0;
        EXPECT_STATUS(tlv_builder_int(b, TLV_CLASS_UNIVERSAL,
                                      TLV_TAG_INT, cases[i].v), TLV_OK);
        EXPECT_STATUS(tlv_builder_finish(b, &w, &wl), TLV_OK);
        tlv_builder_free(b);
        CHECK(wl == cases[i].n && memcmp(w, cases[i].enc, wl) == 0);
        tlv_buffer_free(w);
    }
}

/* ------------------------------------------------------------------ */
/* 6. Builder state-machine guards                                     */
/* ------------------------------------------------------------------ */

static void test_builder_state(void)
{
    printf("[builder] state machine guards\n");

    tlv_builder *b = tlv_builder_new();
    CHECK(b != NULL);

    /* end without begin */
    EXPECT_STATUS(tlv_builder_end(b), TLV_ERR_BAD_STATE);
    /* finish on empty builder */
    uint8_t *out; size_t n;
    EXPECT_STATUS(tlv_builder_finish(b, &out, &n), TLV_ERR_BAD_STATE);

    EXPECT_STATUS(tlv_builder_begin(b, TLV_CLASS_APPLICATION, 0x10),
                  TLV_OK);
    EXPECT_STATUS(tlv_builder_bool(b, TLV_CLASS_UNIVERSAL,
                                   TLV_TAG_BOOL, true), TLV_OK);
    EXPECT_STATUS(tlv_builder_end(b), TLV_OK);
    EXPECT_STATUS(tlv_builder_finish(b, &out, &n), TLV_OK);

    /* reuse after finish */
    EXPECT_STATUS(tlv_builder_end(b), TLV_ERR_BAD_STATE);
    EXPECT_STATUS(tlv_builder_finish(b, &out, &n), TLV_ERR_BAD_STATE);
    tlv_buffer_free(out);
    tlv_builder_free(b);

    /* NULL safety */
    EXPECT_STATUS(tlv_builder_end(NULL), TLV_ERR_ARGUMENT);
    tlv_builder_free(NULL);
    tlv_doc_free(NULL);
    tlv_buffer_free(NULL);
}

/* ------------------------------------------------------------------ */
/* 7. Fuzz smoke: random inputs never crash; invariants hold           */
/* ------------------------------------------------------------------ */

static uint32_t rng_state = 0xCAFEBABEu;
static uint32_t xrnd(void)
{
    uint32_t x = rng_state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    rng_state = x;
    return x;
}

/* Emit a canonical tag: short form for <=0x1E, high-tag form otherwise. */
static size_t emit_tag_octets(uint8_t *buf, uint8_t cls, bool constructed,
                              uint32_t tag)
{
    size_t n = 0;
    unsigned cbit = constructed ? 0x20u : 0x00u;
    if (tag <= 0x1E) {
        buf[n++] = (uint8_t)(((unsigned)cls << 6) | cbit | (unsigned)tag);
        return n;
    }
    buf[n++] = (uint8_t)(((unsigned)cls << 6) | cbit | 0x1Fu);
    uint8_t tmp[5];
    size_t k = 0;
    uint32_t v = tag;
    tmp[k++] = (uint8_t)(v & 0x7F);
    v >>= 7;
    while (v) { tmp[k++] = (uint8_t)(v & 0x7F); v >>= 7; }
    for (size_t i = k; i > 0; --i)
        buf[n++] = (uint8_t)(tmp[i - 1] | (i > 1 ? 0x80 : 0));
    return n;
}

static size_t emit_len_octets(uint8_t *buf, size_t len)
{
    if (len < 0x80) {
        buf[0] = (uint8_t)len;
        return 1;
    }
    uint8_t tmp[8];
    size_t k = 0, v = len;
    while (v) { tmp[k++] = (uint8_t)(v & 0xFF); v >>= 8; }
    buf[0] = (uint8_t)(0x80 | k);
    for (size_t i = k; i > 0; --i)
        buf[i] = tmp[i - 1];
    return k + 1;
}

/* Generate a syntactically valid random TLV (so round-trip invariants
 * are exercised as well). Returns 0 if the result would not fit. */
static size_t gen_valid(uint8_t *buf, size_t cap, int depth)
{
    size_t n = 0;
    int children = depth > 6 ? 0 : (int)(xrnd() % 4);
    bool constructed = depth < 8 && (children > 0 || (xrnd() & 7) == 0);
    uint32_t tag = xrnd() % 64;          /* 0..63 spans short and high forms */
    uint8_t cls = (uint8_t)(xrnd() & 3);

    if (constructed) {
        uint8_t body[4096];
        size_t bl = 0;
        for (int i = 0; i < children; ++i)
            bl += gen_valid(body + bl, sizeof(body) - bl, depth + 1);

        n += emit_tag_octets(buf + n, cls, true, tag);
        if (n + 9 > cap)
            return 0;
        n += emit_len_octets(buf + n, bl);
        if (n + bl > cap)
            return 0;
        memcpy(buf + n, body, bl);
        n += bl;
    } else {
        size_t vl = xrnd() % 32;
        n += emit_tag_octets(buf + n, cls, false, tag);
        if (n + 1 + vl > cap)
            return 0;
        n += emit_len_octets(buf + n, vl);
        for (size_t i = 0; i < vl; ++i)
            buf[n++] = (uint8_t)xrnd();
    }
    return n;
}

static void test_fuzz_smoke(void)
{
    printf("[fuzz] random and mutated inputs, no crashes/leaks\n");

    uint8_t buf[4096];
    for (int iter = 0; iter < 4000; ++iter) {
        size_t n;
        if ((iter & 1) == 0) {
            n = gen_valid(buf, sizeof(buf), 0);
            if (n == 0)
                continue;                   /* generator overran the buffer */
        } else {
            /* fully random garbage */
            n = xrnd() % 200;
            for (size_t i = 0; i < n; ++i)
                buf[i] = (uint8_t)xrnd();
        }

        tlv_doc *doc = NULL;
        tlv_status st = tlv_parse(buf, n, NULL, &doc);
        if (st == TLV_OK) {
            /* invariant 1: re-emission is byte-identical */
            uint8_t *re = NULL;
            size_t rl = 0;
            tlv_status es = tlv_emit(tlv_root(doc), NULL, &re, &rl);
            CHECK(es == TLV_OK);
            CHECK(rl == n && re && memcmp(re, buf, n) == 0);

            /* invariant 2: re-parsing the emission gives the same tree */
            tlv_doc *doc2 = NULL;
            CHECK(tlv_parse(re, rl, NULL, &doc2) == TLV_OK);
            CHECK(doc2 && tlv_node_count(doc2) == tlv_node_count(doc));
            tlv_doc_free(doc2);
            tlv_buffer_free(re);
        } else {
            CHECK(doc == NULL);
        }
        tlv_doc_free(doc);

        /* random single-byte mutation of a valid document */
        if (n > 2) {
            size_t pos = xrnd() % n;
            uint8_t saved = buf[pos];
            buf[pos] = (uint8_t)xrnd();
            tlv_doc *d2 = NULL;
            tlv_status s2 = tlv_parse(buf, n, NULL, &d2);
            if (s2 != TLV_OK)
                CHECK(d2 == NULL);
            tlv_doc_free(d2);
            buf[pos] = saved;
        }
    }
}

int main(void)
{
    test_roundtrip();
    test_high_tag_and_long_length();
    test_canonical_rejections();
    test_budgets();
    test_integer_edges();
    test_builder_state();
    test_fuzz_smoke();

    printf("\n%d checks, %d failures\n", g_tests, g_fails);
    return g_fails ? 1 : 0;
}
