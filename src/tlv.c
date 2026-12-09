/*
 * tlv.c - implementation of the canonical nested-TLV codec.
 *
 * Design notes:
 *  - The parser never recurses. An explicit stack of open containers is
 *    grown on the heap, so pathological nesting is bounded by max_depth
 *    rather than the C call stack.
 *  - Every parsed node and child array comes from a bump arena. On both
 *    success and failure a single tlv_doc_free() (or internal cleanup)
 *    releases all memory; there is no per-node free path that could leak.
 *  - All arithmetic on attacker-controlled lengths uses saturating /
 *    checked helpers; size_t wraparound can never produce a wild pointer.
 *  - The work counter charges per parsed octet plus per node, giving a
 *    hard cap on parser effort independent of input size.
 */
#include "tlv.h"

#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------ */
/* Error strings                                                       */
/* ------------------------------------------------------------------ */

const char *tlv_strerror(tlv_status st)
{
    switch (st) {
    case TLV_OK:                 return "ok";
    case TLV_ERR_NOMEM:          return "out of memory";
    case TLV_ERR_TRUNCATED:      return "truncated tag, length or value";
    case TLV_ERR_TRAILING_BYTES: return "trailing octets after root TLV";
    case TLV_ERR_TAG_ENCODING:   return "non-canonical or malformed tag";
    case TLV_ERR_TAG_NUM:        return "tag number exceeds limit";
    case TLV_ERR_LENGTH_ENCODING:return "non-canonical length encoding";
    case TLV_ERR_LENGTH_TOO_LONG:return "length field exceeds 8 octets";
    case TLV_ERR_LENGTH_RANGE:   return "declared length exceeds input";
    case TLV_ERR_CONTAINER:      return "constructed value is not full TLVs";
    case TLV_ERR_DEPTH:          return "nesting depth exceeded";
    case TLV_ERR_NODE_LIMIT:     return "node count exceeded";
    case TLV_ERR_WORK_LIMIT:     return "parser work budget exhausted";
    case TLV_ERR_UTF8:           return "invalid UTF-8 encoding";
    case TLV_ERR_BOOL_ENCODING:  return "boolean must be 0x00 or 0xFF";
    case TLV_ERR_INT_ENCODING:   return "non-minimal or oversized integer";
    case TLV_ERR_TYPE:           return "primitive/constructed mismatch";
    case TLV_ERR_NOT_FOUND:      return "tag path not found";
    case TLV_ERR_BAD_STATE:      return "builder state error";
    case TLV_ERR_ARGUMENT:       return "invalid argument";
    case TLV_ERR_INTERNAL:       return "internal invariant failure";
    }
    return "unknown error";
}

const tlv_limits tlv_default_limits = {
    TLV_DEFAULT_MAX_DEPTH,
    TLV_DEFAULT_MAX_NODES,
    TLV_DEFAULT_MAX_MESSAGE,
    TLV_DEFAULT_MAX_TAGNUM,
    TLV_DEFAULT_MAX_WORK,
};

/* ------------------------------------------------------------------ */
/* Bump arena                                                          */
/* ------------------------------------------------------------------ */

#define ARENA_BLOCK_MIN 1024u

typedef struct arena_block {
    struct arena_block *next;
    size_t              cap;
    size_t              used;
    uint8_t             mem[];
} arena_block;

typedef struct {
    arena_block *head;
} arena;

static void arena_init(arena *a)
{
    a->head = NULL;
}

static void arena_free(arena *a)
{
    arena_block *b = a->head;
    while (b) {
        arena_block *next = b->next;
        free(b);
        b = next;
    }
    a->head = NULL;
}

static void *arena_alloc(arena *a, size_t n)
{
    if (n == 0)
        return NULL;
    /* Align every allocation to max_align_t. */
    n = (n + (sizeof(max_align_t) - 1)) & ~(sizeof(max_align_t) - 1);

    arena_block *b = a->head;
    if (b && b->cap - b->used >= n) {
        void *p = b->mem + b->used;
        b->used += n;
        return p;
    }

    size_t cap = ARENA_BLOCK_MIN;
    while (cap < n) {
        if (cap > (SIZE_MAX >> 1))
            return NULL;
        cap <<= 1;
    }
    b = (arena_block *)malloc(sizeof(arena_block) + cap);
    if (!b)
        return NULL;
    b->cap = cap;
    b->used = n;
    b->next = a->head;
    a->head = b;
    return b->mem;
}

/* ------------------------------------------------------------------ */
/* Growable byte buffer (for builder / emit output)                    */
/* ------------------------------------------------------------------ */

typedef struct {
    uint8_t *p;
    size_t   len;
    size_t   cap;
} buf;

static void buf_init(buf *s)
{
    s->p = NULL;
    s->len = 0;
    s->cap = 0;
}

