/*
 * fastbpe._fastbpe -- high-throughput byte-level BPE encoder/decoder.
 *
 * Algorithm (must match fastbpe/reference.py element-for-element):
 *   1. Unicode pretokenization on codepoints using the generated tables.
 *   2. Per word: doubly-linked list of token ids + binary min-heap of ranked
 *      adjacent pairs.  Popping the minimum rank reproduces the reference's
 *      "lowest rank per pass, non-overlapping left-to-right" merge semantics.
 *   3. Special markers are extracted before pretokenization.
 *   4. Decoding concatenates the exact byte surfaces of token ids.
 *
 * The GIL is released around the entire encode pipeline so batches scale
 * across cores through a Python thread pool.  All scratch memory is per-call;
 * nothing recurses, so arbitrarily long inputs cannot blow the stack.
 */
#define PY_SSIZE_T_CLEAN
#include <Python.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
#include <limits.h>
#include <unistd.h>

#include "_unicode_tables.h"

#define FBPE_EMPTY_KEY UINT64_C(0xFFFFFFFFFFFFFFFF)
#define FBPE_NO_EDGE INT32_C(-1)

/* Minimum total input codepoints before encode_batch spawns worker threads;
 * below this, pthread create/join overhead would dominate the work. */
#define FBPE_PARALLEL_MIN_CODEPOINTS ((size_t)32768)

/* ASCII fast classification: the pretokenizer classifies every codepoint,
 * and real text is overwhelmingly ASCII.  Two bits per entry -- bit0 word,
 * bit1 space -- turn the common case into one array load instead of a binary
 * search over hundreds of Unicode ranges.  Filled once at module init. */
#define FBPE_CLS_WORD 1u
#define FBPE_CLS_SPACE 2u
static uint8_t fbpe_ascii_class[256];

static void fbpe_init_ascii_class(void) {
    for (uint32_t cp = 0; cp < 256; cp++) {
        uint8_t cls = 0;
        if (fbpe_is_word(cp)) cls |= FBPE_CLS_WORD;
        if (fbpe_is_space(cp)) cls |= FBPE_CLS_SPACE;
        fbpe_ascii_class[cp] = cls;
    }
}

static inline int fbpe_class_is_word(uint32_t cp) {
    return cp < 256 ? (fbpe_ascii_class[cp] & FBPE_CLS_WORD)
                    : fbpe_is_word(cp);
}

static inline int fbpe_class_is_space(uint32_t cp) {
    return cp < 256 ? (fbpe_ascii_class[cp] & FBPE_CLS_SPACE)
                    : fbpe_is_space(cp);
}

/* ------------------------------------------------------------------ */
/* dynamic arrays                                                      */
/* ------------------------------------------------------------------ */

typedef struct {
    int32_t *a;
    size_t n, cap;
} I32Vec;

typedef struct {
    uint8_t *a;
    size_t n, cap;
} ByteVec;

static int i32_reserve(I32Vec *v, size_t need) {
    if (need <= v->cap) return 0;
    size_t cap = v->cap ? v->cap : 16;
    while (cap < need) {
        if (cap > ((size_t)-1) / 2) return -1;
        cap *= 2;
    }
    int32_t *p = (int32_t *)realloc(v->a, cap * sizeof(*p));
    if (!p) return -1;
    v->a = p;
    v->cap = cap;
    return 0;
}

static int i32_push(I32Vec *v, int32_t x) {
    if (v->n == v->cap && i32_reserve(v, v->n + 1) < 0) return -1;
    v->a[v->n++] = x;
    return 0;
}

static int byte_reserve(ByteVec *v, size_t need) {
    if (need <= v->cap) return 0;
    size_t cap = v->cap ? v->cap : 32;
    while (cap < need) {
        if (cap > ((size_t)-1) / 2) return -1;
        cap *= 2;
    }
    uint8_t *p = (uint8_t *)realloc(v->a, cap);
    if (!p) return -1;
    v->a = p;
    v->cap = cap;
    return 0;
}

static int byte_append(ByteVec *v, const uint8_t *p, size_t n) {
    if (byte_reserve(v, v->n + n) < 0) return -1;
    memcpy(v->a + v->n, p, n);
    v->n += n;
    return 0;
}

/* ------------------------------------------------------------------ */
/* hashing                                                             */
/* ------------------------------------------------------------------ */

/* Cheaper hash for the rank table: keys are two packed int32 token ids, so a
 * single Fibonacci multiply plus a fold already spreads both halves into the
 * index.  This runs on the hottest inner loop (one call per adjacent pair). */
static inline size_t rank_hash(uint64_t key, size_t mask) {
    uint64_t h = key * UINT64_C(0x9E3779B97F4A7C15);
    h ^= h >> 32;
    return (size_t)(h & mask);
}

/* Fast word-at-a-time hash for cache keys.  Cache correctness does not depend
 * on the hash (keys are still compared byte-for-byte on collision), so a fast
 * FxHash-style mixer replaces the per-byte FNV; the length is folded in so
 * different-length keys do not spuriously collide. */
static uint64_t word_hash(const uint8_t *p, size_t n) {
    const uint64_t K = UINT64_C(0x517cc1b727220a95);
    uint64_t h = UINT64_C(0x9E3779B97F4A7C15) ^ ((uint64_t)n * K);
    size_t i = 0;
    while (i + 8 <= n) {
        uint64_t k = 0;
        memcpy(&k, p + i, 8);
        h = (h ^ k) * K;
        i += 8;
    }
    if (i < n) {
        uint64_t k = 0;
        memcpy(&k, p + i, n - i);
        h = (h ^ k) * K;
    }
    h ^= h >> 32;
    return h;
}

static uint64_t pack_pair(int32_t left, int32_t right) {
    return ((uint64_t)(uint32_t)left << 32) | (uint32_t)right;
}

/* ------------------------------------------------------------------ */
/* encoder object types                                                */
/* ------------------------------------------------------------------ */

typedef struct {
    PyObject *piece;       /* owned PyBytes reference */
    const uint8_t *data;
    Py_ssize_t len;
} Piece;

typedef struct {
    uint32_t *cps;         /* codepoints of the marker */
    Py_ssize_t len;
    int32_t id;
} Special;

typedef struct {
    uint8_t *key;          /* NULL => free entry */
    size_t key_len;
    uint64_t hash;
    int32_t *ids;
    int32_t n_ids;
    int32_t lru_prev;
    int32_t lru_next;
    int32_t chain_next;    /* hash bucket chain, -1 ends */
    int32_t free_next;     /* free list, -1 ends */
} CacheEntry;

typedef struct {
    CacheEntry *entries;
    int32_t *buckets;
    size_t cap;            /* max entries */
    size_t mask;           /* buckets - 1 */
    size_t count;
    int32_t head;          /* most recent */
    int32_t tail;          /* least recent */
    int32_t free_head;
    pthread_mutex_t lock;
    int lock_ready;
} Cache;

typedef struct {
    PyObject_HEAD
    Piece *pieces;
    int32_t n_pieces;
    uint64_t *rank_keys;
    int32_t *rank_vals;
    size_t rank_mask;
    Special *specials;
    int32_t n_specials;
    size_t cache_cap;
    Cache cache;
} EncoderObject;

static void encoder_release_fields(EncoderObject *e);

/* ------------------------------------------------------------------ */
/* rank table                                                          */
/* ------------------------------------------------------------------ */

static int rank_lookup(const EncoderObject *e, uint64_t key, int32_t *out) {
    size_t h = rank_hash(key, e->rank_mask);
    for (;;) {
        uint64_t k = e->rank_keys[h];
        if (k == FBPE_EMPTY_KEY) return 0;
        if (k == key) {
            *out = e->rank_vals[h];
            return 1;
        }
        h = (h + 1) & e->rank_mask;
    }
}

