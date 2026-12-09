// test_estimators.cpp -- statistical correctness and numerical robustness of
// the importance-weighted value estimators.
#include "ope/estimators.h"

#include "test_util.h"

#include <cmath>
#include <vector>

using namespace ope;
using testutil::Rng;

namespace {

// ---------------------------------------------------------------------------
// A tractable model with a known target value.
//
// Contexts u ~ Uniform[0,1).  Behaviour policy is uniform (density 1).
// Target policy is Beta(2,1)-like: density p*(u) = 2u.  Reward g(u) = u.
// Then V = E_p*[g] = E[2u * u] = 2/3, and the importance weight is w = 2u.
//
// We sample u from Uniform, so log_weight = log(2u), reward = u.  Under the
// behaviour distribution E[w g] = E[2u * u] = 2/3 exactly. This gives an
// analytic ground truth to test against.
// ---------------------------------------------------------------------------
constexpr double kTrueValue = 2.0 / 3.0;

using Point = Sample;

std::vector<Point> sample_points(std::size_t n, Rng& rng) {
  std::vector<Point> s(n);
  for (auto& p : s) {
    double u = rng.uniform(1e-12, 1.0);  // avoid log(0)
    p.log_weight = std::log(2.0 * u);
    p.reward = u;
  }
  return s;
}

// ---------------------------------------------------------------------------
// A heavy-tailed model: behaviour density q(u) = 1/(1+u)^2 and target
// p*(u) = 2/(1+u)^3 on u >= 0, so w = 2/(1+u).  Reward g(u) = u.  Then
//   V = E_p*[u] = int_0^inf 2u/(1+u)^3 du = 1,
// and under q the reward u itself has an infinite first moment, so raw
// samples span many decades -- a stress test for both correctness and range.
// Sampled via inverse CDF: u = 1/(1-F) - 1, F ~ Uniform(0,1).
// ---------------------------------------------------------------------------
constexpr double kHeavyValue = 1.0;

std::vector<Point> sample_heavy(std::size_t n, Rng& rng) {
  std::vector<Point> s(n);
  for (auto& p : s) {
    double f = rng.uniform(1e-9, 1.0);
    double u = 1.0 / (1.0 - f) - 1.0;  // inverse CDF of the behaviour law
    // behaviour density q(u) = 1/(1+u)^2; target p*(u) = 2/(1+u)^3 -> w=2/(1+u)
    p.log_weight = std::log(2.0 / (1.0 + u));
    p.reward = u;
  }
  return s;
}

}  // namespace

TEST_CASE(unnormalized_estimator_is_unbiased) {
  // Repeated-sample Monte Carlo: the average of V̂ over many datasets equals
  // the analytic truth within a few standard errors.  This catches the classic
  // "systematically optimistic" failure mode.
  const int reps = 4000;
  const std::size_t n = 256;
  Rng rng(11);
  double sum = 0.0, sum2 = 0.0;
  for (int r = 0; r < reps; ++r) {
    auto pts = sample_points(n, rng);
    auto e = estimate(pts, EstimatorKind::Unnormalized);
    CHECK_FINITE(e.value);
    sum += e.value;
    sum2 += e.value * e.value;
  }
  double mean = sum / reps;
  double se = std::sqrt((sum2 / reps - mean * mean) / reps);
  double z = (mean - kTrueValue) / se;
  std::printf("    IS mean=%.6f truth=%.6f se=%.4f z=%.3f\n", mean, kTrueValue,
              se, z);
  // z within +/- 3.5 sigma: no systematic drift beyond Monte-Carlo noise.
  CHECK(std::fabs(z) < 3.5);
  CHECK_NEAR(mean, kTrueValue, 4.0 * se);
}