static void buf_free(buf *s)
{
    free(s->p);
    s->p = NULL;
    s->len = s->cap = 0;
}

static tlv_status buf_reserve(buf *s, size_t extra)
{
    if (extra > SIZE_MAX - s->len)
        return TLV_ERR_NOMEM;
    size_t need = s->len + extra;
    if (need <= s->cap)
        return TLV_OK;
    size_t cap = s->cap ? s->cap : 64;
    while (cap < need) {
        if (cap > (SIZE_MAX >> 1)) {
            cap = need;
            break;
        }
        cap <<= 1;
    }
    uint8_t *np = (uint8_t *)realloc(s->p, cap);
    if (!np)
        return TLV_ERR_NOMEM;
    s->p = np;
    s->cap = cap;
    return TLV_OK;
}

static tlv_status buf_push(buf *s, const void *data, size_t n)
{
    tlv_status st = buf_reserve(s, n);
    if (st != TLV_OK)
        return st;
    if (n)
        memcpy(s->p + s->len, data, n);
    s->len += n;
    return TLV_OK;
}

static tlv_status buf_push_byte(buf *s, uint8_t b)
{
    tlv_status st = buf_reserve(s, 1);
    if (st != TLV_OK)
        return st;
    s->p[s->len++] = b;
    return TLV_OK;
}

/* ------------------------------------------------------------------ */
/* Canonical tag / length encoders                                     */
/* ------------------------------------------------------------------ */

static tlv_status encode_tag(buf *s, uint8_t cls, uint32_t tag,
                             bool constructed)
{
    if (cls > TLV_CLASS_PRIVATE)
        return TLV_ERR_ARGUMENT;
    unsigned cbit = constructed ? 0x20u : 0x00u;
    if (tag <= 0x1Eu) {
        return buf_push_byte(
            s, (uint8_t)(((unsigned)cls << 6) | cbit | (unsigned)tag));
    }
    tlv_status st = buf_push_byte(
        s, (uint8_t)(((unsigned)cls << 6) | cbit | 0x1Fu));
    if (st != TLV_OK)
        return st;

    /* base-128 digits, most significant first; minimal form naturally. */
    uint8_t tmp[5];
    size_t n = 0;
    uint32_t v = tag;
    tmp[n++] = (uint8_t)(v & 0x7Fu);
    v >>= 7;
    while (v) {
        tmp[n++] = (uint8_t)(v & 0x7Fu);
        v >>= 7;
    }
    for (size_t i = n; i > 0; --i) {
        uint8_t b = tmp[i - 1];
        if (i > 1)
            b |= 0x80;
        st = buf_push_byte(s, b);
        if (st != TLV_OK)
            return st;
    }
    return TLV_OK;
}

static tlv_status encode_length(buf *s, size_t len)
{
    if (len < 0x80u)
        return buf_push_byte(s, (uint8_t)len);

    uint8_t tmp[8];
    size_t n = 0;
    size_t v = len;
    while (v) {
        tmp[n++] = (uint8_t)(v & 0xFFu);
        v >>= 8;
    }
    tlv_status st = buf_push_byte(s, (uint8_t)(0x80u | n));
    if (st != TLV_OK)
        return st;
    for (size_t i = n; i > 0; --i) {
        st = buf_push_byte(s, tmp[i - 1]);
        if (st != TLV_OK)
            return st;
    }
    return TLV_OK;
}

/* ------------------------------------------------------------------ */
/* Strict UTF-8 validation                                             */
/* ------------------------------------------------------------------ */

static bool valid_utf8(const uint8_t *p, size_t len)
{
    size_t i = 0;
    while (i < len) {
        uint8_t c = p[i];
        uint32_t cp;
        size_t need;

        if (c < 0x80u) {
            ++i;
            continue;
        } else if ((c & 0xE0u) == 0xC0u) {
            if (c < 0xC2u)          /* 0xC0/0xC1 => overlong 2-byte */
                return false;
            need = 1;
            cp = c & 0x1Fu;
        } else if ((c & 0xF0u) == 0xE0u) {
            need = 2;
            cp = c & 0x0Fu;
        } else if ((c & 0xF8u) == 0xF0u) {
            if (c > 0xF4u)          /* > U+10FFFF */
                return false;
            need = 3;
            cp = c & 0x07u;
        } else {
            return false;           /* stray continuation, 0xF8+ */
        }

        if (i + need >= len)        /* truncated sequence */
            return false;
        for (size_t k = 1; k <= need; ++k) {
            uint8_t d = p[i + k];
            if ((d & 0xC0u) != 0x80u)
                return false;
            cp = (cp << 6) | (d & 0x3Fu);
        }

        if (need == 2 && cp < 0x800u)
            return false;           /* overlong 3-byte */
        if (need == 3 && cp < 0x10000u)
            return false;           /* overlong 4-byte */
        if (cp >= 0xD800u && cp <= 0xDFFFu)
            return false;           /* surrogate */
        if (cp > 0x10FFFFu)
            return false;
        i += need + 1;
    }
    return true;
}