/* ------------------------------------------------------------------ */
/* UTF-8 encoding of one codepoint (lone surrogates encoded raw,       */
/* matching Python surrogateescape semantics)                          */
/* ------------------------------------------------------------------ */

static int cp_to_utf8(uint32_t cp, uint8_t out[4]) {
    /* Inverse of surrogateescape: U+DC80..U+DCFF restore the single raw
     * byte they were decoded from, so invalid-UTF-8 bytes input round-trips
     * losslessly.  Other surrogate codepoints fall through to the raw
     * 3-byte formula below (documented raw-surrogate semantics). */
    if (cp >= 0xDC80u && cp <= 0xDCFFu) {
        out[0] = (uint8_t)(cp - 0xDC00u);
        return 1;
    }
    if (cp < 0x80) {
        out[0] = (uint8_t)cp;
        return 1;
    }
    if (cp < 0x800) {
        out[0] = (uint8_t)(0xC0 | (cp >> 6));
        out[1] = (uint8_t)(0x80 | (cp & 0x3F));
        return 2;
    }
    if (cp < 0x10000) {
        out[0] = (uint8_t)(0xE0 | (cp >> 12));
        out[1] = (uint8_t)(0x80 | ((cp >> 6) & 0x3F));
        out[2] = (uint8_t)(0x80 | (cp & 0x3F));
        return 3;
    }
    out[0] = (uint8_t)(0xF0 | (cp >> 18));
    out[1] = (uint8_t)(0x80 | ((cp >> 12) & 0x3F));
    out[2] = (uint8_t)(0x80 | ((cp >> 6) & 0x3F));
    out[3] = (uint8_t)(0x80 | (cp & 0x3F));
    return 4;
}

static int append_codepoint(ByteVec *v, uint32_t cp) {
    uint8_t buf[4];
    int k = cp_to_utf8(cp, buf);
    return byte_append(v, buf, (size_t)k);
}

/* ------------------------------------------------------------------ */
/* BPE over one pretoken: linked list + min-heap                       */
/* ------------------------------------------------------------------ */

typedef struct {
    int32_t id;
    int32_t prev;
    int32_t next;
} BNode;

typedef struct {
    int32_t rank;
    int32_t gap;
} HeapItem;

static int heap_less(const HeapItem *a, const HeapItem *b) {
    if (a->rank != b->rank) return a->rank < b->rank;
    return a->gap < b->gap;
}

static int heap_push(HeapItem **hp, size_t *n, size_t *cap, HeapItem it) {
    if (*n == *cap) {
        size_t nc = *cap ? *cap * 2 : 16;
        if (nc < *cap) return -1;
        HeapItem *p = (HeapItem *)realloc(*hp, nc * sizeof(*p));
        if (!p) return -1;
        *hp = p;
        *cap = nc;
    }
    size_t i = (*n)++;
    (*hp)[i] = it;
    while (i > 0) {
        size_t parent = (i - 1) / 2;
        if (!heap_less(&(*hp)[i], &(*hp)[parent])) break;
        HeapItem tmp = (*hp)[i];
        (*hp)[i] = (*hp)[parent];
        (*hp)[parent] = tmp;
        i = parent;
    }
    return 0;
}

static HeapItem heap_pop(HeapItem *h, size_t *n) {
    HeapItem top = h[0];
    (*n)--;
    if (*n > 0) {
        h[0] = h[*n];
        size_t i = 0;
        for (;;) {
            size_t l = 2 * i + 1, r = l + 1, best = i;
            if (l < *n && heap_less(&h[l], &h[best])) best = l;
            if (r < *n && heap_less(&h[r], &h[best])) best = r;
            if (best == i) break;
            HeapItem tmp = h[i];
            h[i] = h[best];
            h[best] = tmp;
            i = best;
        }
    }
    return top;
}

/* Words at or below this many bytes keep their node array on the stack;
 * the benchmark corpus has p90 word length 7, so this covers nearly every
 * word and avoids per-word malloc/free on the hottest path. */
#define FBPE_STACK_WORD 32

static int bpe_word(const EncoderObject *e, const uint8_t *word, size_t wlen,
                    I32Vec *out) {
    if (wlen == 0) return 0;
    if (wlen > (size_t)INT32_MAX - 8) return -1;

    /* Tiny-word specializations: p50 word length is 2 bytes, so these cover
     * the largest population while skipping all node/heap bookkeeping. */
    if (wlen == 1) {
        if (i32_reserve(out, out->n + 1) < 0) return -1;
        out->a[out->n++] = (int32_t)word[0];
        return 0;
    }
    if (wlen == 2) {
        int32_t merged;
        if (rank_lookup(e, pack_pair((int32_t)word[0],
                                     (int32_t)word[1]), &merged)) {
            if (i32_reserve(out, out->n + 1) < 0) return -1;
            out->a[out->n++] = merged;
        } else {
            if (i32_reserve(out, out->n + 2) < 0) return -1;
            out->a[out->n++] = (int32_t)word[0];
            out->a[out->n++] = (int32_t)word[1];
        }
        return 0;
    }
    if (wlen == 3) {
        int32_t r01, r12;
        int has01 = rank_lookup(e, pack_pair((int32_t)word[0],
                                             (int32_t)word[1]), &r01);
        int has12 = rank_lookup(e, pack_pair((int32_t)word[1],
                                             (int32_t)word[2]), &r12);
        if (!has01 && !has12) {
            if (i32_reserve(out, out->n + 3) < 0) return -1;
            out->a[out->n++] = (int32_t)word[0];
            out->a[out->n++] = (int32_t)word[1];
            out->a[out->n++] = (int32_t)word[2];
            return 0;
        }
        /* Lowest rank wins; equal ranks take the leftmost pair. */
        if (has01 && (!has12 || r01 <= r12)) {
            int32_t final_id;
            if (rank_lookup(e, pack_pair(r01, (int32_t)word[2]), &final_id)) {
                if (i32_reserve(out, out->n + 1) < 0) return -1;
                out->a[out->n++] = final_id;
            } else {
                if (i32_reserve(out, out->n + 2) < 0) return -1;
                out->a[out->n++] = r01;
                out->a[out->n++] = (int32_t)word[2];
            }
        } else {
            int32_t final_id;
            if (rank_lookup(e, pack_pair((int32_t)word[0], r12), &final_id)) {
                if (i32_reserve(out, out->n + 1) < 0) return -1;
                out->a[out->n++] = final_id;
            } else {
                if (i32_reserve(out, out->n + 2) < 0) return -1;
                out->a[out->n++] = (int32_t)word[0];
                out->a[out->n++] = r12;
            }
        }
        return 0;
    }

    int32_t n = (int32_t)wlen;
    BNode stack_nodes[FBPE_STACK_WORD];
    BNode *nodes;
    int nodes_on_heap;
    if ((size_t)n <= FBPE_STACK_WORD) {
        nodes = stack_nodes;
        nodes_on_heap = 0;
    } else {
        nodes = (BNode *)malloc((size_t)n * sizeof(*nodes));
        if (!nodes) return -1;
        nodes_on_heap = 1;
    }
    for (int32_t i = 0; i < n; i++) {
        nodes[i].id = word[i];
        nodes[i].prev = i - 1;
        nodes[i].next = (i + 1 < n) ? i + 1 : FBPE_NO_EDGE;
    }

    HeapItem stack_heap[FBPE_STACK_WORD];
    HeapItem *heap;
    size_t heap_n = 0, heap_cap = FBPE_STACK_WORD;
    int heap_on_heap;
    if ((size_t)n <= FBPE_STACK_WORD) {
        heap = stack_heap;
        heap_on_heap = 0;
    } else {
        heap = NULL;
        heap_cap = 0;
        heap_on_heap = 1;
    }
    int rc = 0;
    for (int32_t i = 0; i < n - 1; i++) {
        int32_t rank;
        if (rank_lookup(e, pack_pair(nodes[i].id, nodes[i + 1].id), &rank)) {
            if (heap_push(&heap, &heap_n, &heap_cap,
                          (HeapItem){rank, i}) < 0) {
                rc = -1;
                goto done;
            }
        }
    }

    while (heap_n > 0) {
        HeapItem it = heap_pop(heap, &heap_n);
        int32_t g = it.gap;
        if (nodes[g].id < 0) continue;
        int32_t r = nodes[g].next;
        if (r < 0 || nodes[r].id < 0) continue;
        int32_t cur_rank;
        if (!rank_lookup(e, pack_pair(nodes[g].id, nodes[r].id), &cur_rank)
            || cur_rank != it.rank) {
            continue;
        }
        int32_t after = nodes[r].next;
        int32_t before = nodes[g].prev;
        nodes[r].id = -1;                 /* right node removed */
        nodes[g].id = it.rank;            /* left node carries merged id */
        nodes[g].next = after;
        if (after >= 0) nodes[after].prev = g;
        if (before >= 0) {
            int32_t rk;
            if (rank_lookup(e, pack_pair(nodes[before].id, nodes[g].id), &rk)
                && heap_push(&heap, &heap_n, &heap_cap,
                             (HeapItem){rk, before}) < 0) {
                rc = -1;
                goto done;
            }
        }
        if (after >= 0) {
            int32_t rk;
            if (rank_lookup(e, pack_pair(nodes[g].id, nodes[after].id), &rk)
                && heap_push(&heap, &heap_n, &heap_cap,
                             (HeapItem){rk, g}) < 0) {
                rc = -1;
                goto done;
            }
        }
    }

    if (i32_reserve(out, out->n + (size_t)n) < 0) {
        rc = -1;
        goto done;
    }
    for (int32_t i = 0; i >= 0; i = nodes[i].next) {
        if (nodes[i].id >= 0) out->a[out->n++] = nodes[i].id;
    }

done:
    if (heap_on_heap) free(heap);
    if (nodes_on_heap) free(nodes);
    return rc;
}

