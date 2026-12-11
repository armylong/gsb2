// Direct C++ ABI tests for scalefast (no Python). Built and run by the
// Makefile (`make test-cpp`) and under Address+UndefinedSanitizer
// (`make test-cpp-asan`).
#include "scale_core.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

static int g_failures = 0;
static int g_checks = 0;

#define CHECK(cond)                                                       \
    do {                                                                  \
        ++g_checks;                                                        \
        if (!(cond)) {                                                     \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);   \
            ++g_failures;                                                  \
        }                                                                  \
    } while (0)

static const ScaleResult* find_result(const ScaleResult* rs, int64_t n,
                                     int32_t seg_index, int32_t span) {
    for (int64_t i = 0; i < n; ++i) {
        if (rs[i].segment_index == seg_index && rs[i].span == span) return &rs[i];
    }
    return nullptr;
}

static int run_compute(const int32_t* raw, const uint8_t* valid, int64_t n,
                       const ScaleSegment* segs, int32_t nseg,
                       const int32_t* spans, int32_t nspan,
                       int32_t mode, int32_t policy, int32_t threads,
                       const int32_t* report = nullptr, int32_t nreport = 0,
                       int64_t alo = 0, int64_t ahi = -1,
                       ScaleResultSet** out = nullptr) {
    if (ahi < 0) ahi = n;
    return scalefast_compute(raw, SCALE_RAW_INT32, valid, n, segs, nseg,
                             spans, nspan, report, nreport, alo, ahi,
                             mode, policy, threads, out);
}

static void test_basic_ties_and_order() {
    const int32_t raw[8] = {0, 0, 10, 10, 15, 15, 15, 15};
    uint8_t valid[8];
    std::memset(valid, 1, sizeof(valid));
    ScaleSegment seg{0, 8, 1, 0, 1, 1};  // start,end,gain,offset,id,port
    const int32_t spans[2] = {1, 2};
    ScaleResultSet* set = nullptr;
    int rc = run_compute(raw, valid, 8, &seg, 1, spans, 2,
                         SCALE_MODE_SIGNED_MAX, SCALE_MISSING_PAIR, 1,
                         nullptr, 0, 0, -1, &set);
    CHECK(rc == SCALEFAST_OK);
    int64_t nres = 0, nties = 0, ndeltas = 0;
    const ScaleResult* rs = scalefast_results(set, &nres);
    const int64_t* ts = scalefast_tie_starts(set, &nties);
    const int64_t* td = scalefast_tie_deltas(set, &ndeltas);
    CHECK(nres == 2);
    CHECK(nties == 3 && ndeltas == 3);

    const ScaleResult* w1 = find_result(rs, nres, 0, 1);
    const ScaleResult* w2 = find_result(rs, nres, 0, 2);
    CHECK(w1 && w1->status == 0 && w1->best_delta_q == 10);
    CHECK(w1->tie_count == 1 && ts[w1->tie_offset] == 1);
    CHECK(w2 && w2->best_delta_q == 10 && w2->tie_count == 2);
    CHECK(ts[w2->tie_offset + 0] == 0);
    CHECK(ts[w2->tie_offset + 1] == 1);
    CHECK(td[w2->tie_offset + 0] == 10);
    CHECK(td[w2->tie_offset + 1] == 10);
    CHECK(w2->best_start == 0 && w2->best_end == 2);
    scalefast_release(set);
}

static void test_cross_boundary() {
    int32_t raw[8] = {0, 0, 0, 0, 10, 0, 0, 0};
    uint8_t valid[8];
    std::memset(valid, 1, sizeof(valid));
    ScaleSegment segs[2] = {
        {0, 4, 1, 0, 1, 1},
        {4, 8, 2, 100, 2, 2},
    };
    const int32_t span = 4;
    ScaleResultSet* set = nullptr;
    int rc = run_compute(raw, valid, 8, segs, 2, &span, 1,
                         SCALE_MODE_SIGNED_MAX, SCALE_MISSING_PAIR, 1,
                         nullptr, 0, 0, -1, &set);
    CHECK(rc == SCALEFAST_OK);
    int64_t nres = 0;
    const ScaleResult* rs = scalefast_results(set, &nres);
    const ScaleResult* a = find_result(rs, nres, 0, 4);
    const ScaleResult* b = find_result(rs, nres, 1, 4);
    CHECK(a && a->best_delta_q == 120 && a->best_start == 0);
    CHECK(b && b->status == 1);  // no W-distance start inside segment B
    scalefast_release(set);
}

