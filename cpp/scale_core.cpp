// Implementation of the scalefast native engine. See scale_core.h for the
// contract and README.md for the documented calculation semantics.
#include "scale_core.h"

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <memory>
#include <mutex>
#include <new>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace {

// ---------------------------------------------------------------------------
// Tracked allocator: accounts the engine-owned tie/result buffers so the
// 160 MB extra-resident budget can be checked without profiling the host.
// ---------------------------------------------------------------------------
std::atomic<int64_t> g_track_current{0};
std::atomic<int64_t> g_track_peak{0};

void track_alloc_bytes(int64_t bytes) noexcept {
    int64_t cur = g_track_current.fetch_add(bytes, std::memory_order_relaxed) + bytes;
    int64_t peak = g_track_peak.load(std::memory_order_relaxed);
    while (cur > peak &&
           !g_track_peak.compare_exchange_weak(peak, cur,
                                               std::memory_order_relaxed,
                                               std::memory_order_relaxed)) {
    }
}

template <class T>
class TrackAllocator {
public:
    using value_type = T;
    TrackAllocator() noexcept = default;
    template <class U>
    TrackAllocator(const TrackAllocator<U>&) noexcept {}

    T* allocate(std::size_t n) {
        if (n == 0) return nullptr;
        void* p = std::malloc(n * sizeof(T));
        if (p == nullptr) throw std::bad_alloc();
        track_alloc_bytes(static_cast<int64_t>(n * sizeof(T)));
        return static_cast<T*>(p);
    }
    void deallocate(T* p, std::size_t n) noexcept {
        if (p == nullptr) return;
        g_track_current.fetch_sub(static_cast<int64_t>(n * sizeof(T)),
                                 std::memory_order_relaxed);
        std::free(p);
    }
    template <class U> bool operator==(const TrackAllocator<U>&) const noexcept {
        return true;
    }
    template <class U> bool operator!=(const TrackAllocator<U>&) const noexcept {
        return false;
    }
};

template <class T> using TrackVector = std::vector<T, TrackAllocator<T>>;

thread_local std::string t_last_error;
void set_error(const std::string& msg) { t_last_error = msg; }

struct GroupOutput {
    ScaleResult result{};
    TrackVector<int64_t> tie_starts;
    TrackVector<int64_t> tie_deltas;
    int error = SCALEFAST_OK;
};

constexpr int64_t kInt64Min = std::numeric_limits<int64_t>::min();
constexpr int64_t kInt64Max = std::numeric_limits<int64_t>::max();

inline int64_t abs_key(int64_t d) { return d >= 0 ? d : -d; }

// Count invalid positions strictly inside the representative interval.
int64_t count_inner_gaps(const uint8_t* valid, int64_t s, int64_t e) {
    int64_t gaps = 0;
    for (int64_t t = s + 1; t < e; ++t) {
        if (valid[t] == 0) ++gaps;
    }
    return gaps;
}

// Find the segment containing position p via the sorted descriptor table.
// Returns nullptr when p lies in an uncovered gap.
const ScaleSegment* segment_at(const ScaleSegment* segs, int32_t nseg, int64_t p) {
    if (nseg <= 0) return nullptr;
    // first segment whose start is strictly greater than p
    const ScaleSegment* it = std::upper_bound(
        segs, segs + nseg, p,
        [](int64_t value, const ScaleSegment& s) { return value < s.start; });
    if (it == segs) return nullptr;
    const ScaleSegment* cand = it - 1;
    if (p < cand->start || p >= cand->end) return nullptr;
    return cand;
}

