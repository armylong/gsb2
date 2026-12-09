/*
 * tlv.h - Nested binary TLV codec with strict canonical-encoding validation.
 *
 * Wire format (BER-TLV style, DER canonical subset):
 *
 *   TLV    := Tag Length Value
 *   Tag    := 1 byte [class(2b) constructed(1b) tag-number(5b)]
 *             tag-number == 0x1F introduces a multi-byte (high-tag) form:
 *             base-128 continuation bytes, MSB set except the last,
 *             leading 0x80 byte is forbidden (non-canonical).
 *   Length := short form:  one byte 0x00..0x7F
 *             long form:   0x81..0x88 followed by the length in big-endian,
 *                          minimal number of bytes; leading zero bytes and
 *                          any non-shortest representation are forbidden.
 *             0x80 (indefinite) and 0xFF are reserved and rejected.
 *   Value  := primitive: raw octets (semantics checked by typed accessors)
 *             constructed: a complete, fully contained sequence of TLVs.
 *
 * The parser is fully iterative (bounded explicit stack), performs zero-copy
 * node construction into an arena, and enforces depth / node-count / work
 * budgets. Every allocation is reachable from the arena and released by
 * tlv_doc_free(), including on error paths.
 */
#ifndef TLV_H
#define TLV_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ------------------------------------------------------------------ */
/* Limits and error codes                                              */
/* ------------------------------------------------------------------ */

/* Conservative defaults; override through tlv_limits. */
#define TLV_DEFAULT_MAX_DEPTH       32      /* container nesting levels   */
#define TLV_DEFAULT_MAX_NODES       4096    /* total TLV nodes per doc    */
#define TLV_DEFAULT_MAX_MESSAGE     (1u << 20)  /* 1 MiB input cap       */
#define TLV_DEFAULT_MAX_TAGNUM      0x1FFFFFu   /* 21-bit tag number     */
#define TLV_DEFAULT_MAX_WORK        (8u << 20)  /* parser work budget    */

typedef enum tlv_status {
    TLV_OK = 0,
    TLV_ERR_NOMEM,            /* allocation failed                         */
    TLV_ERR_TRUNCATED,        /* input ends inside tag/length/value        */
    TLV_ERR_TRAILING_BYTES,   /* extra octets after the single root TLV    */
    TLV_ERR_TAG_ENCODING,     /* non-canonical / malformed tag octets      */
    TLV_ERR_TAG_NUM,          /* tag number exceeds configured maximum     */
    TLV_ERR_LENGTH_ENCODING,  /* leading zero, non-minimal/indefinite len  */
    TLV_ERR_LENGTH_TOO_LONG,  /* length field itself exceeds 8 octets      */
    TLV_ERR_LENGTH_RANGE,     /* declared length wraps / exceeds input     */
    TLV_ERR_CONTAINER,        /* constructed value is not a full TLV seq   */
    TLV_ERR_DEPTH,            /* nesting exceeds max_depth                 */
    TLV_ERR_NODE_LIMIT,       /* node count exceeds max_nodes              */
    TLV_ERR_WORK_LIMIT,       /* parser work budget exhausted              */
    TLV_ERR_UTF8,             /* invalid or overlong UTF-8 / surrogate     */
    TLV_ERR_BOOL_ENCODING,    /* boolean value is not 0x00 or 0xFF         */
    TLV_ERR_INT_ENCODING,     /* integer absent, >8 bytes or non-minimal   */
    TLV_ERR_TYPE,             /* primitive/constructed flag mismatch       */
    TLV_ERR_NOT_FOUND,        /* tag path does not resolve                 */
    TLV_ERR_BAD_STATE,        /* builder calls unbalanced / used twice     */
    TLV_ERR_ARGUMENT,         /* invalid API argument                      */
    TLV_ERR_INTERNAL          /* defensive check tripped (never expected)  */
} tlv_status;

const char *tlv_strerror(tlv_status st);

/*
 * Resource policy for parsing. A zero-initialised struct is invalid;
 * copy tlv_default_limits and adjust fields. Every field is hard-clamped
 * to non-zero / sane ranges by the parser.
 */
typedef struct tlv_limits {
    size_t   max_depth;        /* maximum container nesting (root = 1)     */
    size_t   max_nodes;        /* maximum number of TLV nodes              */
    size_t   max_message_size; /* maximum accepted input length            */
    uint32_t max_tag_num;      /* maximum accepted tag number              */
    uint64_t max_work;         /* charged parser-work budget (octet units) */
} tlv_limits;

extern const tlv_limits tlv_default_limits;

/* ------------------------------------------------------------------ */
/* Parsed tree                                                         */
/* ------------------------------------------------------------------ */

/* Universal-class tags for the built-in value types. */
#define TLV_TAG_BOOL    1u
#define TLV_TAG_INT     2u
#define TLV_TAG_BYTES   3u
#define TLV_TAG_STRING  4u
/* Application-specific tags start at 0x1000 to stay out of universal space. */
#define TLV_TAG_APP_BASE 0x1000u