static void test_missing_policies() {
    // Positions 2 is missing with zero sentinel. Zero-fill would score s=0
    // with delta 100; pair policy must instead pick s=1 with delta 5.
    const int32_t raw[6] = {-100, 0, 0, 5, 0, 5};
    const uint8_t valid[6] = {1, 1, 0, 1, 1, 1};
    ScaleSegment seg{0, 6, 1, 0, 7, 2};
    const int32_t span = 2;

    ScaleResultSet* pair_set = nullptr;
    int rc = run_compute(raw, valid, 6, &seg, 1, &span, 1,
                         SCALE_MODE_SIGNED_MAX, SCALE_MISSING_PAIR, 1,
                         nullptr, 0, 0, -1, &pair_set);
    CHECK(rc == 0);
    int64_t n = 0;
    const ScaleResult* rp = scalefast_results(pair_set, &n);
    CHECK(rp->best_delta_q == 5 && rp->best_start == 1 && rp->gap_count == 1);
    scalefast_release(pair_set);

    ScaleResultSet* comp_set = nullptr;
    rc = run_compute(raw, valid, 6, &seg, 1, &span, 1,
                     SCALE_MODE_SIGNED_MAX, SCALE_MISSING_COMPLETE, 1,
                     nullptr, 0, 0, -1, &comp_set);
    CHECK(rc == 0);
    const ScaleResult* rc2 = scalefast_results(comp_set, &n);
    CHECK(rc2->best_delta_q == 0 && rc2->best_start == 3 && rc2->gap_count == 0);
    scalefast_release(comp_set);
}

static void test_all_missing_and_bad_args() {
    int32_t raw[10];
    uint8_t valid[10];
    std::memset(raw, 0, sizeof(raw));
    std::memset(valid, 0, sizeof(valid));
    ScaleSegment seg{0, 10, 1, 0, 1, 1};
    const int32_t spans[2] = {1, 9};
    ScaleResultSet* set = nullptr;
    int rc = run_compute(raw, valid, 10, &seg, 1, spans, 2,
                         SCALE_MODE_SIGNED_MAX, SCALE_MISSING_PAIR, 1,
                         nullptr, 0, 0, -1, &set);
    CHECK(rc == 0);
    int64_t n = 0;
    const ScaleResult* rs = scalefast_results(set, &n);
    CHECK(n == 2 && rs[0].status == 1 && rs[1].status == 1);
    scalefast_release(set);

    // Null pointer -> argument error.
    rc = scalefast_compute(nullptr, SCALE_RAW_INT32, valid, 10, &seg, 1,
                           spans, 2, nullptr, 0, 0, 10, 0, 0, 1, &set);
    CHECK(rc == SCALEFAST_ERR_ARG);
    CHECK(set == nullptr);
    // Overlapping segments -> argument error.
    ScaleSegment overlap[2] = {{0, 6, 1, 0, 1, 1}, {5, 10, 2, 0, 2, 1}};
    uint8_t ok_valid[10];
    std::memset(ok_valid, 1, sizeof(ok_valid));
    rc = scalefast_compute(raw, SCALE_RAW_INT32, ok_valid, 10, overlap, 2,
                           spans, 1, nullptr, 0, 0, 10, 0, 0, 1, &set);
    CHECK(rc == SCALEFAST_ERR_ARG);
}