// Scan one (reported segment, span) group. All candidate starts are attributed
// to `seg`; endpoints may land in later segments across a handoff boundary.
template <class RawT, int POLICY, int MODE>
void scan_group(const uint8_t* valid, const RawT* raw, int64_t n,
                const ScaleSegment* segs, int32_t nseg,
                const ScaleSegment& seg, int32_t span,
                int64_t attr_lo, int64_t attr_hi, GroupOutput& out) {
    const int64_t W = static_cast<int64_t>(span);
    const int64_t lo = std::max<int64_t>({0, seg.start, attr_lo});
    const int64_t hi = std::min<int64_t>({n - W, seg.end, attr_hi});

    auto emit_empty = [&]() {
        out.result.status = 1;
        out.result.segment_index = static_cast<int32_t>(&seg - segs);
        out.result.segment_id = seg.segment_id;
        out.result.port_id = seg.port_id;
        out.result.span = span;
        out.result.mode = MODE;
    };

    if (W < 1 || lo >= hi) {
        emit_empty();
        return;
    }

    // First start at which the endpoint leaves `seg` (crosses the handoff).
    const int64_t cross_start = seg.end - W;
    const int64_t hot_hi = std::clamp(cross_start, lo, hi);

    bool have = false;
    int64_t best_key = 0;
    int64_t best_d = 0;
    int64_t best_s = -1;

    auto consider = [&](int64_t d, int64_t s) {
        int64_t key;
        if constexpr (MODE == SCALE_MODE_ABS_MAX) {
            key = abs_key(d);
        } else {
            key = d;  // SIGNED_MAX maximizes; SIGNED_MIN minimizes
        }
        bool take = false;
        if (!have) {
            take = true;
        } else if constexpr (MODE == SCALE_MODE_SIGNED_MIN) {
            take = key < best_key;
        } else {
            take = key > best_key;  // SIGNED_MAX and ABS_MAX
        }
        if (take) {
            have = true;
            best_key = key;
            best_d = d;
            best_s = s;
            out.tie_starts.clear();
            out.tie_deltas.clear();
            out.tie_starts.push_back(s);
            out.tie_deltas.push_back(d);
        } else if (key == best_key) {
            out.tie_starts.push_back(s);
            out.tie_deltas.push_back(d);
        }
    };

    auto overflow = [&]() {
        out.error = SCALEFAST_ERR_OVERFLOW;
    };

    if constexpr (POLICY == SCALE_MISSING_COMPLETE) {
        // Sliding count of invalid positions in the current closed interval.
        int64_t bad = 0;
        for (int64_t t = lo; t <= lo + W; ++t) {
            if (valid[t] == 0) ++bad;
        }
        auto advance = [&](int64_t s) {
            if (s > lo) {
                if (valid[s - 1] == 0) --bad;       // drop old left endpoint
                if (valid[s + W] == 0) ++bad;      // add new right endpoint
            }
        };

        // Hot region: both endpoints stay inside the attributed segment, so
        // the offset cancels and D = gain_q * (raw[e] - raw[s]).
        for (int64_t s = lo; s < hot_hi; ++s) {
            advance(s);
            if (bad != 0) continue;
            const int64_t e = s + W;
            const int64_t dr = static_cast<int64_t>(raw[e]) -
                               static_cast<int64_t>(raw[s]);
            const __int128 d128 = static_cast<__int128>(seg.gain_q) * dr;
            if (d128 < kInt64Min || d128 > kInt64Max) { overflow(); return; }
            consider(static_cast<int64_t>(d128), s);
        }

        // Crossing tail: endpoint calibrated by the segment that owns it.
        for (int64_t s = hot_hi; s < hi; ++s) {
            advance(s);
            if (bad != 0) continue;
            const int64_t e = s + W;
            const ScaleSegment* es = segment_at(segs, nseg, e);
            if (es == nullptr) continue;  // uncovered calibration gap
            const __int128 qe =
                static_cast<__int128>(es->offset_q) +
                static_cast<__int128>(es->gain_q) * static_cast<int64_t>(raw[e]);
            const __int128 qs =
                static_cast<__int128>(seg.offset_q) +
                static_cast<__int128>(seg.gain_q) * static_cast<int64_t>(raw[s]);
            const __int128 d128 = qe - qs;
            if (d128 < kInt64Min || d128 > kInt64Max) { overflow(); return; }
            consider(static_cast<int64_t>(d128), s);
        }
    } else {
        // PAIR policy (default): only the two endpoints must be observed.
        // Hot region.
        for (int64_t s = lo; s < hot_hi; ++s) {
            const int64_t e = s + W;
            if (valid[s] == 0 || valid[e] == 0) continue;
            const int64_t dr = static_cast<int64_t>(raw[e]) -
                               static_cast<int64_t>(raw[s]);
            const __int128 d128 = static_cast<__int128>(seg.gain_q) * dr;
            if (d128 < kInt64Min || d128 > kInt64Max) { overflow(); return; }
            consider(static_cast<int64_t>(d128), s);
        }
        // Crossing tail.
        for (int64_t s = hot_hi; s < hi; ++s) {
            const int64_t e = s + W;
            if (valid[s] == 0 || valid[e] == 0) continue;
            const ScaleSegment* es = segment_at(segs, nseg, e);
            if (es == nullptr) continue;
            const __int128 qe =
                static_cast<__int128>(es->offset_q) +
                static_cast<__int128>(es->gain_q) * static_cast<int64_t>(raw[e]);
            const __int128 qs =
                static_cast<__int128>(seg.offset_q) +
                static_cast<__int128>(seg.gain_q) * static_cast<int64_t>(raw[s]);
            const __int128 d128 = qe - qs;
            if (d128 < kInt64Min || d128 > kInt64Max) { overflow(); return; }
            consider(static_cast<int64_t>(d128), s);
        }
    }

    if (!have) {
        emit_empty();
        return;
    }

    out.result.status = SCALEFAST_OK;
    out.result.best_delta_q = best_d;
    out.result.best_start = best_s;
    out.result.best_end = best_s + W;
    out.result.tie_count = static_cast<int64_t>(out.tie_starts.size());
    out.result.gap_count = count_inner_gaps(valid, best_s, best_s + W);
    out.result.segment_index = static_cast<int32_t>(&seg - segs);
    out.result.segment_id = seg.segment_id;
    out.result.port_id = seg.port_id;
    out.result.span = span;
    out.result.mode = MODE;
}

