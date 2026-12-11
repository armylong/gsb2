// Development helper: ingest synthetic data, apply corrections and print a
// report at each stage.  Also useful as a minimal C-only example of the ABI.
#include "touledger.h"

#include <cstdio>
#include <cstdlib>
#include <random>
#include <vector>

int main(int argc, char **argv) {
    const int n = argc > 1 ? std::atoi(argv[1]) : 1000;
    const int32_t starts[3] = {0, 8 * 3600, 22 * 3600};
    const int64_t prices[3] = {3000, 7000, 4500};
    std::vector<int64_t> dev_ids(20);
    std::vector<int32_t> dev_cls(20);
    for (int i = 0; i < 20; ++i) {
        dev_ids[i] = i;
        dev_cls[i] = i % 3;
    }
    TLHandle h = tl_create(starts, 3, prices, dev_ids.data(), dev_cls.data(), 20, 2,
                           3, 0);
    if (h == nullptr) {
        std::printf("tl_create failed\n");
        return 1;
    }
    std::mt19937_64 rng(1);
    const int64_t base = 1700000000;
    const int64_t durs[7] = {0, 60, 3600, 7 * 3600, 25 * 3600, 86400, 3 * 86400};
    std::vector<int64_t> ids(n), devs(n), ss(n), es(n), ens(n);
    for (int i = 0; i < n; ++i) {
        const int64_t st = base + static_cast<int64_t>(rng() % (20LL * 86400));
        const int64_t dur = durs[rng() % 7];
        ids[i] = i;
        devs[i] = static_cast<int64_t>(rng() % 20);
        ss[i] = st;
        es[i] = st + dur;
        ens[i] = dur == 0 ? 0 : 1 + static_cast<int64_t>(rng() % 60000);
    }
    std::printf("ingest rc=%lld\n",
                static_cast<long long>(tl_ingest(h, ids.data(), devs.data(),
                                                 ss.data(), es.data(), ens.data(), n)));

    const int m = n / 3;
    std::vector<int64_t> a_ids(m), a_at(m), a_seq(m), a_s(m), a_e(m), a_en(m);
    std::vector<uint8_t> a_has(m);
    for (int i = 0; i < m; ++i) {
        const int kind = static_cast<int>(rng() % 4);
        uint8_t has = 0;
        if (kind == 0) has = 4;
        if (kind == 1) has = 3;
        if (kind == 2) has = 2;
        if (kind == 3) has = 6;
        a_ids[i] = static_cast<int64_t>(rng() % n);
        a_at[i] = static_cast<int64_t>(rng() % 10);
        a_seq[i] = static_cast<int64_t>(rng() % 3);
        a_has[i] = has;
        a_s[i] = has & 1 ? base + static_cast<int64_t>(rng() % (20LL * 86400)) : 0;
        a_e[i] = has & 2 ? base + static_cast<int64_t>(rng() % (22LL * 86400)) : 0;
        a_en[i] = has & 4 ? static_cast<int64_t>(rng() % 300000) : 0;
    }
    std::printf("amend rc=%lld\n",
                static_cast<long long>(tl_amend(h, a_ids.data(), a_at.data(),
                                                a_seq.data(), a_has.data(),
                                                a_s.data(), a_e.data(), a_en.data(),
                                                m)));

    TLReport rep{};
    const int64_t rows = tl_report(h, -1, -1, -1, -1, nullptr, 0, &rep);
    std::printf("report rows=%lld energy=%lld cents=%lld sessions=%lld\n",
                static_cast<long long>(rows),
                static_cast<long long>(rep.total_energy_eu),
                static_cast<long long>(rep.total_amount_cents),
                static_cast<long long>(rep.session_count));
    int64_t outstanding = 0;
    int64_t live = 0;
    tl_outstanding(h, &outstanding, &live);
    std::printf("outstanding=%lld live=%lld\n", static_cast<long long>(outstanding),
                static_cast<long long>(live));
    tl_destroy(h);
    return 0;
}
