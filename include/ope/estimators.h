// estimators.h -- importance-weighted policy-value estimation with exact,
// order-invariant, log-domain-safe uncertainty.
//
// Per-trajectory inputs:
//   log_weight : log of the non-negative importance weight  w_i = p_t / p_b
//   reward     : observed return on that trajectory (signed)
//
// Two estimators are exposed:
//
//   Unnormalized IS   V = (1/n) sum_i w_i g_i
//       Exactly unbiased whenever E[w |g|] is finite.
//
//   Weighted (SNIS)   V = sum_i w_i g_i / sum_i w_i
//       Consistent; bias is O(1/n).  `bias_order` carries the leading-order
//       bound  osc(g) * (1 + Var(w)/E[w]^2) / n.
//
// -------------------------------------------------------------- order freedom
// Every sum uses ExactSum (Shewchuk/fsum) over terms scaled by a max-over-sample
// anchor.  The anchor and each term depend only on the *multiset* of samples, so
// results are bit-for-bit identical under permutation or arbitrary batch
// regrouping.  No compensated running mean / pairwise scheme is used, which is
// exactly what removes "shuffle the samples and watch the variance drift".
//
// ----------------------------------------------------------- log-domain safety
// We never materialise w_i, w_i*g_i, or their squares.  Each term is carried as
// (sign, log|term|) and summed as sign_i * exp(log|term_i| - M), M = max
// log|term_i| <= 1e308.  The exponent is <= 0, so overflow is impossible.  The
// magnitude log|S| = M + log|sum| survives even when the true value is ~1e-400:
// `value` then underflows to 0 while `log_abs_value` stays exact, which is the
// only honest double representation available.
//
// All saturating arithmetic goes through helpers below, so neither NaN nor inf
// ever escapes the API.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <initializer_list>
#include <vector>

#include "numeric.h"

namespace ope {

enum class EstimatorKind { Unnormalized, Weighted };

/// One trajectory/sample summary.
struct Sample {
  double log_weight = 0.0;
  double reward = 0.0;
};

struct ImportanceEstimate {
  EstimatorKind kind = EstimatorKind::Unnormalized;

  double value = 0.0;               /// signed estimate, finite
  double sign = 0.0;                /// +1 / -1 / 0
  double log_abs_value = kLogFloor; /// log|value|, finite (kLogFloor <=> 0)

  double variance = 0.0;            /// estimated Var(V_hat), finite
  double log_variance = kLogFloor;
  double std_error = 0.0;
  /// se / |value|, in log domain (finite even when value underflows).
  double relative_std_error = 0.0;

  double confidence = 0.95;
  double ci_low = 0.0;              /// finite
  double ci_high = 0.0;

  double effective_sample_size = 0.0; /// Kish ESS, in [0, n]
  double ess_ratio = 0.0;             /// ESS/n, in [0, 1]
  double max_weight_share = 0.0;      /// max_i w_i / sum w, in [0, 1]
  double weight_cv2 = 0.0;            /// Var(w)/E[w]^2 >= 0

  std::size_t n = 0;                /// usable samples
  std::size_t zero_weight_count = 0;
  std::size_t nonfinite_inputs = 0; /// skipped samples

  /// Leading-order absolute-bias bound (exactly 0 for Unnormalized).
  double bias_order = 0.0;