template <class RawT>
void dispatch_policy_mode(const uint8_t* valid, const RawT* raw, int64_t n,
                          const ScaleSegment* segs, int32_t nseg,
                          const ScaleSegment& seg, int32_t span,
                          int64_t attr_lo, int64_t attr_hi,
                          int32_t policy, int32_t mode, GroupOutput& out) {
    if (policy == SCALE_MISSING_COMPLETE) {
        switch (mode) {
            case SCALE_MODE_SIGNED_MIN:
                scan_group<RawT, SCALE_MISSING_COMPLETE, SCALE_MODE_SIGNED_MIN>(
                    valid, raw, n, segs, nseg, seg, span, attr_lo, attr_hi, out);
                break;
            case SCALE_MODE_ABS_MAX:
                scan_group<RawT, SCALE_MISSING_COMPLETE, SCALE_MODE_ABS_MAX>(
                    valid, raw, n, segs, nseg, seg, span, attr_lo, attr_hi, out);
                break;
            default:
                scan_group<RawT, SCALE_MISSING_COMPLETE, SCALE_MODE_SIGNED_MAX>(
                    valid, raw, n, segs, nseg, seg, span, attr_lo, attr_hi, out);
                break;
        }
    } else {
        switch (mode) {
            case SCALE_MODE_SIGNED_MIN:
                scan_group<RawT, SCALE_MISSING_PAIR, SCALE_MODE_SIGNED_MIN>(
                    valid, raw, n, segs, nseg, seg, span, attr_lo, attr_hi, out);
                break;
            case SCALE_MODE_ABS_MAX:
                scan_group<RawT, SCALE_MISSING_PAIR, SCALE_MODE_ABS_MAX>(
                    valid, raw, n, segs, nseg, seg, span, attr_lo, attr_hi, out);
                break;
            default:
                scan_group<RawT, SCALE_MISSING_PAIR, SCALE_MODE_SIGNED_MAX>(
                    valid, raw, n, segs, nseg, seg, span, attr_lo, attr_hi, out);
                break;
        }
    }
}

