/* Archive reader: open/validate, sequential and index-driven scans,
 * jump lookup, duplicate report, sampling and sequential benchmark.
 *
 * The index and damage tables are never loaded wholesale: both are read
 * through a small block cache, so opening and spot-checking an archive costs
 * the same few hundred KiB no matter how large the archive is.
 */
#include "lb_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#define MODE_SEQ 0
#define MODE_IDX 1

#define CACHE_BLOCK (64u * 1024u)

typedef struct {
    uint64_t base;
    size_t len;
    uint8_t data[CACHE_BLOCK];
} block_cache;

struct lb_archive {
    int fd;
    uint64_t file_size;
    lb_archive_header hdr;
    uint64_t index_offset;
    uint64_t damage_offset;
    uint64_t index_hash;
    uint64_t damage_hash;
    block_cache ibc;
    block_cache dbc;
};

static int cache_read(block_cache *c, int fd, uint64_t off, void *dst,
                      size_t len)
{
    uint64_t end = off + len;
    if (!(off >= c->base && end <= c->base + c->len)) {
        uint64_t block = off - (off % CACHE_BLOCK);
        ssize_t n = lb_pread_full(fd, c->data, CACHE_BLOCK, block);
        if (n < 0)
            return -1;
        c->base = block;
        c->len = (size_t)n;
        if (!(off >= c->base && end <= c->base + c->len))
            return -1;
    }
    memcpy(dst, c->data + (size_t)(off - c->base), len);
    return 0;
}

static int table_read(block_cache *c, int fd, uint64_t off, void *dst,
                      size_t len, uint64_t file_size)
{
    if (off > file_size || len > file_size - off)
        return -1;
    if (len > CACHE_BLOCK)
        return lb_pread_full(fd, dst, len, off) == (ssize_t)len ? 0 : -1;
    return cache_read(c, fd, off, dst, len);
}

