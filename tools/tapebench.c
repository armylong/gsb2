/* tapebench.c — measure random-access and streaming costs.
 *
 *   tapebench <archive> <seg> [reps]
 *
 * Prints time and peak RSS delta for opening the index and reading one
 * segment.  Used to demonstrate that an arbitrary segment of a >1GB
 * archive can be read without decoding from the start, and that memory
 * stays bounded.
 */
#include "tape.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/resource.h>

static long rss_kb(void)
{
    struct rusage ru;
    getrusage(RUSAGE_SELF, &ru);
#ifdef __APPLE__
    return ru.ru_maxrss / 1024;
#else
    return ru.ru_maxrss;
#endif
}

static double now_s(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

int main(int argc, char **argv)
{
    if (argc < 3) {
        fprintf(stderr, "usage: tapebench <archive> <seg> [reps]\n");
        return 2;
    }
    const char *path = argv[1];
    uint32_t seg = (uint32_t)strtoul(argv[2], NULL, 10);
    int reps = argc >= 4 ? atoi(argv[3]) : 1;
    if (reps < 1)
        reps = 1;
    long before = rss_kb();
    double t0 = now_s();
    for (int i = 0; i < reps; i++) {
        TapeIndex *idx = NULL;
        TapeStatus st = tape_index_open(path, &idx);
        if (st != TAPE_OK) {
            fprintf(stderr, "index: %s\n", tape_status_str(st));
            return 1;
        }
        TapeArchive *a = NULL;
        st = tape_index_read_segment(idx, seg, 1, &a);
        if (st != TAPE_OK) {
            fprintf(stderr, "read: %s\n", tape_status_str(st));
            tape_index_close(idx);
            return 1;
        }
        if (i == 0) {
            TapeInfo in;
            tape_info(a, &in);
            printf("SEGMENTS\t%u\nSERIALS\t%u\tBYTES\t%llu\n",
                   tape_index_segments(idx), in.serial_count,
                   (unsigned long long)in.data_bits / 8);
        }
        if (argc >= 5 && !strcmp(argv[4], "quiet")) {
            /* no-op */
        }
        tape_free(a);
        tape_index_close(idx);
    }
    double dt = now_s() - t0;
    long after = rss_kb();
    printf("BENCH\tseg=%u\treps=%d\ttime_ms=%.3f\tpeak_rss_delta_kb=%ld\n", seg,
           reps, dt * 1000.0, after - before);
    return 0;
}
