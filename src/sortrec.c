/* External merge sort of lb_record streams.
 *
 * The canonical order is (segment, raw_local_secs, abs_time, source_page,
 * legacy_rec_slot).  Sorting on raw_local_secs keeps duplicate candidates
 * adjacent while never consulting the supplier day counter, so a wrapped or
 * reset counter cannot move a record into another day's group.
 */
#include "sortrec.h"

#include <stdio.h>

int lb_tmpfile_create(const char *dir, lb_tmpfile_t *t)
{
    const char *base = dir;
    char tmpl[1024];
    int fd;
    t->fd = -1;
    t->name[0] = '\0';
    if (!base || !*base) {
        base = getenv("TMPDIR");
        if (!base || !*base)
            base = "/tmp";
    }
    if (snprintf(tmpl, sizeof(tmpl), "%s/linebook-XXXXXX", base) >=
        (int)sizeof(tmpl))
        return -1;
    fd = mkstemp(tmpl);
    if (fd < 0)
        return -1;
    t->fd = fd;
    snprintf(t->name, sizeof(t->name), "%s", tmpl);
    return 0;
}

void lb_tmpfile_destroy(lb_tmpfile_t *t)
{
    if (t->fd >= 0)
        close(t->fd);
    if (t->name[0])
        unlink(t->name);
    t->fd = -1;
    t->name[0] = '\0';
}

/* Buffered positional writer. */
void lb_wbuf_init(lb_wbuf *w, int fd, uint8_t *buf, size_t cap)
{
    memset(w, 0, sizeof(*w));
    w->fd = fd;
    w->buf = buf;
    w->cap = cap;
}

int lb_wbuf_flush(lb_wbuf *w)
{
    if (w->err)
        return -1;
    if (w->len) {
        if (lb_pwrite_full(w->fd, w->buf, w->len, w->off) != 0) {
            w->err = 1;
            return -1;
        }
        w->off += w->len;
        w->len = 0;
    }
    return 0;
}

int lb_wbuf_write(lb_wbuf *w, const void *data, size_t len)
{
    const uint8_t *p = (const uint8_t *)data;
    while (len) {
        size_t room = w->cap - w->len;
        size_t take;
        if (room == 0) {
            if (lb_wbuf_flush(w) != 0)
                return -1;
            room = w->cap;
        }
        take = len < room ? len : room;
        memcpy(w->buf + w->len, p, take);
        w->len += take;
        p += take;
        len -= take;
    }
    return 0;
}

int lb_wbuf_align(lb_wbuf *w)
{
    static const uint8_t zeros[LB_ARCHIVE_PAGE_SIZE];
    size_t pad;
    if (w->err)
        return -1;
    pad = (LB_ARCHIVE_PAGE_SIZE - ((w->off + w->len) % LB_ARCHIVE_PAGE_SIZE)) %
          LB_ARCHIVE_PAGE_SIZE;
    if (pad)
        return lb_wbuf_write(w, zeros, pad);
    return 0;
}

uint64_t lb_wbuf_tell(const lb_wbuf *w)
{
    return w->off + w->len;
}

void lb_record_pack(uint8_t *p, const lb_record *r)
{
    memset(p, 0, LB_SORTREC_SIZE);
    wr64(p, r->segment);
    wr64(p + 8, (uint64_t)r->distance_mm);
    wr64(p + 16, (uint64_t)r->abs_time);
    wr64(p + 24, r->handover_epoch);
    wr64(p + 32, r->handover_id);
    wr32(p + 40, r->raw_local_secs);
    wr32(p + 44, r->raw_day_index);
    wr32(p + 48, (uint32_t)r->day_index);
    wr32(p + 52, (uint32_t)r->tz_off_min);
    wr32(p + 56, r->source_page);
    wr16(p + 60, r->source_index);
    p[62] = (uint8_t)r->direction;
    p[63] = r->source_version;
    wr16(p + 64, r->flags);
    wr16(p + 66, r->dup_group);
    wr32(p + 68, r->legacy_rec_slot);
}