  bool empty() const { return n == 0; }
  bool all_zero_weights() const {
    return n > 0 && effective_sample_size == 0.0;
  }
  bool all_finite() const;
};

// ---------------------------------------------------------------------------
namespace detail {

inline bool weight_is_zero(double lw) { return lw <= kLogFloor; }

/// a + b saturating at +/-kLogCeil; inputs finite.
inline double sat_add(double a, double b) {
  if (a > 0.0 && b > 0.0 && a > kLogCeil - b) return kLogCeil;
  if (a < 0.0 && b < 0.0 && a < kLogFloor - b) return kLogFloor;
  return finite_log(a + b);
}

inline double sat_mul(double a, double k) {
  double r = a * k;
  if (!std::isfinite(r)) return a < 0.0 ? kLogFloor : kLogCeil;
  return finite_log(r);
}

inline double sat_sub(double a, double b) { return sat_add(a, -b); }

/// Signed value from (sign, log magnitude), saturating.
inline void assign_value(ImportanceEstimate& e, double sign, double log_mag) {
  if (sign == 0.0 || log_mag <= kLogFloor) {
    e.sign = 0.0;
    e.value = 0.0;
    e.log_abs_value = kLogFloor;
    return;
  }
  e.sign = sign;
  e.log_abs_value = finite_log(log_mag);
  e.value = log_mag >= kLogMax ? sign * kMaxFinite : sign * safe_exp(log_mag);
}

inline void assign_variance(ImportanceEstimate& e, double log_var) {
  e.log_variance = finite_log(log_var);
  if (!(e.log_variance > kLogFloor)) {  // 0 or negative -> no variance
    e.log_variance = kLogFloor;
    e.variance = 0.0;
    e.std_error = 0.0;
    return;
  }
  e.variance = e.log_variance >= kLogMax ? kMaxFinite
                                         : safe_exp(e.log_variance);
  e.std_error = safe_exp(0.5 * e.log_variance);
}

inline double sanitize_value(double x, double fallback = 0.0) {
  if (x != x) return fallback;
  if (x > kMaxFinite) return kMaxFinite;
  if (x < kMinFinite) return kMinFinite;
  return x;
}

/// log|g - m| without ever forming an overflowing difference.  When m is 0
/// the difference is log|g|.  Returns kLogFloor if the residual is zero.
inline double log_residual(double g, double m) {
  if (m == 0.0) return log_abs(g);
  double diff = g - m;                 // may overflow to +/-inf
  if (std::isfinite(diff)) return log_abs(diff);
  // Overflow means |g - m| > DBL_MAX; report it as the saturation ceiling so
  // downstream scaling still works.
  return kLogCeil;
}

/// Copy usable samples; non-finite log-weights/rewards are dropped and counted.
inline std::size_t sanitize(const Sample* s, std::size_t n,
                            std::vector<double>& lw, std::vector<double>& g,
                            std::size_t& nonfinite) {
  lw.clear();
  g.clear();
  lw.reserve(n);
  g.reserve(n);
  nonfinite = 0;
  for (std::size_t i = 0; i < n; ++i) {
    double a = s[i].log_weight;
    double v = s[i].reward;
    if (!std::isfinite(v) || !std::isfinite(a)) {
      ++nonfinite;
      continue;
    }
    if (a > kLogCeil) a = kLogCeil;
    if (a < kLogFloor) a = kLogFloor;  // -inf -> finite "zero weight"
    lw.push_back(a);
    g.push_back(v);
  }
  return lw.size();
}

}  // namespace detail

// Forward declaration of the core implementation used by the public entry
// points below.
namespace detail {
inline ImportanceEstimate estimate_impl(const std::vector<double>& lw,
                                        const std::vector<double>& g,
                                        EstimatorKind kind, double confidence,
                                        std::size_t nonfinite);
}  // namespace detail

/// Estimate policy value from raw samples.
inline ImportanceEstimate estimate(
    const Sample* samples, std::size_t count,
    EstimatorKind kind = EstimatorKind::Unnormalized,
    double confidence = 0.95) {
  std::vector<double> lw, g;
  std::size_t nonfinite = 0;
  detail::sanitize(samples, count, lw, g, nonfinite);
  return detail::estimate_impl(lw, g, kind, confidence, nonfinite);
}

inline ImportanceEstimate estimate(
    const std::vector<Sample>& s,
    EstimatorKind kind = EstimatorKind::Unnormalized, double confidence = 0.95) {
  return estimate(s.data(), s.size(), kind, confidence);
}

// ---------------------------------------------------------------------------
// Streaming accumulator.  Samples are retained so finalize() runs the exact
// engine over the whole multiset: the result is bit-identical regardless of
// batch split or merge order.  Footprint is 16 bytes per sample.
// ---------------------------------------------------------------------------
class PolicyValueAccumulator {
 public:
  explicit PolicyValueAccumulator(std::size_t reserve = 0) { reserve_all(reserve); }

