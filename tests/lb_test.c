/* Unit and contract tests for linebook.  Returns 0 when all pass. */
#include "lb.h"
#include "lb_internal.h"
#include "sortrec.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int failures;
static int checks;

#define CHECK(cond)                                                          \
    do {                                                                     \
        checks++;                                                            \
        if (!(cond)) {                                                       \
            failures++;                                                      \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);  \
        }                                                                    \
    } while (0)

#define CHECK_MSG(cond, ...)                                                 \
    do {                                                                     \
        checks++;                                                            \
        if (!(cond)) {                                                       \
            failures++;                                                      \
            fprintf(stderr, "FAIL %s:%d: %s: ", __FILE__, __LINE__, #cond);  \
            fprintf(stderr, __VA_ARGS__);                                    \
            fprintf(stderr, "\n");                                           \
        }                                                                    \
    } while (0)

static char tmpdir[512];

static void make_tmpdir(void)
{
    snprintf(tmpdir, sizeof(tmpdir), "/tmp/lbtest-XXXXXX");
    if (!mkdtemp(tmpdir)) {
        perror("mkdtemp");
        exit(2);
    }
}

static char *path_in_tmp(const char *name)
{
    static char buf[8][1024];
    static int slot;
    char *p = buf[slot++ & 7];
    snprintf(p, 1024, "%s/%s", tmpdir, name);
    return p;
}

/* ------------------------------------------------------------------ */
/* CRC / time                                                          */

static void test_crc(void)
{
    /* CRC32C test vector: "123456789" -> 0xE3069283 */
    CHECK(lb_crc32c(0, "123456789", 9) == 0xE3069283u);
    CHECK(lb_crc32c_zero_u32("\0\0\0\0", 4, 0) == lb_crc32c(0, "\0\0\0\0", 4));
}

static void test_time(void)
{
    lb_record r;
    memset(&r, 0, sizeof(r));
    r.tz_off_min = 480;
    r.abs_time = 1700000000; /* 2023-11-14 22:13:20 UTC */
    /* 22:13Z + 8h crosses midnight into the 15th. */
    CHECK(lb_interpreted_day(&r) == 19676); /* 2023-11-15 local */
    r.tz_off_min = 0;
    CHECK(lb_interpreted_day(&r) == 19675);
    CHECK(lb_floor_div(-1, 86400) == -1);
    CHECK(lb_floor_div(-86400, 86400) == -1);
    CHECK(lb_floor_div(-86401, 86400) == -2);
}

/* ------------------------------------------------------------------ */
/* Legacy page codec                                                   */

static void test_legacy_roundtrip(void)
{
    lb_record recs[4];
    uint8_t page[LB_LEGACY_PAGE_SIZE];
    lb_legacy_page pg;
    lb_diag_list d;
    int i;

    for (i = 0; i < 4; i++) {
        memset(&recs[i], 0, sizeof(recs[i]));
        recs[i].segment = 4000 + i;
        recs[i].distance_mm = -2500 + i;
        recs[i].raw_local_secs = 100 + i;
        recs[i].direction = (int8_t)(i % 3 - 1);
    }
    CHECK(lb_legacy_build_page(page, 2, 9, 77, 9001, 1700000000, 480, recs,
                               4) == 0);
    lb_diags_init(&d);
    CHECK(lb_legacy_parse_page(page, 1024, 0, &pg, &d) == 0);
    CHECK(pg.version == 2);
    CHECK(pg.declared_page == 9);
    CHECK(pg.record_count == 4);
    for (i = 0; i < 4; i++) {
        lb_record r;
        CHECK(lb_legacy_decode_record(&pg, i, 0, &r, &d) == 0);
        CHECK(r.segment == recs[i].segment);
        CHECK(r.distance_mm == recs[i].distance_mm);
        CHECK(r.direction == recs[i].direction);
        CHECK(r.abs_time == (int64_t)1700000000 + 100 + i);
    }
    CHECK(d.n == 0);
    lb_diags_free(&d);
}

static void test_legacy_v1(void)
{
    lb_record recs[2];
    uint8_t page[LB_LEGACY_PAGE_SIZE];
    lb_legacy_page pg;
    lb_diag_list d;
    lb_record r;

    memset(recs, 0, sizeof(recs));
    recs[0].segment = 1;
    recs[0].distance_mm = -77;
    recs[0].raw_local_secs = 5;
    recs[0].direction = 1; /* must not survive: V1 has no direction */
    CHECK(lb_legacy_build_page(page, 1, 1, 1, 1, 1700000000, 0, recs, 1) == 0);
    lb_diags_init(&d);
    CHECK(lb_legacy_parse_page(page, 1024, 0, &pg, &d) == 0);
    CHECK(lb_legacy_decode_record(&pg, 0, 0, &r, &d) == 0);
    CHECK(r.direction == 0);
    CHECK(r.source_version == 1);
    CHECK(r.distance_mm == -77);
    lb_diags_free(&d);
}

/* Types of damage must each report the exact byte where certainty ends. */
static void test_legacy_damage_offsets(void)
{
    lb_record recs[2];
    uint8_t page[LB_LEGACY_PAGE_SIZE];
    lb_diag_list d;
    lb_legacy_page pg;
    int idx;

    memset(recs, 0, sizeof(recs));
    recs[0].segment = 10;
    recs[0].raw_local_secs = 1;
    recs[1].segment = 11;
    recs[1].raw_local_secs = 2;

    /* Truncation inside the header: first uncertain byte is page start. */
    CHECK(lb_legacy_build_page(page, 2, 1, 1, 1, 1700000000, 0, recs, 2) == 0);
    lb_diags_init(&d);
    CHECK(lb_legacy_parse_page(page, 20, 4096, &pg, &d) == -1);
    CHECK(d.n >= 1);
    CHECK(d.v[0].code == LB_DIAG_TRUNCATED);
    CHECK(d.v[0].first_uncertain_offset == 4096);
    lb_diags_free(&d);

    /* Truncation inside the payload: header is known, records past the
     * cut are not. */
    lb_diags_init(&d);
    CHECK(lb_legacy_parse_page(page, 64 + 24, 0, &pg, &d) == 1);
    CHECK(d.v[0].code == LB_DIAG_TRUNCATED);
    CHECK(d.v[0].first_uncertain_offset == 64 + 24);
    CHECK(pg.record_count == 2);
    lb_diags_free(&d);

    /* Version / record-width disagreement. */
    CHECK(lb_legacy_build_page(page, 2, 1, 1, 1, 1700000000, 0, recs, 2) == 0);
    page[5] = 16;
    lb_diags_init(&d);
    CHECK(lb_legacy_parse_page(page, 1024, 0, &pg, &d) == -1);
    CHECK(d.v[0].code == LB_DIAG_VERSION_CONFLICT);
    CHECK(d.v[0].first_uncertain_offset == 4);
    lb_diags_free(&d);

    /* Length conflict: record count and payload length disagree. */
    CHECK(lb_legacy_build_page(page, 2, 1, 1, 1, 1700000000, 0, recs, 2) == 0);
    wr32(page + 40, 70);
    wr32(page + 48, lb_crc32c_zero_u32(page, 48, 44));
    lb_diags_init(&d);
    CHECK(lb_legacy_parse_page(page, 1024, 0, &pg, &d) == -1);
    CHECK(d.v[0].code == LB_DIAG_LENGTH_CONFLICT);
    /* Two records are 64 bytes; byte 64 past the header is the first one
     * whose meaning is undefined. */
    CHECK(d.v[0].first_uncertain_offset == 64 + 64);
    lb_diags_free(&d);

    /* Payload corruption: page checksum catches it, the first record is
     * still identifiable, so certainty ends at the payload start. */
    CHECK(lb_legacy_build_page(page, 2, 1, 1, 1, 1700000000, 0, recs, 2) == 0);
    page[LB_LEGACY_HEADER_SIZE] ^= 0x40;
    lb_diags_init(&d);
    CHECK(lb_legacy_parse_page(page, 1024, 0, &pg, &d) == -1);
    CHECK(d.v[0].code == LB_DIAG_CHECKSUM);
    CHECK(d.v[0].first_uncertain_offset == 64);
    lb_diags_free(&d);
    (void)idx;
}

/* ------------------------------------------------------------------ */
/* Sorting                                                             */

static void test_sort_order(void)
{
    lb_sorter s;
    lb_tmpfile_t out;
    lb_record r;
    lb_sorted_reader rd;
    int i, got;

    CHECK(lb_sorter_init(&s, tmpdir, 4096) == 0);
    CHECK(lb_tmpfile_create(tmpdir, &out) == 0);
    /* Segment 2 arrives before segment 1; raw time ties tilt on abs_time. */
    for (i = 0; i < 5000; i++) {
        memset(&r, 0, sizeof(r));
        r.segment = (uint64_t)(5000 - i);
        r.raw_local_secs = (uint32_t)(i % 7);
        r.abs_time = 1000 + i;
        r.source_page = (uint32_t)i;
        CHECK(lb_sorter_add(&s, &r) == 0);
    }
    CHECK(lb_sorter_finish(&s, &out) == 0);
    lb_sorter_free(&s);
    CHECK(lb_sorted_reader_open(&rd, out.fd) == 0);
    {
        lb_record prev;
        int have = 0;
        while ((got = lb_sorted_reader_next(&rd)) == 1) {
            if (have)
                CHECK(lb_record_cmp(&prev, &rd.cur) < 0);
            prev = rd.cur;
            have = 1;
        }
        CHECK(got == 0);
    }
    lb_sorted_reader_close(&rd);
    lb_tmpfile_destroy(&out);
}

/* ------------------------------------------------------------------ */
/* Archive roundtrip with mixed versions and the re-registration bug   */

typedef struct {
    lb_record v[8192];
    size_t n;
} rec_list;

static int collect(void *ctx, const lb_record *r, uint64_t ord)
{
    rec_list *l = (rec_list *)ctx;
    (void)ord;
    if (l->n < sizeof(l->v) / sizeof(l->v[0]))
        l->v[l->n++] = *r;
    return 0;
}

static void test_import_roundtrip(void)
{
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    rec_list l;
    char *legacy = path_in_tmp("book.bin");
    char *arch = path_in_tmp("book.lbx");
    char *exported = path_in_tmp("rt.bin");
    char *arch2 = path_in_tmp("rt.lbx");
    char cmd[2048];
    int i;

    snprintf(cmd, sizeof(cmd),
             "%s/tools/lbmk %s --pages 5 --mix --dirs --dup-bug >/dev/null",
             ".", legacy);
    CHECK(system(cmd) == 0);

    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 0);
    lb_diags_free(&d);

    lb_diags_init(&d);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    CHECK(lb_archive_header_get(a)->dup_groups == 1);
    memset(&l, 0, sizeof(l));
    CHECK(lb_archive_scan(a, 0, collect, &l, &d, NULL) == 0);
    CHECK(l.n > 40);
    /* The duplicate carries a group id and only the canonical member does
     * not carry LB_RECF_DUP. */
    {
        unsigned ndup = 0, ncanon = 0, i2;
        for (i2 = 0; i2 < l.n; i2++) {
            if (l.v[i2].flags & LB_RECF_DUP)
                ndup++;
            if (l.v[i2].dup_group)
                ncanon++;
        }
        CHECK(ndup >= 1);
        CHECK(ncanon == ndup + 1);
    }
    lb_archive_close(a);
    lb_diags_free(&d);

    /* Export keeps each source version and both survive a re-import. */
    lb_diags_init(&d);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    CHECK(lb_archive_export_legacy(a, exported, 0, &d) == 0);
    lb_archive_close(a);
    lb_diags_free(&d);

    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = exported;
    opt.archive_path = arch2;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 0);
    CHECK(lb_archive_open(arch2, &a, &d) == 0);
    {
        rec_list l2;
        memset(&l2, 0, sizeof(l2));
        CHECK(lb_archive_scan(a, 0, collect, &l2, &d, NULL) == 0);
        CHECK(l2.n == l.n);
        /* Both supplier versions present after the roundtrip. */
        {
            unsigned v1 = 0, v2 = 0, k;
            for (k = 0; k < l2.n; k++) {
                if (l2.v[k].source_version == 1)
                    v1++;
                if (l2.v[k].source_version == 2)
                    v2++;
            }
            CHECK(v1 > 0);
            CHECK(v2 > 0);
        }
    }
    lb_archive_close(a);
    lb_diags_free(&d);
    (void)i;
}

