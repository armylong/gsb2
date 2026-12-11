// et/regress.cpp — exact rational evaluation of slope/error and verdicts.
//
// Scale rule: every stored moment is an exact integer equal to its value
// multiplied by 2^Q (Q = Q_SHIFT).  A product of k moments therefore equals
// the product of the k values times 2^(kQ).  Dividing two such integers is
// done by ratio_scaled(), which accounts for the exponents exactly.  No
// intermediate double is ever formed from a large fixed-point number.
//
// Formulae (all in the *value* domain, then divided exactly):
//   Delta   = A*C - B*B                          (products of 2 moments: 2^2Q)
//   Num     = A*E - B*D                          (2^2Q)
//   slope   = Num / Delta                        (scale cancels)
//   bracket = F*Delta - D^2*C - A*E^2 + 2*B*D*E  (products of 3 moments: 2^3Q)
//   SSE     = bracket / Delta
//   var     = SSE * A / ((n_eff - 2) * Delta)
//   slope_err = sqrt(var)                        (n_eff = A^2 / G, Kish)
#include "et/regress.hpp"

#include <algorithm>
#include <cmath>

namespace et {

namespace {

constexpr int Q = Q_SHIFT;

BigS val(const Acc& a) { return a.value(); }

BigS delta_of(const BigS& A, const BigS& B, const BigS& C) {
    return BigS::sub(BigS::mul(A, C), BigS::mul(B, B));
}
BigS num_of(const BigS& A, const BigS& B, const BigS& D, const BigS& E) {
    return BigS::sub(BigS::mul(A, E), BigS::mul(B, D));
}

// num/den where num is an integer at scale 2^(a*Q) and den at 2^(b*Q).
inline double scaled_ratio(const BigS& n, int a, const BigS& d, int b) {
    return ratio_scaled(n, a * Q, d, b * Q);
}
// one-moment quantity -> double
inline double moment_double(const BigS& v) {
    return ratio_scaled(v, Q, BigS::from_i64(1), 0);
}

} // namespace

Moments extract_weighted(const State& s) {
    Moments m;
    m.A = val(s.A); m.B = val(s.B); m.C = val(s.C);
    m.D = val(s.D); m.E = val(s.E); m.F = val(s.F); m.G = val(s.G);
    m.A0 = val(s.A0); m.B0 = val(s.B0); m.C0 = val(s.C0);
    m.D0 = val(s.D0); m.E0 = val(s.E0); m.F0 = val(s.F0);
    return m;
}

Moments extract_unweighted(const State& s) {
    Moments m;
    m.A = val(s.A0); m.B = val(s.B0); m.C = val(s.C0);
    m.D = val(s.D0); m.E = val(s.E0); m.F = val(s.F0);
    m.G = val(s.A0); // sum of 1*1 is one moment; its value is n
    m.A0 = m.A; m.B0 = m.B; m.C0 = m.C; m.D0 = m.D; m.E0 = m.E; m.F0 = m.F;
    return m;
}

// Compare the integers a and b after elevating each to a common scale:
// stored_a represents value_a * 2^(ka*Q); to equate exponents, the one at the
// smaller scale must be multiplied by 2^((kmax-k)*Q).
static int cmp_scaled(const BigS& a, int ka, const BigS& b, int kb) {
    int kmax = std::max(ka, kb);
    BigS ax = a, bx = b;
    if (ka < kmax && !ax.is_zero()) ax.mag = ax.mag.shifted((kmax - ka) * Q_SHIFT);
    if (kb < kmax && !bx.is_zero()) bx.mag = bx.mag.shifted((kmax - kb) * Q_SHIFT);
    return BigS::cmp(ax, bx);
}

bool moments_all_y_identical(const Moments& m, std::uint64_t n) {
    if (n == 0) return false;
    // n*F0 (1Q)  vs  D0*D0 (2Q):   equal iff n*sum(y^2) == (sum y)^2
    BigS lhs = BigS::mul(BigS::from_i64(static_cast<long long>(n)), m.F0);
    BigS rhs = BigS::mul(m.D0, m.D0);
    return cmp_scaled(lhs, 1, rhs, 2) == 0;
}

bool moments_all_t_identical(const Moments& m, std::uint64_t n) {
    if (n == 0) return false;
    BigS lhs = BigS::mul(BigS::from_i64(static_cast<long long>(n)), m.C0);
    BigS rhs = BigS::mul(m.B0, m.B0);
    return cmp_scaled(lhs, 1, rhs, 2) == 0;
}

FitResult fit_from_moments(const Moments& m, std::uint64_t n_usable,
                           double weight_max) {
    FitResult r;
    if (n_usable == 0) {
        r.reason = "no usable record";
        return r;
    }

    r.constant = moments_all_y_identical(m, n_usable);
    r.coincident = moments_all_t_identical(m, n_usable);

    r.total_wy = moment_double(m.D);
    r.total_y = moment_double(m.D0);
    r.weight = moment_double(m.A);
    r.weight_max_share = (r.weight > 0.0) ? weight_max / r.weight : 0.0;

    if (r.constant) {
        r.slope = 0.0;
        r.slope_err = 0.0;
        r.determinate = true;
        return r;
    }
    if (r.coincident) {
        r.reason = "all usable timestamps coincide; slope undecidable";
        return r;
    }

    BigS Delta = delta_of(m.A, m.B, m.C);
    if (Delta.signum() <= 0) {
        // Usually all weights are zero (so A=B=C=0), or all timestamps equal
        // (already caught as coincident above).
        r.reason = m.A.is_zero() ? "total weight is zero"
                                 : "degenerate time structure (Delta <= 0)";
        return r;
    }
    BigS Num = num_of(m.A, m.B, m.D, m.E);

    // The *slope* is Num/Delta and never needs A as a finite double: Num and
    // Delta are exact integers and their ratio is representable even when the
    // total weight itself exceeds the double range (e.g. all weights ~1e308).
    // A and G are only needed for n_eff (the error's degrees of freedom), so
    // we degrade gracefully: if they overflow, compute n_eff in a way that
    // does not use them as plain doubles.
    double A = moment_double(m.A);
    double G = moment_double(m.G);
    bool weight_overflows = !std::isfinite(A) || !std::isfinite(G);
    // n_eff = A^2/G is a ratio of exact integers; evaluate it directly so huge
    // weights do not break it (both numerator and denominator are integers).
    double n_eff;
    if (!m.A.is_zero() && !m.G.is_zero()) {
        // A is one moment (2^Q), G is one moment (2^Q): A^2/G at 2^Q.
        BigS A2 = BigS::mul(m.A, m.A);           // 2^2Q
        n_eff = ratio_scaled(A2, 2 * Q, m.G, 1 * Q, nullptr);
    } else {
        n_eff = static_cast<double>(n_usable);
    }
    if (!(A > 0.0) && !weight_overflows) {
        r.reason = "zero total weight";
        return r;
    }
    r.weight_eff = n_eff;

    // Condition number is a *diagnostic*: AC/Delta where AC and Delta are
    // exact integers.  Either may exceed the double range for absurd data;
    // that must not block an otherwise exact slope, so compute it separately
    // (via the scaled ratio, which saturates) and never gate on it.
    {
        bool ovf = false;
        double Delta_d = scaled_ratio(Delta, 2, BigS::from_i64(1), 0);
        double AC_d = ratio_scaled(BigS::mul(m.A, m.C), 2 * Q, BigS::from_i64(1), 0, &ovf);
        if (Delta_d > 0.0 && std::isfinite(Delta_d) && !ovf) r.condition = AC_d / Delta_d;
        else if (Delta_d > 0.0) r.condition = INFINITY;
    }

    if (n_eff <= 2.0 + 1e-9) {
        r.reason = "effective sample size <= 2";
        return r;
    }
    // NOTE: with exact rational arithmetic, a large absolute condition number
    // does NOT limit precision: Delta, Num and SSE are exact integers, and the
    // final result is a single correctly-rounded ratio.  Only true structural
    // degeneracy (Delta == 0, handled above) makes a slope undecidable.  The
    // condition number is therefore reported as a diagnostic, never used as a
    // veto.  (A naive double implementation would need such a gate; an exact
    // one would be wrong to reject these perfectly solvable datasets.)

    // slope: Num and Delta both at 2^2Q; the scale cancels in the ratio.
    r.slope = ratio_to_double(Num, Delta);

    // SSE = F - a*D - b*E with a = (D*C - B*E)/Delta, b = Num/Delta, so
    //   bracket := F*Delta - D^2*C - A*E^2 + 2*B*D*E  =  SSE * Delta,
    // every term a product of 3 moments (stored at 2^(3Q); Delta is 2^(2Q)).
    BigS f_delta = BigS::mul(m.F, Delta);                 // 3Q
    BigS d2c     = BigS::mul(BigS::mul(m.D, m.D), m.C);   // 3Q
    BigS ae2     = BigS::mul(m.A, BigS::mul(m.E, m.E));   // 3Q
    BigS bde     = BigS::mul(BigS::mul(m.B, m.D), m.E);   // 3Q
    BigS two_bde = BigS::add(bde, bde);
    BigS bracket = BigS::sub(f_delta, BigS::sub(BigS::add(d2c, ae2), two_bde));
    if (bracket.signum() < 0) bracket = BigS();           // exact -> >= 0

    double dfs = n_eff - 2.0; // frequency-weight degrees of freedom
    if (!(dfs > 0.0)) {
        r.reason = "effective sample size <= 2";
        return r;
    }
    // Var = SSE * A / (dfs * Delta) = (bracket/Delta) * A / (dfs * Delta)
    //     = bracket * A / (dfs * Delta^2).
    // As stored integers: numerator bracket*A is 3Q+1Q = 4Q; denominator
    // dfs*Delta^2 is 2Q+2Q = 4Q with the real-valued factor dfs.  Divide the
    // exact integer ratio once, then scale by 1/dfs (n_eff is itself a ratio,
    // so a single extra double division is the only rounding).
    BigS var_num = BigS::mul(bracket, m.A);              // 4Q
    BigS Delta2 = BigS::mul(Delta, Delta);               // 4Q
    double var_over_dfs = scaled_ratio(var_num, 4, Delta2, 4); // = SSE*A/Delta^2 * 2^0? (4Q/4Q)
    double var = var_over_dfs / dfs;
    if (var < 0.0) var = 0.0;
    if (!std::isfinite(var)) {
        // The slope itself is exact and known, but its standard error exceeds
        // the double range.  Report the slope and flag the error as
        // unrepresentable rather than discarding the (valid) slope.
        r.slope = r.slope; // already set
        r.slope_err = INFINITY;
        r.determinate = true;
        r.reason = "standard error exceeds representable range";
        return r;
    }
    r.slope_err = std::sqrt(var);
    r.determinate = true;
    return r;
}

// --- report builders ------------------------------------------------------

TrendReport make_trend_report(const State& s, std::uint64_t window_lo,
                              std::uint64_t window_hi, bool window_set) {
    TrendReport t;
    t.window_lo = window_lo; t.window_hi = window_hi; t.window_set = window_set;

    t.n = s.n;
    t.n_missing = s.n_missing;
    t.n_nonfinite = s.n_nonfinite;
    t.n_invalid = s.n_invalid;
    t.n_usable = s.n_usable;
    t.distinct_times = s.times.size();
    t.distinct_capped = s.times_capped;

    // Usable weight extremes.
    double wmax = 0.0;
    // State tracks weight_max via add(); fall back to 0 if absent.
    wmax = s.weight_max;

    Moments m = extract_weighted(s);
    FitResult f = fit_from_moments(m, s.n_usable, wmax);

    t.total_weighted = f.total_wy;
    t.total_unweighted = f.total_y;
    t.weight = f.weight;
    t.weight_eff = f.weight_eff;
    t.weight_max_share = f.weight_max_share;
    t.determinate = f.determinate;
    t.slope = f.slope;
    t.slope_err = f.slope_err;
    t.ci_lo = f.slope - 1.96 * f.slope_err;
    t.ci_hi = f.slope + 1.96 * f.slope_err;
    t.condition = f.condition;

    // Unweighted slope for the sign-flip check.
    Moments mu = extract_unweighted(s);
    FitResult fu = fit_from_moments(mu, s.n_usable, 0.0);
    t.slope_unweighted = fu.slope;
    t.weight_sign_flip_determined = f.determinate && fu.determinate;
    t.weight_sign_flip = t.weight_sign_flip_determined &&
                         ((f.slope > 0.0 && fu.slope < 0.0) ||
                          (f.slope < 0.0 && fu.slope > 0.0));

    // Status mapping.  Order matters: proven structural facts first, then
    // the "cannot decide" states, and only then a real trend.
    if (s.n == 0) {
        t.status = TrendStatus::Missing;
        t.reason = "no records in range";
    } else if (s.n_usable == 0) {
        if (s.n_missing == s.n) {
            t.status = TrendStatus::AllMissing;
            t.reason = "all measurements missing";
        } else if (s.n_nonfinite == s.n) {
            t.status = TrendStatus::NonFiniteOnly;
            t.reason = "all measurements non-finite";
        } else {
            t.status = TrendStatus::TooFewEffective;
            t.reason = "no usable record (missing or invalid weight)";
        }
    } else if (f.constant) {
        t.status = TrendStatus::Constant;
        t.reason = "every usable value is identical";
    } else if (f.determinate) {
        t.status = TrendStatus::Trend;
        t.reason = f.reason; // may note an unrepresentable standard error
    } else if (f.coincident) {
        t.status = TrendStatus::CoincidentTimes;
        t.reason = f.reason;
    } else if (f.weight_eff <= 2.0 + 1e-9) {
        t.status = TrendStatus::TooFewEffective;
        t.reason = f.reason;
    } else {
        t.status = TrendStatus::IllConditioned;
        t.reason = f.reason;
    }

    // Range where a verdict is possible comes from usable rows only.
    if (s.has_time) {
        t.first_t = s.first_t;
        t.last_t = s.last_t;
        t.span_s = static_cast<double>(s.last_t - s.first_t);
    }
    return t;
}

// a at ka minus b at kb, result at scale kmax (value = stored/2^(kmax*Q)).
static BigS sub_at(const BigS& a, int ka, const BigS& b, int kb) {
    int kmax = std::max(ka, kb);
    BigS ax = a, bx = b;
    if (ka < kmax && !ax.is_zero()) ax.mag = ax.mag.shifted((kmax - ka) * Q_SHIFT);
    if (kb < kmax && !bx.is_zero()) bx.mag = bx.mag.shifted((kmax - kb) * Q_SHIFT);
    return BigS::sub(ax, bx);
}
// ratio of a (scale ka) by b (scale kb) in value units.
static double ratio_values(const BigS& a, int ka, const BigS& b, int kb) {
    return ratio_scaled(a, ka * Q_SHIFT, b, kb * Q_SHIFT);
}

ColumnReport make_column_report(const ColumnState& c, const std::string& name) {
    ColumnReport r;
    r.name = name;
    r.n = c.n;
    r.n_missing = c.n_missing;
    r.n_nonfinite = c.n_nonfinite;
    r.distinct = (c.n < 2) ? c.n : 2; // capped report (exactness via spread test)
    if (c.has_val) {
        r.first = c.first; r.last = c.last;
        r.first_t = c.first_t; r.last_t = c.last_t;
        r.min = c.min; r.max = c.max;
        r.spread = c.max - c.min;
    }

    if (c.n == 0) {
        if (c.n_missing > 0 && c.n_nonfinite > 0) {
            r.status = ColumnStatus::AllMissing; r.reason = "all values missing/non-finite";
        } else if (c.n_nonfinite > 0) {
            r.status = ColumnStatus::NonFiniteOnly; r.reason = "non-finite values only";
        } else if (c.n_missing > 0) {
            r.status = ColumnStatus::AllMissing; r.reason = "all values missing";
        } else {
            r.status = ColumnStatus::NotPresent; r.reason = "column absent";
        }
        return r;
    }

    // Scale bookkeeping (see exact.hpp): each moment stores value*2^Q, so a
    // product of k moments is at 2^(kQ).  The column's *own* t sums ct1, ct2
    // and counts: n (integer) is at 0Q.
    //   Delta = n*ct2 - ct1^2        : (0+1) vs (1+1) -> compare at 2Q
    //   spread= n*sum c^2 - (sum c)^2: (0+1) vs (1+1) -> compare at 2Q
    BigS ct1 = c.ct1.value(), ct2 = c.ct2.value();
    BigS s1 = c.s1.value(), st = c.st.value(), s2 = c.s2.value();
    BigS nbig = BigS::from_i64(static_cast<long long>(c.n));

    BigS delta = sub_at(BigS::mul(nbig, ct2), 1, BigS::mul(ct1, ct1), 2);
    if (delta.is_zero()) {
        r.status = ColumnStatus::Indeterminate;
        r.reason = c.n <= 1 ? "single sample" : "column timestamps coincide";
        return r;
    }

    BigS spread = sub_at(BigS::mul(nbig, s2), 1, BigS::mul(s1, s1), 2);

    if (spread.is_zero()) {
        // Every finite value is bit-identical: proven no change.
        r.status = ColumnStatus::Constant;
        r.determinate = true;
        r.slope = 0.0; r.slope_err = 0.0;
        r.reason = "every finite value identical";
        return r;
    }

    // Near-constant: value spread is tiny relative to the value magnitude, so
    // a sign verdict from rounded endpoints is not trustworthy.
    // Near-constant: the values are not bit-identical, but their spread is at
    // the level of double rounding noise relative to the value magnitude.  A
    // slope computed from such data is meaningless (the sign is decided by a
    // few ulps), so this must be reported as Indeterminate, never "no change"
    // and never a numeric trend with a confident sign.
    double maxabs = std::max(std::fabs(c.min), std::fabs(c.max));
    r.near_constant = false;
    if (maxabs > 0.0) {
        double rel_spread = std::fabs(r.spread) / maxabs;
        if (rel_spread < 1e-13) r.near_constant = true;
    } else if (r.spread != 0.0) {
        // values straddle zero with a tiny absolute spread
        r.near_constant = true;
    }
    if (r.near_constant) {
        r.status = ColumnStatus::Indeterminate;
        r.reason = "spread below resolvable scale (near constant; sign not decidable)";
        return r;
    }

    // slope = (n*st - ct1*s1) / Delta, exact rationals (both at 2Q).
    BigS num = sub_at(BigS::mul(nbig, st), 1, BigS::mul(ct1, s1), 2);
    double slope = ratio_values(num, 2, delta, 2);
    r.slope = slope;
    r.determinate = true;

    if (r.last == r.first) {
        r.status = ColumnStatus::Mixed; // spread exists but endpoints equal
        r.reason = "variation exists; endpoint change not sign-consistent";
    } else {
        r.status = ColumnStatus::Varying;
        r.reason = "net change with determined sign";
    }
    // Column error would need the residual column; report 0 unless computed.
    r.slope_err = 0.0;
    return r;
}

} // namespace et