  void reserve_all(std::size_t n) {
    lw_.reserve(n);
    g_.reserve(n);
  }
  void clear() { lw_.clear(); g_.clear(); }
  std::size_t size() const { return lw_.size(); }

  void add(double log_weight, double reward) {
    lw_.push_back(log_weight);
    g_.push_back(reward);
  }
  void add(const Sample& s) { add(s.log_weight, s.reward); }

  void add_batch(const Sample* s, std::size_t n) {
    lw_.reserve(lw_.size() + n);
    g_.reserve(g_.size() + n);
    for (std::size_t i = 0; i < n; ++i) add(s[i].log_weight, s[i].reward);
  }
  void add_batch(const std::vector<Sample>& s) { add_batch(s.data(), s.size()); }

  /// Fold another accumulator in.  finalize() is unaffected by merge order.
  void merge(const PolicyValueAccumulator& o) {
    lw_.insert(lw_.end(), o.lw_.begin(), o.lw_.end());
    g_.insert(g_.end(), o.g_.begin(), o.g_.end());
  }

  ImportanceEstimate finalize(
      EstimatorKind kind = EstimatorKind::Unnormalized,
      double confidence = 0.95) const {
    std::vector<Sample> tmp;
    tmp.reserve(lw_.size());
    for (std::size_t i = 0; i < lw_.size(); ++i)
      tmp.push_back(Sample{lw_[i], g_[i]});
    return ope::estimate(tmp.data(), tmp.size(), kind, confidence);
  }