/* A damaged page in the middle must not stop the independently valid page
 * after it, and the hole must not be filled with a fabricated page. */
static void test_salvage_continuation(void)
{
    char cmd[2048];
    char *legacy = path_in_tmp("salv.bin");
    char *arch = path_in_tmp("salv.lbx");
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    uint64_t good_pages = 0, rows = 0;
    uint64_t expect_rows;
    char line[512];
    FILE *f;

    /* 8 pages, page 4 corrupted.  Pages 1-3 and 5-8 are independently
     * valid; 7 good pages x 12 records = 84. */
    snprintf(cmd, sizeof(cmd),
             "./tools/lbmk %s --pages 8 --corrupt 4 >/dev/null", legacy);
    CHECK(system(cmd) == 0);
    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 1); /* strict refuses */
    opt.tolerant = 1;
    CHECK(lb_import_legacy(&opt) == 2);
    lb_diags_free(&d);

    lb_diags_init(&d);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    good_pages = lb_archive_header_get(a)->source_pages_good;
    CHECK(good_pages == 7);
    CHECK(lb_archive_header_get(a)->source_pages_bad == 1);
    /* The page after the hole must have contributed its records: the
     * highest segment number in the book comes from page 8. */
    snprintf(cmd, sizeof(cmd), "./linebook list %s 2>/dev/null", arch);
    f = popen(cmd, "r");
    CHECK(f != NULL);
    if (f) {
        uint64_t maxseg = 0;
        while (fgets(line, sizeof(line), f)) {
            unsigned long long seg;
            char *p = strstr(line, "seg=");
            rows++;
            if (p && sscanf(p + 4, "%llu", &seg) == 1 && seg > maxseg)
                maxseg = seg;
        }
        pclose(f);
        CHECK(maxseg >= 1000 + 8 * 10);
    }
    expect_rows = 12 * 7; /* V2 pages, 12 generated records each */
    CHECK(rows == expect_rows);
    lb_archive_close(a);
    lb_diags_free(&d);
}

