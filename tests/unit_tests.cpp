// tests/unit_tests.cpp — invariant and edge-case tests for the review tool.
//
// These assert the properties the task demands, not just "runs without crash":
//   * origin invariance: slope/error bit-identical under any display origin;
//   * split/merge/order invariance: any chunking + any merge order equals
//     a single pass, bit-identically;
//   * verdict correctness on missing / non-finite / constant / coincident /
//     extreme-weight / near-constant-column data;
//   * rolling windows contain only in-window rows and equal a batch over them.
#include "et/engine.hpp"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <functional>
#include <random>
#include <string>
#include <vector>

using namespace et;

static int g_fail = 0;
static int g_pass = 0;

#define CHECK(cond) do { \
    if (cond) { ++g_pass; } \
    else { ++g_fail; std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

static bool bits_equal(double a, double b) {
    if (a == b) return true;                       // handles +0/-0 equality
    return std::memcmp(&a, &b, sizeof(double)) == 0;
}

static std::vector<Record> gen_rows(std::size_t n, std::uint64_t t0,
                                    double slope, double icept, std::uint64_t seed,
                                    bool noise = false) {
    std::mt19937_64 g(seed);
    std::vector<Record> rows;
    rows.reserve(n);
    for (std::size_t i = 0; i < n; ++i) {
        Record r;
        r.t = t0 + static_cast<std::uint64_t>(i);
        double base = icept + slope * static_cast<double>(i);
        if (noise) base += (static_cast<double>(g() % 1000) - 500.0) / 100000.0;
        r.y = base;
        r.w = 1.0;
        rows.push_back(r);
    }
    return rows;
}

// ---- 1. Origin invariance ------------------------------------------------
static void test_origin_invariance() {
    std::uint64_t t0 = 1700000000ull;
    auto rows = gen_rows(2000, t0, 1.75, 5.0, 1, true);
    Engine e;
    for (auto& r : rows) e.add(r);
    Report rep = e.report();

    double s0 = rep.whole.slope, e0 = rep.whole.slope_err;
    // Try several display origins, including "midnight" and "boot" style.
    for (std::uint64_t origin : {0ull, t0, t0 / 86400ull * 86400ull, t0 + 12345ull,
                                 0x8000000000000000ull}) {
        Report rr = e.report(Range{}, origin);
        CHECK(bits_equal(rr.whole.slope, s0));
        CHECK(bits_equal(rr.whole.slope_err, e0));
    }
    // Origin must not affect the *whole* total either.
    Report rr = e.report(Range{}, 0x1234567890ull);
    CHECK(bits_equal(rr.whole.total_weighted, rep.whole.total_weighted));
}

// ---- 2. Split / merge / order invariance ----------------------------------
static void test_split_merge_invariance() {
    std::uint64_t t0 = 1700000000ull;
    auto rows = gen_rows(3000, t0, -2.5, 100.0, 2, true);
    for (auto& r : rows) r.w = 0.25 + static_cast<double>(r.t % 17) / 7.0;

    Engine oneshot;
    for (auto& r : rows) oneshot.add(r);
    Report base = oneshot.report();

    // Chunk into irregular sizes, merge in several orders.
    std::vector<std::size_t> cuts = {0, 1, 5, 50, 777, 1000, 2000, 2500, 3000};
    for (int order = 0; order < 3; ++order) {
        std::vector<Engine> chunks;
        for (std::size_t k = 0; k + 1 < cuts.size(); ++k) {
            Engine e;
            for (std::size_t i = cuts[k]; i < cuts[k + 1]; ++i) e.add(rows[i]);
            chunks.push_back(std::move(e));
        }
        // forward, reverse, or pairwise-merge order
        Engine merged;
        if (order == 0) {
            for (auto& c : chunks) merged.merge(c);
        } else if (order == 1) {
            for (auto it = chunks.rbegin(); it != chunks.rend(); ++it) merged.merge(*it);
        } else {
            // binary-tree style
            std::vector<Engine> level = std::move(chunks);
            while (level.size() > 1) {
                std::vector<Engine> next;
                for (std::size_t i = 0; i + 1 < level.size(); i += 2) {
                    Engine m; m.merge(level[i]); m.merge(level[i + 1]);
                    next.push_back(std::move(m));
                }
                if (level.size() & 1) next.push_back(std::move(level.back()));
                level = std::move(next);
            }
            merged = std::move(level[0]);
        }
        Report r = merged.report();
        CHECK(bits_equal(r.whole.slope, base.whole.slope));
        CHECK(bits_equal(r.whole.slope_err, base.whole.slope_err));
        CHECK(bits_equal(r.whole.total_weighted, base.whole.total_weighted));
        CHECK(r.whole.n == base.whole.n);
        CHECK(bits_equal(r.whole.slope_unweighted, base.whole.slope_unweighted));
    }
}

// ---- 3. Verdict correctness ----------------------------------------------
static void test_verdicts() {
    // missing only
    {
        Engine e;
        for (int i = 0; i < 50; ++i) {
            Record r; r.t = 1000 + i; r.y = std::numeric_limits<double>::quiet_NaN();
            e.add(r);
        }
        Report rep = e.report();
        CHECK(rep.whole.status == TrendStatus::AllMissing);
        CHECK(!rep.whole.determinate);
    }
    // non-finite only
    {
        Engine e;
        for (int i = 0; i < 50; ++i) {
            Record r; r.t = 1000 + i; r.y = (i & 1) ? INFINITY : -INFINITY;
            e.add(r);
        }
        Report rep = e.report();
        CHECK(rep.whole.status == TrendStatus::NonFiniteOnly);
    }
    // constant (proven)
    {
        Engine e;
        for (int i = 0; i < 100; ++i) {
            Record r; r.t = 1000 + i; r.y = 3.25; e.add(r);
        }
        Report rep = e.report();
        CHECK(rep.whole.status == TrendStatus::Constant);
        CHECK(rep.whole.determinate);
        CHECK(rep.whole.slope == 0.0);
    }
    // coincident timestamps
    {
        Engine e;
        for (int i = 0; i < 30; ++i) {
            Record r; r.t = 5; r.y = static_cast<double>(i * i); e.add(r);
        }
        Report rep = e.report();
        CHECK(rep.whole.status == TrendStatus::CoincidentTimes);
        CHECK(!rep.whole.determinate);
    }
    // mixed missing (some usable): trend still determined, counts split
    {
        Engine e;
        for (int i = 0; i < 100; ++i) {
            Record r; r.t = 1000 + i;
            r.y = (i % 5 == 0) ? std::numeric_limits<double>::quiet_NaN() : 2.0 + i;
            e.add(r);
        }
        Report rep = e.report();
        CHECK(rep.whole.status == TrendStatus::Trend);
        CHECK(rep.whole.n_missing == 20);
        CHECK(rep.whole.n_usable == 80);
        // missing must never be reported as "no change"
        CHECK(rep.whole.status != TrendStatus::Constant);
    }
}

// ---- 4. Extreme weights / ill-conditioning -------------------------------
static void test_extreme_weights() {
    std::uint64_t t0 = 1700000000ull;
    // One row carries essentially all the weight -> n_eff <= 2 -> undecidable.
    Engine e;
    for (int i = 0; i < 100; ++i) {
        Record r; r.t = t0 + i; r.y = 10.0 + i; r.w = 1e-300; e.add(r);
    }
    Record heavy; heavy.t = t0 + 50; heavy.y = 999.0; heavy.w = 1e300;
    e.add(heavy);
    Report rep = e.report();
    CHECK(rep.whole.status == TrendStatus::TooFewEffective ||
          rep.whole.status == TrendStatus::IllConditioned);
    CHECK(!rep.whole.determinate);
}

// ---- 5. Rolling windows ---------------------------------------------------
static void test_rolling() {
    std::uint64_t t0 = 1700000000ull;
    auto rows = gen_rows(500, t0, 1.0, 0.0, 5, true);
    std::size_t checked = 0;
    rolling_windows(rows, 10, {}, 0,
                    [&](std::uint64_t lo, const Report& rep) {
        // Independently build the batch over [lo, lo+10) and compare.
        Engine ref;
        for (auto& r : rows) if (r.t >= lo && r.t < lo + 10) ref.add(r);
        Report rr = ref.report();
        CHECK(rep.whole.n == rr.whole.n);
        CHECK(bits_equal(rep.whole.total_weighted, rr.whole.total_weighted));
        if (rep.whole.determinate && rr.whole.determinate) {
            CHECK(bits_equal(rep.whole.slope, rr.whole.slope));
        }
        ++checked;
    });
    CHECK(checked > 0);
}

// ---- 6. Merge invariance of verdicts (missing/constant/coincident) --------
static void test_verdict_merge_invariance() {
    // Constant data split into chunks must still be Constant after merge.
    {
        Engine a, b;
        for (int i = 0; i < 50; ++i) { Record r; r.t = 1000 + i; r.y = 2.5; a.add(r); }
        for (int i = 50; i < 100; ++i) { Record r; r.t = 1000 + i; r.y = 2.5; b.add(r); }
        Engine m; m.merge(a); m.merge(b);
        Report rep = m.report();
        CHECK(rep.whole.status == TrendStatus::Constant);
    }
    // All-missing split into chunks must remain AllMissing.
    {
        Engine a, b;
        for (int i = 0; i < 30; ++i) { Record r; r.t = 1000 + i; r.y = NAN; a.add(r); }
        for (int i = 30; i < 60; ++i) { Record r; r.t = 1000 + i; r.y = NAN; b.add(r); }
        Engine m; m.merge(a); m.merge(b);
        Report rep = m.report();
        CHECK(rep.whole.status == TrendStatus::AllMissing);
        CHECK(rep.whole.n_missing == 60);
    }
    // Coincident timestamps split and re-merged must remain undecidable.
    {
        Engine a, b;
        for (int i = 0; i < 20; ++i) { Record r; r.t = 7; r.y = i; a.add(r); }
        for (int i = 20; i < 40; ++i) { Record r; r.t = 7; r.y = i; b.add(r); }
        Engine m; m.merge(a); m.merge(b);
        Report rep = m.report();
        CHECK(rep.whole.status == TrendStatus::CoincidentTimes);
        CHECK(!rep.whole.determinate);
    }
}

// ---- 7. Bisect merge equals one-shot, bit for bit ------------------------
static void test_bisect_merge() {
    std::uint64_t t0 = 1700000000ull;
    auto rows = gen_rows(999, t0, 0.375, 7.0, 42, true);
    for (auto& r : rows) r.w = 0.5 + (r.t % 4) * 0.5;
    Engine one; for (auto& r : rows) one.add(r);
    Report base = one.report();
    // recursive bisection
    std::function<Engine(size_t, size_t)> build = [&](size_t lo, size_t hi) -> Engine {
        if (hi - lo == 1) { Engine e; e.add(rows[lo]); return e; }
        size_t mid = (lo + hi) / 2;
        Engine l = build(lo, mid), r = build(mid, hi);
        Engine m; m.merge(l); m.merge(r); return m;
    };
    Engine merged = build(0, rows.size());
    Report rep = merged.report();
    CHECK(bits_equal(rep.whole.slope, base.whole.slope));
    CHECK(bits_equal(rep.whole.slope_err, base.whole.slope_err));
    CHECK(bits_equal(rep.whole.total_weighted, base.whole.total_weighted));
}

// ---- 8. Column verdicts --------------------------------------------------
static void test_columns() {
    // exact constant column, ramp column, near-constant column, missing column
    std::vector<ColumnSpec> specs = {{"flat"}, {"ramp"}, {"nearconst"}, {"gone"}};
    Engine e(specs);
    for (int i = 0; i < 40; ++i) {
        Record r; r.t = 1000 + i; r.y = i;
        r.cols = {7.0, 3.0 * i, 1.0 + (i == 0 ? 0.0 : 2.220446049250313e-16),
                  std::numeric_limits<double>::quiet_NaN()};
        e.add(r);
    }
    Report rep = e.report();
    CHECK(rep.columns.size() == 4);
    CHECK(rep.columns[0].status == ColumnStatus::Constant);
    CHECK(rep.columns[0].slope == 0.0);
    CHECK(rep.columns[1].status == ColumnStatus::Varying);
    CHECK(bits_equal(rep.columns[1].slope, 3.0));
    CHECK(rep.columns[2].status == ColumnStatus::Indeterminate);
    CHECK(rep.columns[3].status == ColumnStatus::AllMissing);
}

// ---- 9. Missing != no-change ---------------------------------------------
static void test_missing_vs_nochange() {
    Engine e;
    // 10 real constant values + 90 missing: still Constant (proven)
    for (int i = 0; i < 100; ++i) {
        Record r; r.t = 1000 + i;
        r.y = (i < 10) ? 4.0 : std::numeric_limits<double>::quiet_NaN();
        e.add(r);
    }
    Report rep = e.report();
    CHECK(rep.whole.status == TrendStatus::Constant);
    CHECK(rep.whole.n_missing == 90);
    CHECK(rep.whole.n_usable == 10);

    // all missing: AllMissing, not Constant
    Engine e2;
    for (int i = 0; i < 10; ++i) { Record r; r.t = i; r.y = NAN; e2.add(r); }
    CHECK(e2.report().whole.status == TrendStatus::AllMissing);
}

// ---- 10. Windowed report contains only in-window records -----------------
static void test_window_isolation() {
    // rows with known totals; window must sum exactly the subset in range.
    std::vector<Record> rows;
    for (int i = 0; i < 100; ++i) {
        Record r; r.t = 1000 + i * 5; r.y = static_cast<double>(i); r.w = 1.0;
        rows.push_back(r);
    }
    rolling_windows(rows, 20, {}, 0, [&](std::uint64_t lo, const Report& rep) {
        double expect_total = 0.0; std::uint64_t cnt = 0;
        for (auto& r : rows) if (r.t >= lo && r.t < lo + 20) { expect_total += r.y; ++cnt; }
        CHECK(rep.whole.n == cnt);
        CHECK(bits_equal(rep.whole.total_weighted, expect_total));
    });
}

// ---- 11. Window provenance never shows rows outside the window -----------
static void test_window_provenance() {
    std::vector<Record> rows;
    for (int i = 0; i < 20; ++i) {
        Record r; r.t = 1000 + i * 10;
        r.y = 2.0 * i;
        r.cols = {100.0 + i};
        rows.push_back(r);
    }
    std::vector<ColumnSpec> specs = {{"x"}};
    rolling_windows(rows, 25, specs, 0, [&](std::uint64_t lo, const Report& rep) {
        // expected in-window range
        std::uint64_t exp_first = UINT64_MAX, exp_last = 0;
        double exp_xmin = 1e300, exp_xmax = -1e300;
        for (auto& r : rows) if (r.t >= lo && r.t < lo + 25) {
            exp_first = std::min(exp_first, r.t);
            exp_last = std::max(exp_last, r.t);
            exp_xmin = std::min(exp_xmin, r.cols[0]);
            exp_xmax = std::max(exp_xmax, r.cols[0]);
        }
        CHECK(rep.whole.first_t == exp_first);
        CHECK(rep.whole.last_t == exp_last);
        CHECK(rep.columns.size() == 1);
        CHECK(rep.columns[0].min == exp_xmin);
        CHECK(rep.columns[0].max == exp_xmax);
        CHECK(rep.columns[0].first_t >= lo);
        CHECK(rep.columns[0].last_t < lo + 25);
    });
}

int main() {
    test_origin_invariance();
    test_split_merge_invariance();
    test_verdicts();
    test_extreme_weights();
    test_rolling();
    test_verdict_merge_invariance();
    test_bisect_merge();
    test_columns();
    test_missing_vs_nochange();
    test_window_isolation();
    test_window_provenance();
    std::printf("\n%d passed, %d failed\n", g_pass, g_fail);
    return g_fail ? 1 : 0;
}
