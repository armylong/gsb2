// numeric.h -- finite-safe primitives and order-invariant exact summation.
//
// Every value that leaves this library is finite: no NaN, no +/-inf.  Where a
// true magnitude lies outside the range of double we saturate and expose the
// log-domain value instead, so callers can still reason about it.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <utility>
#include <limits>
#include <vector>

namespace ope {

inline constexpr double kMaxFinite = std::numeric_limits<double>::max();
inline constexpr double kMinFinite = std::numeric_limits<double>::lowest();
inline constexpr double kInf = std::numeric_limits<double>::infinity();
inline constexpr double kNaN = std::numeric_limits<double>::quiet_NaN();

// log(DBL_MAX) and log(DBL_TRUE_MIN), rounded conservatively inwards.
inline constexpr double kLogMax = 709.78271289338397;
inline constexpr double kLogTrueMin = -745.13321910194111;

// Finite stand-in for "minus infinity" in log space.  Kept well away from the
// overflow edge so that further arithmetic on it stays finite.
inline constexpr double kLogFloor = -1.0e308;
inline constexpr double kLogCeil = 1.0e308;

// ---------------------------------------------------------------------------
// Scalar guards.
// ---------------------------------------------------------------------------
inline bool is_finite(double x) { return std::isfinite(x); }

/// Bit pattern of a double (used only to make merge()'s internal ordering
/// total, so merging is a pure function of the multiset of inputs).
inline std::uint64_t bits_of(double x) {
  std::uint64_t u;
  std::memcpy(&u, &x, sizeof u);
  return u;
}

/// exp() that never returns inf/NaN.  Saturates at DBL_MAX and underflows to 0.
inline double safe_exp(double x) {
  if (!std::isfinite(x)) {
    // +inf -> saturation, -inf/NaN -> 0.  NaN should be handled upstream, but
    // returning 0 here keeps the "no NaN escapes" contract.
    return x > 0 ? kMaxFinite : 0.0;
  }
  if (x >= kLogMax) return kMaxFinite;
  if (x <= kLogTrueMin) return 0.0;
  return std::exp(x);
}

/// log() that never returns NaN or +inf.  Non-positive -> finite floor.
inline double safe_log(double x) {
  if (x != x) return kLogFloor;           // NaN
  if (x <= 0.0) return kLogFloor;
  if (x > kMaxFinite) return kLogCeil;    // +inf
  double l = std::log(x);
  if (l > kLogCeil) return kLogCeil;
  return l;
}

/// Map any double into a finite one.  NaN and -inf map to `fallback`.
inline double finite_or(double x, double fallback = 0.0) {
  if (x != x) return fallback;
  if (x > kMaxFinite) return kMaxFinite;
  if (x < kMinFinite) return kMinFinite;
  return x;
}

/// Map a log value into the halfline of finite logs.
inline double finite_log(double x) {
  if (x != x) return kLogFloor;
  if (x > kLogCeil) return kLogCeil;
  if (x < kLogFloor) return kLogFloor;
  return x;
}

/// e^log_value, saturated to [0, DBL_MAX].
inline double log_to_value(double log_value) {
  return safe_exp(finite_log(log_value));
}

/// log|value| of a real number; returns kLogFloor for 0 and maps non-finite
/// inputs safely.  Sign is reported separately by the estimator API.
inline double log_abs(double x) {
  if (x != x) return kLogFloor;
  if (x == 0.0) return kLogFloor;
  double ax = std::fabs(x);
  if (ax > kMaxFinite) return kLogCeil;
  return std::log(ax);
}

/// Numerically stable log(exp(a) + exp(b)) with finite-safe semantics.
inline double log_add_exp(double a, double b) {
  // Map non-finite inputs onto finite sentinels first.
  if (!std::isfinite(a)) a = a < 0 ? kLogFloor : kLogCeil;
  if (!std::isfinite(b)) b = b < 0 ? kLogFloor : kLogCeil;
  if (a <= kLogFloor && b <= kLogFloor) return kLogFloor;
  if (b > a) std::swap(a, b);
  if (b <= kLogFloor) return a;
  double d = b - a;                      // <= 0
  if (d <= -745.0) return a;
  return finite_log(a + std::log1p(std::exp(d)));
}

// ---------------------------------------------------------------------------
// ExactSum: Shewchuk's expansion sum, with the final rounding transcribed
// bit-faithfully from CPython's math.fsum (msum/sum_exact).
//
// Property the rest of the library leans on: value() is the correctly rounded
// exact sum of the added doubles, so it is a function of the multiset of
// inputs alone and not of their order.  Because an expansion is itself an
// exact representation, `merge` preserves that property: splitting a stream
// into arbitrary batches and merging in any order gives the identical double
// back.  Verified bit-for-bit against math.fsum by test_numeric and a
// randomized cross-check in the development log.
// ---------------------------------------------------------------------------

class ExactSum {
 public:
  ExactSum() = default;

