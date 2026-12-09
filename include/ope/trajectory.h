// trajectory.h -- log-space sequence likelihood for very long trajectories.
//
// Per-step inputs are supplied *already in log space*:
//   log_ratio[t]    = log p_eval(a_t|s_t) - log p_behavior(a_t|s_t)
//   log_target[t]   = log p_target(a_t|s_t)          (optional)
//   log_behavior[t] = log p_behavior(a_t|s_t)        (optional)
//
// Design:
//   * A trajectory log weight is the exact sum of per-step log ratios.  It is
//     evaluated with ExactSum, so it grows linearly with length and is immune
//     to the underflow-to-zero / NaN cascade of exponentiating each step.
//     Tens of thousands of steps produce a finite log weight by construction.
//   * The sum is bit-for-bit independent of summation order, so chunked or
//     reversed traversal yields the same double.
//   * A per-step log density of -inf means p = 0 for that action:
//     mathematically the trajectory weight is 0, so `zero_weight` is set and
//     `log_weight` is the finite sentinel kLogFloor (never -inf/NaN).
//     A NaN or +inf input is counted in `nonfinite_steps` and skipped.
//   * Interval/log-domain results saturate at finite sentinels; no inf escapes.
#pragma once

#include <cstddef>
#include <vector>

#include "numeric.h"

namespace ope {

struct TrajectoryLikelihood {
  /// Sum of log importance ratios.  Finite.  kLogFloor <=> weight is 0.
  double log_weight = 0.0;
  /// Sum of log target densities.  Finite.  kLogFloor <=> likelihood underflow.
  double log_target = 0.0;
  /// Sum of log behaviour densities.  Finite (diagnostic only).
  double log_behavior = 0.0;
  /// Number of steps.
  std::size_t length = 0;
  /// Steps with NaN / +inf input (skipped).
  std::size_t nonfinite_steps = 0;
  /// Steps whose log density was -inf (i.e. p == 0).
  std::size_t zero_probability_steps = 0;
  /// True iff the trajectory importance weight is exactly zero.
  bool zero_weight = false;

  bool has_zero_weight() const { return zero_weight; }
};

namespace detail {

/// Small helper: an exact log-domain sum that tracks -inf as a "zero
/// probability" event instead of poisoning the accumulator.
class LogAccumulator {
 public:
  void add_finite(double v) { sum_.add(v); }

  /// Handle a non-finite entry.  Returns true if it was a genuine -inf.
  bool add_nonfinite(double v) {
    if (v == -kInf) {
      zero_ = true;
      ++zero_events_;
      return true;
    }
    ++bad_;
    return false;
  }

  /// Non-finite handling driven by std::isfinite.
  void feed(double v) {
    if (std::isfinite(v)) {
      add_finite(v);
    } else if (v == -kInf) {
      zero_ = true;
      ++zero_events_;
    } else {
      ++bad_;
    }
  }

  double value() const {
    if (zero_) return kLogFloor;
    return finite_log(sum_.value());
  }
  bool zero() const { return zero_; }
  std::size_t bad() const { return bad_; }
  std::size_t zero_events() const { return zero_events_; }

  void merge(const LogAccumulator& o) {
    sum_.merge(o.sum_);
    zero_ |= o.zero_;
    bad_ += o.bad_;
    zero_events_ += o.zero_events_;
  }