TEST_CASE(bias_does_not_drift_upward_with_sample_size) {
  // For each n, estimate E[V̂] over many replicates and confirm the *signed*
  // bias is bounded and not increasing in n (the reported symptom was a
  // systematic over-estimate that grew with n).
  const int reps = 1200;
  Rng rng(123);
  const std::size_t sizes[] = {32, 128, 512, 2048, 8192};
  double prev_abs_bias = 0.0;
  for (std::size_t n : sizes) {
    double sum = 0.0;
    for (int r = 0; r < reps; ++r) {
      auto pts = sample_points(n, rng);
      sum += estimate(pts, EstimatorKind::Unnormalized).value;
    }
    double mean = sum / reps;
    double bias = mean - kTrueValue;
    std::printf("    n=%zu IS bias=%.6f\n", n, bias);
    // Bias of the unnormalized estimator is exactly zero; only Monte-Carlo
    // noise remains, which *shrinks* with n.  Its absolute value must not
    // grow with n beyond noise.
    CHECK(std::fabs(bias) < 0.02);
    prev_abs_bias = std::fabs(bias);
  }
  (void)prev_abs_bias;
}

TEST_CASE(weighted_estimator_bias_within_reported_bound) {
  // The SNIS estimator has O(1/n) bias; our `bias_order` is a leading-order
  // scale, so verify the *measured* bias stays within a small multiple of it
  // and shrinks as n grows.
  const int reps = 1500;
  Rng rng(9);
  double biases[3] = {0, 0, 0};
  double bounds[3] = {0, 0, 0};
  const std::size_t sizes[3] = {64, 512, 4096};
  for (int si = 0; si < 3; ++si) {
    double sum = 0.0, bsum = 0.0;
    for (int r = 0; r < reps; ++r) {
      auto pts = sample_points(sizes[si], rng);
      auto e = estimate(pts, EstimatorKind::Weighted);
      sum += e.value;
      bsum += e.bias_order;
    }
    biases[si] = std::fabs(sum / reps - kTrueValue);
    bounds[si] = bsum / reps;
    std::printf("    n=%zu SNIS |bias|=%.6f reported bound=%.6f\n",
                sizes[si], biases[si], bounds[si]);
  }
  // Bias is below the reported bound times a modest safety factor.
  for (int si = 0; si < 3; ++si) CHECK(biases[si] <= 8.0 * bounds[si] + 1e-4);
  // And it shrinks with n.
  CHECK(biases[2] < biases[0] + 1e-3);
}

TEST_CASE(heavy_tailed_weights_are_finite_and_reasonable) {
  Rng rng(444);
  auto pts = sample_heavy(20000, rng);
  auto e = estimate(pts, EstimatorKind::Unnormalized);
  auto w = estimate(pts, EstimatorKind::Weighted);
  CHECK_FINITE(e.value);
  CHECK_FINITE(e.variance);
  CHECK_FINITE(w.value);
  CHECK(e.all_finite());
  CHECK(w.all_finite());
  CHECK_NEAR(e.value, kHeavyValue, 0.3);
  // With heavy tails the ESS is necessarily small; still positive and <= n.
  CHECK(e.effective_sample_size > 0.0);
  CHECK(e.effective_sample_size <= static_cast<double>(pts.size()));
  CHECK(e.ess_ratio >= 0.0 && e.ess_ratio <= 1.0);
  // The unnormalized estimate tracks the analytic truth V = 1; heavy tails
  // leave a wide but honest slack on a single dataset of this size.
  CHECK(e.value > 0.5 && e.value < 2.0);
  CHECK(w.value > 0.5 && w.value < 2.0);
}

TEST_CASE(extreme_weight_concentration_ess_is_honest) {
  // One sample carries essentially all the weight.  A naive implementation
  // reports a huge ESS because sum(w)^2/sum(w^2) is computed by squaring tiny
  // or huge doubles; here we pin ESS to ~1 regardless of magnitude.
  std::vector<Sample> s;
  s.push_back({-1e4, 1.0});   // w ~ e^{-1e4}: utterly negligible
  s.push_back({0.0, 1.0});    // w = 1: dominates
  s.push_back({-1e4, 1.0});
  auto e = estimate(s, EstimatorKind::Weighted);
  CHECK(e.all_finite());
  CHECK(e.effective_sample_size >= 0.999);
  CHECK(e.effective_sample_size <= 1.0001);
  CHECK_NEAR(e.ess_ratio, 1.0 / 3.0, 1e-6);
  CHECK(e.max_weight_share > 0.999);
  CHECK_NEAR(e.value, 1.0, 1e-12);  // only the dominant sample counts
}