  void clear() {
    partials_.clear();
    nan_seen_ = false;
    pos_inf_seen_ = false;
    neg_inf_seen_ = false;
    overflow_ = false;
    overflow_sign_ = 0.0;
  }

  void add(double x) {
    if (x == x) {
      if (x == 0.0) return;              // also drops -0.0
      if (x == kInf) { pos_inf_seen_ = true; return; }
      if (x == -kInf) { neg_inf_seen_ = true; return; }
    } else {
      nan_seen_ = true;                  // ignore NaN, flag it
      return;
    }
    // Shewchuk grow-expansion-sum: keep partials non-overlapping.
    std::size_t i = 0;
    const std::size_t n = partials_.size();
    for (std::size_t j = 0; j < n; ++j) {
      double y = partials_[j];
      if (std::fabs(x) < std::fabs(y)) std::swap(x, y);
      double hi = x + y;
      if (!std::isfinite(hi)) {          // overflow: saturate, keep finite
        overflow_ = true;
        overflow_sign_ = x < 0 ? -1.0 : 1.0;
        return;
      }
      double lo = y - (hi - x);
      if (lo != 0.0) partials_[i++] = lo;
      x = hi;
    }
    partials_.resize(i);
    partials_.push_back(x);
  }

  /// Fold another exact accumulator into this one.  Exact and order-invariant.
  void merge(const ExactSum& other) {
    nan_seen_ |= other.nan_seen_;
    pos_inf_seen_ |= other.pos_inf_seen_;
    neg_inf_seen_ |= other.neg_inf_seen_;
    overflow_ |= other.overflow_;
    if (other.overflow_ && overflow_sign_ == 0.0)
      overflow_sign_ = other.overflow_sign_;
    // A merged expansion is exactly the union of two non-overlapping
    // expansions, but that union need not itself be canonical.  value() rounds
    // an expansion on the assumption that it is canonical (non-overlapping,
    // partials ascending in magnitude), so renormalise the union here as well:
    // re-add every partial in ascending-magnitude order so the grow loop
    // rebuilds a canonical expansion, then the correctly-rounded value() is
    // exactly the value of the union.
    std::vector<double> all = partials_;
    all.insert(all.end(), other.partials_.begin(), other.partials_.end());
    typedef std::pair<double, std::uint64_t> Key;  // magnitude, then bit pattern
    std::vector<Key> keys;
    keys.reserve(all.size());
    for (double v : all) keys.emplace_back(std::fabs(v), bits_of(v));
    std::sort(keys.begin(), keys.end(),
              [](const Key& a, const Key& b) {
                return a.first < b.first ||
                       (a.first == b.first && a.second < b.second);
              });
    partials_.clear();
    for (const Key& k : keys) {
      double v;
      std::memcpy(&v, &k.second, sizeof(double));
      add(v);
    }
  }

  std::size_t size() const { return partials_.size(); }  // expansion length

  /// Correctly rounded exact sum, following CPython's `math.fsum` (msum /
  /// sum_exact by Raymond Hettinger and Mark Dickinson) exactly.
  ///
  /// Precondition: `partials_` is non-overlapping and strictly increasing in
  /// magnitude, which add() maintains and merge() restores.
  double value() const {
    if (nan_seen_) return kNaN;          // only reported, sanitised by callers
    if (pos_inf_seen_ && neg_inf_seen_) return kNaN;
    if (pos_inf_seen_) return kMaxFinite;
    if (neg_inf_seen_) return kMinFinite;
    if (overflow_) return overflow_sign_ < 0 ? kMinFinite : kMaxFinite;

    std::size_t n = partials_.size();
    if (n == 0) return 0.0;
    double hi = partials_[--n];
    double lo = 0.0;
    // Accumulate from the top until the sum first becomes inexact.
    while (n > 0) {
      double x = hi;
      double y = partials_[--n];
      hi = x + y;
      double yr = hi - x;
      lo = y - yr;
      if (lo != 0.0) break;
    }
    // Half-even correction across multiple partials: the residual and the next
    // partial point the same way, so bias the rounding by one ulp.
    if (n > 0 && ((lo < 0.0 && partials_[n - 1] < 0.0) ||
                  (lo > 0.0 && partials_[n - 1] > 0.0))) {
      double y = lo * 2.0;
      double x = hi + y;
      double yr = x - hi;
      if (y == yr) hi = x;
    }
    return hi;
  }