/* ------------------------------------------------------------------ */
/* Integer canonical form (two's complement, minimal, big-endian)      */
/* ------------------------------------------------------------------ */

static tlv_status encode_int(buf *s, int64_t v)
{
    uint64_t u = (uint64_t)v;
    uint8_t  tmp[8];
    size_t   n = 0;

    if (v == 0) {
        tmp[n++] = 0x00;
    } else if (v > 0) {
        uint64_t x = u;
        while (x) {
            tmp[n++] = (uint8_t)(x & 0xFFu);
            x >>= 8;
        }
        if (tmp[n - 1] & 0x80u)    /* keep positive sign bit clear */
            tmp[n++] = 0x00;
    } else {
        uint64_t x = u;
        while (x) {
            tmp[n++] = (uint8_t)(x & 0xFFu);
            x >>= 8;
        }
        /* drop redundant 0xFF while the sign bit stays set afterwards */
        while (n > 1 && tmp[n - 1] == 0xFFu && (tmp[n - 2] & 0x80u))
            --n;
        if (!(tmp[n - 1] & 0x80u))  /* ensure negative sign bit set */
            tmp[n++] = 0xFF;
    }

    for (size_t i = n; i > 0; --i) {
        tlv_status st = buf_push_byte(s, tmp[i - 1]);
        if (st != TLV_OK)
            return st;
    }
    return TLV_OK;
}

static tlv_status validate_int_encoding(const uint8_t *p, size_t len)
{
    if (len == 0 || len > 8)
        return TLV_ERR_INT_ENCODING;
    if (len >= 2) {
        if (p[0] == 0x00 && !(p[1] & 0x80u))
            return TLV_ERR_INT_ENCODING;   /* superfluous leading zero */
        if (p[0] == 0xFF && (p[1] & 0x80u))
            return TLV_ERR_INT_ENCODING;   /* superfluous leading 0xFF */
    }
    return TLV_OK;
}

/* ------------------------------------------------------------------ */
/* Parsed document                                                     */
/* ------------------------------------------------------------------ */

struct tlv_doc {
    arena      a;
    tlv_node  *root;
    size_t     node_count;
    tlv_limits limits;
};

void tlv_doc_free(tlv_doc *doc)
{
    if (!doc)
        return;
    arena_free(&doc->a);
    free(doc);
}

const tlv_node *tlv_root(const tlv_doc *doc)
{
    return doc ? doc->root : NULL;
}

size_t tlv_node_count(const tlv_doc *doc)
{
    return doc ? doc->node_count : 0;
}

/* ------------------------------------------------------------------ */
/* Iterative parser                                                    */
/* ------------------------------------------------------------------ */

/* An open container on the explicit parser stack. The parser is
 * position-driven: after reading a container header, pos stops at its
 * value start; only primitives advance pos past content. A frame is
 * finished precisely when pos reaches end. */
typedef struct {
    tlv_node *node;
    size_t    end;    /* exclusive end offset of the container's value  */
    size_t    depth;  /* nesting level of this container (1-based)      */
} frame;

typedef struct {
    frame  *p;
    size_t  len;
    size_t  cap;
} stack;

static tlv_status stack_push(stack *st, frame f)
{
    if (st->len == st->cap) {
        size_t cap = st->cap ? st->cap : 8;
        if (cap > (SIZE_MAX >> 1))
            return TLV_ERR_NOMEM;
        cap <<= 1;
        frame *np = (frame *)realloc(st->p, cap * sizeof(*np));
        if (!np)
            return TLV_ERR_NOMEM;
        st->p = np;
        st->cap = cap;
    }
    st->p[st->len++] = f;
    return TLV_OK;
}

/* Checked offset addition: returns true on wraparound. */
static bool add_overflow(size_t a, size_t b, size_t *out)
{
    if (b > SIZE_MAX - a) {
        *out = 0;
        return true;
    }
    *out = a + b;
    return false;
}

typedef struct {
    uint8_t  cls;
    bool     constructed;
    uint32_t tag;
} parsed_tag;