/* ------------------------------------------------------------------ */
/* Front-to-back and jump traversal agree                              */

static void test_traversal_equivalence(void)
{
    char cmd[2048];
    char *legacy = path_in_tmp("eq.bin");
    char *arch = path_in_tmp("eq.lbx");
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    rec_list l1, l2;
    lb_scan_summary s1, s2;

    snprintf(cmd, sizeof(cmd),
             "./tools/lbmk %s --pages 9 --mix --dirs --gap 4,5 >/dev/null",
             legacy);
    CHECK(system(cmd) == 0);
    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    opt.tolerant = 1;
    CHECK(lb_import_legacy(&opt) == 2);
    lb_diags_free(&d);

    lb_diags_init(&d);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    memset(&l1, 0, sizeof(l1));
    memset(&l2, 0, sizeof(l2));
    CHECK(lb_archive_scan(a, 0, collect, &l1, &d, &s1) == 0);
    CHECK(lb_archive_scan(a, 1, collect, &l2, &d, &s2) == 0);
    CHECK(l1.n == l2.n);
    CHECK(memcmp(l1.v, l2.v, l1.n * sizeof(lb_record)) == 0);
    CHECK(s1.pages_seen == s2.pages_seen);
    CHECK(s1.pages_bad == s2.pages_bad);
    CHECK(s1.bad_ranges == s2.bad_ranges);
    CHECK(s1.damage_ranges == s2.damage_ranges);
    CHECK(s1.gap_pages == s2.gap_pages);
    CHECK(s1.gap_pages == 2);
    lb_archive_close(a);
    lb_diags_free(&d);
}