 private:
  std::vector<double> partials_;
  bool nan_seen_ = false;
  bool pos_inf_seen_ = false;
  bool neg_inf_seen_ = false;
  bool overflow_ = false;
  double overflow_sign_ = 0.0;
};

/// Order-invariant sum over a range.
inline double exact_sum(const double* x, std::size_t n) {
  ExactSum s;
  for (std::size_t i = 0; i < n; ++i) s.add(x[i]);
  return finite_or(s.value());
}

inline double exact_sum(const std::vector<double>& v) {
  return exact_sum(v.data(), v.size());
}

/// Mean with exact summation.  n == 0 yields 0.0 (finite).
inline double exact_mean(const double* x, std::size_t n) {
  if (n == 0) return 0.0;
  return exact_sum(x, n) / static_cast<double>(n);
}

inline double exact_mean(const std::vector<double>& v) {
  return exact_mean(v.data(), v.size());
}

/// Sample variance (denominator n-1) around an externally supplied mean.
/// Terms are formed elementwise (each square rounded once) then summed exactly,
/// so the result is invariant to input order.
inline double exact_sample_variance(const double* x, std::size_t n,
                                    double mean) {
  if (n < 2) return 0.0;
  ExactSum s;
  for (std::size_t i = 0; i < n; ++i) {
    double d = x[i] - mean;
    s.add(d * d);
  }
  return finite_or(s.value() / static_cast<double>(n - 1));
}

/// log(sum_i exp(v_i)) -- order-invariant and finite-safe.
inline double logsumexp(const double* v, std::size_t n) {
  if (n == 0) return kLogFloor;
  double m = kLogFloor;
  for (std::size_t i = 0; i < n; ++i)
    if (std::isfinite(v[i]) && v[i] > m) m = v[i];
  if (m == kLogFloor) return kLogFloor;      // all -inf / non-finite
  ExactSum s;
  for (std::size_t i = 0; i < n; ++i) {
    if (!std::isfinite(v[i])) continue;
    double d = v[i] - m;                    // <= 0
    if (d < kLogTrueMin) continue;
    s.add(std::exp(d));
  }
  double tail = s.value();
  if (tail <= 0.0) return m;
  return finite_log(m + std::log(tail));
}

inline double logsumexp(const std::vector<double>& v) {
  return logsumexp(v.data(), v.size());
}

// ---------------------------------------------------------------------------
// Normal quantile (Acklam's rational approximation, ~1.15e-9 relative error).
// Used only to turn a standard error into a finite confidence interval.
// ---------------------------------------------------------------------------
inline double inverse_normal_cdf(double p) {
  if (!(p > 0.0)) return -kMaxFinite;
  if (!(p < 1.0)) return kMaxFinite;
  // Coefficients for the inverse normal CDF.
  static const double a[] = {
      -3.969683028665376e+01, 2.209460984245205e+02,
      -2.759285104469687e+02, 1.383577518672690e+02,
      -3.066479806614716e+01, 2.506628277459239e+00};
  static const double b[] = {
      -5.447609879822406e+01, 1.615858368580409e+02,
      -1.556989798598866e+02, 6.680131188771972e+01,
      -1.328068155288572e+01};
  static const double c[] = {
      -7.784894002430293e-03, -3.223964580411365e-01,
      -2.400758277161838e+00, -2.549732539343734e+00,
      4.374664141464968e+00, 2.938163982698783e+00};
  static const double d[] = {
      7.784695709041462e-03, 3.224671290700398e-01,
      2.445134137142996e+00, 3.754408661907416e+00};
  const double p_low = 0.02425, p_high = 1.0 - p_low;
  if (p < p_low) {
    double q = std::sqrt(-2.0 * std::log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
           ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0);
  }
  if (p <= p_high) {
    double q = p - 0.5;
    double r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) *
           q /
           (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0);
  }
  double q = std::sqrt(-2.0 * std::log(1.0 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
         ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0);
}

}  // namespace ope