static tlv_status parse_tag(const uint8_t *buf, size_t len, size_t *pos,
                            parsed_tag *out)
{
    if (*pos >= len)
        return TLV_ERR_TRUNCATED;
    uint8_t first = buf[*pos];
    out->cls = (uint8_t)(first >> 6);
    out->constructed = (first & 0x20u) != 0;
    uint8_t num = (uint8_t)(first & 0x1Fu);
    ++*pos;

    if (num != 0x1Fu) {
        out->tag = num;
        return TLV_OK;
    }

    /* High-tag-number form: base-128 continuation octets. */
    if (*pos >= len)
        return TLV_ERR_TRUNCATED;
    if (buf[*pos] == 0x00u || buf[*pos] == 0x80u)
        return TLV_ERR_TAG_ENCODING;   /* leading zero => non-canonical */

    uint32_t tag = 0;
    for (;;) {
        if (*pos >= len)
            return TLV_ERR_TRUNCATED;
        uint8_t b = buf[(*pos)++];
        if (tag > (UINT32_MAX >> 7))
            return TLV_ERR_TAG_ENCODING;   /* would overflow 32 bits */
        tag = (tag << 7) | (b & 0x7Fu);
        if (!(b & 0x80u))
            break;
    }
    if (tag <= 0x1Eu)
        return TLV_ERR_TAG_ENCODING;       /* short form was available */
    out->tag = tag;
    return TLV_OK;
}

static tlv_status parse_length(const uint8_t *buf, size_t len, size_t *pos,
                               size_t *out_len)
{
    if (*pos >= len)
        return TLV_ERR_TRUNCATED;
    uint8_t first = buf[(*pos)++];

    if (first < 0x80u) {
        *out_len = first;
        return TLV_OK;
    }
    if (first == 0x80u || first == 0xFFu)
        return TLV_ERR_LENGTH_ENCODING;    /* indefinite / reserved */

    size_t n = (size_t)(first & 0x7Fu);
    if (n > 8 || n > sizeof(size_t))
        return TLV_ERR_LENGTH_TOO_LONG;
    if (n > len - *pos)
        return TLV_ERR_TRUNCATED;

    size_t value = 0;
    for (size_t i = 0; i < n; ++i) {
        uint8_t b = buf[*pos + i];
        /* Reject leading zero octets: with more than one content octet
         * the first one must be non-zero (non-minimal otherwise). */
        if (i == 0 && n > 1 && b == 0x00u)
            return TLV_ERR_LENGTH_ENCODING;
        /* n <= sizeof(size_t), so the accumulation cannot overflow. */
        value = (value << 8) | b;
    }
    *pos += n;

    if (n == 1 && value < 0x80u)
        return TLV_ERR_LENGTH_ENCODING;    /* short form was available */

    *out_len = value;
    return TLV_OK;
}

static tlv_status grow_children(tlv_doc *doc, tlv_node *parent)
{
    size_t old_n = parent->nchildren;
    size_t new_n = old_n ? old_n * 2 : 4;
    if (new_n > SIZE_MAX / sizeof(*parent->children))
        return TLV_ERR_NOMEM;
    tlv_node **na = (tlv_node **)arena_alloc(
        &doc->a, new_n * sizeof(*parent->children));
    if (!na)
        return TLV_ERR_NOMEM;
    if (old_n && parent->children)
        memcpy(na, parent->children, old_n * sizeof(*na));
    parent->children = na;
    parent->nchildren = new_n;
    return TLV_OK;
}

static tlv_status attach(tlv_doc *doc, stack *st, tlv_node *node)
{
    /* Stack depth 1 means only the virtual sentinel is present: this is
     * the document root. A second root-level TLV becomes trailing bytes. */
    if (st->len == 1) {
        if (doc->root)
            return TLV_ERR_TRAILING_BYTES;
        doc->root = node;
        return TLV_OK;
    }
    tlv_node *parent = st->p[st->len - 1].node;
    /* While parsing, data_len of a constructed node holds the number of
     * children already attached; nchildren holds the allocated capacity. */
    size_t count = parent->data_len;
    if (count >= parent->nchildren) {
        tlv_status s = grow_children(doc, parent);
        if (s != TLV_OK)
            return s;
    }
    parent->children[count] = node;
    parent->data_len = count + 1;
    return TLV_OK;
}

static tlv_limits normalise_limits(const tlv_limits *in)
{
    tlv_limits L = in ? *in : tlv_default_limits;
    if (L.max_depth == 0)        L.max_depth = TLV_DEFAULT_MAX_DEPTH;
    if (L.max_nodes == 0)        L.max_nodes = TLV_DEFAULT_MAX_NODES;
    if (L.max_message_size == 0) L.max_message_size = TLV_DEFAULT_MAX_MESSAGE;
    if (L.max_tag_num == 0)      L.max_tag_num = TLV_DEFAULT_MAX_TAGNUM;
    if (L.max_work == 0)         L.max_work = TLV_DEFAULT_MAX_WORK;
    return L;
}

