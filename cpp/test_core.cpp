// Direct C ABI tests for toolscan.  Built and run by the Makefile /
// scripts/verify.sh, including an ASan+UBSan build.  These cases are the
// language-independent ground truth for the Python oracle tests.

#include "tool_core.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

namespace {

int g_failures = 0;
int g_checks = 0;

constexpr uint8_t OK = TOOLSCAN_STATUS_OK;
constexpr uint8_t EMPTY = TOOLSCAN_STATUS_EMPTY;

#define CHECK(cond)                                                            \
    do {                                                                       \
        ++g_checks;                                                            \
        if (!(cond)) {                                                         \
            ++g_failures;                                                      \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);       \
        }                                                                      \
    } while (0)

struct Row {
    int64_t safety = 999;
    int64_t point = 999;
    int64_t grid = 999;
    int32_t offset = 999;
    int32_t tie_cnt = 999;
    uint8_t tie = 99;
    uint8_t status = 99;
};

struct Batch {
    std::vector<int64_t> safety, point, grid;
    std::vector<int32_t> offset, tie_cnt;
    std::vector<uint8_t> tie, status;
    int rc = -1;

    explicit Batch(int q)
        : safety(q), point(q), grid(q), offset(q), tie_cnt(q),
          tie(q), status(q) {}

    void run(const void *h, int hdtype, int64_t n, const uint8_t *valid,
            const std::vector<int32_t> &w, const std::vector<int64_t> &st,
            const std::vector<int32_t> &prof,
            const std::vector<int32_t> &qt, const std::vector<int64_t> &qp,
            int orient, int threads) {
        rc = toolscan_scan(
            h, hdtype, n, valid, w.data(), st.data(), prof.data(),
            static_cast<int32_t>(w.size()),
            static_cast<int64_t>(prof.size()),
            qt.data(), qp.data(), static_cast<int64_t>(qp.size()),
            orient, threads,
            safety.data(), point.data(), grid.data(), offset.data(),
            tie_cnt.data(), tie.data(), status.data());
    }

    Row row(int i) const {
        return {safety[i], point[i], grid[i], offset[i],
                tie_cnt[i], tie[i], status[i]};
    }
};

// Convenience: one tool, explicit positions.
Batch run_one(const std::vector<int32_t> &h, const std::vector<uint8_t> &valid,
              const std::vector<int32_t> &tool,
              const std::vector<int64_t> &positions, int orient = 0,
              int threads = 1, int hdtype = TOOLSCAN_DTYPE_INT32) {
    std::vector<int32_t> w{static_cast<int32_t>(tool.size())};
    std::vector<int64_t> st{0};
    std::vector<int32_t> qt(positions.size(), 0);
    Batch b(static_cast<int>(positions.size()));
    b.run(h.data(), hdtype, static_cast<int64_t>(h.size()),
          valid.empty() ? nullptr : valid.data(), w, st, tool, qt, positions,
          orient, threads);
    return b;
}

Batch run_one_i64(const std::vector<int64_t> &h,
                  const std::vector<uint8_t> &valid,
                  const std::vector<int32_t> &tool,
                  const std::vector<int64_t> &positions, int orient = 0,
                  int threads = 1) {
    std::vector<int32_t> w{static_cast<int32_t>(tool.size())};
    std::vector<int64_t> st{0};
    std::vector<int32_t> qt(positions.size(), 0);
    Batch b(static_cast<int>(positions.size()));
    b.run(h.data(), TOOLSCAN_DTYPE_INT64, static_cast<int64_t>(h.size()),
          valid.empty() ? nullptr : valid.data(), w, st, tool, qt, positions,
          orient, threads);
    return b;
}

void test_hand_computed() {
    // H = [10,20,30,25,40,40,15,5], T = [0,100,0], p=1.
    // keys: k0 z1: 20-0=20; k1 z2: 30-100=-70; k2 z3: 25-0=25 -> win k2 z3.
    std::vector<int32_t> h{10, 20, 30, 25, 40, 40, 15, 5};
    std::vector<uint8_t> v(8, 1);
    std::vector<int32_t> t{0, 100, 0};
    Batch b = run_one(h, v, t, {1});
    CHECK(b.rc == TOOLSCAN_OK);
    Row r = b.row(0);
    CHECK(r.status == TOOLSCAN_STATUS_OK);
    CHECK(r.grid == 3);
    CHECK(r.point == 3);
    CHECK(r.offset == 2);
    CHECK(r.safety == -25);
    CHECK(r.tie_cnt == 1);
    CHECK(r.tie == 0);
}