void lb_record_unpack(const uint8_t *p, lb_record *r)
{
    memset(r, 0, sizeof(*r));
    r->segment = rd64(p);
    r->distance_mm = (int64_t)rd64(p + 8);
    r->abs_time = (int64_t)rd64(p + 16);
    r->handover_epoch = rd64(p + 24);
    r->handover_id = rd64(p + 32);
    r->raw_local_secs = rd32(p + 40);
    r->raw_day_index = rd32(p + 44);
    r->day_index = rd32(p + 48);
    r->tz_off_min = (int32_t)rd32(p + 52);
    r->source_page = rd32(p + 56);
    r->source_index = rd16(p + 60);
    r->direction = (int8_t)p[62];
    r->source_version = p[63];
    r->flags = rd16(p + 64);
    r->dup_group = rd16(p + 66);
    r->legacy_rec_slot = rd32(p + 68);
}

int lb_record_cmp(const lb_record *x, const lb_record *y)
{
    if (x->segment != y->segment)
        return x->segment < y->segment ? -1 : 1;
    if (x->raw_local_secs != y->raw_local_secs)
        return x->raw_local_secs < y->raw_local_secs ? -1 : 1;
    if (x->abs_time != y->abs_time)
        return x->abs_time < y->abs_time ? -1 : 1;
    if (x->source_page != y->source_page)
        return x->source_page < y->source_page ? -1 : 1;
    if (x->legacy_rec_slot != y->legacy_rec_slot)
        return x->legacy_rec_slot < y->legacy_rec_slot ? -1 : 1;
    if (x->source_version != y->source_version)
        return x->source_version < y->source_version ? -1 : 1;
    if (x->direction != y->direction)
        return x->direction < y->direction ? -1 : 1;
    if (x->distance_mm != y->distance_mm)
        return x->distance_mm < y->distance_mm ? -1 : 1;
    return 0;
}

static int cmp_mem(const void *a, const void *b)
{
    return lb_record_cmp((const lb_record *)a, (const lb_record *)b);
}

int lb_sorter_init(lb_sorter *s, const char *dir, size_t mem_bytes)
{
    size_t cap;
    memset(s, 0, sizeof(*s));
    s->dir = dir;
    cap = mem_bytes / sizeof(lb_record);
    if (cap < 2048)
        cap = 2048;
    s->buf = (lb_record *)malloc(cap * sizeof(lb_record));
    if (!s->buf)
        return -1;
    s->cap = cap;
    s->limit = cap;
    return 0;
}

void lb_sorter_free(lb_sorter *s)
{
    size_t i;
    for (i = 0; i < s->nruns; i++)
        lb_tmpfile_destroy(&s->runs[i]);
    free(s->runs);
    free(s->buf);
    memset(s, 0, sizeof(*s));
}

static int write_run(const lb_record *buf, size_t n, int fd)
{
    uint8_t *iobuf;
    size_t per = 4096, i;
    iobuf = (uint8_t *)malloc(per * LB_SORTREC_SIZE);
    if (!iobuf)
        return -1;
    for (i = 0; i < n;) {
        size_t k, count = n - i < per ? n - i : per;
        for (k = 0; k < count; k++)
            lb_record_pack(iobuf + k * LB_SORTREC_SIZE, &buf[i + k]);
        if (lb_pwrite_full(fd, iobuf, count * LB_SORTREC_SIZE,
                           (uint64_t)i * LB_SORTREC_SIZE) != 0) {
            free(iobuf);
            return -1;
        }
        i += count;
    }
    free(iobuf);
    return 0;
}

static int sorter_spill(lb_sorter *s)
{
    lb_tmpfile_t t;
    if (s->n == 0)
        return 0;
    if (lb_tmpfile_create(s->dir, &t) != 0)
        return -1;
    qsort(s->buf, s->n, sizeof(lb_record), cmp_mem);
    if (write_run(s->buf, s->n, t.fd) != 0) {
        lb_tmpfile_destroy(&t);
        return -1;
    }
    if (s->nruns == s->runcap) {
        size_t nc = s->runcap ? s->runcap * 2 : 16;
        lb_tmpfile_t *nr = (lb_tmpfile_t *)realloc(s->runs, nc * sizeof(*nr));
        if (!nr) {
            lb_tmpfile_destroy(&t);
            return -1;
        }
        s->runs = nr;
        s->runcap = nc;
    }
    s->runs[s->nruns++] = t;
    s->n = 0;
    return 0;
}