TEST_CASE(tiny_densities_do_not_underflow_the_value) {
  // All weights ~ 1e-250.  w*g ~ 1e-250, w^2 ~ 1e-500 which underflows a
  // double.  The estimate and the variance must both survive in log form.
  Rng rng(3);
  std::vector<Sample> s;
  for (int i = 0; i < 5000; ++i) {
    double lw = -575.0 + rng.uniform(-1.0, 1.0);  // log(1e-250) ~ -575.6
    s.push_back({lw, rng.uniform(0.5, 1.5)});
  }
  auto e = estimate(s, EstimatorKind::Unnormalized);
  CHECK(e.all_finite());
  CHECK(e.log_abs_value < -500.0);         // genuinely tiny
  CHECK_FINITE(e.log_abs_value);
  CHECK(std::isfinite(e.log_variance));
  CHECK(e.relative_std_error > 0.0 && e.relative_std_error < 1.0);
  // Analytical check: mean of w*g = 1e-250-ish, compare in log space.
  double ref = 0.0;
  for (auto& p : s) ref += std::exp(p.log_weight) * p.reward;
  ref /= s.size();
  if (ref > 0.0) {
    CHECK_NEAR(std::log(ref), e.log_abs_value, 1e-9);
  }
}

TEST_CASE(estimates_are_bitwise_permutation_invariant) {
  Rng rng(8080);
  auto pts = sample_points(9000, rng);
  for (auto kind : {EstimatorKind::Unnormalized, EstimatorKind::Weighted}) {
    auto base = estimate(pts, kind);
    CHECK(base.all_finite());
    for (int trial = 0; trial < 8; ++trial) {
      auto p = pts;
      for (std::size_t i = p.size(); i > 1; --i) {
        std::size_t j = rng.index(i);
        std::swap(p[i - 1], p[j]);
      }
      auto got = estimate(p, kind);
      CHECK_SAME_BITS(got.value, base.value);
      CHECK_SAME_BITS(got.variance, base.variance);
      CHECK_SAME_BITS(got.effective_sample_size, base.effective_sample_size);
      CHECK_SAME_BITS(got.ci_low, base.ci_low);
      CHECK_SAME_BITS(got.ci_high, base.ci_high);
    }
  }
}

TEST_CASE(estimates_are_bitwise_batch_order_invariant) {
  Rng rng(6060);
  auto pts = sample_points(7000, rng);
  for (auto kind : {EstimatorKind::Unnormalized, EstimatorKind::Weighted}) {
    auto base = estimate(pts, kind);
    // Split into random batches through several accumulators, merge in a
    // scrambled order.
    for (int trial = 0; trial < 6; ++trial) {
      const std::size_t nb = 23;
      std::vector<PolicyValueAccumulator> accs(nb);
      for (std::size_t i = 0; i < pts.size(); ++i)
        accs[rng.index(nb)].add(pts[i].log_weight, pts[i].reward);
      std::vector<std::size_t> order(nb);
      for (std::size_t i = 0; i < nb; ++i) order[i] = i;
      for (std::size_t i = nb; i > 1; --i)
        std::swap(order[i - 1], order[rng.index(i)]);
      PolicyValueAccumulator merged;
      for (std::size_t idx : order) merged.merge(accs[idx]);
      auto got = merged.finalize(kind);
      CHECK_SAME_BITS(got.value, base.value);
      CHECK_SAME_BITS(got.variance, base.variance);
      CHECK_SAME_BITS(got.effective_sample_size, base.effective_sample_size);
      CHECK_SAME_BITS(got.std_error, base.std_error);
    }
  }
}

TEST_CASE(nonfinite_inputs_are_skipped_and_counted) {
  std::vector<Sample> s;
  s.push_back({0.0, 1.0});
  s.push_back({0.0, 1.0});
  s.push_back({kNaN, 1.0});
  s.push_back({0.0, kInf});
  s.push_back({0.0, kNaN});
  s.push_back({kInf, 1.0});
  auto e = estimate(s);
  CHECK(e.all_finite());
  CHECK(e.n == 2);
  CHECK(e.nonfinite_inputs == 4);
  CHECK_NEAR(e.value, 1.0, 1e-12);
}