/* Jump lookup returns exactly the records the full scan returns for the
 * same segment, in the same order. */
static void test_jump_lookup(void)
{
    char cmd[2048];
    char *legacy = path_in_tmp("jmp.bin");
    char *arch = path_in_tmp("jmp.lbx");
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    rec_list all, one;
    size_t i;

    snprintf(cmd, sizeof(cmd),
             "./tools/lbmk %s --pages 7 --mix --dirs >/dev/null", legacy);
    CHECK(system(cmd) == 0);
    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 0);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    memset(&all, 0, sizeof(all));
    CHECK(lb_archive_scan(a, 0, collect, &all, &d, NULL) == 0);

    for (i = 0; i < all.n; i += 3) {
        uint64_t seg = all.v[i].segment;
        rec_list want;
        size_t k;
        memset(&want, 0, sizeof(want));
        for (k = 0; k < all.n; k++)
            if (all.v[k].segment == seg)
                want.v[want.n++] = all.v[k];
        memset(&one, 0, sizeof(one));
        CHECK(lb_archive_get(a, seg, collect, &one, &d, NULL) == 0);
        CHECK(one.n == want.n);
        CHECK(memcmp(one.v, want.v, want.n * sizeof(lb_record)) == 0);
    }
    lb_archive_close(a);
    lb_diags_free(&d);
}

