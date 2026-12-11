/* Legacy supplier book -> archive conversion. */
#include "lb_internal.h"
#include "sortrec.h"

#include <stdio.h>
#include <sys/stat.h>
#include <time.h>

void lb_archive_encode_header(uint8_t hdr[LB_ARCHIVE_HEADER_SIZE],
                              const lb_archive_header *h);
void lb_archive_encode_record(uint8_t *p, const lb_record *r);
void lb_footer_encode(uint8_t out[LB_FOOTER_SIZE], const lb_archive_header *h,
                      uint64_t index_hash, uint64_t damage_hash);

#define LB_SORT_MEMORY_BYTES ((size_t)128u << 20)

/* ------------------------------------------------------------------ */
/* Streamed index / damage tables                                      */

typedef struct {
    FILE *fp;
    uint64_t count;
    uint8_t buf[4096];
    size_t fill;
} table_stream;

static int table_open(table_stream *t)
{
    memset(t, 0, sizeof(*t));
    t->fp = tmpfile();
    if (!t->fp)
        return -1;
    return 0;
}

static int table_flush(table_stream *t)
{
    if (t->fill == 0)
        return 0;
    if (fwrite(t->buf, 1, t->fill, t->fp) != t->fill)
        return -1;
    if (fflush(t->fp) != 0)
        return -1;
    t->fill = 0;
    return 0;
}

static int table_put(table_stream *t, const void *p, size_t len)
{
    const uint8_t *b = (const uint8_t *)p;
    while (len) {
        size_t room = sizeof(t->buf) - t->fill;
        size_t take = len < room ? len : room;
        memcpy(t->buf + t->fill, b, take);
        t->fill += take;
        b += take;
        len -= take;
        if (t->fill == sizeof(t->buf) && table_flush(t) != 0)
            return -1;
    }
    return 0;
}

static int table_close(table_stream *t)
{
    int rc = table_flush(t);
    if (t->fp)
        fclose(t->fp);
    t->fp = NULL;
    return rc;
}

static int copy_fd_to_wbuf(int fd, lb_wbuf *w)
{
    uint8_t *buf = (uint8_t *)malloc(1u << 20);
    uint64_t off = 0;
    int rc = -1;
    if (!buf)
        return -1;
    for (;;) {
        ssize_t n = lb_pread_full(fd, buf, 1u << 20, off);
        if (n < 0)
            goto out;
        if (n == 0)
            break;
        if (lb_wbuf_write(w, buf, (size_t)n) != 0)
            goto out;
        off += (uint64_t)n;
    }
    rc = 0;
out:
    free(buf);
    return rc;
}

/* Streaming FNV-based hash, matching lb_hash64() over the concatenated
 * table bytes.  Read back from the temp file so the table never has to be
 * held in memory. */
static uint64_t table_hash(table_stream *t)
{
    uint64_t h = 0xcbf29ce484222325ull;
    uint64_t off = 0;
    int fd;
    uint8_t *buf;
    if (table_flush(t) != 0)
        return 0;
    if (t->count == 0)
        return 0;
    fd = fileno(t->fp);
    buf = (uint8_t *)malloc(1u << 20);
    if (!buf)
        return 0;
    for (;;) {
        ssize_t n = lb_pread_full(fd, buf, 1u << 20, off);
        if (n <= 0)
            break;
        h = lb_hash64_update(h, buf, (size_t)n);
        off += (uint64_t)n;
    }
    free(buf);
    h ^= h >> 33;
    h *= 0xff51afd7ed558ccdull;
    h ^= h >> 33;
    return h;
}

static void fsync_parent_dir(const char *path)
{
    char dir[1024];
    char *slash;
    int dfd;
    snprintf(dir, sizeof(dir), "%s", path);
    slash = strrchr(dir, '/');
    if (!slash)
        return;
    *slash = '\0';
    if (!*dir)
        snprintf(dir, sizeof(dir), "/");
    dfd = open(dir, O_RDONLY);
    if (dfd >= 0) {
        fsync(dfd);
        close(dfd);
    }
}

