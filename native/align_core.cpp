/* align_core.cpp - native fast path for sensor timeline alignment.
 *
 * Build
 * -----
 * Records are grouped per series with a stable counting pass (input order is
 * preserved inside each group), then every series slice is sorted by
 * (timestamp, input position) and duplicate timestamps are collapsed keeping
 * the greatest input position of the group ("last upload wins").  The index
 * keeps only the distinct timeline: timestamp, representative reading, the
 * original input position of that reading and a "broken interval" flag.
 * Record values are copied at build time, so later mutation of the caller's
 * arrays can never change results.
 *
 * Interval (i, i+1) of a series is broken when a declared gap [g0, g1)
 * overlaps its open interior (g0 < t[i+1] and g1 > t[i]), or when its width
 * exceeds max_gap (if max_gap > 0).  A query strictly inside a broken interval
 * is missing in both modes; so is a query past the last record, before the
 * first, or whose required reading is NaN.
 *
 * Queries are const and allocation free (outputs are caller supplied), so one
 * index can serve concurrent query batches, and reruns are bit-for-bit stable.
 */

#include "align_core.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <memory>
#include <new>
#include <vector>

namespace {

struct SeriesRange {
    int64_t begin;      /* first distinct timestamp */
    int64_t end;        /* one past the last distinct timestamp */
    int64_t gaps_begin; /* declared-gap slice (sorted by start) */
    int64_t gaps_end;
};

struct Gap {
    double start;
    double end;
};

/* Order (timestamp, input position) as one unsigned 64 bit key.  Doubles
 * compare by their bit pattern once the sign bit is folded, which lets the
 * per-series sort use a plain integer radix pass with no comparator
 * indirection.  NaN timestamps are rejected by the build, so the ordering is
 * total. */
inline uint64_t sortable_bits(double x) {
    uint64_t bits;
    std::memcpy(&bits, &x, sizeof(bits));
    return (bits & 0x8000000000000000ull) ? ~bits : (bits | 0x8000000000000000ull);
}

/* Stable LSD radix sort on 16 bit digits over (key, payload) pairs.  Stability
 * preserves input order inside each equal-key run, and the input order of a
 * series slice is ascending original position, so the last pair of a run of
 * equal timestamps is the "last upload" representative. */
void radix_sort_keys(const uint64_t *src, const uint32_t *src_payload,
                     uint64_t *dst, uint32_t *dst_payload,
                     uint64_t *scratch, uint32_t *scratch_payload,
                     std::vector<size_t> &counts, size_t n) {
    if (n < 2) {
        if (n == 1) {
            dst[0] = src[0];
            dst_payload[0] = src_payload[0];
        }
        return;
    }
    std::memcpy(dst, src, n * sizeof(uint64_t));
    std::memcpy(dst_payload, src_payload, n * sizeof(uint32_t));
    uint64_t *from = dst;
    uint64_t *to = scratch;
    uint32_t *from_payload = dst_payload;
    uint32_t *to_payload = scratch_payload;
    for (int pass = 0; pass < 4; ++pass) {
        const int shift = pass * 16;
        std::fill(counts.begin(), counts.end(), 0);
        for (size_t i = 0; i < n; ++i) {
            ++counts[(from[i] >> shift) & 0xFFFFu];
        }
        size_t total = 0;
        for (size_t bin = 0; bin < 65536; ++bin) {
            const size_t count = counts[bin];
            counts[bin] = total;
            total += count;
        }
        for (size_t i = 0; i < n; ++i) {
            const uint64_t value = from[i];
            const size_t slot = counts[(value >> shift) & 0xFFFFu]++;
            to[slot] = value;
            to_payload[slot] = from_payload[i];
        }
        std::swap(from, to);
        std::swap(from_payload, to_payload);
    }
    if (from != dst) {
        std::memcpy(dst, from, n * sizeof(uint64_t));
        std::memcpy(dst_payload, from_payload, n * sizeof(uint32_t));
    }
}

} // namespace

struct align_index {
    std::vector<double> time;    /* distinct timestamps, one series slice each */
    std::vector<double> value;   /* reading of the representative record */
    std::vector<int64_t> rank;   /* original input position of that reading */
    std::vector<uint8_t> broken; /* broken[i]: open interval (i, i+1) */
    std::vector<SeriesRange> series;
    std::vector<Gap> gaps;
    int64_t n_records;  /* original input record count */
    int64_t n_distinct; /* timeline entries after duplicate collapse */
};