int lb_sorter_add(lb_sorter *s, const lb_record *r)
{
    if (s->n == s->cap) {
        if (sorter_spill(s) != 0)
            return -1;
    }
    s->buf[s->n++] = *r;
    return 0;
}

/* ------------------------------------------------------------------ */

int lb_sorted_reader_open(lb_sorted_reader *r, int fd)
{
    memset(r, 0, sizeof(*r));
    r->fd = fd;
    r->cap = 1u << 20;
    r->buf = (uint8_t *)malloc(r->cap);
    if (!r->buf)
        return -1;
    return 0;
}

void lb_sorted_reader_close(lb_sorted_reader *r)
{
    free(r->buf);
    memset(r, 0, sizeof(*r));
}

int lb_sorted_reader_next(lb_sorted_reader *r)
{
    if (r->err)
        return -1;
    for (;;) {
        if (r->pos + LB_SORTREC_SIZE <= r->len) {
            lb_record_unpack(r->buf + r->pos, &r->cur);
            r->pos += LB_SORTREC_SIZE;
            return 1;
        }
        if (r->eof) {
            if (r->pos != r->len) {
                r->err = 1;
                return -1;
            }
            return 0;
        }
        {
            /* Carry any partial record to the front, then top up. */
            size_t leftover = r->len - r->pos;
            ssize_t n;
            if (leftover && r->pos)
                memmove(r->buf, r->buf + r->pos, leftover);
            r->pos = 0;
            r->len = leftover;
            n = lb_pread_full(r->fd, r->buf + leftover, r->cap - leftover,
                              r->off);
            if (n < 0) {
                r->err = 1;
                return -1;
            }
            r->off += (uint64_t)n;
            r->len += (size_t)n;
            if (n == 0) {
                r->eof = 1;
                if (r->len == 0)
                    return 0;
                if (r->len < LB_SORTREC_SIZE || r->len % LB_SORTREC_SIZE) {
                    r->err = 1;
                    return -1;
                }
            }
        }
    }
}

/* ------------------------------------------------------------------ */
/* k-way merge                                                         */

/* Binary min-heap over the active streams, so a merge of k runs costs
 * O(log k) comparisons per record instead of O(k). */
typedef struct {
    lb_sorted_reader rd;
    int active;
} merge_stream;

static void heap_sift(merge_stream *ms, size_t *heap, size_t n, size_t i)
{
    for (;;) {
        size_t l = 2 * i + 1, r = l + 1, m = i;
        if (l < n && lb_record_cmp(&ms[heap[l]].rd.cur,
                                   &ms[heap[m]].rd.cur) < 0)
            m = l;
        if (r < n && lb_record_cmp(&ms[heap[r]].rd.cur,
                                   &ms[heap[m]].rd.cur) < 0)
            m = r;
        if (m == i)
            break;
        {
            size_t t = heap[i];
            heap[i] = heap[m];
            heap[m] = t;
        }
        i = m;
    }
}