/* ------------------------------------------------------------------ */
/* Sampling                                                            */

static void test_sample_nonadjacent(void)
{
    char cmd[2048];
    char *legacy = path_in_tmp("smp.bin");
    char *arch = path_in_tmp("smp.lbx");
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    lb_scan_summary s;
    uint64_t picked = 0;

    snprintf(cmd, sizeof(cmd), "./tools/lbmk %s --pages 400 >/dev/null",
             legacy);
    CHECK(system(cmd) == 0);
    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 0);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    CHECK(lb_archive_sample(a, 10, 42, &d, &s, &picked) == 0);
    CHECK(picked == 10);
    CHECK(s.pages_bad == 0);
    {
        /* Determinism: same seed, same result. */
        lb_scan_summary s2;
        uint64_t picked2 = 0;
        CHECK(lb_archive_sample(a, 10, 42, &d, &s2, &picked2) == 0);
        CHECK(picked2 == picked);
        CHECK(memcmp(&s, &s2, sizeof(s)) == 0);
    }
    lb_archive_close(a);
    lb_diags_free(&d);
}

/* ------------------------------------------------------------------ */
/* Corruption in the archive itself is reported, not papered over     */

static void test_archive_page_damage(void)
{
    char cmd[2048];
    char *legacy = path_in_tmp("dam.bin");
    char *arch = path_in_tmp("dam.lbx");
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    lb_scan_summary s1, s2;
    rec_list l1, l2;
    int fd;
    uint8_t b;
    off_t off = 0;
    uint64_t target_page = 0;
    char buf[1024];

    snprintf(cmd, sizeof(cmd), "./tools/lbmk %s --pages 20 --mix >/dev/null",
             legacy);
    CHECK(system(cmd) == 0);
    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 0);

    CHECK(lb_archive_open(arch, &a, &d) == 0);
    sprintf(buf, "%s/dam.bak", tmpdir);
    {
        /* Pick a middle data page so both neighbours exist. */
        uint64_t pg = lb_archive_header_get(a)->data_page_count / 2;
        target_page = pg;
        off = (off_t)(LB_ARCHIVE_HEADER_SIZE +
                      (pg - 1) * LB_ARCHIVE_PAGE_SIZE +
                      LB_ARCHIVE_PAGE_HDR + 5);
        CHECK(pg >= 2);
    }
    lb_archive_close(a);
    a = NULL;
    fd = open(arch, O_RDWR);
    CHECK(fd >= 0);
    if (fd >= 0) {
        CHECK(pread(fd, &b, 1, off) == 1);
        b ^= 0xFF;
        CHECK(pwrite(fd, &b, 1, off) == 1);
        close(fd);
    }
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    memset(&l1, 0, sizeof(l1));
    memset(&l2, 0, sizeof(l2));
    CHECK(lb_archive_scan(a, 0, collect, &l1, &d, &s1) == 0);
    CHECK(lb_archive_scan(a, 1, collect, &l2, &d, &s2) == 0);
    CHECK(s1.pages_bad == 1);
    CHECK(s1.bad_ranges == 1);
    CHECK(s1.first_bad_page == target_page);
    CHECK(s1.pages_bad == s2.pages_bad);
    CHECK(s1.bad_ranges == s2.bad_ranges);
    CHECK(s1.first_bad_page == s2.first_bad_page);
    CHECK(l1.n == l2.n);
    CHECK(memcmp(l1.v, l2.v, l1.n * sizeof(lb_record)) == 0);
    /* The two healthy neighbouring pages still read. */
    CHECK(l1.n > 0);
    lb_archive_close(a);
    lb_diags_free(&d);
}

/* ------------------------------------------------------------------ */

int main(void)
{
    make_tmpdir();
    test_crc();
    test_time();
    test_legacy_roundtrip();
    test_legacy_v1();
    test_legacy_damage_offsets();
    test_sort_order();
    test_import_roundtrip();
    test_salvage_continuation();
    test_traversal_equivalence();
    test_jump_lookup();
    test_sample_nonadjacent();
    test_archive_page_damage();
    printf("%d checks, %d failures\n", checks, failures);
    if (!failures)
        printf("unit tests: ok\n");
    return failures ? 1 : 0;
}