#define TLV_CLASS_UNIVERSAL   0u
#define TLV_CLASS_APPLICATION 1u
#define TLV_CLASS_CONTEXT     2u
#define TLV_CLASS_PRIVATE     3u

typedef struct tlv_node {
    uint32_t tag;            /* decoded tag number                         */
    uint8_t  cls;            /* TLV_CLASS_*                                */
    bool     constructed;    /* true: container of child TLVs              */

    /* Primitive content (NULL/0 for constructed nodes). Points directly
     * into the parser input buffer; valid for the lifetime of the doc. */
    const uint8_t *data;
    size_t         data_len;

    /* Container children (NULL/0 for primitive nodes). Arena-owned. */
    struct tlv_node **children;
    size_t            nchildren;
} tlv_node;

typedef struct tlv_doc tlv_doc;

/*
 * Parse exactly one root TLV. On success returns TLV_OK and *out_doc is a
 * heap document released with tlv_doc_free(). On failure *out_doc is NULL
 * and every temporary allocation has been released.
 */
tlv_status tlv_parse(const uint8_t *buf, size_t len,
                     const tlv_limits *limits, tlv_doc **out_doc);

void tlv_doc_free(tlv_doc *doc);

const tlv_node *tlv_root(const tlv_doc *doc);
size_t          tlv_node_count(const tlv_doc *doc);

/* ------------------------------------------------------------------ */
/* Tag-path extraction                                                 */
/* ------------------------------------------------------------------ */

/*
 * Resolve a tag path from the root, e.g. {0x10, 0x11, 0x02} walks the first
 * matching child at every level. Returns NULL if any level is missing.
 */
const tlv_node *tlv_path_find(const tlv_doc *doc,
                              const uint32_t *path, size_t path_len);

/*
 * Collect every node matching the final path element (all intermediate
 * steps must match). Returns the number of matches; up to *inout_cap
 * pointers are written and *inout_cap is set to the total match count.
 */
tlv_status tlv_path_find_all(const tlv_doc *doc,
                             const uint32_t *path, size_t path_len,
                             const tlv_node **out, size_t *inout_cap);

/* First direct child carrying `tag`, or NULL. */
const tlv_node *tlv_child(const tlv_node *container, uint32_t tag);

/* ------------------------------------------------------------------ */
/* Typed primitive accessors (canonical semantics on parsed octets)    */
/* ------------------------------------------------------------------ */

tlv_status tlv_as_bool(const tlv_node *n, bool *out);
tlv_status tlv_as_int(const tlv_node *n, int64_t *out);
tlv_status tlv_as_bytes(const tlv_node *n,
                        const uint8_t **out, size_t *out_len);
/* Validates strict UTF-8 (no overlongs, no surrogates, max U+10FFFF). */
tlv_status tlv_as_string(const tlv_node *n,
                         const uint8_t **out, size_t *out_len);

/* ------------------------------------------------------------------ */
/* Encoding builder                                                    */
/* ------------------------------------------------------------------ */

typedef struct tlv_builder tlv_builder;

/* Creates a builder; NULL only on allocation failure. */
tlv_builder *tlv_builder_new(void);
void         tlv_builder_free(tlv_builder *b);

/*
 * Append primitives / open and close containers. Containers must be closed
 * in LIFO order. Once tlv_builder_finish() succeeds the builder is spent.
 * `cls` is one of TLV_CLASS_*; high tag numbers use canonical high-tag form.
 */
tlv_status tlv_builder_begin(tlv_builder *b, uint8_t cls, uint32_t tag);
tlv_status tlv_builder_end(tlv_builder *b);

tlv_status tlv_builder_primitive(tlv_builder *b, uint8_t cls, uint32_t tag,
                                 const uint8_t *value, size_t value_len);
tlv_status tlv_builder_bool(tlv_builder *b, uint8_t cls, uint32_t tag, bool v);
tlv_status tlv_builder_int(tlv_builder *b, uint8_t cls, uint32_t tag, int64_t v);
/* Validates UTF-8 before emitting; invalid input is rejected, not encoded. */
tlv_status tlv_builder_string(tlv_builder *b, uint8_t cls, uint32_t tag,
                              const uint8_t *utf8, size_t len);

/*
 * Finish and hand over the encoded buffer. *out is heap-allocated (free with
 * tlv_buffer_free()) and valid only when TLV_OK is returned.
 */
tlv_status tlv_builder_finish(tlv_builder *b, uint8_t **out, size_t *out_len);
void        tlv_buffer_free(uint8_t *buf);

/* ------------------------------------------------------------------ */
/* Tree re-serialisation                                               */
/* ------------------------------------------------------------------ */

/*
 * Re-emit a parsed (or externally built) tree with canonical length/tag
 * encodings. For any document that parsed successfully the output is
 * byte-identical to the original input.
 */
tlv_status tlv_emit(const tlv_node *root, const tlv_limits *limits,
                    uint8_t **out, size_t *out_len);

#ifdef __cplusplus
}
#endif

#endif /* TLV_H */