tlv_status tlv_parse(const uint8_t *buf, size_t len,
                     const tlv_limits *limits, tlv_doc **out_doc)
{
    if (!out_doc)
        return TLV_ERR_ARGUMENT;
    *out_doc = NULL;
    if (!buf && len)
        return TLV_ERR_ARGUMENT;

    tlv_limits L = normalise_limits(limits);
    if (len > L.max_message_size)
        return TLV_ERR_LENGTH_RANGE;

    tlv_doc *doc = (tlv_doc *)calloc(1, sizeof(*doc));
    if (!doc)
        return TLV_ERR_NOMEM;
    arena_init(&doc->a);
    doc->limits = L;

    stack st = {0};
    size_t pos = 0;
    uint64_t work = 0;
    tlv_status status = TLV_OK;

    /* Sentinel: virtual root container spanning the whole input. */
    frame sentinel;
    sentinel.node = NULL;
    sentinel.end = len;
    sentinel.depth = 0;
    if ((status = stack_push(&st, sentinel)) != TLV_OK)
        goto fail;

    for (;;) {
        /* Drain every container whose value has been fully consumed.
         * Because pos stops at a container's value start (not its end),
         * reaching end here always means the whole value was traversed. */
        while (st.len > 1 && pos >= st.p[st.len - 1].end) {
            if (pos != st.p[st.len - 1].end) {
                status = TLV_ERR_CONTAINER;   /* boundary overshot */
                goto fail;
            }
            --st.len;
        }

        if (pos == len)
            break;                         /* whole input consumed */
        if (pos > len) {
            status = TLV_ERR_INTERNAL;     /* unreachable: bounds checked */
            goto fail;
        }
        /* A child must start strictly inside its enclosing container. */
        if (st.len > 1 && pos >= st.p[st.len - 1].end) {
            status = TLV_ERR_CONTAINER;
            goto fail;
        }

        /* ---- work budget: charged before any structure is built ---- */
        work += 2;
        if (work > L.max_work) {
            status = TLV_ERR_WORK_LIMIT;
            goto fail;
        }

        parsed_tag pt;
        status = parse_tag(buf, len, &pos, &pt);
        if (status != TLV_OK)
            goto fail;
        if (pt.tag > L.max_tag_num) {
            status = TLV_ERR_TAG_NUM;
            goto fail;
        }

        size_t vlen;
        status = parse_length(buf, len, &pos, &vlen);
        if (status != TLV_OK)
            goto fail;

        size_t vend;
        if (add_overflow(pos, vlen, &vend) || vend > len) {
            status = TLV_ERR_LENGTH_RANGE;
            goto fail;
        }
        /* Containment: a child value can never escape its parent. */
        if (st.len > 1 && vend > st.p[st.len - 1].end) {
            status = TLV_ERR_CONTAINER;
            goto fail;
        }

        work += vlen;
        if (work > L.max_work) {
            status = TLV_ERR_WORK_LIMIT;
            goto fail;
        }

        if (doc->node_count >= L.max_nodes) {
            status = TLV_ERR_NODE_LIMIT;
            goto fail;
        }

        tlv_node *node = (tlv_node *)arena_alloc(&doc->a, sizeof(*node));
        if (!node) {
            status = TLV_ERR_NOMEM;
            goto fail;
        }
        node->tag = pt.tag;
        node->cls = pt.cls;
        node->constructed = pt.constructed;
        node->children = NULL;
        node->nchildren = 0;
        node->data = NULL;
        node->data_len = 0;
        doc->node_count++;

        status = attach(doc, &st, node);
        if (status != TLV_OK)
            goto fail;

        if (pt.constructed) {
            size_t depth = st.p[st.len - 1].depth + 1;
            if (depth > L.max_depth) {
                status = TLV_ERR_DEPTH;
                goto fail;
            }
            node->data_len = 0;       /* attached-child count while parsing */
            frame f;
            f.node = node;
            f.end = vend;
            f.depth = depth;
            status = stack_push(&st, f);
            if (status != TLV_OK)
                goto fail;
            /* Stop at the value start; children are parsed by subsequent
             * iterations. An empty container (pos == vend) is drained by
             * the close-loop at the top of the next iteration. */
        } else {
            node->data = buf + pos;
            node->data_len = vlen;
            pos = vend;               /* primitives skip their content */
        }
    }

    if (!doc->root) {
        status = TLV_ERR_TRUNCATED;
        goto fail;
    }
    /* Input exhausted with containers still open: truncated container. */
    if (st.len != 1) {
        status = TLV_ERR_CONTAINER;
        goto fail;
    }
    /* Anything beyond the single root TLV is a canonicality violation. */
    if (pos != len) {
        status = TLV_ERR_TRAILING_BYTES;
        goto fail;
    }

    /* During parsing, constructed nodes keep their attached-child count in
     * data_len and the allocated capacity in nchildren. Rewrite both into
     * their final semantics via an explicit-stack, heap-based walk. */
    {
        size_t walk_cap = doc->node_count ? doc->node_count : 1;
        tlv_node **walk =
            (tlv_node **)malloc(walk_cap * sizeof(tlv_node *));
        if (!walk) {
            status = TLV_ERR_NOMEM;
            goto fail;
        }
        size_t wn = 0;
        walk[wn++] = doc->root;
        while (wn) {
            tlv_node *cur = walk[--wn];
            if (cur->constructed) {
                size_t count = cur->data_len;   /* attached-child count */
                cur->nchildren = count;          /* capacity -> real count */
                cur->data_len = 0;
                cur->data = NULL;
                for (size_t i = 0; i < count; ++i)
                    walk[wn++] = cur->children[i];
            }
        }
        free(walk);
    }

    free(st.p);
    *out_doc = doc;
    return TLV_OK;

fail:
    free(st.p);
    tlv_doc_free(doc);
    return status;
}