/* ------------------------------------------------------------------ */
/* bounded LRU word cache (mutex protected, shared across threads)     */
/* ------------------------------------------------------------------ */

static void lru_detach(Cache *c, int32_t idx) {
    CacheEntry *e = &c->entries[idx];
    if (e->lru_prev >= 0) c->entries[e->lru_prev].lru_next = e->lru_next;
    else c->head = e->lru_next;
    if (e->lru_next >= 0) c->entries[e->lru_next].lru_prev = e->lru_prev;
    else c->tail = e->lru_prev;
}

static void lru_push_head(Cache *c, int32_t idx) {
    CacheEntry *e = &c->entries[idx];
    e->lru_prev = -1;
    e->lru_next = c->head;
    if (c->head >= 0) c->entries[c->head].lru_prev = idx;
    c->head = idx;
    if (c->tail < 0) c->tail = idx;
}

/* caller holds the lock */
static void bucket_unlink(Cache *c, int32_t idx) {
    uint64_t h = c->entries[idx].hash & c->mask;
    int32_t cur = c->buckets[h];
    if (cur == idx) {
        c->buckets[h] = c->entries[idx].chain_next;
        return;
    }
    while (cur >= 0) {
        int32_t nxt = c->entries[cur].chain_next;
        if (nxt == idx) {
            c->entries[cur].chain_next = c->entries[idx].chain_next;
            return;
        }
        cur = nxt;
    }
}

/* caller holds the lock */
static void entry_destroy(Cache *c, int32_t idx) {
    CacheEntry *e = &c->entries[idx];
    free(e->key);
    free(e->ids);
    e->key = NULL;
    e->ids = NULL;
    e->free_next = c->free_head;
    c->free_head = idx;
}

static void cache_evict_one(Cache *c) {
    int32_t idx = c->tail;
    if (idx < 0) return;
    lru_detach(c, idx);
    bucket_unlink(c, idx);
    entry_destroy(c, idx);
    c->count--;
}

static int cache_init_ex(Cache *c, size_t capacity, int with_lock) {
    memset(c, 0, sizeof(*c));
    c->cap = capacity;
    c->head = c->tail = c->free_head = -1;
    if (capacity == 0) return 0;
    c->entries = (CacheEntry *)calloc(capacity, sizeof(CacheEntry));
    if (!c->entries) return -1;
    size_t buckets = 16;
    while (buckets < capacity * 2) buckets *= 2;
    c->mask = buckets - 1;
    c->buckets = (int32_t *)malloc(buckets * sizeof(int32_t));
    if (!c->buckets) {
        free(c->entries);
        c->entries = NULL;
        return -1;
    }
    for (size_t i = 0; i < buckets; i++) c->buckets[i] = -1;
    for (size_t i = 0; i < capacity; i++) {
        c->entries[i].key = NULL;
        c->entries[i].lru_prev = c->entries[i].lru_next = -1;
        c->entries[i].chain_next = -1;
        c->entries[i].free_next = (i + 1 < capacity) ? (int32_t)(i + 1) : -1;
    }
    c->free_head = 0;
    if (with_lock) {
        if (pthread_mutex_init(&c->lock, NULL) != 0) {
            free(c->entries);
            free(c->buckets);
            c->entries = NULL;
            c->buckets = NULL;
            return -1;
        }
        c->lock_ready = 1;
    }
    return 0;
}

static int cache_init(Cache *c, size_t capacity) {
    return cache_init_ex(c, capacity, 1);
}

static void cache_destroy(Cache *c) {
    if (c->entries) {
        for (size_t i = 0; i < c->cap; i++) {
            free(c->entries[i].key);
            free(c->entries[i].ids);
        }
        free(c->entries);
    }
    free(c->buckets);
    if (c->lock_ready) pthread_mutex_destroy(&c->lock);
    memset(c, 0, sizeof(*c));
}

static void cache_clear(Cache *c) {
    if (!c->cap) return;
    pthread_mutex_lock(&c->lock);
    for (size_t i = 0; i < c->cap; i++) {
        if (c->entries[i].key) entry_destroy(c, (int32_t)i);
    }
    for (size_t i = 0; i <= c->mask; i++) c->buckets[i] = -1;
    c->count = 0;
    c->head = c->tail = -1;
    for (size_t i = 0; i < c->cap; i++) {
        c->entries[i].lru_prev = c->entries[i].lru_next = -1;
        c->entries[i].chain_next = -1;
        c->entries[i].free_next = (i + 1 < c->cap) ? (int32_t)(i + 1) : -1;
    }
    c->free_head = 0;
    pthread_mutex_unlock(&c->lock);
}

/* returns 1 and copies ids on hit, 0 on miss, -1 on allocation failure */
static int cache_get_unlocked(Cache *c, const uint8_t *key, size_t key_len,
                              I32Vec *out) {
    if (!c->cap) return 0;
    uint64_t h = word_hash(key, key_len);
    int32_t cur = c->buckets[h & c->mask];
    int32_t found = -1;
    while (cur >= 0) {
        CacheEntry *e = &c->entries[cur];
        if (e->hash == h && e->key_len == key_len
            && memcmp(e->key, key, key_len) == 0) {
            found = cur;
            break;
        }
        cur = e->chain_next;
    }
    if (found < 0) return 0;
    CacheEntry *e = &c->entries[found];
    if (i32_reserve(out, out->n + (size_t)e->n_ids) != 0) return -1;
    memcpy(out->a + out->n, e->ids,
           (size_t)e->n_ids * sizeof(int32_t));
    out->n += (size_t)e->n_ids;
    lru_detach(c, found);
    lru_push_head(c, found);
    return 1;
}