void test_flat_top_tie_and_reverse() {
    // Plateau grids 1..4 are all 7; flat tool W=4.  p=1 -> four equal keys,
    // canonical winner is the leftmost physical grid z=1.
    std::vector<int32_t> h{0, 7, 7, 7, 7, 0, 0};
    std::vector<uint8_t> v(7, 1);
    std::vector<int32_t> t{0, 0, 0, 0};

    Batch fwd = run_one(h, v, t, {1}, TOOLSCAN_ORIENT_FORWARD, 1);
    Row rf = fwd.row(0);
    CHECK(fwd.rc == 0);
    CHECK(rf.status == OK);
    CHECK(rf.grid == 1);
    CHECK(rf.point == 1);
    CHECK(rf.offset == 0);
    CHECK(rf.tie_cnt == 4);
    CHECK(rf.tie == 1);
    CHECK(rf.safety == -7);

    // Reversed recording: Hrev[j] = H[6-j] = [0,0,7,7,7,7,0].  Same physical
    // move p=1 with orientation=REVERSE must return the SAME physical grid.
    std::vector<int32_t> hrev(7);
    std::vector<uint8_t> vrev(7, 1);
    for (int i = 0; i < 7; ++i) {
        hrev[i] = h[6 - i];
    }
    Batch rev = run_one(hrev, vrev, t, {1}, TOOLSCAN_ORIENT_REVERSE, 1);
    Row rr = rev.row(0);
    CHECK(rev.rc == 0);
    CHECK(rr.status == OK);
    CHECK(rr.grid == rf.grid);       // same physical point
    CHECK(rr.safety == rf.safety);
    CHECK(rr.tie_cnt == rf.tie_cnt);
    CHECK(rr.tie == rf.tie);
    CHECK(rr.point == 5);            // reversed-array index of physical z=1
    CHECK(hrev[rr.point] == 7);

    // The buggy recording-order tie break would have picked reversed index 2
    // (physical z=4).  Our canonical rule never does.
    CHECK(rr.point != 2);
    CHECK(rr.grid != 4);
}

void test_key_tie_with_stepped_profile() {
    // T=[3,0,3], H=[10,0,10], p=0: k0 key=7 (z0), k1 key=0 (z1),
    // k2 key=7 (z2) -> tie between z0 and z2, representative z0.
    std::vector<int32_t> h{10, 0, 10};
    std::vector<uint8_t> v(3, 1);
    std::vector<int32_t> t{3, 0, 3};
    Batch b = run_one(h, v, t, {0});
    Row r = b.row(0);
    CHECK(r.status == OK);
    CHECK(r.grid == 0);
    CHECK(r.offset == 0);
    CHECK(r.tie_cnt == 2);
    CHECK(r.tie == 1);
    CHECK(r.safety == -7);
}

void test_empty_and_single() {
    std::vector<int32_t> h{1, 2, 3, 4, 5};
    std::vector<uint8_t> v{1, 0, 1, 0, 1};
    std::vector<int32_t> t{10, 10, 10};  // W=3

    // p=10: footprint z=10..12 wholly outside -> EMPTY.
    Batch outside = run_one(h, v, t, {10});
    Row ro = outside.row(0);
    CHECK(ro.status == TOOLSCAN_STATUS_EMPTY);
    CHECK(ro.point == -1 && ro.grid == -1 && ro.offset == -1);
    CHECK(ro.tie_cnt == 0 && ro.tie == 0 && ro.safety == 0);

    // p=-2: z=-2,-1,0 -> only z=0 (index 0, valid) survives.
    Batch edge = run_one(h, v, t, {-2});
    Row re = edge.row(0);
    CHECK(re.status == OK);
    CHECK(re.grid == 0);
    CHECK(re.point == 0);
    CHECK(re.offset == 2);
    CHECK(re.tie_cnt == 1);
    CHECK(re.tie == 0);

    // p=1: z=1 (missing index1), z=2 (valid h=3), z=3 (missing) -> one point.
    Batch one = run_one(h, v, t, {1});
    Row r1 = one.row(0);
    CHECK(r1.status == OK);
    CHECK(r1.grid == 2);
    CHECK(r1.point == 2);
    CHECK(r1.offset == 1);
    CHECK(r1.tie_cnt == 1);
    CHECK(r1.safety == 10 - 3);  // T[1]=10, H[2]=3 -> clearance 7

    // Footprint overlaps map but every station missing -> EMPTY.
    std::vector<uint8_t> vall{0, 0, 0, 0, 0};
    Batch allmiss = run_one(h, vall, t, {1});
    CHECK(allmiss.row(0).status == EMPTY);

    // NULL valid means all valid.
    Batch noval = run_one(h, std::vector<uint8_t>{}, t, {1});
    CHECK(noval.row(0).status == OK);
    CHECK(noval.row(0).tie_cnt >= 1);
}