int lb_archive_open(const char *path, lb_archive **out, lb_diag_list *diags)
{
    lb_archive *a = NULL;
    uint8_t hdr[LB_ARCHIVE_HEADER_SIZE];
    uint8_t foot[LB_FOOTER_SIZE];

    *out = NULL;
    a = (lb_archive *)calloc(1, sizeof(*a));
    if (!a)
        return -1;
    a->fd = open(path, O_RDONLY);
    if (a->fd < 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot open %s: %s", path, strerror(errno));
        free(a);
        return -1;
    }
    if (lb_file_size_fd(a->fd, &a->file_size) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot size %s", path);
        goto fail;
    }
    if (a->file_size < LB_ARCHIVE_HEADER_SIZE + LB_FOOTER_SIZE) {
        lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, 0, 0, 0, 0, 0,
                     "archive is only %llu bytes",
                     (unsigned long long)a->file_size);
        goto fail;
    }
    if (lb_pread_full(a->fd, hdr, sizeof(hdr), 0) != (ssize_t)sizeof(hdr) ||
        lb_archive_decode_header(hdr, &a->hdr, diags) != 0)
        goto fail;
    if (a->hdr.footer_offset > a->file_size ||
        a->file_size - a->hdr.footer_offset < LB_FOOTER_SIZE) {
        lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, a->hdr.footer_offset, 0, 0,
                     0, 0, "footer lies outside the archive");
        goto fail;
    }
    if (lb_pread_full(a->fd, foot, sizeof(foot), a->hdr.footer_offset) !=
            (ssize_t)sizeof(foot) ||
        lb_footer_decode(foot, &a->hdr, &a->index_hash, &a->damage_hash,
                         diags) != 0)
        goto fail;

    if (a->hdr.data_page_count != a->hdr.index_entries) {
        lb_diags_add(diags, LB_DIAG_INDEX_MISMATCH, 1, a->hdr.index_offset, 0,
                     0, 0, 0,
                     "page count %llu but index has %llu entries",
                     (unsigned long long)a->hdr.data_page_count,
                     (unsigned long long)a->hdr.index_entries);
        goto fail;
    }
    a->index_offset = a->hdr.index_offset;
    a->damage_offset = a->hdr.damage_offset;

    /* Bound the tables by the file before touching them. */
    if (a->hdr.index_entries > a->file_size / LB_INDEX_ENTRY_SIZE ||
        (a->hdr.index_entries &&
         (a->index_offset > a->file_size ||
          a->hdr.index_entries * LB_INDEX_ENTRY_SIZE >
              a->file_size - a->index_offset))) {
        lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, a->index_offset, 0, 0, 0, 0,
                     "index table runs past end of file");
        goto fail;
    }
    if (a->hdr.damage_entries > a->file_size / LB_DAMAGE_ENTRY_SIZE ||
        (a->hdr.damage_entries &&
         (a->damage_offset > a->file_size ||
          a->hdr.damage_entries * LB_DAMAGE_ENTRY_SIZE >
              a->file_size - a->damage_offset))) {
        lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, a->damage_offset, 0, 0, 0, 0,
                     "damage table runs past end of file");
        goto fail;
    }
    if (a->hdr.data_page_count >
            (a->file_size - LB_ARCHIVE_HEADER_SIZE) / LB_ARCHIVE_PAGE_SIZE) {
        lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, LB_ARCHIVE_HEADER_SIZE, 0,
                     0, 0, 0, "data pages run past end of file");
        goto fail;
    }
    /* Verify both table hashes once at open time.  Done streaming so the
     * open cost stays O(size) but memory stays O(block). */
    {
        block_cache *c = &a->ibc;
        uint64_t left = a->hdr.index_entries * LB_INDEX_ENTRY_SIZE;
        uint64_t off = a->index_offset, h = 0xcbf29ce484222325ull;
        while (left) {
            size_t take = left < CACHE_BLOCK ? (size_t)left : CACHE_BLOCK;
            ssize_t n;
            n = lb_pread_full(a->fd, c->data, take, off);
            if (n != (ssize_t)take) {
                lb_diags_add(diags, LB_DIAG_IO, 1, off, 0, 0, 0, 0,
                             "short read of index table");
                goto fail;
            }
            h = lb_hash64_update(h, c->data, take);
            off += take;
            left -= take;
        }
        if (a->index_hash) {
            uint64_t fin = h;
            fin ^= fin >> 33;
            fin *= 0xff51afd7ed558ccdull;
            fin ^= fin >> 33;
            if (fin != a->index_hash) {
                lb_diags_add(diags, LB_DIAG_CHECKSUM, 1, a->index_offset, 0,
                             0, 0, 0, "index table hash mismatch");
                goto fail;
            }
        }
    }
    {
        block_cache *c = &a->dbc;
        uint64_t left = a->hdr.damage_entries * LB_DAMAGE_ENTRY_SIZE;
        uint64_t off = a->damage_offset, h = 0xcbf29ce484222325ull;
        while (left) {
            size_t take = left < CACHE_BLOCK ? (size_t)left : CACHE_BLOCK;
            ssize_t n = lb_pread_full(a->fd, c->data, take, off);
            if (n != (ssize_t)take) {
                lb_diags_add(diags, LB_DIAG_IO, 1, off, 0, 0, 0, 0,
                             "short read of damage table");
                goto fail;
            }
            h = lb_hash64_update(h, c->data, take);
            off += take;
            left -= take;
        }
        if (a->damage_hash) {
            uint64_t fin = h;
            fin ^= fin >> 33;
            fin *= 0xff51afd7ed558ccdull;
            fin ^= fin >> 33;
            if (fin != a->damage_hash) {
                lb_diags_add(diags, LB_DIAG_CHECKSUM, 1, a->damage_offset, 0,
                             0, 0, 0, "damage table hash mismatch");
                goto fail;
            }
        }
    }
    a->ibc.base = 0;
    a->ibc.len = 0;
    a->dbc.base = 0;
    a->dbc.len = 0;
    *out = a;
    return 0;
fail:
    close(a->fd);
    free(a);
    return -1;
}

void lb_archive_close(lb_archive *a)
{
    if (!a)
        return;
    close(a->fd);
    free(a);
}

const lb_archive_header *lb_archive_header_get(const lb_archive *a)
{
    return &a->hdr;
}

uint64_t lb_archive_file_size(const lb_archive *a)
{
    return a->file_size;
}

int lb_archive_index_entry(lb_archive *a, uint64_t i, lb_index_entry *e)
{
    uint8_t p[LB_INDEX_ENTRY_SIZE];
    if (i >= a->hdr.index_entries)
        return -1;
    if (table_read(&a->ibc, a->fd, a->index_offset + i * LB_INDEX_ENTRY_SIZE,
                   p, sizeof(p), a->file_size) != 0)
        return -1;
    e->first_segment = rd64(p);
    e->last_segment = rd64(p + 8);
    e->page_no = rd64(p + 16);
    e->page_offset = rd64(p + 24);
    return 0;
}