static int cache_put_unlocked(Cache *c, const uint8_t *key, size_t key_len,
                              const int32_t *ids, int32_t n_ids) {
    if (!c->cap || n_ids == 0) return 0;
    uint64_t h = word_hash(key, key_len);
    if (c->count == c->cap) cache_evict_one(c);
    int32_t idx = c->free_head;
    if (idx < 0) return -1;
    c->free_head = c->entries[idx].free_next;
    CacheEntry *e = &c->entries[idx];
    e->key = (uint8_t *)malloc(key_len ? key_len : 1);
    e->ids = (int32_t *)malloc((size_t)n_ids * sizeof(int32_t));
    if (!e->key || !e->ids) {
        free(e->key);
        free(e->ids);
        e->key = NULL;
        e->ids = NULL;
        e->free_next = c->free_head;
        c->free_head = idx;
        return -1;
    }
    memcpy(e->key, key, key_len);
    memcpy(e->ids, ids, (size_t)n_ids * sizeof(int32_t));
    e->key_len = key_len;
    e->n_ids = n_ids;
    e->hash = h;
    e->chain_next = c->buckets[h & c->mask];
    c->buckets[h & c->mask] = idx;
    lru_push_head(c, idx);
    c->count++;
    return 0;
}

/* ------------------------------------------------------------------ */
/* pretokenization + encode core (runs without the GIL)                */
/* ------------------------------------------------------------------ */

static int match_contraction(const uint32_t *cps, size_t n, size_t i,
                             size_t *advance) {
    if (cps[i] != '\'') return 0;
    if (i + 1 < n) {
        uint32_t c1 = cps[i + 1];
        if (c1 == 's' || c1 == 't' || c1 == 'm' || c1 == 'd') {
            *advance = 2;
            return 1;
        }
        if (i + 2 < n && c1 == 'r' && cps[i + 2] == 'e') {
            *advance = 3;
            return 1;
        }
        if (i + 2 < n && c1 == 'v' && cps[i + 2] == 'e') {
            *advance = 3;
            return 1;
        }
        if (i + 2 < n && c1 == 'l' && cps[i + 2] == 'l') {
            *advance = 3;
            return 1;
        }
    }
    return 0;
}

/* Words shorter than this bypass the cache entirely.  For 1-3 byte words the
 * BPE work is at most a couple of rank lookups, which is cheaper than the
 * FNV hash + LRU bookkeeping a cache entry costs; caching them only adds
 * overhead and pollutes the table.  Longer words, where merging is genuinely
 * expensive, remain cacheable. */
#define FBPE_CACHE_MIN_WORD 4

static int emit_word_bpe(EncoderObject *e, Cache *cache,
                         const uint8_t *word, size_t wlen, I32Vec *out) {
    int use_cache = cache && cache->cap && wlen >= FBPE_CACHE_MIN_WORD;
    if (use_cache) {
        int got = cache_get_unlocked(cache, word, wlen, out);
        if (got < 0) return -1;
        if (got == 1) return 0;
    }
    size_t before = out->n;
    if (bpe_word(e, word, wlen, out) < 0) return -1;
    if (use_cache) {
        int32_t n_ids = (int32_t)(out->n - before);
        (void)cache_put_unlocked(cache, word, wlen, out->a + before, n_ids);
        /* a cache insertion failure must never break encoding */
    }
    return 0;
}

static int emit_codepoint_word(EncoderObject *e, Cache *cache,
                               const uint32_t *cps,
                               size_t from, size_t to, ByteVec *buf,
                               I32Vec *out) {
    size_t len = to - from;
    /* Pure-ASCII words (~80% of natural text) have codepoint == byte value,
     * so skip UTF-8 encoding and the growable buffer entirely.  Short words
     * use a stack buffer; longer ones fall through to the general path. */
    if (len <= FBPE_STACK_WORD) {
        uint8_t stack_bytes[FBPE_STACK_WORD];
        int all_ascii = 1;
        for (size_t k = 0; k < len; k++) {
            if (cps[from + k] >= 0x80) {
                all_ascii = 0;
                break;
            }
            stack_bytes[k] = (uint8_t)cps[from + k];
        }
        if (all_ascii)
            return emit_word_bpe(e, cache, stack_bytes, len, out);
    }

    buf->n = 0;
    if (byte_reserve(buf, len * 4) < 0) return -1;
    for (size_t k = from; k < to; k++) {
        if (append_codepoint(buf, cps[k]) < 0) return -1;
    }
    return emit_word_bpe(e, cache, buf->a, buf->n, out);
}

/*
 * Find the earliest active special marker at/after start.
 * On tie (same position) the longest marker wins, matching the reference.
 * Returns marker index or -1.
 */
static int find_special(const EncoderObject *e, const uint32_t *cps, size_t n,
                        size_t start, const uint8_t *active,
                        size_t *pos_out) {
    int found = 0;
    size_t best = 0;
    int32_t best_idx = -1;
    for (int32_t s = 0; s < e->n_specials; s++) {
        if (!active[s]) continue;
        const Special *sp = &e->specials[s];
        if ((size_t)sp->len > n - start) continue;
        size_t limit = n - (size_t)sp->len;
        for (size_t p = start; p <= limit; p++) {
            if (cps[p] != sp->cps[0]) continue;
            size_t k = 1;
            while (k < (size_t)sp->len && cps[p + k] == sp->cps[k]) k++;
            if (k == (size_t)sp->len) {
                if (!found || p < best
                    || (p == best
                        && (size_t)sp->len > (size_t)e->specials[best_idx].len)) {
                    found = 1;
                    best = p;
                    best_idx = s;
                }
                break;
            }
        }
    }
    if (found) *pos_out = best;
    return best_idx;
}

/* encode codepoint range [lo, hi), which contains no active special token */
static int encode_segment(EncoderObject *e, Cache *cache,
                          const uint32_t *cps, size_t lo,
                          size_t hi, ByteVec *buf, I32Vec *out) {
    size_t i = lo;
    while (i < hi) {
        uint32_t cp = cps[i];
        if (fbpe_class_is_space(cp)) {
            size_t j = i + 1;
            while (j < hi && fbpe_class_is_space(cps[j])) j++;
            size_t run = j - i;
            if (j < hi && run == 1) {
                /* single leading space is glued to the next codepoint */
                if (emit_codepoint_word(e, cache, cps, i, j + 1, buf, out) < 0)
                    return -1;
                i = j + 1;
            } else {
                if (emit_codepoint_word(e, cache, cps, i, j, buf, out) < 0)
                    return -1;
                i = j;
            }
            continue;
        }
        size_t advance;
        if (match_contraction(cps, hi, i, &advance)) {
            if (emit_codepoint_word(e, cache, cps, i, i + advance, buf, out) < 0)
                return -1;
            i += advance;
            continue;
        }
        if (fbpe_class_is_word(cp)) {
            size_t j = i + 1;
            while (j < hi && fbpe_class_is_word(cps[j])) j++;
            if (emit_codepoint_word(e, cache, cps, i, j, buf, out) < 0)
                return -1;
            i = j;
            continue;
        }
        if (emit_codepoint_word(e, cache, cps, i, i + 1, buf, out) < 0)
            return -1;
        i++;
    }
    return 0;
}

static int encode_core(EncoderObject *e, Cache *cache,
                       const uint32_t *cps, size_t n,
                       const uint8_t *active, I32Vec *out) {
    ByteVec buf;
    memset(&buf, 0, sizeof(buf));
    /* A token consumes at least one codepoint, so this is a safe upper bound
     * and removes the realloc chain for the common single-document case. */
    if (n && i32_reserve(out, out->n + n) < 0) return -1;
    size_t cursor = 0;
    int rc = 0;
    while (cursor < n) {
        size_t pos = 0;
        int si = e->n_specials > 0
                 ? find_special(e, cps, n, cursor, active, &pos)
                 : -1;
        size_t seg_end = (si >= 0) ? pos : n;
        if (encode_segment(e, cache, cps, cursor, seg_end, &buf, out) < 0) {
            rc = -1;
            goto done;
        }
        if (si >= 0) {
            if (i32_push(out, e->specials[si].id) < 0) {
                rc = -1;
                goto done;
            }
            cursor = pos + (size_t)e->specials[si].len;
        } else {
            cursor = n;
        }
    }
done:
    free(buf.a);
    return rc;
}