 private:
  std::vector<double> lw_, g_;
};

// ===========================================================================
// Core implementation.
// ===========================================================================
namespace detail {

inline ImportanceEstimate estimate_impl(const std::vector<double>& lw,
                                        const std::vector<double>& g,
                                        EstimatorKind kind, double confidence,
                                        std::size_t nonfinite) {
  ImportanceEstimate e;
  e.kind = kind;
  e.nonfinite_inputs = nonfinite;
  e.n = lw.size();
  const std::size_t n = e.n;
  if (confidence < 1e-12) confidence = 1e-12;
  if (confidence > 1.0 - 1e-12) confidence = 1.0 - 1e-12;
  e.confidence = confidence;
  const double z = inverse_normal_cdf(0.5 + 0.5 * confidence);

  // ---- weight diagnostics -------------------------------------------------
  // Anchor at the largest usable log weight; every scaled weight is in (0, 1].
  double mw = kLogFloor;
  for (std::size_t i = 0; i < n; ++i)
    if (!weight_is_zero(lw[i]) && lw[i] > mw) mw = lw[i];

  if (mw > kLogFloor) {
    ExactSum sw1, sw2;
    for (std::size_t i = 0; i < n; ++i) {
      if (weight_is_zero(lw[i])) { ++e.zero_weight_count; continue; }
      double d = lw[i] - mw;                        // <= 0
      double w = d >= kLogTrueMin ? std::exp(d) : 0.0;
      sw1.add(w);
      sw2.add(w * w);
    }
    const double s1 = sw1.value();
    const double s2 = sw2.value();
    if (s1 > 0.0 && s2 > 0.0) {
      double ess = (s1 / s2) * s1;                  // (sum w)^2 / sum w^2
      if (ess > static_cast<double>(n)) ess = static_cast<double>(n);
      e.effective_sample_size = ess;
      e.ess_ratio = ess / static_cast<double>(n);
      e.max_weight_share = std::min(1.0, 1.0 / s1);
      e.weight_cv2 =
          ess > 0.0 ? std::max(0.0, static_cast<double>(n) / ess - 1.0) : 0.0;
    }
  } else {
    e.zero_weight_count = n;
  }

  // ---- scaled moments of t_i = w_i g_i ------------------------------------
  // M = max_i (log_weight_i + log|g_i|); scaled terms are in [-1, 1].
  double M = kLogFloor;
  bool any_term = false;
  for (std::size_t i = 0; i < n; ++i) {
    if (weight_is_zero(lw[i]) || g[i] == 0.0) continue;
    double t = sat_add(lw[i], log_abs(g[i]));
    if (t > M) { M = t; any_term = true; }
  }

  ExactSum s_signed, s_square;
  if (any_term) {
    for (std::size_t i = 0; i < n; ++i) {
      if (weight_is_zero(lw[i]) || g[i] == 0.0) continue;
      double t = sat_add(lw[i], log_abs(g[i]));
      double d = sat_sub(t, M);                      // <= 0
      if (d >= kLogTrueMin) {
        double v = std::exp(d);                      // in (0, 1]
        s_signed.add(g[i] < 0.0 ? -v : v);
        double d2 = 2.0 * d;
        if (d2 >= kLogTrueMin) s_square.add(std::exp(d2));
      }
    }
  }
  const double sum_signed = s_signed.value();        // = e^{-M} sum t_i
  const double sum_square = s_square.value();        // = e^{-2M} sum t_i^2

  if (n == 0 || !any_term) {
    // No usable weight-reward product: value and variance are identically 0.
    e.value = 0.0;
    e.sign = 0.0;
    e.log_abs_value = kLogFloor;
    e.variance = 0.0;
    e.log_variance = kLogFloor;
    e.std_error = 0.0;
    e.relative_std_error = 0.0;
    e.ci_low = 0.0;
    e.ci_high = 0.0;
    return e;
  }

  const double log_n = std::log(static_cast<double>(n));
  const double log_nm1 = n >= 2 ? std::log(static_cast<double>(n - 1)) : 0.0;

  if (kind == EstimatorKind::Unnormalized) {
    // ---- V = S / n, S = sum_i t_i = e^M sum_signed -----------------------
    if (sum_signed != 0.0) {
      double log_mag = sat_sub(sat_add(M, std::log(std::fabs(sum_signed))),
                               log_n);
      assign_value(e, sum_signed < 0.0 ? -1.0 : 1.0, log_mag);
    }
    // ---- Var(V) = (sum t^2 - S^2/n) / (n (n-1)) -------------------------
    if (n >= 2) {
      ExactSum inner;
      inner.add(sum_square);
      inner.add(-(sum_signed * sum_signed) / static_cast<double>(n));
      double in = inner.value();
      if (in > 0.0) {
        double lv = sat_add(sat_mul(M, 2.0), std::log(in));
        lv = sat_sub(lv, log_n);
        lv = sat_sub(lv, log_nm1);
        assign_variance(e, lv);
      }
    }
    e.bias_order = 0.0;
  } else {
    // ---- SNIS: V = S / W,  W = e^{mw} sum w_scaled -----------------------
    ExactSum wsum;
    for (std::size_t i = 0; i < n; ++i) {
      if (weight_is_zero(lw[i])) continue;
      double d = lw[i] - mw;
      wsum.add(d >= kLogTrueMin ? std::exp(d) : 0.0);
    }
    const double sw = wsum.value();
    double log_W = sw > 0.0 ? sat_add(mw, std::log(sw)) : kLogCeil;

    if (sum_signed != 0.0 && sw > 0.0) {
      double log_mag = sat_sub(sat_add(M, std::log(std::fabs(sum_signed))),
                               log_W);
      assign_value(e, sum_signed < 0.0 ? -1.0 : 1.0, log_mag);
    } else {
      e.value = 0.0;
      e.log_abs_value = kLogFloor;
    }
    const double m_value = e.sign == 0.0 ? 0.0 : e.value;

    // ---- Var(V) ~ n * sum_i w_i^2 (g_i - m)^2 / ((n-1) W^2) -------------
    // The residual d = g_i - m is formed in log space when it would overflow
    // a double (m is near +/-DBL_MAX), so this never yields inf/NaN.
    double Mv = kLogFloor;
    bool any_var = false;
    for (std::size_t i = 0; i < n && n >= 2; ++i) {
      if (weight_is_zero(lw[i])) continue;
      double dlog = log_residual(g[i], m_value);
      if (dlog <= kLogFloor) continue;
      // log term = 2 log w_i + 2 log|d|
      double lt = sat_add(sat_mul(lw[i], 2.0), 2.0 * dlog);
      if (lt > Mv) { Mv = lt; any_var = true; }
    }
    if (any_var && sw > 0.0) {
      ExactSum sv;
      for (std::size_t i = 0; i < n; ++i) {
        if (weight_is_zero(lw[i])) continue;
        double dlog = log_residual(g[i], m_value);
        if (dlog <= kLogFloor) continue;
        double lt = sat_add(sat_mul(lw[i], 2.0), 2.0 * dlog);
        double dd = sat_sub(lt, Mv);
        if (dd >= kLogTrueMin) sv.add(std::exp(dd));
      }
      double vsum = sv.value();
      if (vsum > 0.0) {
        // sum_i w_i^2 (g_i - m)^2 = e^{Mv} * vsum
        double lv = sat_add(Mv, std::log(vsum));
        lv = sat_sub(sat_sub(lv, 2.0 * log_W), log_nm1);
        lv = sat_add(lv, log_n);
        assign_variance(e, lv);
      }
    }

    // ---- leading-order bias bound ---------------------------------------
    double gmin = kMaxFinite, gmax = kMinFinite;
    for (std::size_t i = 0; i < n; ++i) {
      gmin = std::min(gmin, g[i]);
      gmax = std::max(gmax, g[i]);
    }
    double osc = gmax >= gmin ? sanitize_value(gmax - gmin) : 0.0;
    double factor = (1.0 + e.weight_cv2) / static_cast<double>(n);
    e.bias_order = sanitize_value(osc * factor);
  }

  // ---- confidence interval -----------------------------------------------
  double se = std::isfinite(e.std_error) ? e.std_error : 0.0;
  long double zz = static_cast<long double>(z) * static_cast<long double>(se);
  e.ci_low = sanitize_value(
      static_cast<double>(static_cast<long double>(e.value) - zz));
  e.ci_high = sanitize_value(
      static_cast<double>(static_cast<long double>(e.value) + zz));

  // Relative standard error = se / |value| = exp(0.5*(log_var - 2 log|v|)).
  // It remains meaningful when both value and variance underflow absolutely.
  if (e.log_variance <= kLogFloor) {
    e.relative_std_error = 0.0;         // no variance (e.g. constant rewards)
  } else if (e.log_abs_value <= kLogFloor) {
    e.relative_std_error = kMaxFinite;  // variance but zero value
  } else {
    double lr = e.log_variance - 2.0 * e.log_abs_value;
    // Saturate only at the extreme; the value may legitimately exceed 1.
    e.relative_std_error =
        lr >= 2.0 * kLogMax ? kMaxFinite : safe_exp(0.5 * lr);
  }

  // ---- final sanitisation: nothing non-finite escapes -------------------
  e.value = sanitize_value(e.value);
  e.log_abs_value = finite_log(e.log_abs_value);
  e.variance = sanitize_value(e.variance);
  e.log_variance = finite_log(e.log_variance);
  e.std_error = sanitize_value(e.std_error);
  e.relative_std_error = sanitize_value(e.relative_std_error);
  e.ci_low = sanitize_value(e.ci_low);
  e.ci_high = sanitize_value(e.ci_high);
  e.bias_order = sanitize_value(e.bias_order);
  e.effective_sample_size = sanitize_value(e.effective_sample_size);
  e.ess_ratio = sanitize_value(e.ess_ratio);
  e.max_weight_share = sanitize_value(e.max_weight_share);
  e.weight_cv2 = sanitize_value(e.weight_cv2);
  return e;
}

}  // namespace detail

inline bool ImportanceEstimate::all_finite() const {
  return std::isfinite(value) && std::isfinite(sign) &&
         std::isfinite(log_abs_value) && std::isfinite(variance) &&
         std::isfinite(log_variance) && std::isfinite(std_error) &&
         std::isfinite(relative_std_error) &&
         std::isfinite(ci_low) && std::isfinite(ci_high) &&
         std::isfinite(effective_sample_size) && std::isfinite(ess_ratio) &&
         std::isfinite(max_weight_share) && std::isfinite(weight_cv2) &&
         std::isfinite(bias_order);
}

}  // namespace ope
