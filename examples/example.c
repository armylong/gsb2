/*
 * example.c - end-to-end usage of the canonical TLV codec.
 *
 * Builds a small offline security credential, parses it back, extracts
 * fields by tag path, validates typed values, and proves canonical
 * re-serialisation is byte-identical.
 */
#include "tlv.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Application-specific tags live above the universal-class range. */
#define CREDENTIAL   (TLV_TAG_APP_BASE + 0x10)   /* constructed root  */
#define IDENTITY     (TLV_TAG_APP_BASE + 0x11)   /* constructed block */
#define SIGNATURE    (TLV_TAG_APP_BASE + 0x12)   /* primitive bytes   */
#define NONCE_TAG    (TLV_TAG_APP_BASE + 0x13)   /* primitive bytes   */

static int check(tlv_status st, const char *what)
{
    if (st != TLV_OK) {
        fprintf(stderr, "%s failed: %s\n", what, tlv_strerror(st));
        return 0;
    }
    return 1;
}

int main(void)
{
    /* 1. Encode a credential. */
    tlv_builder *b = tlv_builder_new();
    if (!b)
        return 1;

    tlv_status st = tlv_builder_begin(b, TLV_CLASS_APPLICATION, CREDENTIAL);
    if (st == TLV_OK)
        st = tlv_builder_int(b, TLV_CLASS_UNIVERSAL, TLV_TAG_INT, 20261210);
    if (st == TLV_OK)
        st = tlv_builder_string(b, TLV_CLASS_UNIVERSAL, TLV_TAG_STRING,
                                (const uint8_t *)"holder-0001", 11);
    if (st == TLV_OK)
        st = tlv_builder_begin(b, TLV_CLASS_APPLICATION, IDENTITY);
    if (st == TLV_OK)
        st = tlv_builder_bool(b, TLV_CLASS_UNIVERSAL, TLV_TAG_BOOL, true);
    if (st == TLV_OK)
        st = tlv_builder_end(b);                      /* identity */
    if (st == TLV_OK) {
        const uint8_t sig[8] = {0x10, 0x20, 0x30, 0x40,
                                0x50, 0x60, 0x70, 0x80};
        st = tlv_builder_primitive(b, TLV_CLASS_APPLICATION, SIGNATURE,
                                   sig, sizeof(sig));
    }
    if (st == TLV_OK) {
        const uint8_t nonce[4] = {0xDE, 0xAD, 0xBE, 0xEF};
        st = tlv_builder_primitive(b, TLV_CLASS_CONTEXT, NONCE_TAG,
                                   nonce, sizeof(nonce));
    }
    if (st == TLV_OK)
        st = tlv_builder_end(b);                      /* credential */

    uint8_t *wire = NULL;
    size_t   wire_len = 0;
    if (st == TLV_OK)
        st = tlv_builder_finish(b, &wire, &wire_len);
    tlv_builder_free(b);
    if (!check(st, "encode"))
        return 1;

    printf("encoded credential: %zu octets\n", wire_len);

    /* 2. Parse with the default security limits. */
    tlv_doc *doc = NULL;
    if (!check(tlv_parse(wire, wire_len, NULL, &doc), "parse"))
        goto out;
    printf("parsed %zu nodes, root tag 0x%x\n",
           tlv_node_count(doc), tlv_root(doc)->tag);

    /* 3. Extract fields by tag path (relative to the root). */
    const tlv_node *id_node =
        tlv_path_find(doc, (uint32_t[]){IDENTITY}, 1);
    if (id_node) {
        bool delegated = false;
        if (tlv_as_bool(tlv_child(id_node, TLV_TAG_BOOL), &delegated) == TLV_OK)
            printf("identity.delegated = %s\n", delegated ? "true" : "false");
    }

    const tlv_node *sn =
        tlv_path_find(doc, (uint32_t[]){TLV_TAG_INT}, 1);
    int64_t serial = 0;
    if (sn && tlv_as_int(sn, &serial) == TLV_OK)
        printf("serial = %lld\n", (long long)serial);

    const tlv_node *sig_node =
        tlv_path_find(doc, (uint32_t[]){SIGNATURE}, 1);
    const uint8_t *sig = NULL;
    size_t sig_len = 0;
    if (sig_node && tlv_as_bytes(sig_node, &sig, &sig_len) == TLV_OK)
        printf("signature = %zu octets, first 0x%02x\n", sig_len, sig[0]);

    const tlv_node *name_node =
        tlv_path_find(doc, (uint32_t[]){TLV_TAG_STRING}, 1);
    const uint8_t *name = NULL;
    size_t name_len = 0;
    if (name_node && tlv_as_string(name_node, &name, &name_len) == TLV_OK)
        printf("holder = %.*s\n", (int)name_len, name);

    /* 4. Canonical re-emission must reproduce the exact input bytes. */
    uint8_t *re = NULL;
    size_t   re_len = 0;
    if (!check(tlv_emit(tlv_root(doc), NULL, &re, &re_len), "re-emit")) {
        tlv_doc_free(doc);
        goto out;
    }
    printf("canonical round-trip byte-identical: %s\n",
           (re_len == wire_len && memcmp(re, wire, wire_len) == 0)
               ? "yes" : "NO");
    tlv_buffer_free(re);

    /* 5. Malformed credentials are rejected with precise error codes. */
    /* 5a. A non-canonical length: value 1 encoded as the long form 0x81 0x01. */
    uint8_t noncanon[] = {0x04, 0x81, 0x01, 0xAA};
    tlv_doc *bad = NULL;
    tlv_status bs = tlv_parse(noncanon, sizeof(noncanon), NULL, &bad);
    printf("non-canonical length rejected: %s (%s)\n",
           bs == TLV_OK ? "NO" : "yes", tlv_strerror(bs));
    tlv_doc_free(bad);

    /* 5b. A length that overruns the actual input. */
    uint8_t overrun[] = {0x04, 0x05, 1, 2};
    bad = NULL;
    bs = tlv_parse(overrun, sizeof(overrun), NULL, &bad);
    printf("overrun length rejected:       %s (%s)\n",
           bs == TLV_OK ? "NO" : "yes", tlv_strerror(bs));
    tlv_doc_free(bad);

    tlv_doc_free(doc);
out:
    tlv_buffer_free(wire);
    return 0;
}