/* ------------------------------------------------------------------ */
/* Page writer                                                         */
typedef struct {
    lb_wbuf w;
    table_stream idx;
    uint64_t pages;
    uint64_t records;
    lb_record pend[LB_ARCHIVE_RECS_PER_PAGE];
    size_t n;
} page_writer;

static int page_flush(page_writer *pw)
{
    uint8_t pg[LB_ARCHIVE_PAGE_SIZE];
    uint8_t ie[LB_INDEX_ENTRY_SIZE];
    uint32_t crc;
    size_t i;
    uint64_t first, last;

    if (pw->n == 0)
        return 0;
    memset(pg, 0, sizeof(pg));
    memcpy(pg, "LBAP", 4);
    pg[4] = 1;
    pg[5] = 0;
    wr16(pg + 6, LB_ARCHIVE_PAGE_HDR);
    wr64(pg + 8, pw->pages + 1);
    wr64(pg + 16, pw->n);
    wr32(pg + 24, pw->pend[0].source_page);
    pg[28] = pw->pend[0].source_version;
    wr64(pg + 32, pw->pend[0].handover_epoch);
    wr64(pg + 40, pw->pend[0].handover_id);
    wr32(pg + 48, (uint32_t)pw->pend[0].day_index);
    wr32(pg + 52, pw->pend[0].raw_day_index);
    wr32(pg + 56, (uint32_t)pw->pend[0].tz_off_min);
    first = last = pw->pend[0].segment;
    for (i = 0; i < pw->n; i++) {
        lb_archive_encode_record(pg + LB_ARCHIVE_PAGE_HDR +
                                     i * LB_ARCHIVE_REC_SIZE,
                                 &pw->pend[i]);
        if (pw->pend[i].segment < first)
            first = pw->pend[i].segment;
        if (pw->pend[i].segment > last)
            last = pw->pend[i].segment;
    }
    crc = lb_crc32c_zero_u32(pg, LB_ARCHIVE_PAGE_SIZE, 60);
    wr32(pg + 60, crc);

    wr64(ie, first);
    wr64(ie + 8, last);
    wr64(ie + 16, pw->pages + 1);
    wr64(ie + 24, lb_wbuf_tell(&pw->w));
    if (table_put(&pw->idx, ie, sizeof(ie)) != 0)
        return -1;
    pw->idx.count++;
    if (lb_wbuf_write(&pw->w, pg, sizeof(pg)) != 0)
        return -1;
    pw->pages++;
    pw->records += pw->n;
    pw->n = 0;
    return 0;
}

static int page_add(page_writer *pw, const lb_record *r)
{
    pw->pend[pw->n++] = *r;
    if (pw->n == LB_ARCHIVE_RECS_PER_PAGE)
        return page_flush(pw);
    return 0;
}

/* ------------------------------------------------------------------ */
/* Damage log                                                          */

typedef struct {
    table_stream t;
} damage_log;

static int dmg_add(damage_log *d, uint32_t first, uint32_t last,
                   uint64_t off, uint32_t code, uint64_t extra)
{
    uint8_t p[LB_DAMAGE_ENTRY_SIZE];
    memset(p, 0, sizeof(p));
    wr32(p, first);
    wr32(p + 4, last);
    wr64(p + 8, off);
    wr32(p + 16, code);
    wr64(p + 24, extra);
    d->t.count++;
    return table_put(&d->t, p, sizeof(p));
}

/* ------------------------------------------------------------------ */

typedef struct {
    page_writer *pw;
    lb_diag_list *diags;
} emit_ctx;

static int emit_record(void *ctx, const lb_record *r)
{
    emit_ctx *e = (emit_ctx *)ctx;
    if (page_add(e->pw, r) != 0) {
        lb_diags_add(e->diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "failed writing archive page: %s", strerror(errno));
        return -1;
    }
    return 0;
}

/* Duplicate grouping inside one (segment, raw_local_secs) bucket.
 *
 * Records arrive sorted by abs_time.  Two records join the same group when
 * they interpret to the same instant, or when the known supplier bug
 * re-registered the slot under a different supplier version and a different
 * raw day counter.  The latter is a property of the two record sets, not of
 * individual pairs, so it is decided per version in O(k) rather than by an
 * O(k^2) pairwise scan.  The canonical member of a group is the earliest
 * interpreted instant, ties broken by supplier page. */
