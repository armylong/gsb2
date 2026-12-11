// et/engine.hpp — chunked accumulation, segments, rolling windows, reports.
//
// Contracts the implementation must keep:
//   * add() is streaming and O(columns) per row; it keeps no per-row storage,
//     so a million rows use a fixed, tiny amount of memory.
//   * merge() combines exact integer moments; any chunking of the input and
//     any merge order yields bit-identical reports to a single pass.
//   * a segment/range report is the State of *exactly* the rows whose
//     physical t lies in the range — built by routing rows during the pass,
//     never by subtracting rounded sums.
//   * rolling windows are maintained by adding the entering row and removing
//     the leaving one; removal is the exact inverse, so a window report equals
//     a batch report over the same rows and contains nothing outside it.
#pragma once

#include "et/regress.hpp"
#include "et/state.hpp"
#include "et/types.hpp"

#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <vector>

namespace et {

struct ColumnSpec {
    std::string name;
};

// Physical-time half-open range [lo, hi).  absent bound = unbounded.
struct Range {
    bool has_lo = false, has_hi = false;
    std::uint64_t lo = 0, hi = 0;
    bool contains(std::uint64_t t) const {
        if (has_lo && t < lo) return false;
        if (has_hi && t >= hi) return false;
        return true;
    }
};

struct SegmentedReport {
    Range range;
    TrendReport trend;
};

struct Report {
    TrendReport whole;                        // the range requested
    std::vector<SegmentedReport> segments;    // before/after split, if asked
    std::vector<ColumnReport> columns;        // the whole range
    std::vector<std::vector<ColumnReport>> segment_columns;
    std::uint64_t origin = 0;                 // display origin (render only)
};

// Accumulator for one time range.  A key labels it in reports.
class Engine {
public:
    explicit Engine(std::vector<ColumnSpec> cols = {}) : specs_(std::move(cols)) {}

    // Stream one row.  Returns false if rejected; `reason` (optional) explains.
    bool add(const Record& r, std::string* reason = nullptr);

    // Merge another engine (same column list).  Exact; callable in any order.
    bool merge(const Engine& other, std::string* reason = nullptr);

    // Request an extra segment to be accumulated in the same pass, reported
    // alongside.  Call before feeding rows.  (Segments are routed by t.)
    void add_segment(const std::string& label, Range r, bool internal = false);

    // Report.  `range` restricts to rows in [lo,hi); if it matches exactly one
    // pre-declared segment, that segment's state is used; an arbitrary range
    // requires rows to have been retained (see retain_rows()).
    Report report(Range range = {}, std::uint64_t origin = 0);

    const State& full_state() const { return state_; }
    const std::vector<ColumnSpec>& columns() const { return specs_; }
    std::uint64_t rows() const { return state_.n; }

    // Display origin applied to the next report() calls by default.
    std::uint64_t origin = 0;

private:
    State state_;
    std::vector<ColumnSpec> specs_;

    struct NamedSegment {
        std::string label;
        Range range;
        State state;
        bool internal = false; // routed-only; not listed as a report segment
    };
    std::vector<NamedSegment> segments_;
};

// Rolling windows over a time-sorted stream.  For each window start t_i, the
// report covers exactly rows with t_i <= t < t_i + window_s (each row enters
// and leaves once).  `records` must be sorted by t.
void rolling_windows(const std::vector<Record>& records, std::uint64_t window_s,
                     const std::vector<ColumnSpec>& cols, std::uint64_t origin,
                     const std::function<void(std::uint64_t lo, const Report&)>& cb);

} // namespace et