void test_overflow_boundaries() {
    const int32_t imax = INT32_MAX;
    const int32_t imin = INT32_MIN;

    // A: H=INT32_MAX against T=INT32_MIN -> true key 4294967295; a naive
    // int32 subtraction wraps to -1 and would lose to key 0 (candidate B).
    {
        std::vector<int32_t> h{imax, 0};
        std::vector<uint8_t> v(2, 1);
        std::vector<int32_t> t{imin, 0};
        Batch b = run_one(h, v, t, {0});
        Row r = b.row(0);
        CHECK(r.status == OK);
        CHECK(r.grid == 0);
        CHECK(r.offset == 0);
        CHECK(r.safety == -4294967295LL);
    }
    // Reverse wrap: H=INT32_MIN, T=INT32_MAX -> true key -4294967295; naive
    // int32 wrap yields +1 and would falsely beat candidate B key 0.
    {
        std::vector<int32_t> h{imin, 0};
        std::vector<uint8_t> v(2, 1);
        std::vector<int32_t> t{imax, 0};
        Batch b = run_one(h, v, t, {0});
        Row r = b.row(0);
        CHECK(r.status == OK);
        CHECK(r.grid == 1);  // candidate B (k=1, z=1, key 0) wins
        CHECK(r.offset == 1);
        CHECK(r.safety == 0);
    }
    // int64-wide records: selection stays exact via 128-bit comparison even
    // though the clearance output saturates outside int64.
    {
        std::vector<int64_t> h{INT64_MAX, 0};
        std::vector<uint8_t> v(2, 1);
        std::vector<int32_t> t{static_cast<int32_t>(0), 0};
        // Use an int64 tool profile through the int64 height path is not
        // wired for tools; instead exercise extreme heights with int32 tool 0:
        // key at k0 = INT64_MAX > key at k1 = 0.
        std::vector<int32_t> t0{0, 0};
        Batch b = run_one_i64(h, v, t0, {0});
        Row r = b.row(0);
        CHECK(r.status == OK);
        CHECK(r.grid == 0);
        CHECK(r.offset == 0);
    }
}

void test_mixed_batch_and_empty_q() {
    // Two tools in one call: tool0 W=2 T=[100,0]; tool1 W=3 T=[0,0,0].
    std::vector<int32_t> h{5, 9, 20, 20, 20, 1};
    std::vector<uint8_t> v(6, 1);
    std::vector<int32_t> tw{2, 3};
    std::vector<int64_t> ts{0, 2};
    std::vector<int32_t> prof{100, 0, 0, 0, 0};
    // q0: tool0 p=0 -> keys: k0 z0: 5-100=-95; k1 z1: 9-0=9 -> win z1.
    // q1: tool1 p=2 -> z2,3,4 all H=20, T=0 -> tie 3, leftmost z2.
    std::vector<int32_t> qt{0, 1};
    std::vector<int64_t> qp{0, 2};
    Batch b(2);
    b.run(h.data(), TOOLSCAN_DTYPE_INT32, 6, v.data(), tw, ts, prof, qt, qp,
          0, 1);
    CHECK(b.rc == 0);
    Row r0 = b.row(0);
    CHECK(r0.grid == 1 && r0.point == 1 && r0.offset == 1 && r0.safety == -9);
    Row r1 = b.row(1);
    CHECK(r1.grid == 2 && r1.point == 2 && r1.offset == 0 &&
          r1.tie_cnt == 3 && r1.tie == 1 && r1.safety == -20);

    // Q=0 must be a clean no-op.
    Batch empty(0);
    int rc = toolscan_scan(h.data(), TOOLSCAN_DTYPE_INT32, 6, v.data(),
                           tw.data(), ts.data(), prof.data(), 2, 5,
                           nullptr, nullptr, 0, 0, 1,
                           nullptr, nullptr, nullptr, nullptr, nullptr,
                           nullptr, nullptr);
    CHECK(rc == TOOLSCAN_OK);

    // Bad tool id and inconsistent descriptor are rejected.
    std::vector<int32_t> bad_qt{7};
    std::vector<int64_t> bad_qp{0};
    Batch bad(1);
    bad.run(h.data(), TOOLSCAN_DTYPE_INT32, 6, v.data(), tw, ts, prof,
            bad_qt, bad_qp, 0, 1);
    CHECK(bad.rc == TOOLSCAN_ERR_ARG);

    std::vector<int64_t> bad_st{1, 2};  // not dense from 0
    Batch bad2(1);
    bad2.run(h.data(), TOOLSCAN_DTYPE_INT32, 6, v.data(), tw, bad_st, prof,
             qt, qp, 0, 1);
    CHECK(bad2.rc == TOOLSCAN_ERR_ARG);

    CHECK(std::strcmp(toolscan_version(), "1.0.0") == 0);
}