int lb_archive_damage_entry(lb_archive *a, uint64_t i, lb_damage_entry *d)
{
    uint8_t p[LB_DAMAGE_ENTRY_SIZE];
    if (i >= a->hdr.damage_entries)
        return -1;
    if (table_read(&a->dbc, a->fd, a->damage_offset + i * LB_DAMAGE_ENTRY_SIZE,
                   p, sizeof(p), a->file_size) != 0)
        return -1;
    d->source_page_first = rd32(p);
    d->source_page_last = rd32(p + 4);
    d->source_offset = rd64(p + 8);
    d->code = rd32(p + 16);
    d->reserved = rd32(p + 20);
    d->extra = rd64(p + 24);
    return 0;
}

/* Validate one data page and hand its records to `cb`.
 * Returns 0 = good, -1 = bad page (diagnostic appended), -2 = I/O error,
 * 1 = callback asked to stop. */
static int read_page(lb_archive *a, uint64_t page_no, uint8_t *page,
                     lb_record_cb cb, void *ctx, lb_diag_list *diags)
{
    uint64_t off = LB_ARCHIVE_HEADER_SIZE +
                   (page_no - 1) * LB_ARCHIVE_PAGE_SIZE;
    uint32_t crc, calc;
    uint64_t nrec, i;

    if (lb_pread_full(a->fd, page, LB_ARCHIVE_PAGE_SIZE, off) !=
        (ssize_t)LB_ARCHIVE_PAGE_SIZE) {
        lb_diags_add(diags, LB_DIAG_IO, 1, off, page_no, 0, 0, 0,
                     "short read of data page %llu",
                     (unsigned long long)page_no);
        return -2;
    }
    if (memcmp(page, "LBAP", 4) != 0) {
        lb_diags_add(diags, LB_DIAG_BAD_MAGIC, 1, off, page_no, 0, 0, 0,
                     "data page %llu magic is not LBAP",
                     (unsigned long long)page_no);
        return -1;
    }
    crc = rd32(page + 60);
    calc = lb_crc32c_zero_u32(page, LB_ARCHIVE_PAGE_SIZE, 60);
    if (crc != calc) {
        lb_diags_add(diags, LB_DIAG_CHECKSUM, 1, off + 60, page_no, 0, 0, 0,
                     "data page %llu crc %08x, computed %08x",
                     (unsigned long long)page_no, crc, calc);
        return -1;
    }
    if (rd64(page + 8) != page_no) {
        lb_diags_add(diags, LB_DIAG_PAGE_MISMATCH, 1, off + 8, page_no,
                     rd64(page + 8), 0, 0,
                     "page slot %llu holds page number %llu",
                     (unsigned long long)page_no,
                     (unsigned long long)rd64(page + 8));
        return -1;
    }
    nrec = rd64(page + 16);
    if (nrec > LB_ARCHIVE_RECS_PER_PAGE) {
        lb_diags_add(diags, LB_DIAG_LENGTH_CONFLICT, 1, off + 16, page_no, 0,
                     0, 0, "page %llu declares %llu records",
                     (unsigned long long)page_no, (unsigned long long)nrec);
        return -1;
    }
    for (i = 0; i < nrec; i++) {
        lb_record r;
        lb_archive_decode_record(page + LB_ARCHIVE_PAGE_HDR +
                                     i * LB_ARCHIVE_REC_SIZE,
                                 &r);
        if (cb && cb(ctx, &r, i) != 0)
            return 1;
    }
    return 0;
}

static void note_bad(lb_scan_summary *s, uint64_t page_no)
{
    if (s->pages_bad == 0 || page_no != s->last_bad_page + 1)
        s->bad_ranges++;
    s->pages_bad++;
    if (!s->first_bad_page)
        s->first_bad_page = page_no;
    s->last_bad_page = page_no;
}

/* Merge duplicate/adjacent archive damage entries into ranges and count
 * them.  Identical regardless of traversal mode. */
static void damage_summary(lb_archive *a, lb_scan_summary *s)
{
    uint64_t i;
    uint32_t cur_last = 0;
    int have = 0;
    for (i = 0; i < a->hdr.damage_entries; i++) {
        lb_damage_entry d;
        if (lb_archive_damage_entry(a, i, &d) != 0)
            break;
        if (d.source_page_last < d.source_page_first)
            d.source_page_last = d.source_page_first;
        if (have && (uint64_t)d.source_page_first <= (uint64_t)cur_last + 1) {
            if (d.source_page_last > cur_last)
                cur_last = d.source_page_last;
            continue;
        }
        if (have)
            s->damage_ranges++;
        cur_last = d.source_page_last;
        have = 1;
    }
    if (have)
        s->damage_ranges++;
    s->gap_pages = 0;
    for (i = 0; i < a->hdr.damage_entries; i++) {
        lb_damage_entry d;
        if (lb_archive_damage_entry(a, i, &d) != 0)
            break;
        if (d.code == LB_DIAG_PAGE_GAP) {
            uint32_t n = d.source_page_last - d.source_page_first + 1;
            s->gap_pages += n;
        }
    }
}