/* ------------------------------------------------------------------ */
/* Python type plumbing                                                */
/* ------------------------------------------------------------------ */

static void encoder_release_fields(EncoderObject *e) {
    if (e->pieces) {
        for (int32_t i = 0; i < e->n_pieces; i++) Py_XDECREF(e->pieces[i].piece);
        free(e->pieces);
        e->pieces = NULL;
    }
    free(e->rank_keys);
    e->rank_keys = NULL;
    free(e->rank_vals);
    e->rank_vals = NULL;
    if (e->specials) {
        for (int32_t i = 0; i < e->n_specials; i++) free(e->specials[i].cps);
        free(e->specials);
        e->specials = NULL;
    }
    cache_destroy(&e->cache);
    e->n_pieces = 0;
    e->n_specials = 0;
    e->rank_mask = 0;
}

static void Encoder_dealloc(PyObject *obj) {
    encoder_release_fields((EncoderObject *)obj);
    Py_TYPE(obj)->tp_free(obj);
}

/* Build the "active marker" mask from the allowed_special argument. */
static int resolve_active(EncoderObject *e, PyObject *allowed, uint8_t *active) {
    if (allowed == NULL || allowed == Py_None
        || (PyUnicode_Check(allowed)
            && PyUnicode_CompareWithASCIIString(allowed, "all") == 0)) {
        memset(active, 1, (size_t)e->n_specials);
        return 0;
    }
    if (PyUnicode_Check(allowed)
        && PyUnicode_CompareWithASCIIString(allowed, "none") == 0) {
        return 0;
    }
    PyObject *iter = PyObject_GetIter(allowed);
    if (!iter) {
        PyErr_SetString(PyExc_ValueError,
            "allowed_special must be 'all', 'none' or a collection");
        return -1;
    }
    PyObject *item;
    while ((item = PyIter_Next(iter)) != NULL) {
        int matched = 0;
        for (int32_t s = 0; s < e->n_specials; s++) {
            Special *sp = &e->specials[s];
            if (PyUnicode_Check(item)
                && PyUnicode_GET_LENGTH(item) == sp->len) {
                Py_ssize_t k = 0;
                while (k < sp->len
                       && PyUnicode_ReadChar(item, k) == sp->cps[k])
                    k++;
                if (k == sp->len) {
                    active[s] = 1;
                    matched = 1;
                    break;
                }
            }
        }
        Py_DECREF(item);
        if (!matched) {
            /* unknown markers are simply inactive, never an error */
        }
    }
    Py_DECREF(iter);
    if (PyErr_Occurred()) return -1;
    return 0;
}

static PyObject *Encoder_encode(EncoderObject *e, PyObject *args, PyObject *kwds) {
    static char *kwlist[] = {"text", "allowed_special", NULL};
    PyObject *text;
    PyObject *allowed = NULL;
    if (!PyArg_ParseTupleAndKeywords(args, kwds, "O|O", kwlist,
                                     &text, &allowed))
        return NULL;

    PyObject *uni = NULL;
    if (PyUnicode_Check(text)) {
        uni = text;
        Py_INCREF(uni);
    } else if (PyBytes_Check(text)) {
        uni = PyUnicode_DecodeUTF8(PyBytes_AS_STRING(text),
                                   PyBytes_GET_SIZE(text), "surrogateescape");
        if (!uni) return NULL;
    } else {
        PyErr_SetString(PyExc_TypeError, "encode expects str or bytes");
        return NULL;
    }

    uint8_t *active = NULL;
    if (e->n_specials > 0) {
        active = (uint8_t *)calloc((size_t)e->n_specials, 1);
        if (!active) {
            Py_DECREF(uni);
            return PyErr_NoMemory();
        }
        if (resolve_active(e, allowed, active) < 0) {
            free(active);
            Py_DECREF(uni);
            return NULL;
        }
    }

    Py_ssize_t n = PyUnicode_GET_LENGTH(uni);
    uint32_t *cps = NULL;
    if (n > 0) {
        if ((size_t)n > (size_t)INT32_MAX) {
            PyErr_SetString(PyExc_OverflowError, "input too long");
            free(active);
            Py_DECREF(uni);
            return NULL;
        }
        cps = (uint32_t *)malloc((size_t)n * sizeof(uint32_t));
        if (!cps) {
            free(active);
            Py_DECREF(uni);
            return PyErr_NoMemory();
        }
        /* Direct typed access to the compact unicode buffer avoids the
         * per-character function-call + kind-dispatch cost of ReadChar. */
        unsigned int kind = PyUnicode_KIND(uni);
        void *data = PyUnicode_DATA(uni);
        for (Py_ssize_t i = 0; i < n; i++)
            cps[i] = (uint32_t)PyUnicode_READ(kind, data, i);
    }

    I32Vec out;
    memset(&out, 0, sizeof(out));
    int rc;
    Cache *cache = e->cache.cap ? &e->cache : NULL;
    Py_BEGIN_ALLOW_THREADS
    if (cache) pthread_mutex_lock(&cache->lock);
    rc = encode_core(e, cache, cps, (size_t)n,
                     active ? active : (const uint8_t *)"", &out);
    if (cache) pthread_mutex_unlock(&cache->lock);
    Py_END_ALLOW_THREADS

    free(cps);
    free(active);
    Py_DECREF(uni);
    if (rc < 0) {
        free(out.a);
        return PyErr_NoMemory();
    }

    PyObject *result = PyList_New((Py_ssize_t)out.n);
    if (!result) {
        free(out.a);
        return NULL;
    }
    for (size_t i = 0; i < out.n; i++) {
        PyObject *v = PyLong_FromLong(out.a[i]);
        if (!v) {
            Py_DECREF(result);
            free(out.a);
            return NULL;
        }
        PyList_SET_ITEM(result, (Py_ssize_t)i, v);
    }
    free(out.a);
    return result;
}

static PyObject *Encoder_decode_bytes(EncoderObject *e, PyObject *arg) {
    PyObject *iter = PyObject_GetIter(arg);
    if (!iter) return NULL;
    I32Vec ids;
    memset(&ids, 0, sizeof(ids));
    Py_ssize_t total = 0;
    PyObject *item;
    while ((item = PyIter_Next(iter)) != NULL) {
        if (PyBool_Check(item) || !PyLong_Check(item)) {
            Py_DECREF(item);
            Py_DECREF(iter);
            free(ids.a);
            PyErr_SetString(PyExc_TypeError, "token ids must be ints");
            return NULL;
        }
        long v = PyLong_AsLong(item);
        Py_DECREF(item);
        if (v == -1 && PyErr_Occurred()) {
            Py_DECREF(iter);
            free(ids.a);
            return NULL;
        }
        if (v < 0 || v >= e->n_pieces) {
            Py_DECREF(iter);
            free(ids.a);
            PyErr_Format(PyExc_ValueError,
                         "token id %ld out of range [0, %d)", v, e->n_pieces);
            return NULL;
        }
        if (i32_push(&ids, (int32_t)v) < 0) {
            Py_DECREF(iter);
            free(ids.a);
            return PyErr_NoMemory();
        }
        total += e->pieces[v].len;
    }
    Py_DECREF(iter);
    if (PyErr_Occurred()) {
        free(ids.a);
        return NULL;
    }
    PyObject *result = PyBytes_FromStringAndSize(NULL, total);
    if (!result) {
        free(ids.a);
        return NULL;
    }
    uint8_t *dst = (uint8_t *)PyBytes_AS_STRING(result);
    for (size_t i = 0; i < ids.n; i++) {
        int32_t id = ids.a[i];
        Py_ssize_t len = e->pieces[id].len;
        memcpy(dst, e->pieces[id].data, (size_t)len);
        dst += len;
    }
    free(ids.a);
    return result;
}