 private:
  ExactSum sum_;
  bool zero_ = false;
  std::size_t bad_ = 0;
  std::size_t zero_events_ = 0;
};

}  // namespace detail

/// Score a single trajectory.  Any of the three arrays may be null; if
/// `log_target` / `log_behavior` are null their sums are reported as 0.
/// All array lengths must equal `length`.
inline TrajectoryLikelihood score_trajectory(const double* log_ratio,
                                             const double* log_target,
                                             const double* log_behavior,
                                             std::size_t length) {
  TrajectoryLikelihood out;
  out.length = length;
  detail::LogAccumulator w, t, b;

  for (std::size_t i = 0; i < length; ++i) {
    if (log_ratio) w.feed(log_ratio[i]);
    if (log_target) t.feed(log_target[i]);
    if (log_behavior) b.feed(log_behavior[i]);
  }

  if (log_ratio) {
    out.log_weight = w.value();
    out.zero_weight = w.zero();
    out.nonfinite_steps = w.bad();
    out.zero_probability_steps = w.zero_events();
  } else {
    out.log_weight = 0.0;
    out.zero_weight = false;
    out.zero_probability_steps = 0;
  }
  out.log_target = log_target ? t.value() : 0.0;
  out.log_behavior = log_behavior ? b.value() : 0.0;
  return out;
}

inline TrajectoryLikelihood score_trajectory(
    const std::vector<double>& log_ratio,
    const std::vector<double>& log_target = {},
    const std::vector<double>& log_behavior = {}) {
  const double* lt =
      (log_target.size() == log_ratio.size()) ? log_target.data() : nullptr;
  const double* lb =
      (log_behavior.size() == log_ratio.size()) ? log_behavior.data() : nullptr;
  return score_trajectory(log_ratio.data(), lt, lb, log_ratio.size());
}

/// Log-likelihood of a sequence: sum of per-step log densities only.
inline double sequence_log_likelihood(const double* log_probs,
                                      std::size_t length) {
  detail::LogAccumulator t;
  for (std::size_t i = 0; i < length; ++i) t.feed(log_probs[i]);
  return t.value();
}

// ---------------------------------------------------------------------------
// Batched / streaming reduction across many trajectories.  Exact merging means
// the result is independent of how trajectories are grouped into batches.
// ---------------------------------------------------------------------------
class SequenceLikelihoodAccumulator {
 public:
  void clear() { *this = SequenceLikelihoodAccumulator{}; }

  /// Stream raw per-step logs straight into the exact accumulators.  Because
  /// no intermediate value is rounded to a double, feeding a long sequence in
  /// arbitrary chunks and merging gives the identical result as scoring it in
  /// one call.
  void add_steps(const double* log_ratio, const double* log_target,
                 const double* log_behavior, std::size_t length) {
    for (std::size_t i = 0; i < length; ++i) {
      if (log_ratio) w_.feed(log_ratio[i]);
      if (log_target) t_.feed(log_target[i]);
      if (log_behavior) b_.feed(log_behavior[i]);
    }
    ++count_;
    if (log_ratio && w_.zero()) ++zero_weight_count_;
    nonfinite_steps_ += w_.bad() + t_.bad() + b_.bad();
    total_length_ += length;
  }

  void add_steps(const std::vector<double>& log_ratio,
                 const std::vector<double>& log_target = {},
                 const std::vector<double>& log_behavior = {}) {
    const double* lt =
        (log_target.size() == log_ratio.size()) ? log_target.data() : nullptr;
    const double* lb =
        (log_behavior.size() == log_ratio.size()) ? log_behavior.data()
                                                  : nullptr;
    add_steps(log_ratio.data(), lt, lb, log_ratio.size());
  }

  /// Fold a fully scored trajectory in.  Its log weight is already a rounded
  /// double, which is the correct quantity to accumulate here.
  void add(const TrajectoryLikelihood& tl) {
    w_.merge(tl.log_weight == kLogFloor
                 ? make_zero()
                 : make_value(tl.log_weight));
    t_.merge(tl.log_target == kLogFloor ? make_zero()
                                       : make_value(tl.log_target));
    b_.merge(tl.log_behavior == kLogFloor ? make_zero()
                                          : make_value(tl.log_behavior));
    ++count_;
    if (tl.zero_weight) ++zero_weight_count_;
    nonfinite_steps_ += tl.nonfinite_steps;
    total_length_ += tl.length;
  }

  void merge(const SequenceLikelihoodAccumulator& o) {
    w_.merge(o.w_);
    t_.merge(o.t_);
    b_.merge(o.b_);
    count_ += o.count_;
    zero_weight_count_ += o.zero_weight_count_;
    nonfinite_steps_ += o.nonfinite_steps_;
    total_length_ += o.total_length_;
  }

  std::size_t count() const { return count_; }
  std::size_t zero_weight_count() const { return zero_weight_count_; }
  std::size_t nonfinite_steps() const { return nonfinite_steps_; }
  std::size_t total_length() const { return total_length_; }
  double sum_log_weight() const { return w_.value(); }
  double sum_log_target() const { return t_.value(); }
  double sum_log_behavior() const { return b_.value(); }

 private:
  static detail::LogAccumulator make_zero() {
    detail::LogAccumulator a;
    a.feed(-kInf);
    return a;
  }
  static detail::LogAccumulator make_value(double v) {
    detail::LogAccumulator a;
    a.feed(v);
    return a;
  }

  detail::LogAccumulator w_, t_, b_;
  std::size_t count_ = 0;
  std::size_t zero_weight_count_ = 0;
  std::size_t nonfinite_steps_ = 0;
  std::size_t total_length_ = 0;
};

}  // namespace ope