bool validate_args(const void* raw, int32_t dtype, const uint8_t* valid,
                  int64_t n, const ScaleSegment* segs, int32_t nseg,
                  const int32_t* spans, int32_t nspans,
                  const int32_t* report, int32_t nreport,
                  int32_t mode, int32_t policy) {
    if (raw == nullptr || valid == nullptr) { set_error("raw/valid pointer is null"); return false; }
    if (n <= 0) { set_error("n must be positive"); return false; }
    if (dtype < SCALE_RAW_INT16 || dtype > SCALE_RAW_INT64) {
        set_error("unsupported raw dtype code"); return false;
    }
    if (segs == nullptr || nseg <= 0) { set_error("segments must be non-empty"); return false; }
    if (spans == nullptr || nspans <= 0) { set_error("spans must be non-empty"); return false; }
    if (mode < SCALE_MODE_SIGNED_MAX || mode > SCALE_MODE_ABS_MAX) {
        set_error("invalid select mode"); return false;
    }
    if (policy < SCALE_MISSING_PAIR || policy > SCALE_MISSING_COMPLETE) {
        set_error("invalid missing policy"); return false;
    }
    for (int32_t i = 0; i < nseg; ++i) {
        const ScaleSegment& s = segs[i];
        if (s.start < 0 || s.end > n || s.start >= s.end) {
            set_error("segment range out of bounds or empty"); return false;
        }
        if (i > 0 && s.start < segs[i - 1].end) {
            set_error("segments must be sorted and non-overlapping"); return false;
        }
        if (s.gain_q == 0) { set_error("segment gain_q must be nonzero"); return false; }
    }
    for (int32_t i = 0; i < nspans; ++i) {
        if (spans[i] < 1) { set_error("span must be >= 1"); return false; }
    }
    if (nreport < 0 || (nreport > 0 && report == nullptr)) {
        set_error("report subset requires indices"); return false;
    }
    for (int32_t i = 0; i < nreport; ++i) {
        if (report[i] < 0 || report[i] >= nseg) {
            set_error("report segment index out of range"); return false;
        }
    }
    return true;
}

}  // namespace

// Concrete definition of the opaque ABI handle declared in scale_core.h.
struct ScaleResultSet {
    TrackVector<ScaleResult> results;
    TrackVector<int64_t> tie_starts;
    TrackVector<int64_t> tie_deltas;
};

extern "C" SCALEFAST_API int scalefast_compute(
    const void* raw, int32_t raw_dtype, const uint8_t* valid, int64_t n,
    const ScaleSegment* segments, int32_t n_segments,
    const int32_t* spans, int32_t n_spans,
    const int32_t* report_seg, int32_t n_report,
    int64_t attr_lo, int64_t attr_hi,
    int32_t mode, int32_t missing_policy, int32_t threads,
    ScaleResultSet** out_set) {
    if (out_set == nullptr) { set_error("out_set is null"); return SCALEFAST_ERR_ARG; }
    *out_set = nullptr;
    if (!validate_args(raw, raw_dtype, valid, n, segments, n_segments,
                       spans, n_spans, report_seg, n_report, mode, missing_policy)) {
        return SCALEFAST_ERR_ARG;
    }
    attr_lo = std::max<int64_t>(0, attr_lo);
    attr_hi = std::min<int64_t>(n, attr_hi);
    if (attr_lo > attr_hi) { attr_lo = attr_hi; }

    const int32_t n_reported = (n_report > 0) ? n_report : n_segments;
    const int64_t group_count = static_cast<int64_t>(n_reported) * n_spans;
    std::vector<GroupOutput> groups(static_cast<std::size_t>(group_count));

    std::mutex error_mutex;
    std::string worker_error;
    std::atomic<int> worker_failed{0};

    auto run_group = [&](int64_t oi) {
        try {
            const int32_t ri = static_cast<int32_t>(oi / n_spans);
            const int32_t wi = static_cast<int32_t>(oi % n_spans);
            const int32_t si = (n_report > 0) ? report_seg[ri] : ri;
            const ScaleSegment& seg = segments[si];
            GroupOutput& out = groups[static_cast<std::size_t>(oi)];
            const int32_t span = spans[wi];
            if (raw_dtype == SCALE_RAW_INT16) {
                dispatch_policy_mode(valid, static_cast<const int16_t*>(raw), n,
                                     segments, n_segments, seg, span,
                                     attr_lo, attr_hi, missing_policy, mode, out);
            } else if (raw_dtype == SCALE_RAW_INT64) {
                dispatch_policy_mode(valid, static_cast<const int64_t*>(raw), n,
                                     segments, n_segments, seg, span,
                                     attr_lo, attr_hi, missing_policy, mode, out);
            } else {
                dispatch_policy_mode(valid, static_cast<const int32_t*>(raw), n,
                                     segments, n_segments, seg, span,
                                     attr_lo, attr_hi, missing_policy, mode, out);
            }
            if (out.error != SCALEFAST_OK) {
                worker_failed.store(1, std::memory_order_relaxed);
                std::lock_guard<std::mutex> lock(error_mutex);
                worker_error = "fixed-point increment overflow";
            }
        } catch (const std::exception& e) {
            worker_failed.store(1, std::memory_order_relaxed);
            std::lock_guard<std::mutex> lock(error_mutex);
            worker_error = std::string("native exception: ") + e.what();
        }
    };

    int use_threads = (threads <= 0)
                          ? static_cast<int>(std::thread::hardware_concurrency())
                          : threads;
    use_threads = std::max(1, std::min(use_threads, static_cast<int>(group_count)));

    if (use_threads == 1 || group_count <= 1) {
        for (int64_t oi = 0; oi < group_count; ++oi) run_group(oi);
    } else {
        // Dynamic scheduling: groups have nearly equal work but the machine
        // has heterogeneous performance cores; an atomic cursor lets fast
        // cores (and lightly loaded threads) take the next group.
        std::atomic<int64_t> next_group{0};
        std::vector<std::thread> pool;
        pool.reserve(static_cast<std::size_t>(use_threads));
        for (int t = 0; t < use_threads; ++t) {
            pool.emplace_back([&]() {
                for (;;) {
                    const int64_t oi = next_group.fetch_add(
                        1, std::memory_order_relaxed);
                    if (oi >= group_count) break;
                    run_group(oi);
                }
            });
        }
        for (auto& th : pool) th.join();
    }

    if (worker_failed.load(std::memory_order_relaxed) != 0) {
        set_error(worker_error.empty() ? "worker failed" : worker_error);
        return SCALEFAST_ERR_OVERFLOW;
    }

    std::unique_ptr<ScaleResultSet> set(new ScaleResultSet());
    set->results.resize(static_cast<std::size_t>(group_count));
    int64_t total_ties = 0;
    for (const GroupOutput& g : groups) total_ties += static_cast<int64_t>(g.tie_starts.size());
    set->tie_starts.resize(static_cast<std::size_t>(total_ties));
    set->tie_deltas.resize(static_cast<std::size_t>(total_ties));

    int64_t offset = 0;
    for (int64_t oi = 0; oi < group_count; ++oi) {
        GroupOutput& g = groups[static_cast<std::size_t>(oi)];
        ScaleResult r = g.result;
        r.tie_offset = offset;
        set->results[static_cast<std::size_t>(oi)] = r;
        const int64_t nt = static_cast<int64_t>(g.tie_starts.size());
        if (nt > 0) {
            std::copy(g.tie_starts.begin(), g.tie_starts.end(),
                      set->tie_starts.begin() + offset);
            std::copy(g.tie_deltas.begin(), g.tie_deltas.end(),
                      set->tie_deltas.begin() + offset);
        }
        offset += nt;
    }

    *out_set = set.release();
    return SCALEFAST_OK;
}

