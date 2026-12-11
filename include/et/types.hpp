// et/types.hpp — public value types for the energy-review tool.
//
// Numerical contract (details in docs/design.md):
//   * t is a physical uint64 timestamp; fits use t exactly, never a display
//     origin, so slopes/errors are identical under any change of time origin.
//   * y NaN means *missing measurement*; +/-inf means *measured but not
//     usable*; the two are reported separately and never as "no change".
//   * w is non-negative and finite; default 1.
//   * "No change" (Constant) is only reported when every usable value is
//     bit-identical — proven exactly, not guessed from rounding.
#pragma once

#include <cstdint>
#include <limits>
#include <string>
#include <vector>

namespace et {

typedef unsigned __int128 u128;
typedef __int128 i128;

// Display-only timestamp offset: (t - origin) modulo 2^64.  Never used in fits.
inline std::uint64_t display_t(std::uint64_t t, std::uint64_t origin) {
    return t - origin; // unsigned wrap is defined and intentional
}

enum class TrendStatus : std::uint8_t {
    Missing,        // no record at all in the range
    AllMissing,     // records exist but every y is NaN (缺测)
    NonFiniteOnly,  // records exist, no finite y (all +/-inf)
    CoincidentTimes,// usable y but every timestamp is equal: slope undecidable
    TooFewEffective,// effective sample size <= 2 or all weights zero
    IllConditioned, // weight/time structure leaves no usable verdict
    Constant,       // every finite y bit-identical: proven no change
    Trend,          // slope determined; may itself be ~0
};

enum class ColumnStatus : std::uint8_t {
    NotPresent,    // column carries no finite value in the range
    AllMissing,    // every value is NaN
    NonFiniteOnly, // finite values absent, +/-inf present
    Indeterminate, // too few points, or spread below resolvable (near constant)
    Constant,      // every finite value bit-identical
    Varying,       // net change with a determined sign
    Mixed,         // variation exists but endpoints equal / sign inconsistent
};

const char* trend_status_name(TrendStatus s) noexcept;
const char* column_status_name(ColumnStatus s) noexcept;

// A value range in physical-time order (first/last are by t, not stream order).
struct ValueRange {
    bool has = false;
    std::uint64_t n = 0;             // finite values seen
    double min = 0.0, max = 0.0;
    std::uint64_t min_t = 0, max_t = 0;
    double first = 0.0, last = 0.0;  // smallest-t / largest-t finite value
    std::uint64_t first_t = 0, last_t = 0;
    bool bit_identical = true;       // all finite values bit-identical
};

// Result of the exact regression over one range/segment.
struct TrendReport {
    TrendStatus status = TrendStatus::Missing;
    bool determinate = false;        // a slope + error are trustworthy
    std::string reason;              // non-empty when not determinate

    double slope = 0.0;              // weighted LS slope, y-units per second
    double slope_err = 0.0;          // standard error of slope
    double ci_lo = 0.0, ci_hi = 0.0; // slope +/- 1.96 * err (if determinate)
    double slope_unweighted = 0.0;   // same fit with all w = 1
    bool weight_sign_flip = false;   // weighted vs unweighted slope sign differ
    bool weight_sign_flip_determined = false; // both fits determinate
    double condition = 0.0;      // time condition number (diagnostic)

    double total_weighted = 0.0;     // sum w_i * y_i over finite y
    double total_unweighted = 0.0;   // sum y_i over finite y

    std::uint64_t n = 0;             // records in range
    std::uint64_t n_usable = 0;      // finite y
    std::uint64_t n_missing = 0;     // y == NaN
    std::uint64_t n_nonfinite = 0;   // y == +/-inf
    std::uint64_t n_invalid = 0;     // bad weight (negative/inf/nan)

    std::uint64_t distinct_times = 0; // exact up to kDistinctCap, else cap+1
    bool distinct_capped = false;

    double weight = 0.0;             // sum of usable weights (A)
    double weight_eff = 0.0;         // (sum w)^2 / sum w^2 (Kish)
    double weight_max_share = 0.0;   // max w / sum w

    std::uint64_t first_t = 0, last_t = 0; // range where a verdict is possible
    double span_s = 0.0;             // last_t - first_t (exact seconds)
    bool empty_range = true;

    std::uint64_t window_lo = 0, window_hi = 0; // [lo, hi) in physical seconds
    bool window_set = false;
};

struct ColumnReport {
    std::string name;                // stable column name (colN if unnamed)
    ColumnStatus status = ColumnStatus::NotPresent;
    bool determinate = false;        // slope trustworthy
    std::string reason;

    std::uint64_t n = 0, n_missing = 0, n_nonfinite = 0;
    std::uint64_t distinct = 0;      // exact up to kDistinctCap
    bool distinct_capped = false;

    double slope = 0.0;              // per second (unweighted exact fit)
    double slope_err = 0.0;
    double first = 0.0, last = 0.0;
    std::uint64_t first_t = 0, last_t = 0;
    double min = 0.0, max = 0.0;
    double spread = 0.0;             // max - min (0 for constant)
    bool near_constant = false;      // spread below resolvable scale
};

struct Record {
    std::uint64_t t = 0;
    double y = std::numeric_limits<double>::quiet_NaN();
    double w = 1.0;
    std::vector<double> cols;

    bool y_missing() const { return y != y; }
    bool y_finite() const {
        return y == y && y != std::numeric_limits<double>::infinity() &&
               y != -std::numeric_limits<double>::infinity();
    }
    bool weight_ok() const {
        return w == w && w >= 0.0 && w != std::numeric_limits<double>::infinity();
    }
};

} // namespace et