/* ------------------------------------------------------------------ */
/* Tag-path extraction                                                 */
/* ------------------------------------------------------------------ */

const tlv_node *tlv_child(const tlv_node *container, uint32_t tag)
{
    if (!container || !container->constructed)
        return NULL;
    for (size_t i = 0; i < container->nchildren; ++i) {
        if (container->children[i]->tag == tag)
            return container->children[i];
    }
    return NULL;
}

const tlv_node *tlv_path_find(const tlv_doc *doc,
                              const uint32_t *path, size_t path_len)
{
    if (!doc || !path || path_len == 0)
        return NULL;
    const tlv_node *cur = doc->root;
    for (size_t i = 0; i < path_len; ++i) {
        if (!cur || !cur->constructed)
            return NULL;
        cur = tlv_child(cur, path[i]);
        if (!cur)
            return NULL;
    }
    return cur;
}

tlv_status tlv_path_find_all(const tlv_doc *doc,
                             const uint32_t *path, size_t path_len,
                             const tlv_node **out, size_t *inout_cap)
{
    if (!doc || !path || path_len == 0 || !inout_cap)
        return TLV_ERR_ARGUMENT;

    /* Two growable level buffers, swapped at every path step. */
    const tlv_node **a = NULL, **b = NULL;
    size_t a_n = 0, a_cap = 0, b_n = 0, b_cap = 0;
    tlv_status st = TLV_OK;

    a_cap = 4;
    a = (const tlv_node **)malloc(a_cap * sizeof(*a));
    if (!a) { st = TLV_ERR_NOMEM; goto done; }
    a[a_n++] = doc->root;

    for (size_t level = 0; level < path_len; ++level) {
        b_n = 0;
        for (size_t i = 0; i < a_n; ++i) {
            const tlv_node *c = a[i];
            if (!c->constructed)
                continue;
            for (size_t k = 0; k < c->nchildren; ++k) {
                const tlv_node *child = c->children[k];
                if (child->tag != path[level])
                    continue;
                if (b_n == b_cap) {
                    size_t nc = b_cap ? b_cap * 2 : 4;
                    const tlv_node **np =
                        (const tlv_node **)realloc(b, nc * sizeof(*np));
                    if (!np) { st = TLV_ERR_NOMEM; goto done; }
                    b = np;
                    b_cap = nc;
                }
                b[b_n++] = child;
            }
        }
        const tlv_node **tmp = a; size_t tmp_cap = a_cap;
        a = b;   a_n = b_n;   a_cap = b_cap;
        b = tmp; b_cap = tmp_cap;
        if (a_n == 0)
            break;
    }

    {
        size_t total = a_n;
        size_t writable = total < *inout_cap ? total : *inout_cap;
        for (size_t i = 0; i < writable; ++i)
            out[i] = a[i];
        *inout_cap = total;
    }

done:
    free(a);
    free(b);
    return st;
}

/* ------------------------------------------------------------------ */
/* Typed accessors                                                     */
/* ------------------------------------------------------------------ */

tlv_status tlv_as_bool(const tlv_node *n, bool *out)
{
    if (!n || !out)
        return TLV_ERR_ARGUMENT;
    if (n->constructed)
        return TLV_ERR_TYPE;
    if (n->data_len != 1 || (n->data[0] != 0x00u && n->data[0] != 0xFFu))
        return TLV_ERR_BOOL_ENCODING;
    *out = n->data[0] == 0xFFu;
    return TLV_OK;
}

tlv_status tlv_as_int(const tlv_node *n, int64_t *out)
{
    if (!n || !out)
        return TLV_ERR_ARGUMENT;
    if (n->constructed)
        return TLV_ERR_TYPE;
    tlv_status st = validate_int_encoding(n->data, n->data_len);
    if (st != TLV_OK)
        return st;

    uint64_t v = 0;
    if (n->data[0] & 0x80u)
        v = ~(uint64_t)0;               /* sign-extend */
    for (size_t i = 0; i < n->data_len; ++i)
        v = (v << 8) | n->data[i];
    *out = (int64_t)v;
    return TLV_OK;
}

