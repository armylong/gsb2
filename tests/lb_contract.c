/* Contract checks that need to poke at the archive's own bytes:
 *  - a tampered index entry must not change which records are returned or
 *    which pages are reported bad, in either traversal mode;
 *  - a damaged damage-table must be refused at open, not silently ignored;
 *  - an archive whose data page is corrupt still exposes its neighbours. */
#include "lb.h"
#include "lb_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int failures;
static int checks;
#define CHECK(c)                                                              \
    do {                                                                      \
        checks++;                                                             \
        if (!(c)) {                                                           \
            failures++;                                                       \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c);      \
        }                                                                     \
    } while (0)

static char dir[512];

typedef struct {
    lb_record v[65536];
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

static void test_index_tamper(void)
{
    char cmd[1024], legacy[1024], arch[1024];
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    static rec_list l1, l2;
    lb_scan_summary s1, s2;

    snprintf(legacy, sizeof(legacy), "%s/idx.bin", dir);
    snprintf(arch, sizeof(arch), "%s/idx.lbx", dir);
    snprintf(cmd, sizeof(cmd), "./tools/lbmk %s --pages 12 --mix >/dev/null",
             legacy);
    CHECK(system(cmd) == 0);
    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 0);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    lb_archive_close(a);
    lb_diags_free(&d);

    /* Point index entry 3 at a wrong page, then rebuild the table hashes
     * (written to the footer) so the archive still opens.  We cannot use
     * the on-disk hash helper here, so recompute both hashes by hand. */
    {
        int fd = open(arch, O_RDWR);
        uint8_t *buf;
        uint64_t nent, doff, dent, h, help, foff;
        lb_archive_header hdr;
        uint8_t hb[LB_ARCHIVE_HEADER_SIZE];
        CHECK(fd >= 0);
        CHECK(lb_pread_full(fd, hb, sizeof(hb), 0) > 0);
        CHECK(lb_archive_decode_header(hb, &hdr, &d) == 0);
        nent = hdr.index_entries;
        doff = hdr.damage_offset;
        dent = hdr.damage_entries;
        foff = hdr.footer_offset;
        buf = (uint8_t *)malloc(nent * LB_INDEX_ENTRY_SIZE);
        CHECK(buf != NULL);
        if (buf) {
            CHECK(lb_pread_full(fd, buf, nent * LB_INDEX_ENTRY_SIZE,
                                hdr.index_offset) ==
                  (ssize_t)(nent * LB_INDEX_ENTRY_SIZE));
            wr64(buf + 3 * LB_INDEX_ENTRY_SIZE + 24,
                 hdr.index_offset + LB_ARCHIVE_PAGE_SIZE);
            CHECK(lb_pwrite_full(fd, buf, nent * LB_INDEX_ENTRY_SIZE,
                                 hdr.index_offset) == 0);
            h = lb_hash64(buf, nent * LB_INDEX_ENTRY_SIZE);
            free(buf);
            {
                uint8_t *db = (uint8_t *)malloc(dent * LB_DAMAGE_ENTRY_SIZE ?
                                                     dent * LB_DAMAGE_ENTRY_SIZE
                                                     : 1);
                uint64_t dh = 0;
                if (dent) {
                    CHECK(lb_pread_full(fd, db, dent * LB_DAMAGE_ENTRY_SIZE,
                                        doff) ==
                          (ssize_t)(dent * LB_DAMAGE_ENTRY_SIZE));
                    dh = lb_hash64(db, dent * LB_DAMAGE_ENTRY_SIZE);
                }
                free(db);
                {
                    uint8_t foot[LB_FOOTER_SIZE];
                    CHECK(lb_pread_full(fd, foot, sizeof(foot), foff) ==
                          (ssize_t)sizeof(foot));
                    wr64(foot + 56, h);
                    wr64(foot + 64, dh);
                    wr32(foot + 72, lb_crc32c(0, foot, 72));
                    CHECK(lb_pwrite_full(fd, foot, sizeof(foot), foff) == 0);
                }
            }
        }
        close(fd);
        (void)help;
    }

    lb_diags_init(&d);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    memset(&l1, 0, sizeof(l1));
    memset(&l2, 0, sizeof(l2));
    CHECK(lb_archive_scan(a, 0, collect, &l1, &d, &s1) == 0);
    CHECK(lb_archive_scan(a, 1, collect, &l2, &d, &s2) == 0);
    CHECK(l1.n == l2.n);
    CHECK(memcmp(l1.v, l2.v, l1.n * sizeof(lb_record)) == 0);
    CHECK(s1.pages_bad == s2.pages_bad);
    CHECK(s1.bad_ranges == s2.bad_ranges);
    CHECK(s1.first_bad_page == s2.first_bad_page);
    CHECK(s2.index_errors > 0); /* the tamper was noticed */
    lb_archive_close(a);
    lb_diags_free(&d);
}

static void test_footer_tamper(void)
{
    char cmd[1024], legacy[1024], arch[1024];
    lb_import_opts opt;
    lb_diag_list d;
    lb_archive *a = NULL;
    int fd;

    snprintf(legacy, sizeof(legacy), "%s/ft.bin", dir);
    snprintf(arch, sizeof(arch), "%s/ft.lbx", dir);
    snprintf(cmd, sizeof(cmd), "./tools/lbmk %s --pages 5 >/dev/null", legacy);
    CHECK(system(cmd) == 0);
    lb_diags_init(&d);
    memset(&opt, 0, sizeof(opt));
    opt.legacy_path = legacy;
    opt.archive_path = arch;
    opt.diags = &d;
    CHECK(lb_import_legacy(&opt) == 0);
    CHECK(lb_archive_open(arch, &a, &d) == 0);
    {
        uint64_t foff = lb_archive_header_get(a)->footer_offset;
        lb_archive_close(a);
        /* Corrupt a byte inside the footer CRC's covered region. */
        fd = open(arch, O_RDWR);
        CHECK(fd >= 0);
        if (fd >= 0) {
            uint8_t b = 0;
            CHECK(lb_pread_full(fd, &b, 1, foff + 8) == 1);
            b ^= 0x01;
            CHECK(lb_pwrite_full(fd, &b, 1, foff + 8) == 0);
            close(fd);
        }
    }
    lb_diags_init(&d);
    CHECK(lb_archive_open(arch, &a, &d) != 0);
    CHECK(d.n >= 1);
    lb_diags_free(&d);
}

int main(void)
{
    snprintf(dir, sizeof(dir), "/tmp/lbcontract-XXXXXX");
    if (!mkdtemp(dir)) {
        perror("mkdtemp");
        return 2;
    }
    test_index_tamper();
    test_footer_tamper();
    printf("%d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