static void test_shard_and_report_subset() {
    const int32_t raw[12] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11};
    uint8_t valid[12];
    std::memset(valid, 1, sizeof(valid));
    ScaleSegment segs[2] = {{0, 6, 1, 0, 1, 1}, {6, 12, 1, 0, 2, 2}};
    const int32_t span = 2;
    const int32_t only_seg1 = 1;

    ScaleResultSet* set = nullptr;
    // Report only segment index 1; calibration table still has both.
    int rc = run_compute(raw, valid, 12, segs, 2, &span, 1,
                         SCALE_MODE_SIGNED_MAX, SCALE_MISSING_PAIR, 1,
                         &only_seg1, 1, 0, -1, &set);
    CHECK(rc == 0);
    int64_t n = 0;
    const ScaleResult* rs = scalefast_results(set, &n);
    CHECK(n == 1 && rs[0].segment_index == 1 && rs[0].segment_id == 2);
    // Linear ramp: W=2 delta is 2 everywhere; tie count = starts in seg B
    // with s+2<12 and s in [6,12): s=6..9 -> 4 ties.
    CHECK(rs[0].best_delta_q == 2 && rs[0].tie_count == 4);
    scalefast_release(set);

    // Position attribution shard: only starts [0,3) over the whole line.
    ScaleResultSet* shard = nullptr;
    rc = run_compute(raw, valid, 12, segs, 2, &span, 1,
                      SCALE_MODE_SIGNED_MAX, SCALE_MISSING_PAIR, 1,
                      nullptr, 0, 0, 3, &shard);
    CHECK(rc == 0);
    const ScaleResult* sr = scalefast_results(shard, &n);
    // Segment 0 group restricted to starts [0,3): s=0,1,2 all delta 2 -> 3 ties.
    const ScaleResult* s0 = find_result(sr, n, 0, 2);
    CHECK(s0 && s0->tie_count == 3);
    scalefast_release(shard);
}

static void test_threaded_matches_serial() {
    std::vector<int32_t> raw(2000);
    std::vector<uint8_t> valid(2000, 1);
    for (int i = 0; i < 2000; ++i) raw[i] = (i * 73 % 997) - 500;
    ScaleSegment seg{0, 2000, 3, -11, 1, 1};
    const int32_t spans[6] = {1, 3, 7, 31, 100, 500};

    auto run = [&](int threads, ScaleResultSet** out) {
        int rc = run_compute(raw.data(), valid.data(), 2000, &seg, 1,
                             spans, 6, SCALE_MODE_ABS_MAX,
                             SCALE_MISSING_PAIR, threads,
                             nullptr, 0, 0, -1, out);
        CHECK(rc == 0);
    };

    ScaleResultSet* serial = nullptr;
    ScaleResultSet* par = nullptr;
    run(1, &serial);
    run(8, &par);

    int64_t ns = 0, np = 0, ts = 0, tp = 0;
    const ScaleResult* rs = scalefast_results(serial, &ns);
    const ScaleResult* rp = scalefast_results(par, &np);
    const int64_t* tss = scalefast_tie_starts(serial, &ts);
    const int64_t* tsp = scalefast_tie_starts(par, &tp);
    CHECK(ns == np && ts == tp);
    for (int64_t i = 0; i < ns; ++i) {
        CHECK(rp[i].best_delta_q == rs[i].best_delta_q);
        CHECK(rp[i].best_start == rs[i].best_start);
        CHECK(rp[i].tie_count == rs[i].tie_count);
        for (int64_t k = 0; k < rs[i].tie_count; ++k) {
            CHECK(tsp[rp[i].tie_offset + k] == tss[rs[i].tie_offset + k]);
        }
    }
    scalefast_release(serial);
    scalefast_release(par);
}

int main() {
    scalefast_tracked_reset();
    CHECK(std::strcmp(scalefast_version(), "1.0.0") == 0);
    test_basic_ties_and_order();
    test_cross_boundary();
    test_missing_policies();
    test_all_missing_and_bad_args();
    test_shard_and_report_subset();
    test_threaded_matches_serial();
    int64_t peak = scalefast_tracked_peak_bytes();
    std::printf("tracked engine peak: %.2f MiB\n", peak / (1024.0 * 1024.0));
    CHECK(peak < 160LL * 1024 * 1024);
    std::printf("\n%d checks, %d failures\n", g_checks, g_failures);
    if (g_failures == 0) std::printf("CPP TESTS PASSED\n");
    return g_failures == 0 ? 0 : 1;
}