static uint32_t group_duplicates(lb_record *grp, size_t gn, uint32_t next_group)
{
    size_t *parent;
    size_t i, k;
    int seen_v1 = 0, seen_v2 = 0, cross = 0;
    uint32_t v1_min = 0, v1_max = 0, v2_min = 0, v2_max = 0;

    if (gn < 2)
        return next_group;
    parent = (size_t *)malloc(gn * sizeof(*parent));
    if (!parent)
        return next_group;
    for (i = 0; i < gn; i++)
        parent[i] = i;

    /* Same interpreted instant: contiguous thanks to the abs_time key. */
    for (i = 0; i + 1 < gn;) {
        size_t j = i + 1;
        while (j < gn && grp[j].abs_time == grp[i].abs_time)
            j++;
        for (k = i + 1; k < j; k++)
            parent[k] = i;
        i = j;
    }

    /* Cross-version re-registration: link the two version sets only when
     * their raw day counters cannot all be the same day. */
    for (i = 0; i < gn; i++) {
        uint32_t d = grp[i].raw_day_index;
        if (grp[i].source_version == 1) {
            if (!seen_v1) {
                v1_min = v1_max = d;
                seen_v1 = 1;
            }
            if (d < v1_min)
                v1_min = d;
            if (d > v1_max)
                v1_max = d;
        } else if (grp[i].source_version == 2) {
            if (!seen_v2) {
                v2_min = v2_max = d;
                seen_v2 = 1;
            }
            if (d < v2_min)
                v2_min = d;
            if (d > v2_max)
                v2_max = d;
        }
    }
    if (seen_v1 && seen_v2) {
        int single_same_day = (v1_min == v1_max) && (v2_min == v2_max) &&
                              (v1_min == v2_min);
        cross = !single_same_day;
    }
    if (cross) {
        size_t first_v1 = (size_t)-1, first_v2 = (size_t)-1;
        for (i = 0; i < gn; i++) {
            if (grp[i].source_version == 1 && first_v1 == (size_t)-1)
                first_v1 = i;
            if (grp[i].source_version == 2 && first_v2 == (size_t)-1)
                first_v2 = i;
        }
        if (first_v1 != (size_t)-1 && first_v2 != (size_t)-1) {
            size_t ra = first_v1, rb = first_v2;
            while (parent[ra] != ra)
                ra = parent[ra];
            while (parent[rb] != rb)
                rb = parent[rb];
            if (ra != rb)
                parent[rb] = ra;
        }
    }

    for (i = 0; i < gn; i++) {
        size_t root = i, m, count = 0, best = (size_t)-1;
        while (parent[root] != root)
            root = parent[root];
        if (root != i)
            continue;
        for (m = 0; m < gn; m++) {
            size_t b = m;
            while (parent[b] != b)
                b = parent[b];
            if (b != root)
                continue;
            count++;
            if (best == (size_t)-1 || grp[m].abs_time < grp[best].abs_time ||
                (grp[m].abs_time == grp[best].abs_time &&
                 grp[m].source_page < grp[best].source_page))
                best = m;
        }
        if (count < 2)
            continue;
        if (next_group >= 0xFFFE)
            continue;
        next_group++;
        for (m = 0; m < gn; m++) {
            size_t b = m;
            while (parent[b] != b)
                b = parent[b];
            if (b != root)
                continue;
            grp[m].dup_group = (uint16_t)next_group;
            if (m != best)
                grp[m].flags |= LB_RECF_DUP;
        }
    }
    free(parent);
    return next_group;
}

/* ------------------------------------------------------------------ */