void test_thread_equivalence() {
    // Random-ish deterministic data, compare serial vs 8-thread rows.
    const int n = 20000;
    std::vector<int32_t> h(n);
    std::vector<uint8_t> v(n);
    for (int i = 0; i < n; ++i) {
        h[i] = static_cast<int32_t>(
                   (static_cast<int64_t>(i) * 1103515245LL + 12345LL) %
                   200001LL) -
               100000;
        v[i] = ((static_cast<uint32_t>(i) * 2654435761u) % 100u) < 90u
                   ? 1u
                   : 0u;
    }
    std::vector<int32_t> tools[4] = {
        {1, 2, 3, 4, 5, 6, 7, 8},
        {100, -100, 50, -50, 0, 10, -10, 20, -20, 30, -30, 40, -40, 50},
        {0, 0, 0, 0, 0},
        {7, 7, 1, 1, 7, 7, 2, 2, 7, 7, 1, 1, 7, 7, 3}};
    std::vector<int32_t> tw;
    std::vector<int64_t> ts;
    std::vector<int32_t> prof;
    for (auto &t : tools) {
        ts.push_back(static_cast<int64_t>(prof.size()));
        tw.push_back(static_cast<int32_t>(t.size()));
        prof.insert(prof.end(), t.begin(), t.end());
    }
    const int Q = 20000;
    std::vector<int32_t> qt(Q);
    std::vector<int64_t> qp(Q);
    for (int q = 0; q < Q; ++q) {
        qt[q] = q % 4;
        int w = tw[qt[q]];
        // mix of interior and edge positions
        qp[q] = static_cast<int64_t>((q * 7919) % (n + 2 * w)) - w;
    }
    Batch serial(Q), par(Q);
    serial.run(h.data(), TOOLSCAN_DTYPE_INT32, n, v.data(), tw, ts, prof, qt,
               qp, 0, 1);
    par.run(h.data(), TOOLSCAN_DTYPE_INT32, n, v.data(), tw, ts, prof, qt,
           qp, 0, 8);
    CHECK(serial.rc == 0 && par.rc == 0);
    for (int q = 0; q < Q; ++q) {
        CHECK(serial.status[q] == par.status[q]);
        CHECK(serial.safety[q] == par.safety[q]);
        CHECK(serial.point[q] == par.point[q]);
        CHECK(serial.grid[q] == par.grid[q]);
        CHECK(serial.offset[q] == par.offset[q]);
        CHECK(serial.tie_cnt[q] == par.tie_cnt[q]);
        CHECK(serial.tie[q] == par.tie[q]);
    }
    CHECK(toolscan_last_threads() == 8);
}

}  // namespace

int main() {
    test_hand_computed();
    test_flat_top_tie_and_reverse();
    test_key_tie_with_stepped_profile();
    test_empty_and_single();
    test_overflow_boundaries();
    test_mixed_batch_and_empty_q();
    test_thread_equivalence();
    std::printf("toolscan C ABI tests: %d checks, %d failures\n", g_checks,
                g_failures);
    if (g_failures != 0) {
        std::printf("TOOLSCAN C++ TESTS FAILED\n");
        return 1;
    }
    std::printf("ALL TOOLSCAN C++ TESTS PASSED\n");
    return 0;
}
