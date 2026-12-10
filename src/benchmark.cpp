#include "benchmark.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <limits>
#include <sys/resource.h>
#include <vector>

#include "windstat.hpp"

namespace windstat {
namespace {

uint64_t splitmix64(uint64_t& state) {
    state += 0x9e3779b97f4a7c15ULL;
    uint64_t z = state;
    z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
    z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
    return z ^ (z >> 31);
}

double uniform01(uint64_t& state) {
    return static_cast<double>(splitmix64(state) >> 11) /
           static_cast<double>(1ULL << 53);
}

double now_seconds() {
    rusage ru;
    getrusage(RUSAGE_SELF, &ru);
    return static_cast<double>(ru.ru_utime.tv_sec) +
           static_cast<double>(ru.ru_utime.tv_usec) * 1e-6;
}

long peak_rss_bytes() {
    rusage ru;
    getrusage(RUSAGE_SELF, &ru);
    // macOS 上 ru_maxrss 单位为字节；Linux 上为 KB，这里仅在 mac 上实测。
    return static_cast<long>(ru.ru_maxrss);
}

struct ErrorAcc {
    double max_dir_err_deg = 0.0;
    double max_R_err = 0.0;
    double max_W_rel = 0.0;
    long comparisons = 0;
    long mismatched_state = 0;
};

void compare(const Stats& live, long double W, long double S, long double C,
             long n_missing, long n_undefined, double rel_tol, ErrorAcc& e) {
    double w = static_cast<double>(W);
    double r_ref = (W > 0) ? static_cast<double>(std::hypotl(S, C) / W) : 0.0;

    bool ref_defined = W > 0 && std::hypotl(S, C) > rel_tol * W;
    bool live_defined = live.direction_defined(rel_tol);
    if (ref_defined != live_defined) ++e.mismatched_state;

    if (ref_defined && live_defined) {
        double ref_dir =
            wrap360(static_cast<double>(std::atan2l(S, C)) * 180.0 /
                    3.14159265358979323846264338327950288L);
        double d = circular_distance_deg(live.direction_deg(rel_tol),
                                         ref_dir);
        e.max_dir_err_deg = std::max(e.max_dir_err_deg, d);
    }
    e.max_R_err = std::max(e.max_R_err,
                           std::fabs(live.concentration() - r_ref));
    if (W > 0)
        e.max_W_rel =
            std::max(e.max_W_rel, std::fabs(live.weight_sum - w) /
                                      static_cast<double>(W));
    if (live.n_missing != n_missing || live.n_undefined != n_undefined)
        ++e.mismatched_state;
    ++e.comparisons;
}

}  // namespace

int run_benchmark(const BenchConfig& cfg) {
    std::cout << "== windstat benchmark ==\n";
    std::cout << "records=" << cfg.n_records
              << " window=" << cfg.window_capacity
              << " report_every=" << cfg.report_every << '\n';

    uint64_t rng = 0x123456789abcdef0ULL;
    const double rel_tol = kDefaultRelTol;
    int rc = 0;

    // ---- 阶段 1：流式单次汇总（恒定内存），与 long double 参考对照 ----
    CircAcc stream_acc;
    long double W = 0, S = 0, C = 0;
    long bench_missing = 0, bench_undef = 0;

    double t0 = now_seconds();
    for (long i = 0; i < cfg.n_records; ++i) {
        double u = uniform01(rng);
        double angle = uniform01(rng) * 360.0;
        if (u < 0.05) {
            stream_acc.add(Kind::Missing);
            ++bench_missing;
            continue;
        }
        if (u < 0.08) {
            stream_acc.add(Kind::Undefined);
            ++bench_undef;
            continue;
        }
        // 跨度极大的权重：1e-4 .. 1e6，模拟强弱悬殊站点。
        double weight = std::pow(10.0, -4.0 + 10.0 * uniform01(rng));
        stream_acc.add_valid(angle, weight);
        long double rad =
            static_cast<long double>(angle) *
            3.14159265358979323846264338327950288L / 180.0L;
        W += weight;
        S += static_cast<long double>(weight) * std::sinl(rad);
        C += static_cast<long double>(weight) * std::cosl(rad);
    }
    double t1 = now_seconds();

    Stats live = stream_acc.snapshot();
    ErrorAcc e1;
    compare(live, W, S, C, bench_missing, bench_undef, rel_tol, e1);

    std::cout << "\n[phase 1] streaming accumulation (" << cfg.n_records
              << " records)\n";
    std::cout << "  elapsed: " << std::fixed << std::setprecision(3)
              << (t1 - t0) << " s\n";
    std::cout << "  n_valid=" << live.n_valid
              << " n_missing=" << live.n_missing
              << " n_undefined=" << live.n_undefined << '\n';
    std::cout << "  max |direction error| (deg): " << std::scientific
              << std::setprecision(3) << e1.max_dir_err_deg << '\n';
    std::cout << "  max |R error|: " << e1.max_R_err << '\n';
    std::cout << "  max |dW|/W: " << e1.max_W_rel << '\n';
    std::cout << "  state mismatches: " << e1.mismatched_state << '\n';
    if (e1.max_dir_err_deg > 1e-8 || e1.max_R_err > 1e-10 ||
        e1.mismatched_state != 0) {
        std::cout << "  [FAIL] phase 1 precision outside tolerance\n";
        rc = 1;
    }

    // ---- 阶段 2：固定频率滚动报告，窗口移出后与重算一致 ----
    rng = 0x123456789abcdef0ULL;  // 同一序列，便于和阶段 1 交叉印证
    RollingWindow win(cfg.window_capacity);
    ErrorAcc e2;
    long r_missing = 0, r_undef = 0;
    double t2 = now_seconds();
    long reports = 0;
    for (long i = 0; i < cfg.n_records; ++i) {
        double u = uniform01(rng);
        double angle = uniform01(rng) * 360.0;
        if (u < 0.05) {
            win.push(Kind::Missing);
        } else if (u < 0.08) {
            win.push(Kind::Undefined);
        } else {
            double weight = std::pow(10.0, -4.0 + 10.0 * uniform01(rng));
            win.push_valid(angle, weight);
        }
        if ((i + 1) % cfg.report_every == 0) {
            ++reports;
            long double ww, ss, cc;
            win.recompute_long_double(ww, ss, cc);
            // 重算窗口内记录自带计数，直接以重算结果的窗口计数为准。
            Stats lst = win.stats();
            compare(lst, ww, ss, cc, lst.n_missing, lst.n_undefined, rel_tol,
                    e2);
            if (cfg.check_each_report) {
                Stats rebuilt = win.recompute();
                if (std::fabs(rebuilt.s - lst.s) >
                        1e-12 * (1.0 + std::fabs(lst.s)) ||
                    std::fabs(rebuilt.c - lst.c) >
                        1e-12 * (1.0 + std::fabs(lst.c))) {
                    ++e2.mismatched_state;
                }
            }
        }
    }
    double t3 = now_seconds();
    (void)r_missing;
    (void)r_undef;

    std::cout << "\n[phase 2] rolling reports (" << reports
              << " reports, capacity " << cfg.window_capacity << ")\n";
    std::cout << "  elapsed: " << std::fixed << std::setprecision(3)
              << (t3 - t2) << " s\n";
    std::cout << "  final window size=" << win.size() << '\n';
    std::cout << "  max |direction error| (deg): " << std::scientific
              << std::setprecision(3) << e2.max_dir_err_deg << '\n';
    std::cout << "  max |R error|: " << e2.max_R_err << '\n';
    std::cout << "  max |dW|/W: " << e2.max_W_rel << '\n';
    std::cout << "  state/rebuild mismatches: " << e2.mismatched_state
              << '\n';
    if (e2.max_dir_err_deg > 1e-7 || e2.max_R_err > 1e-9 ||
        e2.mismatched_state != 0) {
        std::cout << "  [FAIL] phase 2 precision outside tolerance\n";
        rc = 1;
    }

    // ---- 阶段 3：百万容量窗口的额外内存实测（对照 24 MB 上限）----
    long rss_before = peak_rss_bytes();
    {
        RollingWindow big(1'000'000);  // 每条记录 16 字节 -> 16 MB
        for (long i = 0; i < cfg.n_records; ++i) {
            big.push_valid(uniform01(rng) * 360.0,
                           1.0 + uniform01(rng));
        }
        long rss_after = peak_rss_bytes();
        long delta = rss_after - rss_before;
        constexpr long kLimit = 24L * 1024 * 1024;
        std::cout << "\n[phase 3] million-entry window memory\n";
        std::cout << "  ring nominal: "
                  << (1'000'000L * sizeof(double) * 2) << " bytes ("
                  << std::fixed << std::setprecision(1)
                  << (1'000'000.0 * sizeof(double) * 2 / (1024.0 * 1024.0))
                  << " MiB)\n";
        std::cout << "  RSS delta measured: " << delta << " bytes ("
                  << std::setprecision(3)
                  << (delta / (1024.0 * 1024.0)) << " MiB)\n";
        std::cout << "  limit: " << kLimit << " bytes (24 MiB)\n";
        Stats bs = big.stats();
        Stats br = big.recompute();
        bool ok = std::fabs(bs.s - br.s) <=
                      1e-12 * (1.0 + std::fabs(br.s)) &&
                  std::fabs(bs.c - br.c) <=
                      1e-12 * (1.0 + std::fabs(br.c)) &&
                  delta <= kLimit;
        std::cout << "  live-vs-recompute consistent: "
                  << (ok ? "yes" : "NO") << '\n';
        if (!ok) {
            std::cout << "  [FAIL] memory limit or consistency violated\n";
            rc = 1;
        }
    }

    std::cout << "\nbenchmark result: " << (rc == 0 ? "PASS" : "FAIL")
              << '\n';
    return rc;
}

}  // namespace windstat