int lb_import_legacy(const lb_import_opts *opt)
{
    int in = -1;
    int rc = 1;
    int archive_fd = -1;
    lb_tmpfile_t sorted = { -1, "" }, final = { -1, "" };
    lb_sorter sorter;
    int sorter_live = 0;
    uint8_t *pagebuf = NULL;
    uint8_t *readbuf = NULL;
    const size_t readbuf_pages = 4096; /* 4 MiB */
    uint64_t readbuf_base = 0;
    size_t readbuf_len = 0;
    uint64_t file_size = 0, nfull = 0, tail = 0, total_pages, p;
    uint64_t prev_declared = 0;
    int have_prev = 0;
    uint64_t nrec = 0;
    lb_diag_list local_diags;
    lb_diag_list *diags = opt->diags ? opt->diags : &local_diags;
    lb_legacy_stats stats;
    struct stat st;
    int damaged = 0;
    damage_log dmg;
    page_writer pw;
    uint8_t *wbuf = NULL;
    uint64_t dup_groups = 0;
    lb_archive_header h;
    uint8_t header_bytes[LB_ARCHIVE_HEADER_SIZE];

    memset(&stats, 0, sizeof(stats));
    memset(&dmg, 0, sizeof(dmg));
    memset(&pw, 0, sizeof(pw));
    dmg.t.fp = NULL;
    pw.idx.fp = NULL;
    if (!opt->legacy_path || !opt->archive_path)
        return 1;
    if (!opt->diags)
        lb_diags_init(&local_diags);

    in = open(opt->legacy_path, O_RDONLY);
    if (in < 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot open %s: %s", opt->legacy_path, strerror(errno));
        goto cleanup;
    }
    if (fstat(in, &st) != 0 || !S_ISREG(st.st_mode)) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "%s is not a regular file", opt->legacy_path);
        goto cleanup;
    }
    file_size = (uint64_t)st.st_size;
    stats.source_size = file_size;
    nfull = file_size / LB_LEGACY_PAGE_SIZE;
    tail = file_size % LB_LEGACY_PAGE_SIZE;
    total_pages = nfull + (tail ? 1 : 0);
    stats.source_pages = total_pages;
    stats.truncation_bytes = tail;
    if (total_pages == 0) {
        lb_diags_add(diags, LB_DIAG_NO_DATA, 1, 0, 0, 0, 0, 0,
                     "legacy book is empty");
        goto cleanup;
    }

    if (lb_sorter_init(&sorter, opt->tmp_dir, LB_SORT_MEMORY_BYTES) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "out of memory for sort buffer");
        goto cleanup;
    }
    sorter_live = 1;
    pagebuf = (uint8_t *)malloc(LB_LEGACY_PAGE_SIZE);
    readbuf = (uint8_t *)malloc(readbuf_pages * LB_LEGACY_PAGE_SIZE);
    if (!pagebuf || !readbuf) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "out of memory for page buffer");
        goto cleanup;
    }
    if (table_open(&dmg.t) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot create damage table: %s", strerror(errno));
        goto cleanup;
    }

    /* ---- pass 1: validate the book, collect records and holes ---- */
    for (p = 0; p < total_pages; p++) {
        uint64_t off = p * LB_LEGACY_PAGE_SIZE;
        size_t avail = (size_t)((off + LB_LEGACY_PAGE_SIZE <= file_size)
                                    ? LB_LEGACY_PAGE_SIZE
                                    : file_size - off);
        lb_legacy_page pg;
        int prc;
        size_t i;

        if (!(off >= readbuf_base && off < readbuf_base + readbuf_len)) {
            size_t want = (size_t)(file_size - off);
            ssize_t n;
            if (want > readbuf_pages * LB_LEGACY_PAGE_SIZE)
                want = readbuf_pages * LB_LEGACY_PAGE_SIZE;
            n = lb_pread_full(in, readbuf, want, off);
            if (n < 0) {
                lb_diags_add(diags, LB_DIAG_IO, 1, off, p + 1, 0, 0, 0,
                             "read failed at byte %llu: %s",
                             (unsigned long long)off, strerror(errno));
                goto cleanup;
            }
            readbuf_base = off;
            readbuf_len = (size_t)n;
        }
        if (readbuf_base + readbuf_len - off < avail) {
            lb_diags_add(diags, LB_DIAG_IO, 1, off, p + 1, 0, 0, 0,
                         "short read at byte %llu", (unsigned long long)off);
            goto cleanup;
        }
        memcpy(pagebuf, readbuf + (size_t)(off - readbuf_base), avail);
        prc = lb_legacy_parse_page(pagebuf, avail, off, &pg, diags);

        if (prc < 0) {
            uint32_t code = (uint32_t)(diags->n ? diags->v[diags->n - 1].code
                                                : LB_DIAG_CHECKSUM);
            damaged = 1;
            stats.bad_pages++;
            if (!opt->tolerant)
                goto cleanup;
            if (dmg_add(&dmg, (uint32_t)(p + 1), (uint32_t)(p + 1), off, code,
                        (uint64_t)avail) != 0)
                goto cleanup;
            /* Even a damaged page may still declare its number; use it to
             * report a hole, but never to fabricate records. */
            if (have_prev && pg.declared_page > prev_declared + 1) {
                uint64_t mf = prev_declared + 1, ml = pg.declared_page - 1;
                if (dmg_add(&dmg, (uint32_t)mf, (uint32_t)ml, off,
                            LB_DIAG_PAGE_GAP, 0) != 0)
                    goto cleanup;
                stats.gap_pages += ml - mf + 1;
                lb_diags_add(diags, LB_DIAG_PAGE_GAP, 0, off, p + 1,
                             pg.declared_page, mf, ml,
                             "declared pages %llu..%llu are missing before "
                             "physical page %llu",
                             (unsigned long long)mf, (unsigned long long)ml,
                             (unsigned long long)(p + 1));
            }
            if (pg.declared_page)
                prev_declared = pg.declared_page;
            have_prev = 1;
            continue;
        }

        if (have_prev) {
            if (pg.declared_page == prev_declared + 1) {
                /* in sequence */
            } else if (pg.declared_page > prev_declared + 1) {
                uint64_t mf = prev_declared + 1, ml = pg.declared_page - 1;
                lb_diags_add(diags, LB_DIAG_PAGE_GAP, 0, off, p + 1,
                             pg.declared_page, mf, ml,
                             "declared pages %llu..%llu are missing between "
                             "physical pages %llu and %llu",
                             (unsigned long long)mf, (unsigned long long)ml,
                             (unsigned long long)p, (unsigned long long)(p + 1));
                damaged = 1;
                stats.gap_pages += ml - mf + 1;
                if (dmg_add(&dmg, (uint32_t)mf, (uint32_t)ml, off,
                            LB_DIAG_PAGE_GAP, 0) != 0)
                    goto cleanup;
                if (!opt->tolerant)
                    goto cleanup;
            } else {
                lb_diags_add(diags, LB_DIAG_PAGE_BACKWARDS, 1, off, p + 1,
                             pg.declared_page, 0, 0,
                             "declared page %llu follows %llu: page order is "
                             "not recoverable at this byte",
                             (unsigned long long)pg.declared_page,
                             (unsigned long long)prev_declared);
                damaged = 1;
                stats.bad_pages++;
                if (!opt->tolerant)
                    goto cleanup;
                if (dmg_add(&dmg, (uint32_t)(p + 1), (uint32_t)(p + 1), off,
                            LB_DIAG_PAGE_BACKWARDS, (uint64_t)avail) != 0)
                    goto cleanup;
                prev_declared = pg.declared_page;
                continue;
            }
        }
        prev_declared = pg.declared_page;
        have_prev = 1;
        stats.good_pages++;

        if (prc == 1) {
            /* The page checksum cannot be verified for a short tail page.
             * Strict mode stops here; salvage mode keeps the records whose
             * own CRCs validate but records the hole at the page end. */
            if (!opt->tolerant)
                goto cleanup;
            if (dmg_add(&dmg, (uint32_t)(p + 1), (uint32_t)(p + 1), off + avail,
                        LB_DIAG_TRUNCATED, (uint64_t)avail) != 0)
                goto cleanup;
            damaged = 1;
        }

        for (i = 0; i < pg.record_count; i++) {
            uint64_t rec_off = off + LB_LEGACY_HEADER_SIZE +
                               (uint64_t)i * pg.rec_size;
            lb_record r;
            if (rec_off + pg.rec_size > off + avail) {
                lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, rec_off, p + 1,
                             pg.declared_page, 0, 0,
                             "record %zu lies past the truncated page end", i);
                damaged = 1;
                if (!opt->tolerant)
                    goto cleanup;
                break;
            }
            if (lb_legacy_decode_record(&pg, (uint32_t)i, rec_off, &r,
                                        diags) != 0) {
                damaged = 1;
                if (!opt->tolerant)
                    goto cleanup;
                continue;
            }
            r.day_index = (uint64_t)lb_floor_div(
                r.abs_time + (int64_t)r.tz_off_min * 60, 86400);
            if (lb_sorter_add(&sorter, &r) != 0) {
                lb_diags_add(diags, LB_DIAG_IO, 1, rec_off, 0, 0, 0, 0,
                             "failed writing sort run: %s", strerror(errno));
                goto cleanup;
            }
            nrec++;
        }
    }

    /* A tail shorter than a header is a hole of its own. */
    if (tail && tail < LB_LEGACY_HEADER_SIZE) {
        if (dmg_add(&dmg, (uint32_t)(nfull + 1), (uint32_t)(nfull + 1),
                    nfull * LB_LEGACY_PAGE_SIZE, LB_DIAG_TRUNCATED, tail) != 0)
            goto cleanup;
        damaged = 1;
    }

    close(in);
    in = -1;

    /* ---- pass 2: canonical sort ---- */
    if (lb_tmpfile_create(opt->tmp_dir, &sorted) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot create sort temp: %s", strerror(errno));
        goto cleanup;
    }
    if (lb_sorter_finish(&sorter, &sorted) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "sort pass failed: %s (errno %d)", strerror(errno), errno);
        goto cleanup;
    }
    lb_sorter_free(&sorter);
    sorter_live = 0;

    /* ---- pass 3: group duplicates, write pages ---- */
    if (lb_tmpfile_create(opt->tmp_dir, &final) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot create output temp: %s", strerror(errno));
        goto cleanup;
    }
    archive_fd = final.fd;
    wbuf = (uint8_t *)malloc(1u << 20);
    if (!wbuf)
        goto cleanup;
    lb_wbuf_init(&pw.w, archive_fd, wbuf, 1u << 20);
    if (table_open(&pw.idx) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot create index table: %s", strerror(errno));
        goto cleanup;
    }
    {
        static const uint8_t zeros[LB_ARCHIVE_HEADER_SIZE];
        if (lb_wbuf_write(&pw.w, zeros, sizeof(zeros)) != 0)
            goto cleanup;
    }

    {
        lb_sorted_reader rd;
        lb_record *grp = NULL;
        size_t gn = 0, gcap = 0;
        uint32_t next_group = 0;
        int have, got;
        emit_ctx ec;

        ec.pw = &pw;
        ec.diags = diags;
        if (lb_sorted_reader_open(&rd, sorted.fd) != 0) {
            lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                         "out of memory for merge reader");
            goto cleanup;
        }
        got = lb_sorted_reader_next(&rd);
        have = got == 1;
        while (have) {
            size_t i;
            uint64_t seg = rd.cur.segment;
            uint32_t raw = rd.cur.raw_local_secs;

            gn = 0;
            for (;;) {
                if (gn == gcap) {
                    size_t nc = gcap ? gcap * 2 : 256;
                    lb_record *ng =
                        (lb_record *)realloc(grp, nc * sizeof(*ng));
                    if (!ng) {
                        lb_sorted_reader_close(&rd);
                        free(grp);
                        goto cleanup;
                    }
                    grp = ng;
                    gcap = nc;
                }
                grp[gn++] = rd.cur;
                got = lb_sorted_reader_next(&rd);
                if (got < 0) {
                    lb_sorted_reader_close(&rd);
                    free(grp);
                    goto cleanup;
                }
                if (got == 0) {
                    have = 0;
                    break;
                }
                if (rd.cur.segment != seg ||
                    rd.cur.raw_local_secs != raw) {
                    have = 1;
                    break;
                }
            }

            next_group = group_duplicates(grp, gn, next_group);

            for (i = 0; i < gn; i++) {
                if (emit_record(&ec, &grp[i]) != 0) {
                    lb_sorted_reader_close(&rd);
                    free(grp);
                    goto cleanup;
                }
            }
        }
        lb_sorted_reader_close(&rd);
        free(grp);
        dup_groups = next_group;
    }

    if (page_flush(&pw) != 0)
        goto cleanup;

    /* ---- finalise: index, damage, footer, header ---- */
    {
        uint64_t index_offset, damage_offset, footer_off;
        uint64_t idx_hash, dmg_hash;
        uint8_t footer[LB_FOOTER_SIZE];

        if (lb_wbuf_align(&pw.w) != 0)
            goto cleanup;
        index_offset = lb_wbuf_tell(&pw.w);
        if (table_flush(&pw.idx) != 0)
            goto cleanup;
        idx_hash = table_hash(&pw.idx);
        {
            int fd = fileno(pw.idx.fp);
            if (copy_fd_to_wbuf(fd, &pw.w) != 0)
                goto cleanup;
        }

        if (lb_wbuf_align(&pw.w) != 0)
            goto cleanup;
        damage_offset = lb_wbuf_tell(&pw.w);
        if (table_flush(&dmg.t) != 0)
            goto cleanup;
        dmg_hash = table_hash(&dmg.t);
        {
            int fd = fileno(dmg.t.fp);
            if (copy_fd_to_wbuf(fd, &pw.w) != 0)
                goto cleanup;
        }

        if (lb_wbuf_align(&pw.w) != 0)
            goto cleanup;
        footer_off = lb_wbuf_tell(&pw.w);

        memset(&h, 0, sizeof(h));
        h.version = 1;
        h.page_size = LB_ARCHIVE_PAGE_SIZE;
        h.record_size = LB_ARCHIVE_REC_SIZE;
        h.flags = damaged ? 1u : 0u;
        h.data_page_count = pw.pages;
        h.record_count = nrec;
        h.index_offset = index_offset;
        h.index_entries = pw.idx.count;
        h.damage_offset = damage_offset;
        h.damage_entries = dmg.t.count;
        h.footer_offset = footer_off;
        h.source_size = file_size;
        h.source_pages = total_pages;
        h.source_pages_good = stats.good_pages;
        h.source_pages_bad = stats.bad_pages;
        h.dup_groups = dup_groups;
        h.created_epoch = (int64_t)lb_now_epoch();

        {
            uint64_t s = ((uint64_t)h.created_epoch << 20) ^
                         ((uint64_t)getpid() << 40) ^ file_size ^ nrec ^
                         0x9E3779B97F4A7C15ull;
            int i;
            s |= 1;
            for (i = 0; i < 2; i++) {
                wr64(h.uuid + i * 8, lb_splitmix64(&s));
            }
        }

        lb_archive_encode_header(header_bytes, &h);
        lb_footer_encode(footer, &h, idx_hash, dmg_hash);

        if (lb_wbuf_flush(&pw.w) != 0)
            goto cleanup;
        if (lb_pwrite_full(archive_fd, header_bytes, sizeof(header_bytes), 0) !=
            0)
            goto cleanup;
        if (lb_pwrite_full(archive_fd, footer, sizeof(footer), footer_off) != 0)
            goto cleanup;
        if (fsync(archive_fd) != 0)
            goto cleanup;
    }

    /* Rename the temp into place. */
    if (rename(final.name, opt->archive_path) != 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot rename archive into place: %s", strerror(errno));
        goto cleanup;
    }
    final.fd = -1;
    final.name[0] = '\0';
    archive_fd = -1;
    fsync_parent_dir(opt->archive_path);

    stats.records = nrec;
    if (opt->stats)
        *opt->stats = stats;
    rc = damaged ? 2 : 0;

cleanup:
    if (in >= 0)
        close(in);
    if (sorter_live)
        lb_sorter_free(&sorter);
    if (pw.idx.fp)
        table_close(&pw.idx);
    if (dmg.t.fp)
        table_close(&dmg.t);
    lb_tmpfile_destroy(&sorted);
    if (final.fd >= 0)
        lb_tmpfile_destroy(&final);
    free(pagebuf);
    free(readbuf);
    free(wbuf);
    if (!opt->diags)
        lb_diags_free(&local_diags);
    return rc;
}
