/* Memory ceiling check: sampling 10 non-adjacent pages of a large archive
 * must add no more than 24 MiB over the process baseline. */
#include "lb.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(int argc, char **argv)
{
    const char *path;
    uint64_t base, after, peak;
    lb_archive *a = NULL;
    lb_diag_list d;
    lb_scan_summary s;
    uint64_t picked = 0;

    if (argc < 2) {
        fprintf(stderr, "usage: %s archive.lbx [count]\n", argv[0]);
        return 2;
    }
    path = argv[1];
    lb_diags_init(&d);
    base = lb_rss_bytes();
    if (lb_archive_open(path, &a, &d) != 0) {
        fprintf(stderr, "open failed\n");
        return 1;
    }
    if (lb_archive_sample(a, argc > 2 ? strtoull(argv[2], NULL, 10) : 10, 7,
                          &d, &s, &picked) != 0) {
        fprintf(stderr, "sample failed\n");
        lb_archive_close(a);
        return 1;
    }
    after = lb_rss_bytes();
    peak = after > base ? after - base : 0;
    printf("baseline=%llu after=%llu delta=%llu pages_sampled=%llu\n",
           (unsigned long long)base, (unsigned long long)after,
           (unsigned long long)peak, (unsigned long long)picked);
    lb_archive_close(a);
    if (peak > 24ull * 1024 * 1024) {
        fprintf(stderr, "memory budget exceeded: %llu bytes\n",
                (unsigned long long)peak);
        return 1;
    }
    return 0;
}