static PyObject *Encoder_decode(EncoderObject *e, PyObject *arg) {
    PyObject *raw = Encoder_decode_bytes(e, arg);
    if (!raw) return NULL;
    PyObject *uni = PyUnicode_DecodeUTF8(PyBytes_AS_STRING(raw),
                                         PyBytes_GET_SIZE(raw),
                                         "surrogateescape");
    Py_DECREF(raw);
    return uni;
}

static PyObject *Encoder_token_bytes(EncoderObject *e, PyObject *arg) {
    long id = PyLong_AsLong(arg);
    if (id == -1 && PyErr_Occurred()) return NULL;
    if (id < 0 || id >= e->n_pieces) {
        PyErr_Format(PyExc_ValueError,
                     "token id %ld out of range [0, %d)", id, e->n_pieces);
        return NULL;
    }
    return PyBytes_FromStringAndSize((const char *)e->pieces[id].data,
                                     e->pieces[id].len);
}

static PyObject *Encoder_clear_cache(EncoderObject *e,
                                     PyObject *Py_UNUSED(ignored)) {
    cache_clear(&e->cache);
    Py_RETURN_NONE;
}

static Py_ssize_t Encoder_len(PyObject *obj) {
    return ((EncoderObject *)obj)->n_pieces;
}

static PyObject *Encoder_get_vocab_size(EncoderObject *e, void *Py_UNUSED(c)) {
    return PyLong_FromLong(e->n_pieces);
}

static PyObject *Encoder_get_special_token_ids(EncoderObject *e,
                                               void *Py_UNUSED(c)) {
    PyObject *d = PyDict_New();
    if (!d) return NULL;
    for (int32_t i = 0; i < e->n_specials; i++) {
        Special *sp = &e->specials[i];
        PyObject *s = PyUnicode_New(sp->len, 0);
        if (!s) {
            Py_DECREF(d);
            return NULL;
        }
        for (Py_ssize_t k = 0; k < sp->len; k++) {
            if (PyUnicode_WriteChar(s, k, (Py_UCS4)sp->cps[k]) < 0) {
                Py_DECREF(s);
                Py_DECREF(d);
                return NULL;
            }
        }
        PyObject *idv = PyLong_FromLong(sp->id);
        if (!idv) {
            Py_DECREF(s);
            Py_DECREF(d);
            return NULL;
        }
        if (PyDict_SetItem(d, s, idv) < 0) {
            Py_DECREF(s);
            Py_DECREF(idv);
            Py_DECREF(d);
            return NULL;
        }
        Py_DECREF(s);
        Py_DECREF(idv);
    }
    return d;
}

/* ------------------------------------------------------------------ */
/* parallel batch encoding (pthread workers; GIL released in each)     */
/* ------------------------------------------------------------------ */

typedef struct {
    EncoderObject *enc;
    const uint32_t **cps;
    const size_t *lens;
    const uint8_t **actives;
    int32_t **outs;
    size_t *out_lens;
    int *errors;
    /* chunk scheduling */
    size_t total;
    size_t chunksize;
    size_t next_chunk;
    pthread_mutex_t schedule_lock;
    /* one lock-free LRU cache per worker thread: no cross-thread contention */
    Cache *local_caches;
} BatchJob;

typedef struct {
    BatchJob *job;
    int worker_id;
} WorkerArg;

static void *batch_worker(void *arg) {
    WorkerArg *wa = (WorkerArg *)arg;
    BatchJob *job = wa->job;
    Cache *my_cache = (job->local_caches != NULL)
                      ? &job->local_caches[wa->worker_id] : NULL;

    for (;;) {
        pthread_mutex_lock(&job->schedule_lock);
        size_t start = job->next_chunk;
        if (start >= job->total) {
            pthread_mutex_unlock(&job->schedule_lock);
            return NULL;
        }
        size_t end = start + job->chunksize;
        if (end > job->total) end = job->total;
        job->next_chunk = end;
        pthread_mutex_unlock(&job->schedule_lock);

        for (size_t i = start; i < end; i++) {
            I32Vec out;
            memset(&out, 0, sizeof(out));
            /* This worker already runs without the GIL; encode_core and its
             * private cache use only C/pthread primitives, no Python API. */
            int rc = encode_core(job->enc, my_cache, job->cps[i],
                                 job->lens[i], job->actives[i], &out);
            if (rc < 0) {
                job->errors[i] = 1;
                free(out.a);
                return NULL;
            }
            job->outs[i] = out.a;
            job->out_lens[i] = out.n;
        }
    }
}