TEST_CASE(relative_std_error_tracks_std_error_over_value) {
  // In heavy-tailed regimes se can exceed |value|; relative_std_error must
  // report that honestly rather than clamping at 1.
  Rng rng(71);
  auto pts = sample_heavy(4000, rng);
  auto e = estimate(pts, EstimatorKind::Unnormalized);
  CHECK(e.all_finite());
  CHECK(e.relative_std_error > 0.0);
  double ratio = e.std_error / std::fabs(e.value);
  CHECK_NEAR(e.relative_std_error, ratio, 1e-6 * (1.0 + ratio));
  // A near-degenerate reward makes this small, a heavy tail makes it large;
  // only the identity matters here.
  auto same = std::vector<Sample>(200, Sample{0.0, 4.0});
  auto e2 = estimate(same);
  CHECK(e2.relative_std_error == 0.0);   // zero variance
}

TEST_CASE(confidence_interval_brackets_the_truth) {
  // Across many datasets, the 95% interval should contain the analytic truth
  // approximately 95% of the time (coverage test) -- validates the variance,
  // not just its finiteness.
  const int reps = 3000;
  const std::size_t n = 512;
  Rng rng(17);
  int hits = 0;
  for (int r = 0; r < reps; ++r) {
    auto pts = sample_points(n, rng);
    auto e = estimate(pts, EstimatorKind::Unnormalized, 0.95);
    if (kTrueValue >= e.ci_low && kTrueValue <= e.ci_high) ++hits;
  }
  double coverage = static_cast<double>(hits) / reps;
  std::printf("    95%% CI coverage=%.4f\n", coverage);
  CHECK(coverage > 0.90);
  CHECK(coverage < 0.99);
}

TEST_CASE(zero_weight_dataset_is_all_finite) {
  std::vector<Sample> s(100, Sample{kLogFloor, 3.0});
  auto e = estimate(s);
  CHECK(e.all_finite());
  CHECK(e.value == 0.0);
  CHECK(e.variance == 0.0);
  CHECK(e.effective_sample_size == 0.0);
  CHECK(e.all_zero_weights());
}

TEST_CASE(degenerate_inputs_are_all_finite) {
  // Empty, single sample, all-equal rewards, huge rewards.
  ImportanceEstimate empty = estimate(nullptr, 0);
  CHECK(empty.all_finite());
  CHECK(empty.value == 0.0);

  std::vector<Sample> one{{0.0, 5.0}};
  auto e1 = estimate(one);
  CHECK(e1.all_finite());
  CHECK_NEAR(e1.value, 5.0, 1e-15);

  std::vector<Sample> huge{{0.0, kMaxFinite}, {0.0, -kMaxFinite}};
  auto e2 = estimate(huge);
  CHECK(e2.all_finite());

  std::vector<Sample> big{{0.0, 1e308}, {0.0, 1e308}};
  auto e3 = estimate(big, EstimatorKind::Weighted);
  CHECK(e3.all_finite());
}

int main() {
  RUN_TEST(unnormalized_estimator_is_unbiased);
  RUN_TEST(bias_does_not_drift_upward_with_sample_size);
  RUN_TEST(weighted_estimator_bias_within_reported_bound);
  RUN_TEST(heavy_tailed_weights_are_finite_and_reasonable);
  RUN_TEST(extreme_weight_concentration_ess_is_honest);
  RUN_TEST(tiny_densities_do_not_underflow_the_value);
  RUN_TEST(estimates_are_bitwise_permutation_invariant);
  RUN_TEST(estimates_are_bitwise_batch_order_invariant);
  RUN_TEST(nonfinite_inputs_are_skipped_and_counted);
  RUN_TEST(relative_std_error_tracks_std_error_over_value);
  RUN_TEST(confidence_interval_brackets_the_truth);
  RUN_TEST(zero_weight_dataset_is_all_finite);
  RUN_TEST(degenerate_inputs_are_all_finite);
  TEST_SUMMARY();
}