namespace {

inline bool series_in_range(int64_t sid, size_t n_series) {
    return sid >= 0 && static_cast<size_t>(sid) < n_series;
}

/* --------------------------------------------------------------------- */

bool build_timeline(align_index &idx, const double *t, const double *v,
                    const int64_t *s, size_t n, const int64_t *gap_series,
                    const double *gap_start, const double *gap_end,
                    size_t n_gaps, double max_gap) {
    /* Counting pass over the series ids: stable grouping of input positions. */
    std::vector<int64_t> cursor(idx.series.size(), 0);
    for (size_t i = 0; i < n; ++i) ++cursor[static_cast<size_t>(s[i])];
    int64_t running = 0;
    for (size_t sid = 0; sid < idx.series.size(); ++sid) {
        const int64_t count = cursor[sid];
        idx.series[sid].begin = running;
        running += count;
        idx.series[sid].end = running;
        cursor[sid] = idx.series[sid].begin;
    }
    std::vector<int32_t> grouped(n);
    for (size_t i = 0; i < n; ++i) {
        grouped[static_cast<size_t>(cursor[static_cast<size_t>(s[i])]++)] =
            static_cast<int32_t>(i);
    }
    std::vector<int64_t>().swap(cursor);

    std::vector<double> out_time;
    std::vector<double> out_value;
    std::vector<int64_t> out_rank;
    out_time.reserve(n);
    out_value.reserve(n);
    out_rank.reserve(n);
    std::vector<uint64_t> keys(n);
    std::vector<uint32_t> payload(n);
    std::vector<uint64_t> sorted(n);
    std::vector<uint32_t> sorted_payload(n);
    std::vector<uint64_t> scratch(n);
    std::vector<uint32_t> scratch_payload(n);
    std::vector<size_t> counts(65536);
    int64_t emitted = 0;
    for (size_t sid = 0; sid < idx.series.size(); ++sid) {
        const int64_t begin = idx.series[sid].begin;
        const int64_t end = idx.series[sid].end;
        const int64_t first_emitted = emitted;
        const size_t count = static_cast<size_t>(end - begin);
        if (count == 0) {
            idx.series[sid].begin = idx.series[sid].end = emitted;
            continue;
        }
        const int32_t *slice = grouped.data() + begin;
        for (size_t k = 0; k < count; ++k) {
            const uint32_t position = static_cast<uint32_t>(slice[k]);
            keys[k] = sortable_bits(t[position]);
            payload[k] = position;
        }
        radix_sort_keys(keys.data(), payload.data(), sorted.data(),
                        sorted_payload.data(), scratch.data(),
                        scratch_payload.data(), counts, count);
        /* Collapse runs of equal timestamps.  Stability guarantees the run's
         * last element is the greatest input position, i.e. "last upload wins". */
        size_t k = 0;
        while (k < count) {
            size_t j = k + 1;
            while (j < count && sorted[j] == sorted[k]) ++j;
            const int32_t keep =
                static_cast<int32_t>(sorted_payload[j - 1]);
            out_time.push_back(t[keep]);
            out_value.push_back(v[keep]);
            out_rank.push_back(static_cast<int64_t>(keep));
            ++emitted;
            k = j;
        }
        idx.series[sid].begin = first_emitted;
        idx.series[sid].end = emitted;
    }
    std::vector<int32_t>().swap(grouped);
    std::vector<uint64_t>().swap(keys);
    std::vector<uint32_t>().swap(payload);
    std::vector<uint64_t>().swap(sorted);
    std::vector<uint32_t>().swap(sorted_payload);
    std::vector<uint64_t>().swap(scratch);
    std::vector<uint32_t>().swap(scratch_payload);
    idx.n_distinct = emitted;
    idx.time.swap(out_time);
    idx.value.swap(out_value);
    idx.rank.swap(out_rank);

    /* Declared gaps sorted by (series, start, end). */
    const size_t n_series = idx.series.size();
    std::vector<int64_t> gaps_series(n_gaps);
    for (size_t g = 0; g < n_gaps; ++g) gaps_series[g] = gap_series[g];
    std::vector<size_t> gap_order(n_gaps);
    for (size_t g = 0; g < n_gaps; ++g) gap_order[g] = g;
    std::sort(gap_order.begin(), gap_order.end(), [&](size_t a, size_t b) {
        if (gaps_series[a] != gaps_series[b])
            return gaps_series[a] < gaps_series[b];
        if (gap_start[a] != gap_start[b]) return gap_start[a] < gap_start[b];
        return gap_end[a] < gap_end[b];
    });
    idx.gaps.resize(n_gaps);
    std::vector<int64_t> gap_counts(n_series, 0);
    for (size_t g = 0; g < n_gaps; ++g) {
        idx.gaps[g] = Gap{gap_start[gap_order[g]], gap_end[gap_order[g]]};
        ++gap_counts[static_cast<size_t>(gaps_series[gap_order[g]])];
    }
    int64_t gap_running = 0;
    for (size_t sid = 0; sid < n_series; ++sid) {
        idx.series[sid].gaps_begin = gap_running;
        gap_running += gap_counts[sid];
        idx.series[sid].gaps_end = gap_running;
    }
    std::vector<int64_t>().swap(gap_counts);
    std::vector<int64_t>().swap(gaps_series);

    /* Broken interval flags. */
    idx.broken.assign(idx.time.size(), 0);
    for (size_t sid = 0; sid < n_series; ++sid) {
        const SeriesRange &range = idx.series[sid];
        int64_t gi = range.gaps_begin;
        for (int64_t i = range.begin; i + 1 < range.end; ++i) {
            const double lo = idx.time[static_cast<size_t>(i)];
            const double hi = idx.time[static_cast<size_t>(i + 1)];
            bool broken = max_gap > 0.0 && (hi - lo) > max_gap;
            if (!broken) {
                while (gi < range.gaps_end &&
                       idx.gaps[static_cast<size_t>(gi)].end <= lo) {
                    ++gi;
                }
                for (int64_t g = gi; g < range.gaps_end; ++g) {
                    const Gap &gap = idx.gaps[static_cast<size_t>(g)];
                    if (gap.start >= hi) break;
                    /* Empty declarations [t, t) are no-ops. */
                    if (gap.start == gap.end) continue;
                    if (gap.start < hi && gap.end > lo) {
                        broken = true;
                        break;
                    }
                }
            }
            idx.broken[static_cast<size_t>(i)] = broken ? 1 : 0;
        }
    }
    return true;
}

} /* namespace */