tlv_status tlv_as_bytes(const tlv_node *n,
                        const uint8_t **out, size_t *out_len)
{
    if (!n || !out || !out_len)
        return TLV_ERR_ARGUMENT;
    if (n->constructed)
        return TLV_ERR_TYPE;
    *out = n->data;
    *out_len = n->data_len;
    return TLV_OK;
}

tlv_status tlv_as_string(const tlv_node *n,
                         const uint8_t **out, size_t *out_len)
{
    if (!n || !out || !out_len)
        return TLV_ERR_ARGUMENT;
    if (n->constructed)
        return TLV_ERR_TYPE;
    if (!valid_utf8(n->data, n->data_len))
        return TLV_ERR_UTF8;
    *out = n->data;
    *out_len = n->data_len;
    return TLV_OK;
}

/* ------------------------------------------------------------------ */
/* Encoding builder                                                    */
/* ------------------------------------------------------------------ */

/*
 * Each nesting level owns its own content buffer. Opening a container
 * pushes a fresh buffer; closing it serialises tag + canonical length +
 * that buffer into the parent. No in-place length patching or overlapping
 * memmove is ever required, so arbitrary nesting stays correct.
 */
typedef struct bframe {
    buf      content;     /* TLVs emitted while this container is open  */
    uint8_t  cls;
    uint32_t tag;
} bframe;

struct tlv_builder {
    bframe *stack;
    size_t  depth;
    size_t  cap;
    bool    finished;
    uint32_t max_depth;
    buf     root;         /* root-level primitives / closed containers */
};

tlv_builder *tlv_builder_new(void)
{
    tlv_builder *b = (tlv_builder *)calloc(1, sizeof(*b));
    if (!b)
        return NULL;
    buf_init(&b->root);
    b->max_depth = TLV_DEFAULT_MAX_DEPTH;
    return b;
}

void tlv_builder_free(tlv_builder *b)
{
    if (!b)
        return;
    for (size_t i = 0; i < b->depth; ++i)
        buf_free(&b->stack[i].content);
    free(b->stack);
    buf_free(&b->root);
    free(b);
}

/* Buffer receiving the next emitted TLV: the innermost open container,
 * or the root buffer when no container is open. */
static buf *builder_target(tlv_builder *b)
{
    return b->depth ? &b->stack[b->depth - 1].content : &b->root;
}

tlv_status tlv_builder_begin(tlv_builder *b, uint8_t cls, uint32_t tag)
{
    if (!b)
        return TLV_ERR_ARGUMENT;
    if (b->finished)
        return TLV_ERR_BAD_STATE;
    if (b->depth >= b->max_depth)
        return TLV_ERR_DEPTH;
    if (cls > TLV_CLASS_PRIVATE)
        return TLV_ERR_ARGUMENT;

    if (b->depth == b->cap) {
        size_t nc = b->cap ? b->cap * 2 : 8;
        bframe *ns = (bframe *)realloc(b->stack, nc * sizeof(*ns));
        if (!ns)
            return TLV_ERR_NOMEM;
        b->stack = ns;
        b->cap = nc;
    }
    b->stack[b->depth].cls = cls;
    b->stack[b->depth].tag = tag;
    buf_init(&b->stack[b->depth].content);
    b->depth++;
    return TLV_OK;
}

tlv_status tlv_builder_end(tlv_builder *b)
{
    if (!b)
        return TLV_ERR_ARGUMENT;
    if (b->depth == 0 || b->finished)
        return TLV_ERR_BAD_STATE;

    bframe fr = b->stack[--b->depth];
    buf *parent = builder_target(b);

    tlv_status st = encode_tag(parent, fr.cls, fr.tag, true);
    if (st == TLV_OK)
        st = encode_length(parent, fr.content.len);
    if (st == TLV_OK)
        st = buf_push(parent, fr.content.p, fr.content.len);
    buf_free(&fr.content);
    return st;
}

tlv_status tlv_builder_primitive(tlv_builder *b, uint8_t cls, uint32_t tag,
                                 const uint8_t *value, size_t value_len)
{
    if (!b)
        return TLV_ERR_ARGUMENT;
    if (value_len && !value)
        return TLV_ERR_ARGUMENT;
    if (b->finished)
        return TLV_ERR_BAD_STATE;

    buf *s = builder_target(b);
    tlv_status st = encode_tag(s, cls, tag, false);
    if (st == TLV_OK)
        st = encode_length(s, value_len);
    if (st == TLV_OK)
        st = buf_push(s, value, value_len);
    return st;
}