extern "C" SCALEFAST_API const ScaleResult*
scalefast_results(const ScaleResultSet* set, int64_t* count) {
    if (set == nullptr) { if (count) *count = 0; return nullptr; }
    if (count) *count = static_cast<int64_t>(set->results.size());
    return set->results.data();
}

extern "C" SCALEFAST_API const int64_t*
scalefast_tie_starts(const ScaleResultSet* set, int64_t* count) {
    if (set == nullptr) { if (count) *count = 0; return nullptr; }
    if (count) *count = static_cast<int64_t>(set->tie_starts.size());
    return set->tie_starts.data();
}

extern "C" SCALEFAST_API const int64_t*
scalefast_tie_deltas(const ScaleResultSet* set, int64_t* count) {
    if (set == nullptr) { if (count) *count = 0; return nullptr; }
    if (count) *count = static_cast<int64_t>(set->tie_deltas.size());
    return set->tie_deltas.data();
}

extern "C" SCALEFAST_API void scalefast_release(ScaleResultSet* set) {
    delete set;
}

extern "C" SCALEFAST_API const char* scalefast_error(void) {
    return t_last_error.c_str();
}

extern "C" SCALEFAST_API const char* scalefast_version(void) {
    return SCALEFAST_VERSION;
}

extern "C" SCALEFAST_API int64_t scalefast_tracked_current_bytes(void) {
    return g_track_current.load(std::memory_order_relaxed);
}

extern "C" SCALEFAST_API int64_t scalefast_tracked_peak_bytes(void) {
    return g_track_peak.load(std::memory_order_relaxed);
}

extern "C" SCALEFAST_API void scalefast_tracked_reset(void) {
    g_track_current.store(0, std::memory_order_relaxed);
    g_track_peak.store(0, std::memory_order_relaxed);
}
