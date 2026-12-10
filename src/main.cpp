// windstat 命令行入口。
//
// 用法：
//   windstat selftest
//   windstat benchmark [--records N] [--window N] [--every N] [--verify]
//   windstat stats    file.csv [--unit deg|rad|grad|turn]
//                     [--origin-offset DEG] [--no-header] [--recheck]
//                     [--tol R]
//   windstat rolling  file.csv --window N [--every N]
//                     [--unit ...] [--origin-offset DEG] [--no-header]
//                     [--verify] [--tol R]
//   file.csv 写成 - 表示标准输入。
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

#include "benchmark.hpp"
#include "io.hpp"
#include "selftest.hpp"
#include "windstat.hpp"

using namespace windstat;

namespace {

struct Args {
    std::string command;
    std::string file;
    std::string unit = "deg";
    double origin_offset = 0.0;
    long window = -1;
    long every = -1;
    long records = 1'000'000;
    double tol = kDefaultRelTol;
    bool no_header = false;
    bool recheck = false;
    bool verify = false;
};

[[noreturn]] void usage() {
    std::cerr
        << "usage:\n"
        << "  windstat selftest\n"
        << "  windstat benchmark [--records N] [--window N] [--every N] "
           "[--verify]\n"
        << "  windstat stats   FILE [-] [--unit deg|rad|grad|turn]\n"
        << "                   [--origin-offset DEG] [--no-header] "
           "[--recheck] [--tol R]\n"
        << "  windstat rolling FILE [-] --window N [--every N]\n"
        << "                   [--unit deg|rad|grad|turn] "
           "[--origin-offset DEG] [--no-header] [--verify] [--tol R]\n";
    std::exit(2);
}

bool match(const char* a, const char* b) { return std::strcmp(a, b) == 0; }

long need_long(const char* s) {
    char* end = nullptr;
    long v = std::strtol(s, &end, 10);
    if (end == s || *end != '\0' || v <= 0) {
        std::cerr << "expected positive integer, got: " << s << '\n';
        std::exit(2);
    }
    return v;
}

double need_double(const char* s) {
    char* end = nullptr;
    double v = std::strtod(s, &end);
    if (end == s || *end != '\0') {
        std::cerr << "expected number, got: " << s << '\n';
        std::exit(2);
    }
    return v;
}

Args parse_args(int argc, char** argv) {
    if (argc < 2) usage();
    Args a;
    a.command = argv[1];
    int i = 2;
    auto take = [&](const char* name) -> const char* {
        if (i + 1 >= argc) {
            std::cerr << name << " requires a value\n";
            std::exit(2);
        }
        return argv[++i];
    };
    for (; i < argc; ++i) {
        const char* k = argv[i];
        if (match(k, "--unit"))
            a.unit = take(k);
        else if (match(k, "--origin-offset"))
            a.origin_offset = need_double(take(k));
        else if (match(k, "--window"))
            a.window = need_long(take(k));
        else if (match(k, "--every"))
            a.every = need_long(take(k));
        else if (match(k, "--records"))
            a.records = need_long(take(k));
        else if (match(k, "--tol"))
            a.tol = need_double(take(k));
        else if (match(k, "--no-header"))
            a.no_header = true;
        else if (match(k, "--recheck"))
            a.recheck = true;
        else if (match(k, "--verify"))
            a.verify = true;
        else if (k[0] != '-' || match(k, "-"))
            a.file = k;
        else {
            std::cerr << "unknown option: " << k << '\n';
            usage();
        }
    }
    return a;
}

std::vector<InputRecord> load(const std::string& path,
                              const ParseOptions& po, ParseReport& rp,
                              std::istream* shared_in = nullptr) {
    std::ifstream fs;
    std::istream* in = shared_in;
    if (!shared_in) {
        if (path == "-") {
            in = &std::cin;
        } else {
            fs.open(path);
            if (!fs) {
                std::cerr << "cannot open " << path << '\n';
                std::exit(1);
            }
            in = &fs;
        }
    }
    std::vector<InputRecord> recs;
    rp = parse_csv(*in, po, recs);
    return recs;
}

// 同坐标系两份结果（如增量和 vs 窗口原始读数重算）：分量必须直接一致。
bool same_components(const Stats& a, const Stats& b) {
    if (a.n_valid != b.n_valid || a.n_missing != b.n_missing ||
        a.n_undefined != b.n_undefined)
        return false;
    double scale = 1.0 + std::fabs(a.weight_sum);
    if (std::fabs(a.s - b.s) > 1e-10 * scale) return false;
    if (std::fabs(a.c - b.c) > 1e-10 * scale) return false;
    if (std::fabs(a.weight_sum - b.weight_sum) > 1e-10 * scale) return false;
    return true;
}

// 起算角旋转只改变坐标系：权重、集中程度 R、计数、状态是旋转不变量；
// sin/cos 分量本身会整体旋转，不能直接比较（方向由调用方按平移量单独比）。
bool rotation_invariants_match(const Stats& a, const Stats& b, double tol) {
    if (a.n_valid != b.n_valid || a.n_missing != b.n_missing ||
        a.n_undefined != b.n_undefined)
        return false;
    if (a.direction_defined(tol) != b.direction_defined(tol)) return false;
    double scale = 1.0 + std::fabs(a.weight_sum);
    if (std::fabs(a.weight_sum - b.weight_sum) > 1e-10 * scale) return false;
    if (std::fabs(a.concentration() - b.concentration()) > 1e-10)
        return false;
    return true;
}

int cmd_stats(const Args& a) {
    ParseOptions po;
    po.unit = parse_unit(a.unit);
    po.origin_offset_deg = a.origin_offset;
    po.has_header = !a.no_header;

    ParseReport rp;
    std::vector<InputRecord> recs = load(a.file, po, rp);
    if (rp.bad_rows)
        std::cerr << "warning: skipped " << rp.bad_rows << " bad row(s)\n";

    PeriodMap groups = group_by_period(recs, po);

    // 复核：起算角平移 90° 后从原读数重算，方向应只差平移量；
    // 其余统计量（权重、分量模长、计数）必须完全一致。
    PeriodMap ref_groups;
    if (a.recheck) {
        ParseOptions po2 = po;
        po2.origin_offset_deg = po.origin_offset_deg + 90.0;
        ref_groups = group_by_period(recs, po2);
    }

    PrintOptions pp;
    pp.rel_tol = a.tol;
    pp.show_ref = a.recheck;
    print_period_header(std::cout);
    if (a.recheck)
        std::cout << ",ref_direction_deg,ref_concentration,ref_weight_sum,"
                     "ref_n_valid,ref_n_missing,ref_n_undefined";
    std::cout << '\n';

    bool all_ok = true;
    for (auto& [period, acc] : groups) {
        Stats st = acc.snapshot();
        Stats* ref = nullptr;
        Stats ref_snap;
        if (a.recheck) {
            auto it = ref_groups.find(period);
            if (it != ref_groups.end()) {
                ref_snap = it->second.snapshot();
                ref = &ref_snap;
            }
        }
        print_period_row(std::cout, period, st, ref, pp);

        if (a.recheck) {
            auto it = ref_groups.find(period);
            if (it == ref_groups.end() ||
                !rotation_invariants_match(st, it->second.snapshot(),
                                           a.tol)) {
                all_ok = false;
            }
            if (st.direction_defined(a.tol) &&
                it != ref_groups.end() &&
                it->second.snapshot().direction_defined(a.tol)) {
                double shifted =
                    wrap360(st.direction_deg(a.tol) + 90.0);
                if (circular_distance_deg(
                        shifted, it->second.snapshot().direction_deg(a.tol)) >
                    1e-10)
                    all_ok = false;
            }
        }
    }

    if (a.recheck)
        std::cerr << "recheck (origin +90 deg from raw readings): "
                  << (all_ok ? "OK" : "MISMATCH") << '\n';
    return all_ok ? 0 : 1;
}

int cmd_rolling(const Args& a) {
    if (a.window <= 0) {
        std::cerr << "rolling requires --window N\n";
        std::exit(2);
    }
    long every = a.every > 0 ? a.every : a.window;

    ParseOptions po;
    po.unit = parse_unit(a.unit);
    po.origin_offset_deg = a.origin_offset;
    po.has_header = !a.no_header;

    ParseReport rp;
    std::vector<InputRecord> recs = load(a.file, po, rp);
    if (rp.bad_rows)
        std::cerr << "warning: skipped " << rp.bad_rows << " bad row(s)\n";

    // 复核：同样平移 90° 重跑一遍滚动窗口。
    ParseOptions po2 = po;
    po2.origin_offset_deg = po.origin_offset_deg + 90.0;

    RollingWindow win(static_cast<std::size_t>(a.window));
    RollingWindow ref_win(static_cast<std::size_t>(a.window));

    PrintOptions pp;
    pp.rel_tol = a.tol;
    pp.show_ref = a.verify;
    print_rolling_header(std::cout);
    if (a.verify)
        std::cout << ",ref_direction_deg,ref_concentration,ref_weight_sum";
    std::cout << '\n';

    bool all_ok = true;
    long report_idx = 0;
    for (std::size_t i = 0; i < recs.size(); ++i) {
        const InputRecord& r = recs[i];
        if (r.kind == Kind::Valid) {
            win.push_valid(effective_angle_deg(r, po), r.weight);
            if (a.verify)
                ref_win.push_valid(effective_angle_deg(r, po2), r.weight);
        } else {
            win.push(r.kind);
            if (a.verify) ref_win.push(r.kind);
        }

        if ((i + 1) % static_cast<std::size_t>(every) == 0) {
            ++report_idx;
            std::size_t start =
                (i + 1 >= static_cast<std::size_t>(a.window))
                    ? (i + 1 - static_cast<std::size_t>(a.window))
                    : 0;
            Stats st = win.stats();
            Stats rebuilt = win.recompute();  // 从窗口原读数重算
            Stats* ref = nullptr;
            Stats ref_snap;
            if (a.verify) {
                ref_snap = ref_win.stats();
                ref = &ref_snap;
                if (!same_components(st, rebuilt)) all_ok = false;
                if (!rotation_invariants_match(st, ref_snap, a.tol))
                    all_ok = false;
                if (st.direction_defined(a.tol) &&
                    ref_snap.direction_defined(a.tol)) {
                    double shifted =
                        wrap360(st.direction_deg(a.tol) + 90.0);
                    if (circular_distance_deg(
                            shifted, ref_snap.direction_deg(a.tol)) > 1e-10)
                        all_ok = false;
                }
            }
            print_rolling_row(std::cout, report_idx, start, i + 1, st, ref,
                              pp);
        }
    }

    if (a.verify)
        std::cerr << "rolling verify (window recompute + origin +90): "
                  << (all_ok ? "OK" : "MISMATCH") << '\n';
    return all_ok ? 0 : 1;
}

}  // namespace

int main(int argc, char** argv) {
    Args a = parse_args(argc, argv);

    if (a.command == "selftest") return run_selftests();

    if (a.command == "benchmark") {
        BenchConfig cfg;
        cfg.n_records = a.records;
        cfg.window_capacity =
            a.window > 0 ? static_cast<std::size_t>(a.window) : 200'000;
        cfg.report_every = a.every > 0 ? a.every : 100'000;
        cfg.check_each_report = a.verify;
        return run_benchmark(cfg);
    }

    if (a.command == "stats") return cmd_stats(a);
    if (a.command == "rolling") return cmd_rolling(a);

    usage();
}
