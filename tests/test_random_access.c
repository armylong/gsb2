/* test_random_access.c — segment index + bounded-memory random access.
 *
 * Builds an archive with segments large enough to force the streaming
 * decoder, verifies random per-segment reads match a full decode, and
 * checks that three concurrent reads stay within the 48MB budget.
 */
#include "tape.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <pthread.h>
#include <sys/resource.h>
#include <sys/stat.h>

static int g_fail = 0;
#define CHECK(c)                                                             \
    do {                                                                     \
        if (!(c)) {                                                          \
            printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c);              \
            g_fail++;                                                        \
        }                                                                    \
    } while (0)

static const char *g_arc;

/* Process peak RSS in KB (Darwin: bytes). */
static long peak_rss_kb(void)
{
    struct rusage ru;
    if (getrusage(RUSAGE_SELF, &ru) != 0)
        return -1;
#ifdef __APPLE__
    return ru.ru_maxrss / 1024;
#else
    return ru.ru_maxrss;
#endif
}

#include "../tools/spec.h"

typedef struct {
    uint32_t seg;
    int ok;
    uint32_t serials;
} JobFin;

static void *worker_real(void *arg)
{
    JobFin *j = (JobFin *)arg;
    TapeIndex *idx = NULL;
    if (tape_index_open(g_arc, &idx) != TAPE_OK)
        return NULL;
    TapeArchive *a = NULL;
    TapeStatus st = tape_index_read_segment(idx, j->seg, 1, &a);
    if (st == TAPE_OK && a) {
        TapeInfo in;
        tape_info(a, &in);
        j->serials = in.serial_count;
        j->ok = 1;
        tape_free(a);
    }
    tape_index_close(idx);
    return NULL;
}



int main(void)
{
    g_fail = 0;
    char dir[] = "/tmp/tape_ra_XXXXXX";
    if (!mkdtemp(dir))
        return 2;
    char arc[256];
    snprintf(arc, sizeof arc, "%s/big.bin", dir);
    g_arc = arc;

    /* 40 segments x 1MB payload = ~40MB, with 4 different generations. */
    long seg_bytes = 1024 * 1024;
    long count = 40;
    char countbuf[16], sizebuf[16];
    snprintf(countbuf, sizeof countbuf, "%ld", count);
    snprintf(sizebuf, sizeof sizebuf, "%ld", seg_bytes);
    char *big_argv[] = {"big", dir, countbuf, sizebuf, NULL};
    CHECK(spec_big(5, big_argv) == 0);

    /* --- header-only index --- */
    TapeIndex *idx = NULL;
    CHECK(tape_index_open(arc, &idx) == TAPE_OK);
    CHECK(tape_index_segments(idx) == (uint32_t)count);
    /* file size matches on-disk size */
    struct stat st;
    CHECK(stat(arc, &st) == 0);
    CHECK(tape_index_file_size(idx) == (uint64_t)st.st_size);

    /* --- full decode for reference --- */
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    TapeArchive *full = NULL;
    CHECK(tape_load_file(arc, &ro, &full) == TAPE_OK);
    TapeInfo fi;
    tape_info(full, &fi);

    /* --- random segment reads agree with the full decode --- */
    uint32_t probes[] = {0, 1, 7, 13, 26, 39};
    for (size_t i = 0; i < sizeof probes / sizeof probes[0]; i++) {
        TapeArchive *a = NULL;
        uint32_t s = probes[i];
        CHECK(tape_index_read_segment(idx, s, 1, &a) == TAPE_OK);
        CHECK(a != NULL);
        /* count serials in full decode for this segment */
        uint32_t expect = 0;
        for (uint32_t k = 0; k < fi.serial_count; k++) {
            TapeSerial ts;
            tape_serial_at(full, k, &ts);
            if (ts.segment_index == s)
                expect++;
        }
        TapeInfo si;
        tape_info(a, &si);
        CHECK(si.serial_count == expect);
        /* first serial matches byte offset */
        TapeSerial x, y;
        uint32_t first_in_seg = UINT32_MAX;
        for (uint32_t k = 0; k < fi.serial_count; k++) {
            tape_serial_at(full, k, &y);
            if (y.segment_index == s) {
                first_in_seg = k;
                break;
            }
        }
        if (expect) {
            CHECK(first_in_seg != UINT32_MAX);
            tape_serial_at(full, first_in_seg, &y);
            CHECK(tape_serial_at(a, 0, &x) == 1);
            CHECK(!strcmp(x.serial, y.serial));
            CHECK(x.file_offset == y.file_offset);
            CHECK(x.bits.start_bit == y.bits.start_bit);
        }
        tape_free(a);
    }
    /* out-of-range segment must be a clean error, not a crash */
    TapeArchive *z = (TapeArchive *)0x1;
    CHECK(tape_index_read_segment(idx, (uint32_t)count, 1, &z) ==
          TAPE_ERR_RANGE);
    CHECK(z == NULL);
    tape_index_close(idx);
    tape_free(full);

    /* --- three concurrent reads: peak extra RSS under 48MB --- */
    long before = peak_rss_kb();
    pthread_t th[3];
    JobFin jobs[3];
    for (int i = 0; i < 3; i++) {
        jobs[i].seg = (uint32_t)(3 + i * 11);
        pthread_create(&th[i], NULL, worker_real, &jobs[i]);
    }
    for (int i = 0; i < 3; i++)
        pthread_join(th[i], NULL);
    long after = peak_rss_kb();
    for (int i = 0; i < 3; i++)
        CHECK(jobs[i].ok == 1);
    /* Allow a 48MB ceiling measured against the pre-read high-water mark.
     * ru_maxrss is a high-water mark, so `after - before` is the true added
     * peak if this run is the first to grow it. */
    long delta = after - before;
    printf("RSS before=%ldKB after=%ldKB delta=%ldKB\n", before, after, delta);
    CHECK(delta < 48 * 1024);

    printf(g_fail ? "RA TESTS FAILED: %d\n" : "RA TESTS PASSED\n", g_fail);
    return g_fail ? 1 : 0;
}
