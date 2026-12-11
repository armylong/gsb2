// et/state.hpp — mergeable exact moments for one range/segment.
//
// All numeric mutations go through exact fixed-point accumulation (exact.hpp):
//   * merge_from() is element-wise integer addition -> exact, order-free;
//   * remove() is the exact inverse of add() -> rolling windows are exact.
//
// Verdicts that must never be guessed are computed **exactly from the
// moments**, so they are also merge-order invariant:
//   * "every usable y is identical" <=> n*F0 - D0^2 == 0 (sum of squared
//     deviations is a sum of non-negative squares);
//   * "every usable timestamp is identical" <=> n*C0 - B0^2 == 0.
// No floating-point threshold is involved in those two decisions.
#pragma once

#include "et/exact.hpp"
#include "et/types.hpp"

#include <cstdint>
#include <vector>

namespace et {

// Per-column exact (unweighted) moments.  The column's own sum of t and t^2
// are stored because the rows where a column is present differ from the rows
// where y is usable.
struct ColumnState {
    Acc s1;    // sum c
    Acc st;    // sum c*t
    Acc st2;   // sum c*t^2
    Acc s2;    // sum c^2
    Acc ct1;   // sum t        (rows where c is finite)
    Acc ct2;   // sum t^2      (rows where c is finite)
    std::uint64_t n = 0, n_missing = 0, n_nonfinite = 0;

    // Value-range provenance.  These fields are add-only; the rolling
    // engine recomputes them from the live window slice (see engine.cpp).
    bool has_val = false;
    double first = 0.0, last = 0.0, min = 0.0, max = 0.0;
    std::uint64_t first_t = 0, last_t = 0, min_t = 0, max_t = 0;

    void add_value(double c, std::uint64_t t, int sign);
    void merge_from(const ColumnState& o);
};

struct State {
    // weighted moments
    Acc A, B, C, D, E, F, G;
    // unweighted moments (sign-flip detection / unweighted fit)
    Acc A0, B0, C0, D0, E0, F0;

    std::uint64_t n = 0;          // all records
    std::uint64_t n_usable = 0;   // finite y with valid weight
    std::uint64_t n_missing = 0;  // y NaN
    std::uint64_t n_nonfinite = 0;// y +/-inf
    std::uint64_t n_invalid = 0;  // weight negative/NaN/inf
    std::uint64_t n_zero_weight = 0;

    // Time-range provenance among usable rows.  Add-only; the rolling engine
    // recomputes first/last from the live window slice.
    bool has_time = false;
    std::uint64_t first_t = 0, last_t = 0, min_t = 0, max_t = 0;

    // capped distinct-timestamp bookkeeping (diagnostic; the authoritative
    // "all coincide" test is the exact variance above).
    static constexpr std::uint64_t kTimesCap = 8192;
    std::vector<std::uint64_t> times; // sorted unique, truncated at kTimesCap
    bool times_capped = false;

    double weight_max = 0.0;
    std::vector<ColumnState> cols;

    void ensure_cols(size_t k);
    void add(const Record& r) { apply(r, +1); }
    void remove(const Record& r) { apply(r, -1); }
    void merge_from(const State& o);

    std::uint64_t distinct_times() const { return times.size(); }

private:
    void apply(const Record& r, int sign);
    void accumulate_usable(const Record& r, int sign);
};

} // namespace et