static PyObject *Encoder_encode_batch(EncoderObject *e, PyObject *args,
                                      PyObject *kwds) {
    static char *kwlist[] = {"texts", "num_workers", "chunksize",
                             "allowed_special", NULL};
    PyObject *texts_in;
    Py_ssize_t num_workers = 1;
    Py_ssize_t chunksize = 64;
    PyObject *allowed = NULL;
    if (!PyArg_ParseTupleAndKeywords(args, kwds, "O|nnO", kwlist,
                                     &texts_in, &num_workers, &chunksize,
                                     &allowed))
        return NULL;
    if (chunksize < 1) chunksize = 1;

    PyObject *seq = PySequence_Fast(texts_in, "texts must be a sequence");
    if (!seq) return NULL;
    Py_ssize_t total = PySequence_Fast_GET_SIZE(seq);

    uint32_t **cps = NULL;
    size_t *lens = NULL;
    uint8_t **actives = NULL;
    int32_t **outs = NULL;
    size_t *out_lens = NULL;
    int *errors = NULL;
    PyObject *result = NULL;

    if (total == 0) {
        Py_DECREF(seq);
        return PyList_New(0);
    }

    size_t tot = (size_t)total;
    cps = (uint32_t **)calloc(tot, sizeof(*cps));
    lens = (size_t *)calloc(tot, sizeof(*lens));
    actives = (uint8_t **)calloc(tot, sizeof(*actives));
    outs = (int32_t **)calloc(tot, sizeof(*outs));
    out_lens = (size_t *)calloc(tot, sizeof(*out_lens));
    errors = (int *)calloc(tot, sizeof(*errors));
    if (!cps || !lens || !actives || !outs || !out_lens || !errors)
        goto nomem;

    /* Stage 1 (GIL held): normalize every input to codepoint arrays and
     * resolve per-text special-token masks. */
    for (Py_ssize_t i = 0; i < total; i++) {
        PyObject *text = PySequence_Fast_GET_ITEM(seq, i);
        PyObject *uni = NULL;
        if (PyUnicode_Check(text)) {
            uni = text;
            Py_INCREF(uni);
        } else if (PyBytes_Check(text)) {
            uni = PyUnicode_DecodeUTF8(PyBytes_AS_STRING(text),
                                       PyBytes_GET_SIZE(text),
                                       "surrogateescape");
            if (!uni) goto fail;
        } else {
            PyErr_SetString(PyExc_TypeError,
                            "batch items must be str or bytes");
            goto fail;
        }
        Py_ssize_t n = PyUnicode_GET_LENGTH(uni);
        if (n > 0) {
            cps[i] = (uint32_t *)malloc((size_t)n * sizeof(uint32_t));
            if (!cps[i]) {
                Py_DECREF(uni);
                goto nomem;
            }
            unsigned int kind = PyUnicode_KIND(uni);
            void *data = PyUnicode_DATA(uni);
            for (Py_ssize_t k = 0; k < n; k++)
                cps[i][k] = (uint32_t)PyUnicode_READ(kind, data, k);
        }
        lens[i] = (size_t)n;
        if (e->n_specials > 0) {
            actives[i] = (uint8_t *)calloc((size_t)e->n_specials, 1);
            if (!actives[i]) {
                Py_DECREF(uni);
                goto nomem;
            }
            if (resolve_active(e, allowed, actives[i]) < 0) {
                Py_DECREF(uni);
                goto fail;
            }
        } else {
            actives[i] = NULL;
        }
        Py_DECREF(uni);
    }
    Py_DECREF(seq);
    seq = NULL;

    /* Stage 2: pthread workers run encode_core with the GIL released. */
    long cpu = sysconf(_SC_NPROCESSORS_ONLN);
    if (cpu < 1) cpu = 1;
    Py_ssize_t want_workers = num_workers > 1 ? num_workers : 1;
    if (want_workers > total) want_workers = total;
    if (want_workers > cpu) want_workers = cpu;

    /* Thread creation/join has a fixed cost.  Only go parallel when there is
     * enough total work to amortize it; small batches stay single-threaded
     * so they can never regress relative to serial encoding. */
    size_t total_codepoints = 0;
    for (size_t i = 0; i < tot; i++) total_codepoints += lens[i];
    int enough_work = total_codepoints >= FBPE_PARALLEL_MIN_CODEPOINTS;

    BatchJob job;
    job.enc = e;
    job.cps = (const uint32_t **)cps;
    job.lens = lens;
    job.actives = (const uint8_t **)actives;
    job.outs = outs;
    job.out_lens = out_lens;
    job.errors = errors;
    job.total = tot;
    job.chunksize = (size_t)chunksize;
    job.next_chunk = 0;
    job.local_caches = NULL;
    if (pthread_mutex_init(&job.schedule_lock, NULL) != 0) goto nomem;

    int use_threads = want_workers > 1 && enough_work;
    /* Number of worker contexts: spawned threads plus the calling thread. */
    int nctx = use_threads ? (int)want_workers : 1;

    /* Per-context lock-free word caches.  They are smaller than the shared
     * single-encode cache so total memory stays bounded as workers scale. */
    size_t local_cap = 0;
    if (e->cache_cap) {
        local_cap = e->cache_cap / (size_t)nctx;
        if (local_cap < 64) local_cap = 64;
        if (local_cap > 8192) local_cap = 8192;
    }
    if (local_cap) {
        job.local_caches = (Cache *)calloc((size_t)nctx, sizeof(Cache));
        if (!job.local_caches) {
            pthread_mutex_destroy(&job.schedule_lock);
            goto nomem;
        }
        for (int c = 0; c < nctx; c++) {
            if (cache_init_ex(&job.local_caches[c], local_cap, 0) < 0) {
                for (int k = 0; k < c; k++)
                    cache_destroy(&job.local_caches[k]);
                free(job.local_caches);
                job.local_caches = NULL;
                pthread_mutex_destroy(&job.schedule_lock);
                goto nomem;
            }
        }
    }

    pthread_t *threads = use_threads
        ? (pthread_t *)calloc((size_t)(nctx - 1), sizeof(pthread_t)) : NULL;
    WorkerArg *wargs = use_threads
        ? (WorkerArg *)calloc((size_t)(nctx - 1), sizeof(WorkerArg)) : NULL;
    if (use_threads && (!threads || !wargs)) {
        free(threads);
        free(wargs);
        if (job.local_caches) {
            for (int k = 0; k < nctx; k++)
                cache_destroy(&job.local_caches[k]);
            free(job.local_caches);
        }
        pthread_mutex_destroy(&job.schedule_lock);
        goto nomem;
    }

    WorkerArg main_arg = {&job, nctx - 1};
    Py_BEGIN_ALLOW_THREADS
    if (use_threads) {
        int created = 0;
        for (int w = 0; w < nctx - 1; w++) {
            wargs[w].job = &job;
            wargs[w].worker_id = w;
            if (pthread_create(&threads[w], NULL, batch_worker,
                               &wargs[w]) == 0)
                created++;
        }
        /* The calling thread is the last worker context, using the same
         * scheduling mutex and its own private cache slot. */
        batch_worker(&main_arg);
        for (int w = 0; w < created; w++) pthread_join(threads[w], NULL);
    } else {
        batch_worker(&main_arg);
    }
    Py_END_ALLOW_THREADS

    free(threads);
    free(wargs);
    pthread_mutex_destroy(&job.schedule_lock);
    if (job.local_caches) {
        for (int k = 0; k < nctx; k++)
            cache_destroy(&job.local_caches[k]);
        free(job.local_caches);
    }

    for (size_t i = 0; i < tot; i++) {
        if (errors[i]) goto nomem;
    }

    /* Stage 3 (GIL held): hand results to Python as lists of ints. */
    result = PyList_New(total);
    if (!result) goto fail_arrays;
    for (Py_ssize_t i = 0; i < total; i++) {
        PyObject *one = PyList_New((Py_ssize_t)out_lens[i]);
        if (!one) {
            Py_DECREF(result);
            result = NULL;
            goto fail_arrays;
        }
        for (size_t k = 0; k < out_lens[i]; k++) {
            PyObject *v = PyLong_FromLong(outs[i][k]);
            if (!v) {
                Py_DECREF(one);
                Py_DECREF(result);
                result = NULL;
                goto fail_arrays;
            }
            PyList_SET_ITEM(one, (Py_ssize_t)k, v);
        }
        PyList_SET_ITEM(result, i, one);
    }

fail_arrays:
    for (size_t i = 0; i < tot; i++) {
        free(cps[i]);
        free(actives[i]);
        free(outs[i]);
    }
    free(cps);
    free(lens);
    free(actives);
    free(outs);
    free(out_lens);
    free(errors);
    return result;

nomem:
    PyErr_NoMemory();
fail:
    Py_XDECREF(seq);
    if (cps) {
        for (size_t i = 0; i < tot; i++) {
            free(cps[i]);
            free(actives[i]);
            free(outs[i]);
        }
    }
    free(cps);
    free(lens);
    free(actives);
    free(outs);
    free(out_lens);
    free(errors);
    return NULL;
}

static PyMethodDef Encoder_methods[] = {
    {"encode", (PyCFunction)(void (*)(void))Encoder_encode,
     METH_VARARGS | METH_KEYWORDS,
     "Encode str/bytes into a list of token ids."},
    {"encode_batch", (PyCFunction)(void (*)(void))Encoder_encode_batch,
     METH_VARARGS | METH_KEYWORDS,
     "Encode a batch of texts, optionally across multiple native threads."},
    {"decode_bytes", (PyCFunction)Encoder_decode_bytes, METH_O,
     "Decode token ids back to the exact original bytes."},
    {"decode", (PyCFunction)Encoder_decode, METH_O,
     "Decode token ids back to text."},
    {"token_bytes", (PyCFunction)Encoder_token_bytes, METH_O,
     "Return the byte surface of one token id."},
    {"clear_cache", (PyCFunction)Encoder_clear_cache, METH_NOARGS,
     "Drop all cached word encodings."},
    {NULL, NULL, 0, NULL}
};

static PyGetSetDef Encoder_getsets[] = {
    {"vocab_size", (getter)Encoder_get_vocab_size, NULL, NULL, NULL},
    {"special_token_ids", (getter)Encoder_get_special_token_ids, NULL,
     NULL, NULL},
    {NULL, NULL, NULL, NULL, NULL}
};

static int Encoder_init(PyObject *obj, PyObject *args, PyObject *kwds);

static PySequenceMethods Encoder_as_sequence = {
    .sq_length = Encoder_len,
};

