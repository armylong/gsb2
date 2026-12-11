// Memory probe: ingest N synthetic sessions and print the process RSS.
#include "touledger.h"

#include <cstdio>
#include <cstdlib>
#include <random>
#include <vector>

#include <sys/resource.h>

static long rss_kb() {
    struct rusage ru {};
    getrusage(RUSAGE_SELF, &ru);
    return ru.ru_maxrss / 1024; // ru_maxrss is bytes on macOS, KiB on Linux
}

int main(int argc, char **argv) {
    const int n = argc > 1 ? std::atoi(argv[1]) : 2000000;
    const int32_t starts[6] = {0, 14400, 28800, 43200, 57600, 72000};
    const int64_t prices[6] = {3000, 3500, 4000, 4500, 5000, 3000};
    std::vector<int64_t> dev_ids(400);
    std::vector<int32_t> dev_cls(400);
    for (int i = 0; i < 400; ++i) {
        dev_ids[i] = 1000 + i;
        dev_cls[i] = i % 6;
    }
    TLHandle h = tl_create(starts, 6, prices, dev_ids.data(), dev_cls.data(), 400, 3,
                           6, 0);
    tl_reserve(h, n);

    std::vector<int64_t> ids(n), devs(n), ss(n), es(n), ens(n);
    std::mt19937_64 rng(7);
    const int64_t base = 1700000000;
    for (int i = 0; i < n; ++i) {
        int64_t st = base + static_cast<int64_t>(rng() % (31LL * 86400));
        int64_t dur = 60 + static_cast<int64_t>(rng() % (2 * 86400));
        ids[i] = i;
        devs[i] = 1000 + static_cast<int64_t>(rng() % 400);
        ss[i] = st;
        es[i] = st + dur;
        ens[i] = 1 + static_cast<int64_t>(rng() % 60000);
    }
    std::printf("after gen: %.1f MB\n", rss_kb() / 1024.0);
    tl_ingest(h, ids.data(), devs.data(), ss.data(), es.data(), ens.data(), n);
    std::printf("after ingest: %.1f MB\n", rss_kb() / 1024.0);
    TLReport rep{};
    tl_report(h, -1, -1, -1, -1, nullptr, 0, &rep);
    std::printf("after report: %.1f MB rows=%lld\n", rss_kb() / 1024.0,
                static_cast<long long>(rep.rows));
    tl_destroy(h);
    return 0;
}