tlv_status tlv_builder_bool(tlv_builder *b, uint8_t cls, uint32_t tag, bool v)
{
    uint8_t x = v ? 0xFFu : 0x00u;
    return tlv_builder_primitive(b, cls, tag, &x, 1);
}

tlv_status tlv_builder_int(tlv_builder *b, uint8_t cls, uint32_t tag, int64_t v)
{
    if (!b || b->finished)
        return b ? TLV_ERR_BAD_STATE : TLV_ERR_ARGUMENT;

    buf ib;
    buf_init(&ib);
    tlv_status st = encode_int(&ib, v);
    if (st != TLV_OK) {
        buf_free(&ib);
        return st;
    }

    buf *s = builder_target(b);
    st = encode_tag(s, cls, tag, false);
    if (st == TLV_OK)
        st = encode_length(s, ib.len);
    if (st == TLV_OK)
        st = buf_push(s, ib.p, ib.len);
    buf_free(&ib);
    return st;
}

tlv_status tlv_builder_string(tlv_builder *b, uint8_t cls, uint32_t tag,
                              const uint8_t *utf8, size_t len)
{
    if (!b)
        return TLV_ERR_ARGUMENT;
    if (len && !utf8)
        return TLV_ERR_ARGUMENT;
    if (!valid_utf8(utf8 ? utf8 : (const uint8_t *)"", len))
        return TLV_ERR_UTF8;
    return tlv_builder_primitive(b, cls, tag, utf8, len);
}

tlv_status tlv_builder_finish(tlv_builder *b, uint8_t **out, size_t *out_len)
{
    if (!b || !out || !out_len)
        return TLV_ERR_ARGUMENT;
    *out = NULL;
    *out_len = 0;
    if (b->finished)
        return TLV_ERR_BAD_STATE;
    if (b->depth != 0)
        return TLV_ERR_BAD_STATE;
    if (b->root.len == 0)
        return TLV_ERR_BAD_STATE;

    uint8_t *p = (uint8_t *)malloc(b->root.len);
    if (!p)
        return TLV_ERR_NOMEM;
    memcpy(p, b->root.p, b->root.len);
    *out = p;
    *out_len = b->root.len;
    b->finished = true;
    return TLV_OK;
}

void tlv_buffer_free(uint8_t *buf)
{
    free(buf);
}

/* ------------------------------------------------------------------ */
/* Tree re-serialisation                                               */
/* ------------------------------------------------------------------ */

/*
 * Serialise one node. This is the only recursive function in the library.
 * It is safe by construction: the input tree either came from tlv_parse,
 * which already rejected nesting beyond max_depth, or was built by the
 * caller and is checked against the same bound here (the `depth` guard).
 * Default max_depth is 32, so the worst-case call depth is 32 frames with
 * small fixed/locally-grown buffers — well below any thread stack limit.
 */
static tlv_status emit_node(const tlv_node *n, buf *s, size_t depth,
                            size_t max_depth)
{
    if (depth > max_depth)
        return TLV_ERR_DEPTH;

    tlv_status st = encode_tag(s, n->cls, n->tag, n->constructed);
    if (st != TLV_OK)
        return st;

    if (!n->constructed) {
        st = encode_length(s, n->data_len);
        if (st != TLV_OK)
            return st;
        return buf_push(s, n->data, n->data_len);
    }

    /* Encode children into a scratch buffer, then wrap canonically. */
    buf inner;
    buf_init(&inner);
    for (size_t i = 0; i < n->nchildren; ++i) {
        st = emit_node(n->children[i], &inner, depth + 1, max_depth);
        if (st != TLV_OK) {
            buf_free(&inner);
            return st;
        }
    }
    st = encode_length(s, inner.len);
    if (st == TLV_OK)
        st = buf_push(s, inner.p, inner.len);
    buf_free(&inner);
    return st;
}

tlv_status tlv_emit(const tlv_node *root, const tlv_limits *limits,
                    uint8_t **out, size_t *out_len)
{
    if (!root || !out || !out_len)
        return TLV_ERR_ARGUMENT;
    *out = NULL;
    *out_len = 0;

    tlv_limits L = normalise_limits(limits);
    buf s;
    buf_init(&s);
    tlv_status st = emit_node(root, &s, 1, L.max_depth);
    if (st != TLV_OK) {
        buf_free(&s);
        return st;
    }
    uint8_t *p = (uint8_t *)malloc(s.len ? s.len : 1);
    if (!p) {
        buf_free(&s);
        return TLV_ERR_NOMEM;
    }
    memcpy(p, s.p, s.len);
    size_t final_len = s.len;            /* capture before freeing s */
    buf_free(&s);
    *out = p;
    *out_len = final_len;
    return TLV_OK;
}