static PyTypeObject EncoderType = {
    PyVarObject_HEAD_INIT(NULL, 0)
    .tp_name = "fastbpe._fastbpe.Encoder",
    .tp_basicsize = sizeof(EncoderObject),
    .tp_flags = Py_TPFLAGS_DEFAULT | Py_TPFLAGS_BASETYPE,
    .tp_doc = "Native byte-level BPE encoder.",
    .tp_new = PyType_GenericNew,
    .tp_init = (initproc)Encoder_init,
    .tp_dealloc = Encoder_dealloc,
    .tp_methods = Encoder_methods,
    .tp_getset = Encoder_getsets,
    .tp_as_sequence = &Encoder_as_sequence,
};

/* ------------------------------------------------------------------ */
/* constructor: reuse fastbpe.vocab.build_vocab for identical ids      */
/* ------------------------------------------------------------------ */

static int Encoder_init(PyObject *obj, PyObject *args, PyObject *kwds) {
    static char *kwlist[] = {"merges", "special_tokens", "cache_size", NULL};
    PyObject *merges;
    PyObject *specials_in = Py_None;
    Py_ssize_t cache_size = 50000;
    if (!PyArg_ParseTupleAndKeywords(args, kwds, "O|On", kwlist,
                                     &merges, &specials_in, &cache_size))
        return -1;
    if (cache_size < 0) {
        PyErr_SetString(PyExc_ValueError, "cache_size must be >= 0");
        return -1;
    }

    EncoderObject *e = (EncoderObject *)obj;
    /* Zero instance fields but preserve the PyObject header (ob_refcnt is
     * managed by the interpreter and ob_type was set by tp_new). */
    memset((char *)e + sizeof(PyObject), 0,
           sizeof(*e) - sizeof(PyObject));

    PyObject *vocab_mod = PyImport_ImportModule("fastbpe.vocab");
    if (!vocab_mod) return -1;
    PyObject *vocab = PyObject_CallMethod(vocab_mod, "build_vocab", "OO",
                                          merges, specials_in);
    Py_DECREF(vocab_mod);
    if (!vocab) return -1;

    int rc = -1;
    PyObject *pieces_fast = NULL;
    PyObject *pieces_obj = PyObject_GetAttrString(vocab, "pieces");
    PyObject *ranks_obj = PyObject_GetAttrString(vocab, "pair_ranks");
    PyObject *specials_obj = PyObject_GetAttrString(vocab, "special_tokens");
    if (!pieces_obj || !ranks_obj || !specials_obj) goto cleanup;

    pieces_fast = PySequence_Fast(pieces_obj,
                                   "pieces must be a sequence");
    Py_DECREF(pieces_obj);
    pieces_obj = NULL;
    if (!pieces_fast) goto cleanup;
    Py_ssize_t npieces = PySequence_Fast_GET_SIZE(pieces_fast);

    e->pieces = (Piece *)calloc((size_t)npieces, sizeof(Piece));
    if (!e->pieces) {
        PyErr_NoMemory();
        goto cleanup;
    }
    e->n_pieces = (int32_t)npieces;
    for (Py_ssize_t i = 0; i < npieces; i++) {
        PyObject *p = PySequence_Fast_GET_ITEM(pieces_fast, i);
        if (!PyBytes_Check(p)) {
            PyErr_SetString(PyExc_TypeError, "vocab pieces must be bytes");
            goto cleanup;
        }
        Py_INCREF(p);
        e->pieces[i].piece = p;
        e->pieces[i].data = (const uint8_t *)PyBytes_AS_STRING(p);
        e->pieces[i].len = PyBytes_GET_SIZE(p);
    }
    Py_DECREF(pieces_fast);
    pieces_fast = NULL;

    Py_ssize_t nranks = PyDict_Size(ranks_obj);
    size_t table = 16;
    /* Load factor capped near 25%: rank lookup is the hottest inner operation
     * and shorter probe chains pay for the extra memory many times over. */
    while (table < (size_t)nranks * 4) table *= 2;
    e->rank_mask = table - 1;
    e->rank_keys = (uint64_t *)malloc(table * sizeof(uint64_t));
    e->rank_vals = (int32_t *)malloc(table * sizeof(int32_t));
    if (!e->rank_keys || !e->rank_vals) {
        PyErr_NoMemory();
        goto cleanup;
    }
    for (size_t i = 0; i < table; i++) e->rank_keys[i] = FBPE_EMPTY_KEY;

    PyObject *key, *val;
    Py_ssize_t dpos = 0;
    while (PyDict_Next(ranks_obj, &dpos, &key, &val)) {
        unsigned long long kv = PyLong_AsUnsignedLongLong(key);
        long v = PyLong_AsLong(val);
        if ((kv == ULLONG_MAX && PyErr_Occurred()) || v < 0) goto cleanup;
        uint64_t k = (uint64_t)kv;
        size_t h = rank_hash(k, e->rank_mask);
        while (e->rank_keys[h] != FBPE_EMPTY_KEY)
            h = (h + 1) & e->rank_mask;
        e->rank_keys[h] = k;
        e->rank_vals[h] = (int32_t)v;
    }

    Py_ssize_t nspec = PyDict_Size(specials_obj);
    e->n_specials = (int32_t)nspec;
    if (nspec > 0) {
        e->specials = (Special *)calloc((size_t)nspec, sizeof(Special));
        if (!e->specials) {
            PyErr_NoMemory();
            goto cleanup;
        }
        Py_ssize_t si = 0;
        PyObject *sk, *sv;
        Py_ssize_t dp = 0;
        while (PyDict_Next(specials_obj, &dp, &sk, &sv)) {
            if (!PyUnicode_Check(sk)) {
                PyErr_SetString(PyExc_TypeError, "special tokens must be str");
                goto cleanup;
            }
            Py_ssize_t slen = PyUnicode_GET_LENGTH(sk);
            Special *sp = &e->specials[si];
            sp->cps = (uint32_t *)malloc((size_t)slen * sizeof(uint32_t));
            if (!sp->cps) {
                PyErr_NoMemory();
                goto cleanup;
            }
            for (Py_ssize_t k = 0; k < slen; k++)
                sp->cps[k] = PyUnicode_ReadChar(sk, k);
            sp->len = slen;
            sp->id = (int32_t)PyLong_AsLong(sv);
            if (sp->id < 0) goto cleanup;
            si++;
        }
    }

    e->cache_cap = (size_t)cache_size;
    if (cache_init(&e->cache, (size_t)cache_size) < 0) {
        PyErr_NoMemory();
        goto cleanup;
    }

    rc = 0;
cleanup:
    Py_XDECREF(pieces_obj);
    Py_XDECREF(pieces_fast);
    Py_XDECREF(ranks_obj);
    Py_XDECREF(specials_obj);
    Py_DECREF(vocab);
    if (rc < 0) {
        encoder_release_fields(e);
        /* fields are already zeroed by encoder_release_fields; the PyObject
         * header must stay intact so dealloc can run safely. */
    }
    return rc;
}

static PyModuleDef _fastbpe_module = {
    PyModuleDef_HEAD_INIT,
    .m_name = "fastbpe._fastbpe",
    .m_doc = "Native high-throughput byte-level BPE.",
    .m_size = -1,
};


PyMODINIT_FUNC PyInit__fastbpe(void) {
    fbpe_init_ascii_class();
    if (PyType_Ready(&EncoderType) < 0) return NULL;
    PyObject *m = PyModule_Create(&_fastbpe_module);
    if (!m) return NULL;
    Py_INCREF(&EncoderType);
    if (PyModule_AddObject(m, "Encoder", (PyObject *)&EncoderType) < 0) {
        Py_DECREF(&EncoderType);
        Py_DECREF(m);
        return NULL;
    }
    return m;
}