extern "C" {

size_t align_index_records(const align_index *index) {
    return index ? static_cast<size_t>(index->n_distinct) : 0;
}

size_t align_index_series(const align_index *index) {
    return index ? index->series.size() : 0;
}

const char *align_version(void) { return "alignfast 1.0"; }

align_index *align_index_build(const double *t, const double *v,
                               const int64_t *s, size_t n,
                               const int64_t *gap_series,
                               const double *gap_start, const double *gap_end,
                               size_t n_gaps, double max_gap, int *error) {
    if (error) *error = ALIGN_OK;
    if (n > 0 && (!t || !v || !s)) {
        if (error) *error = ALIGN_ERR_ARGUMENT;
        return nullptr;
    }
    if (n_gaps > 0 && (!gap_series || !gap_start || !gap_end)) {
        if (error) *error = ALIGN_ERR_ARGUMENT;
        return nullptr;
    }
    if (n > static_cast<size_t>(std::numeric_limits<int32_t>::max())) {
        if (error) *error = ALIGN_ERR_ARGUMENT;
        return nullptr;
    }
    if (!std::isfinite(max_gap) || max_gap < 0.0) {
        if (error) *error = ALIGN_ERR_ARGUMENT;
        return nullptr;
    }
    int64_t max_series = -1;
    for (size_t i = 0; i < n; ++i) {
        if (!std::isfinite(t[i])) {
            if (error) *error = ALIGN_ERR_BAD_TIMESTAMP;
            return nullptr;
        }
        if (s[i] < 0) {
            if (error) *error = ALIGN_ERR_ARGUMENT;
            return nullptr;
        }
        if (s[i] > max_series) max_series = s[i];
    }
    /* Sparse, absurdly large ids would force a huge range table. */
    if (max_series > 8 * static_cast<int64_t>(n) + 4096) {
        if (error) *error = ALIGN_ERR_ARGUMENT;
        return nullptr;
    }
    for (size_t g = 0; g < n_gaps; ++g) {
        if (!std::isfinite(gap_start[g]) || !std::isfinite(gap_end[g]) ||
            gap_start[g] > gap_end[g]) {
            if (error) *error = ALIGN_ERR_BAD_GAP;
            return nullptr;
        }
        if (gap_series[g] < 0 || gap_series[g] > max_series) {
            if (error) *error = ALIGN_ERR_UNKNOWN_GAP_SERIES;
            return nullptr;
        }
    }

    std::unique_ptr<align_index> index(new (std::nothrow) align_index());
    if (!index) {
        if (error) *error = ALIGN_ERR_OUT_OF_MEMORY;
        return nullptr;
    }
    index->n_records = static_cast<int64_t>(n);
    index->n_distinct = 0;
    try {
        index->series.resize(static_cast<size_t>(max_series + 1));
        for (auto &range : index->series) range = SeriesRange{0, 0, 0, 0};
        if (n > 0) {
            build_timeline(*index, t, v, s, n, gap_series, gap_start, gap_end,
                           n_gaps, max_gap);
        }
        return index.release();
    } catch (const std::bad_alloc &) {
        if (error) *error = ALIGN_ERR_OUT_OF_MEMORY;
        return nullptr;
    }
}

void align_index_free(align_index *index) { delete index; }

int align_query(const align_index *index, const double *q_time,
                const int64_t *q_series, size_t n_queries, int mode,
                double *out_value, int64_t *out_position,
                int64_t *out_right_position, uint8_t *out_kind,
                uint8_t *out_reason, uint8_t *out_missing) {
    if (!index) return ALIGN_ERR_ARGUMENT;
    if (n_queries > 0 && (!q_time || !out_value || !out_position ||
                          !out_right_position || !out_kind || !out_reason ||
                          !out_missing)) {
        return ALIGN_ERR_ARGUMENT;
    }
    if (mode != ALIGN_MODE_HOLD && mode != ALIGN_MODE_LINEAR) {
        return ALIGN_ERR_ARGUMENT;
    }
    const double *times = index->time.data();
    const double *values = index->value.data();
    const int64_t *ranks = index->rank.data();
    const uint8_t *broken = index->broken.data();
    const size_t n_series = index->series.size();

    /* The batch loop is the hot path: it initialises the "missing" answer
     * first and then overwrites it for usable samples, so every branch is a
     * continue and the common case stays straight line code. */
    for (size_t qi = 0; qi < n_queries; ++qi) {
        const double q = q_time[qi];
        const int64_t sid = q_series ? q_series[qi] : 0;
        out_value[qi] = std::numeric_limits<double>::quiet_NaN();
        out_position[qi] = -1;
        out_right_position[qi] = -1;
        out_kind[qi] = ALIGN_KIND_MISSING;
        out_missing[qi] = 1;
        if (std::isnan(q)) {
            out_reason[qi] = ALIGN_REASON_BAD_TIME;
            continue;
        }
        if (q == -std::numeric_limits<double>::infinity()) {
            out_reason[qi] = ALIGN_REASON_BEFORE_START;
            continue;
        }
        if (!series_in_range(sid, n_series)) {
            out_reason[qi] = ALIGN_REASON_NO_SERIES;
            continue;
        }
        const SeriesRange &range = index->series[static_cast<size_t>(sid)];
        const int64_t begin = range.begin;
        const int64_t end = range.end;
        if (begin >= end) {
            out_reason[qi] = ALIGN_REASON_NO_SERIES;
            continue;
        }
        /* First index whose timestamp is greater than q, found with a
         * branchless binary search: the two conditional moves predict much
         * better than a branchy loop when queries arrive in arbitrary order. */
        int64_t lo = begin;
        int64_t hi = end;
        while (lo < hi) {
            const int64_t mid = lo + ((hi - lo) >> 1);
            const bool after = times[mid] <= q;
            lo = after ? mid + 1 : lo;
            hi = after ? hi : mid;
        }
        if (lo == begin) {
            out_reason[qi] = ALIGN_REASON_BEFORE_START;
            continue;
        }
        const int64_t i = lo - 1;
        const double anchor_time = times[i];
        const double anchor_value = values[i];
        if (q == anchor_time) {
            if (std::isnan(anchor_value)) {
                out_reason[qi] = ALIGN_REASON_NO_READING;
                continue;
            }
            out_reason[qi] = ALIGN_REASON_OK;
            out_value[qi] = anchor_value;
            out_position[qi] = ranks[i];
            out_kind[qi] = ALIGN_KIND_EXACT;
            out_missing[qi] = 0;
            continue;
        }
        if (i + 1 >= end) {
            out_reason[qi] = ALIGN_REASON_AFTER_END;
            continue;
        }
        if (broken[i]) {
            out_reason[qi] = ALIGN_REASON_GAP;
            continue;
        }
        const double next_time = times[i + 1];
        const double next_value = values[i + 1];
        if (std::isnan(anchor_value) ||
            (mode == ALIGN_MODE_LINEAR && std::isnan(next_value))) {
            out_reason[qi] = ALIGN_REASON_NO_READING;
            continue;
        }
        out_reason[qi] = ALIGN_REASON_OK;
        out_position[qi] = ranks[i];
        out_missing[qi] = 0;
        if (mode == ALIGN_MODE_HOLD) {
            out_value[qi] = anchor_value;
            out_kind[qi] = ALIGN_KIND_HOLD;
        } else {
            /* Keep this expression identical to reference.py; the build makes
             * contraction off so both sides produce the same double. */
            const double ratio = (q - anchor_time) / (next_time - anchor_time);
            out_value[qi] = anchor_value + (next_value - anchor_value) * ratio;
            out_right_position[qi] = ranks[i + 1];
            out_kind[qi] = ALIGN_KIND_INTERP;
        }
    }
    return ALIGN_OK;
}

} /* extern "C" */