static int scan_pages(lb_archive *a, int mode, lb_record_cb cb, void *ctx,
                      lb_diag_list *diags, lb_scan_summary *summary)
{
    uint8_t *page = (uint8_t *)malloc(LB_ARCHIVE_PAGE_SIZE);
    uint64_t i;
    int rc = 0;

    if (!page)
        return -1;
    for (i = 1; i <= a->hdr.data_page_count; i++) {
        uint64_t page_no = i;
        lb_index_entry e;
        uint64_t expect_off = LB_ARCHIVE_HEADER_SIZE +
                              (page_no - 1) * LB_ARCHIVE_PAGE_SIZE;
        if (mode == MODE_IDX) {
            if (lb_archive_index_entry(a, i - 1, &e) != 0) {
                lb_diags_add(diags, LB_DIAG_INDEX_MISMATCH, 1, expect_off, 0,
                             0, 0, 0,
                             "index entry %llu is unreadable",
                             (unsigned long long)(i - 1));
                rc = -1;
                break;
            }
            /* Follow the index only when it agrees with the physical layout.
             * A damaged or malicious entry must not change which bytes are
             * read, otherwise the two traversal modes would disagree about
             * record order and bad-page ranges. */
            if (e.page_no != i || e.page_offset != expect_off) {
                lb_diags_add(diags, LB_DIAG_INDEX_MISMATCH, 0, expect_off,
                             i, 0, 0, 0,
                             "index entry %llu points at page %llu offset "
                             "%llu, expected page %llu offset %llu; reading "
                             "the physical slot instead",
                             (unsigned long long)(i - 1),
                             (unsigned long long)e.page_no,
                             (unsigned long long)e.page_offset,
                             (unsigned long long)i,
                             (unsigned long long)expect_off);
                summary->index_errors++;
            }
        }
        summary->pages_seen++;
        {
            int prc = read_page(a, page_no, page, cb, ctx, diags);
            if (prc == 0) {
                summary->pages_good++;
                summary->records += rd64(page + 16);
                if (mode == MODE_IDX) {
                    uint64_t n = rd64(page + 16), k;
                    for (k = 0; k < n; k++) {
                        lb_record r;
                        lb_archive_decode_record(
                            page + LB_ARCHIVE_PAGE_HDR +
                                k * LB_ARCHIVE_REC_SIZE,
                            &r);
                        if (r.segment < e.first_segment ||
                            r.segment > e.last_segment)
                            summary->index_errors++;
                    }
                }
            } else if (prc == -1) {
                note_bad(summary, page_no);
            } else if (prc == 1) {
                break;
            } else {
                rc = -1;
                break;
            }
        }
    }
    damage_summary(a, summary);
    free(page);
    return rc;
}

int lb_archive_scan(lb_archive *a, int via_index, lb_record_cb cb, void *ctx,
                    lb_diag_list *diags, lb_scan_summary *summary)
{
    lb_scan_summary local;
    if (!summary)
        summary = &local;
    memset(summary, 0, sizeof(*summary));
    return scan_pages(a, via_index ? MODE_IDX : MODE_SEQ, cb, ctx, diags,
                      summary);
}

int lb_archive_get(lb_archive *a, uint64_t segment, lb_record_cb cb, void *ctx,
                   lb_diag_list *diags, lb_scan_summary *summary)
{
    uint8_t *page;
    uint64_t lo = 0, hi = a->hdr.index_entries;
    lb_scan_summary local;
    int rc = 0;

    if (!summary)
        summary = &local;
    memset(summary, 0, sizeof(*summary));
    /* First index entry whose last_segment >= segment. */
    while (lo < hi) {
        uint64_t mid = lo + (hi - lo) / 2;
        lb_index_entry e;
        if (lb_archive_index_entry(a, mid, &e) != 0) {
            lb_diags_add(diags, LB_DIAG_INDEX_MISMATCH, 1, 0, 0, 0, 0, 0,
                         "index entry %llu is unreadable",
                         (unsigned long long)mid);
            return -1;
        }
        if (e.last_segment < segment)
            lo = mid + 1;
        else
            hi = mid;
    }
    page = (uint8_t *)malloc(LB_ARCHIVE_PAGE_SIZE);
    if (!page)
        return -1;
    for (; lo < a->hdr.index_entries; lo++) {
        lb_index_entry e;
        int prc;
        uint64_t i, n;
        if (lb_archive_index_entry(a, lo, &e) != 0)
            break;
        if (e.first_segment > segment)
            break;
        summary->pages_seen++;
        prc = read_page(a, e.page_no, page, NULL, NULL, diags);
        if (prc == 1 || prc == -1) {
            note_bad(summary, e.page_no);
            continue;
        }
        if (prc < 0) {
            rc = -1;
            break;
        }
        summary->pages_good++;
        n = rd64(page + 16);
        summary->records += n;
        for (i = 0; i < n; i++) {
            lb_record r;
            lb_archive_decode_record(
                page + LB_ARCHIVE_PAGE_HDR + i * LB_ARCHIVE_REC_SIZE, &r);
            if (r.segment != segment)
                continue;
            if (cb && cb(ctx, &r, i) != 0)
                goto out;
        }
    }
out:
    damage_summary(a, summary);
    free(page);
    return rc;
}

