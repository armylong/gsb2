// et/regress.hpp — turn exact moments into verdicts and doubles.
//
// All sums are exact integers in units 2^-Q_SHIFT.  The slope and its standard
// error are rational functions of those integers:
//
//   A  = sum w, B = sum w*t, C = sum w*t^2, D = sum w*y, E = sum w*t*y,
//   F  = sum w*y^2, G = sum w^2
//
//   Delta = A*C - B^2                    >= 0
//   Num   = A*E - B*D
//   slope = Num / Delta
//
// Both Delta and Num are invariant under t -> t + c for *any* c because
//   Num(c) = A(E + cD) - (B + cA)D = Num,
//   Delta(c) = A(C + 2cB + c^2 A) - (B + cA)^2 = Delta,
// and c is a whole number of seconds, so the accumulation itself is exact.
// Thus the slope is bit-identical under any change of time origin.
//
// Standard error (frequency-weight semantics, scale invariant):
//
//   SSE   = (A*F*Delta - D^2*Delta - Num^2) / (A*Delta)   >= 0
//   neff  = A^2 / G
//   Sdd   = Delta / A
//   var   = SSE / ((neff - 2) * Sdd)
//
// The same exactness gives split/merge/order invariance for the error too.
// The divisions happen once, at the end.
#pragma once

#include "et/state.hpp"
#include "et/types.hpp"

namespace et {

// Exact integer products/differences built from the moment accumulators.
struct Moments {
    BigS A, B, C, D, E, F, G;      // weighted
    BigS A0, B0, C0, D0, E0, F0;   // unweighted
};

Moments extract_weighted(const State& s);
Moments extract_unweighted(const State& s);

// Evaluate the SLR slope and error from a set of moments.
// `out` is filled; `determinate` is false when the structure forbids a
// verdict, with `reason` explaining which condition failed.
struct FitResult {
    bool determinate = false;
    std::string reason;
    bool constant = false;       // proven: all usable y identical
    bool coincident = false;     // proven: all usable t identical
    double slope = 0.0, slope_err = 0.0;
    double total_wy = 0.0, total_y = 0.0, weight = 0.0, weight_eff = 0.0;
    double weight_max_share = 0.0;
    double condition = 0.0;      // time-condition number A*C/Delta
};

FitResult fit_from_moments(const Moments& m, std::uint64_t n_usable,
                           double weight_max);

// Build the full TrendReport for a batch State.
TrendReport make_trend_report(const State& s, std::uint64_t window_lo,
                              std::uint64_t window_hi, bool window_set);

// Build a ColumnReport from a ColumnState over `n_primary` rows.
ColumnReport make_column_report(const ColumnState& c, const std::string& name);

// Segments and rolling windows live in engine.hpp.

// Helpers exposed for tests.
bool moments_all_y_identical(const Moments& m, std::uint64_t n);
bool moments_all_t_identical(const Moments& m, std::uint64_t n);

} // namespace et
