#include "selftest.hpp"

#include <cmath>
#include <iostream>
#include <random>
#include <sstream>
#include <vector>

#include "io.hpp"
#include "windstat.hpp"

namespace windstat {
namespace {

int g_failures = 0;
int g_checks = 0;

void check_true(const char* name, bool ok, const std::string& detail = "") {
    ++g_checks;
    if (!ok) {
        ++g_failures;
        std::cout << "[FAIL] " << name;
        if (!detail.empty()) std::cout << " -- " << detail;
        std::cout << '\n';
    }
}

void check_near(const char* name, double got, double expected, double tol) {
    bool ok = std::fabs(got - expected) <= tol;
    std::ostringstream d;
    d << "got=" << got << " expected=" << expected << " tol=" << tol;
    check_true(name, ok, d.str());
}

void check_dir(const char* name, double got_deg, double expected_deg,
               double tol_deg) {
    double d = circular_distance_deg(got_deg, expected_deg);
    check_near(name, d, 0.0, tol_deg);
}

// 用 long double 独立计算一份参考结果。
Stats reference_stats(const std::vector<std::pair<double, double>>& samples) {
    long double W = 0, S = 0, C = 0;
    for (auto [ang, w] : samples) {
        long double rad = static_cast<long double>(ang) * 3.14159265358979323846264338327950288L / 180.0L;
        W += w;
        S += w * std::sinl(rad);
        C += w * std::cosl(rad);
    }
    Stats st;
    st.n_valid = static_cast<long>(samples.size());
    st.weight_sum = static_cast<double>(W);
    st.s = static_cast<double>(S);
    st.c = static_cast<double>(C);
    return st;
}

// T1：一半落在 0° 两侧（350°/10°），平均方向必须是 0° 而不是 180°。
void test_wrap_around() {
    CircAcc acc;
    acc.add_valid(350.0, 1.0);
    acc.add_valid(10.0, 1.0);
    Stats st = acc.snapshot();
    check_true("T1 state OK", st.direction_defined());
    check_dir("T1 mean direction 0 deg", st.direction_deg(), 0.0, 1e-12);
    check_near("T1 concentration cos(10)", st.concentration(),
               std::cos(10.0 * 3.14159265358979323846 / 180.0), 1e-15);
    check_near("T1 n_valid", static_cast<double>(st.n_valid), 2.0, 0.0);
}

// T2：等权重正对向（90 vs 270），完全抵消 → 无法确定方向。
void test_exact_cancel() {
    CircAcc acc;
    acc.add_valid(90.0, 1.0);
    acc.add_valid(270.0, 1.0);
    Stats st = acc.snapshot();
    check_true("T2 undefined", !st.direction_defined());
    check_true("T2 label UNDEFINED",
               std::string(state_label(st)) == "UNDEFINED");
    check_near("T2 R=0", st.concentration(), 0.0, 1e-15);
}

// T3：几乎抵消但有极小的不平衡权重，方向仍可分辨且偏向小权重一侧。
void test_near_cancel() {
    CircAcc acc;
    acc.add_valid(90.0, 1.0);
    acc.add_valid(270.0, 1.0);
    acc.add_valid(0.0, 1e-11);
    Stats st = acc.snapshot();
    check_true("T3 still defined", st.direction_defined());
    check_dir("T3 direction 0 deg", st.direction_deg(), 0.0, 1e-10);
    check_near("T3 R ~ 5e-12", st.concentration(), 1e-11 / 2.0, 1e-12);
}

// T4：极不平衡权重，大权重站点的方向必须压倒小权重站点。
void test_extreme_weights() {
    CircAcc acc;
    acc.add_valid(45.0, 1e12);
    acc.add_valid(200.0, 1.0);
    Stats st = acc.snapshot();
    check_dir("T4 direction stays at 45 deg", st.direction_deg(), 45.0,
              1e-9);
    check_near("T4 R ~ 1", st.concentration(), 1.0, 1e-9);

    Stats ref = reference_stats({{45.0, 1e12}, {200.0, 1.0}});
    check_dir("T4 matches long-double reference", st.direction_deg(),
              ref.direction_deg(), 1e-10);
}

// T5：缺测与无法定向分别计数，均不参与矢量合成。
void test_missing_vs_undefined() {
    CircAcc acc;
    acc.add(Kind::Missing);
    acc.add(Kind::Missing);
    acc.add(Kind::Undefined);
    acc.add_valid(180.0, 2.0);
    Stats st = acc.snapshot();
    check_near("T5 n_missing", static_cast<double>(st.n_missing), 2.0, 0.0);
    check_near("T5 n_undefined", static_cast<double>(st.n_undefined), 1.0, 0.0);
    check_near("T5 n_valid", static_cast<double>(st.n_valid), 1.0, 0.0);
    check_dir("T5 only valid drives direction", st.direction_deg(), 180.0,
              1e-12);
    check_true("T5 all-missing is MISSING", [] {
        CircAcc a;
        a.add(Kind::Missing);
        return std::string(state_label(a.snapshot())) == "MISSING";
    }());
    check_true("T5 empty is EMPTY", [] {
        CircAcc a;
        return std::string(state_label(a.snapshot())) == "EMPTY";
    }());
}

// T6：不同喂入顺序、分段合并与一次性汇总结果一致。
void test_order_independence() {
    std::vector<std::pair<double, double>> samples;
    std::mt19937 rng(42);
    std::uniform_real_distribution<double> ang(0.0, 360.0);
    std::uniform_real_distribution<double> wgt(0.001, 1000.0);
    for (int i = 0; i < 1000; ++i)
        samples.emplace_back(ang(rng), wgt(rng));

    auto build = [&](const std::vector<int>& order) {
        CircAcc acc;
        for (int i : order) acc.add_valid(samples[i].first, samples[i].second);
        return acc.snapshot();
    };

    std::vector<int> seq, rev, perm;
    for (int i = 0; i < 1000; ++i) {
        seq.push_back(i);
        rev.push_back(999 - i);
        perm.push_back(i);
    }
    std::shuffle(perm.begin(), perm.end(), rng);

    Stats a = build(seq), b = build(rev), c = build(perm);

    // 分段后再合并。
    CircAcc half1, half2;
    for (int i = 0; i < 500; ++i)
        half1.add_valid(samples[i].first, samples[i].second);
    for (int i = 500; i < 1000; ++i)
        half2.add_valid(samples[i].first, samples[i].second);
    half1.merge(half2);
    Stats d = half1.snapshot();

    Stats ref = reference_stats(samples);
    double tol = 1e-10 * ref.weight_sum;
    for (const Stats* st : {&a, &b, &c, &d}) {
        check_near("T6 W stable across order/merge", st->weight_sum,
                   ref.weight_sum, tol);
        check_near("T6 S stable across order/merge", st->s, ref.s, tol);
        check_near("T6 C stable across order/merge", st->c, ref.c, tol);
    }
}

// T7：单位变换与起算角平移。
void test_units_and_origin() {
    auto one = [](Unit u, double raw, double offset) {
        ParseOptions po;
        po.unit = u;
        po.origin_offset_deg = offset;
        InputRecord r;
        r.raw_angle = raw;
        r.kind = Kind::Valid;
        CircAcc acc;
        acc.add_valid(effective_angle_deg(r, po), 1.0);
        return acc.snapshot().direction_deg();
    };
    // 注意：double 装不下完整 π 字面量（会舍入到略大于 π），用 π/2 表示 90°。
    check_dir("T7 rad pi/2 -> 90",
              one(Unit::Rad, 3.14159265358979323846 / 2.0, 0), 90.0, 1e-12);
    check_dir("T7 turn 0.25 -> 90", one(Unit::Turn, 0.25, 0), 90.0, 1e-12);
    check_dir("T7 grad 100 -> 90", one(Unit::Grad, 100.0, 0), 90.0, 1e-12);
    check_dir("T7 deg 90 + origin 180 -> 270",
              one(Unit::Deg, 90.0, 180.0), 270.0, 1e-12);
    check_dir("T7 deg 350 + origin 20 wraps to 10",
              one(Unit::Deg, 350.0, 20.0), 10.0, 1e-12);
}

// T8：滚动窗口的增量结果、原始读数重算、long double 参考三者一致，
// 且最旧记录移出后窗口语义正确。
void test_rolling() {
    RollingWindow win(4);
    const double seq[] = {10, 20, 30, 40};
    for (double a : seq) win.push_valid(a, 1.0);
    Stats live = win.stats();
    Stats rebuilt = win.recompute();
    Stats ref = reference_stats({{10, 1}, {20, 1}, {30, 1}, {40, 1}});
    check_near("T8 live W", live.weight_sum, 4.0, 1e-15);
    check_near("T8 rebuilt matches ref S", rebuilt.s, ref.s, 1e-14);
    check_near("T8 rebuilt matches ref C", rebuilt.c, ref.c, 1e-14);
    check_dir("T8 mean 25 deg", live.direction_deg(), 25.0, 1e-10);

    // 第五条进入，10 被移出，窗口应为 {20,30,40,50}。
    win.push_valid(50.0, 1.0);
    check_true("T8 size stays 4", win.size() == 4);
    Stats live2 = win.stats();
    Stats rebuilt2 = win.recompute();
    Stats ref2 = reference_stats({{20, 1}, {30, 1}, {40, 1}, {50, 1}});
    check_near("T8 evicted live vs rebuilt S", live2.s, rebuilt2.s, 1e-14);
    check_near("T8 evicted live vs rebuilt C", live2.c, rebuilt2.c, 1e-14);
    check_near("T8 evicted vs reference S", live2.s, ref2.s, 1e-14);
    check_dir("T8 evicted mean 35 deg", live2.direction_deg(), 35.0, 1e-10);

    long double W, S, C;
    win.recompute_long_double(W, S, C);
    check_near("T8 long-double W", static_cast<double>(W), 4.0, 1e-15);

    // 缺测/无法定向记录进出窗口时计数正确。
    RollingWindow win2(2);
    win2.push(Kind::Missing);
    win2.push(Kind::Undefined);
    win2.push_valid(60.0, 1.0);  // 缺测被移出
    Stats st2 = win2.stats();
    check_near("T8 missing evicted", static_cast<double>(st2.n_missing), 0.0,
               0.0);
    check_near("T8 undefined retained",
               static_cast<double>(st2.n_undefined), 1.0, 0.0);
    check_near("T8 valid count", static_cast<double>(st2.n_valid), 1.0, 0.0);
    check_dir("T8 valid direction 60", st2.direction_deg(), 60.0, 1e-12);
}

// T9：四个正方位等权重 → 矢量和为零。
void test_cardinal_cancel() {
    CircAcc acc;
    for (double a : {0.0, 90.0, 180.0, 270.0}) acc.add_valid(a, 1.0);
    check_true("T9 undefined", !acc.snapshot().direction_defined());
}

// T10：CSV 解析（表头/无表头/状态词/缺测标记）。
void test_csv_parse() {
    const char* with_header =
        "period,angle,weight,status\n"
        "1,350,1,1\n"
        "1,10,1,true\n"
        "2,90,1,0\n"
        "3,NA,1,\n"
        "4,45,0,1\n";
    std::stringstream ss1(with_header);
    std::vector<InputRecord> recs;
    ParseOptions po;
    ParseReport rp = parse_csv(ss1, po, recs);
    check_near("T10 rows parsed", static_cast<double>(rp.rows), 5.0, 0.0);
    check_near("T10 period1 valid",
               static_cast<double>(recs[0].kind == Kind::Valid &&
                                   recs[1].kind == Kind::Valid),
               1.0, 0.0);
    check_true("T10 status 0 -> undefined",
               recs[2].kind == Kind::Undefined);
    check_true("T10 NA angle -> missing", recs[3].kind == Kind::Missing);
    check_true("T10 zero weight -> undefined",
               recs[4].kind == Kind::Undefined);

    const char* no_header = "7,120,2.5\n7,240,2.5\n";
    std::stringstream ss2(no_header);
    std::vector<InputRecord> recs2;
    ParseOptions po2;
    po2.has_header = false;
    parse_csv(ss2, po2, recs2);
    check_near("T10 headerless count", static_cast<double>(recs2.size()), 2.0,
               0.0);
    check_near("T10 headerless period",
               static_cast<double>(recs2[0].period), 7.0, 0.0);
    check_near("T10 headerless weight", recs2[0].weight, 2.5, 1e-15);

    PeriodMap groups = group_by_period(recs, po);
    Stats g1 = groups[1].snapshot();
    check_dir("T10 grouped wrap mean 0", g1.direction_deg(), 0.0, 1e-12);
}

// T11：补偿求和 —— 越过 2^53 后朴素累加会丢掉一批 1.0，Neumaier 保留补偿。
// （单个 2e16+1 在 double 里本就不可表示，故用可判定的反复累加场景。）
void test_compensated_sum() {
    CircAcc acc;
    acc.add_valid(0.0, 1e16);  // 大基数先入累加器
    double naive = 1e16;       // 与累加器同一量级起点
    for (int i = 0; i < 1000; ++i) {
        acc.add_valid(0.0, 1.0);  // sin0=0, cos0=1，权重直接进 W
        naive += 1.0;
    }
    Stats st = acc.snapshot();
    double expected = 1e16 + 1000.0;  // 该量级下仍可表示
    check_near("T11 Neumaier preserves repeated +1", st.weight_sum, expected,
               1e-8);
    check_true("T11 naive double loses increments",
               std::fabs(naive - expected) > std::fabs(st.weight_sum -
                                                        expected));
}

// T12：换一个起算角重算，方向只差一个平移量（用原读数复核）。
void test_origin_recheck() {
    std::vector<InputRecord> recs;
    for (double a : {10.0, 20.0, 30.0, 350.0}) {
        InputRecord r;
        r.period = 1;
        r.raw_angle = a;
        r.weight = 1.0;
        r.kind = Kind::Valid;
        recs.push_back(r);
    }
    ParseOptions p0;
    ParseOptions p90;
    p90.origin_offset_deg = 90.0;
    Stats s0 = group_by_period(recs, p0)[1].snapshot();
    Stats s90 = group_by_period(recs, p90)[1].snapshot();
    double shifted = wrap360(s0.direction_deg() + 90.0);
    check_dir("T12 offset 90 shifts mean by 90", s90.direction_deg(), shifted,
              1e-10);
}

}  // namespace

int run_selftests() {
    g_failures = 0;
    g_checks = 0;
    std::cout << "== windstat self-tests ==\n";
    test_wrap_around();
    test_exact_cancel();
    test_near_cancel();
    test_extreme_weights();
    test_missing_vs_undefined();
    test_order_independence();
    test_units_and_origin();
    test_rolling();
    test_cardinal_cancel();
    test_csv_parse();
    test_compensated_sum();
    test_origin_recheck();
    std::cout << "checks=" << g_checks << " failures=" << g_failures << '\n';
    return g_failures == 0 ? 0 : 1;
}

}  // namespace windstat