static int merge_into(lb_tmpfile_t *runs, size_t first, size_t count,
                      lb_tmpfile_t *out, int64_t resume_off)
{
    merge_stream *ms;
    size_t *heap;
    size_t i, nheap = 0;
    uint8_t *obuf;
    uint64_t out_off = (uint64_t)resume_off;
    size_t olen = 0;
    int rc = -1;

    ms = (merge_stream *)calloc(count, sizeof(*ms));
    heap = (size_t *)malloc(count * sizeof(size_t));
    obuf = (uint8_t *)malloc(1u << 20);
    if (!ms || !heap || !obuf)
        goto out;
    for (i = 0; i < count; i++) {
        int got;
        if (lb_sorted_reader_open(&ms[i].rd, runs[first + i].fd) != 0)
            goto out;
        got = lb_sorted_reader_next(&ms[i].rd);
        if (got < 0)
            goto out;
        ms[i].active = got == 1;
        if (ms[i].active)
            heap[nheap++] = i;
    }
    for (i = nheap / 2; i-- > 0;)
        heap_sift(ms, heap, nheap, i);

    while (nheap) {
        size_t best = heap[0];
        lb_record rec = ms[best].rd.cur;
        uint8_t b[LB_SORTREC_SIZE];
        int got;
        lb_record_pack(b, &rec);
        if (olen + LB_SORTREC_SIZE > (1u << 20)) {
            if (lb_pwrite_full(out->fd, obuf, olen, out_off) != 0)
                goto out;
            out_off += olen;
            olen = 0;
        }
        memcpy(obuf + olen, b, LB_SORTREC_SIZE);
        olen += LB_SORTREC_SIZE;
        got = lb_sorted_reader_next(&ms[best].rd);
        if (got < 0)
            goto out;
        if (got == 0) {
            heap[0] = heap[--nheap];
        }
        if (nheap)
            heap_sift(ms, heap, nheap, 0);
    }
    if (olen && lb_pwrite_full(out->fd, obuf, olen, out_off) != 0)
        goto out;
    rc = 0;
out:
    if (ms) {
        for (i = 0; i < count; i++)
            lb_sorted_reader_close(&ms[i].rd);
    }
    free(ms);
    free(heap);
    free(obuf);
    return rc;
}

int lb_sorter_finish(lb_sorter *s, lb_tmpfile_t *out)
{
    const size_t fanin = 32;

    if (s->nruns == 0) {
        /* Everything still in memory: one sort, one write. */
        qsort(s->buf, s->n, sizeof(lb_record), cmp_mem);
        if (write_run(s->buf, s->n, out->fd) != 0)
            return -1;
        s->n = 0;
        return 0;
    }
    if (s->n && sorter_spill(s) != 0)
        return -1;

    while (s->nruns > fanin) {
        lb_tmpfile_t *next;
        size_t nnext = 0, cap = 0, i;
        next = (lb_tmpfile_t *)malloc(s->nruns * sizeof(*next));
        if (!next)
            return -1;
        for (i = 0; i < s->nruns; i += fanin) {
            size_t count = s->nruns - i < fanin ? s->nruns - i : fanin;
            lb_tmpfile_t t;
            size_t k;
            if (count == 1) {
                t = s->runs[i];
                s->runs[i].fd = -1;
                s->runs[i].name[0] = '\0';
            } else {
                if (lb_tmpfile_create(s->dir, &t) != 0) {
                    free(next);
                    return -1;
                }
                if (merge_into(s->runs, i, count, &t, 0) != 0) {
                    lb_tmpfile_destroy(&t);
                    free(next);
                    return -1;
                }
            }
            for (k = 0; k < count; k++)
                lb_tmpfile_destroy(&s->runs[i + k]);
            if (nnext == cap) {
                size_t nc = cap ? cap * 2 : 8;
                lb_tmpfile_t *nn =
                    (lb_tmpfile_t *)realloc(next, nc * sizeof(*nn));
                if (!nn) {
                    lb_tmpfile_destroy(&t);
                    free(next);
                    return -1;
                }
                next = nn;
                cap = nc;
            }
            next[nnext++] = t;
        }
        free(s->runs);
        s->runs = next;
        s->nruns = nnext;
        s->runcap = cap;
    }
    if (merge_into(s->runs, 0, s->nruns, out, 0) != 0)
        return -1;
    for (size_t i = 0; i < s->nruns; i++)
        lb_tmpfile_destroy(&s->runs[i]);
    s->nruns = 0;
    return 0;
}

int lb_same_event(const lb_record *a, const lb_record *b)
{
    if (a->direction != 0 && b->direction != 0 &&
        a->direction != b->direction)
        return 0;
    if (a->abs_time == b->abs_time)
        return 1;
    if (a->source_version != b->source_version &&
        a->raw_day_index != b->raw_day_index)
        return 1;
    return 0;
}