int lb_archive_duplicates(lb_archive *a, lb_record_cb cb, void *ctx,
                          lb_diag_list *diags, uint64_t *groups_out,
                          uint64_t *records_out)
{
    lb_scan_summary sum;
    if (lb_archive_scan(a, 0, cb, ctx, diags, &sum) != 0)
        return -1;
    if (groups_out)
        *groups_out = a->hdr.dup_groups;
    if (records_out)
        *records_out = sum.records;
    return 0;
}

int lb_archive_sample(lb_archive *a, uint64_t count, uint64_t seed,
                      lb_diag_list *diags, lb_scan_summary *summary,
                      uint64_t *pages_out)
{
    uint8_t *page;
    uint64_t *chosen;
    uint64_t n = a->hdr.data_page_count;
    uint64_t i, picked = 0;
    uint64_t s = seed | 1;
    lb_scan_summary local;
    int rc = 0;

    if (!summary)
        summary = &local;
    memset(summary, 0, sizeof(*summary));
    if (count == 0)
        count = 1;
    if (count > n)
        count = n;
    chosen = (uint64_t *)malloc((size_t)count * sizeof(uint64_t));
    page = (uint8_t *)malloc(LB_ARCHIVE_PAGE_SIZE);
    if (!chosen || !page) {
        free(chosen);
        free(page);
        return -1;
    }
    {
        uint64_t attempts = 0, limit = count * 256 + 4096;
        while (picked < count && attempts < limit) {
            uint64_t p = lb_splitmix64(&s) % n + 1;
            uint64_t k;
            int clash = 0;
            attempts++;
            for (k = 0; k < picked; k++) {
                uint64_t d = chosen[k] > p ? chosen[k] - p : p - chosen[k];
                if (d <= 1) {
                    clash = 1;
                    break;
                }
            }
            if (!clash)
                chosen[picked++] = p;
        }
    }
    for (i = 0; i < picked; i++) {
        int prc;
        summary->pages_seen++;
        prc = read_page(a, chosen[i], page, NULL, NULL, diags);
        if (prc == 0) {
            summary->pages_good++;
            summary->records += rd64(page + 16);
        } else if (prc == -1) {
            note_bad(summary, chosen[i]);
        } else {
            rc = -1;
            break;
        }
    }
    if (pages_out)
        *pages_out = picked;
    damage_summary(a, summary);
    free(chosen);
    free(page);
    return rc;
}

int lb_archive_bench_sequential(lb_archive *a, double *mb_per_sec,
                                uint64_t *bytes_out)
{
    const size_t bufsize = 8u << 20;
    uint8_t *buf = (uint8_t *)malloc(bufsize);
    uint64_t off = 0;
    uint64_t total = a->file_size;
    uint32_t crc = 0;
    struct timespec t0, t1;

    if (!buf)
        return -1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    for (off = 0; off < total;) {
        size_t want = (size_t)((total - off) < bufsize ? (total - off)
                                                       : bufsize);
        ssize_t n = lb_pread_full(a->fd, buf, want, off);
        if (n <= 0) {
            free(buf);
            return -1;
        }
        crc = lb_crc32c(crc, buf, (size_t)n);
        off += (uint64_t)n;
    }
    clock_gettime(CLOCK_MONOTONIC, &t1);
    {
        double secs = (double)(t1.tv_sec - t0.tv_sec) +
                      (double)(t1.tv_nsec - t0.tv_nsec) / 1e9;
        if (secs <= 0)
            secs = 1e-9;
        if (mb_per_sec)
            *mb_per_sec = (double)total / secs / (1024.0 * 1024.0);
    }
    if (bytes_out)
        *bytes_out = total;
    if (crc == 0xFFFFFFFFu)
        fprintf(stderr, "");
    free(buf);
    return 0;
}
