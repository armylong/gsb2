// test_trajectory.cpp -- long-sequence log-likelihood safety and order invariance.
#include "ope/trajectory.h"

#include "test_util.h"

using namespace ope;
using testutil::Rng;

TEST_CASE(very_long_sequence_stays_finite) {
  // 120k steps each contributing log ratio 0 is trivial; make each step
  // subtract 0.1 and add it back so the *running* magnitude is huge but the
  // final sum is tiny -- the classic catastrophic-cancellation setup.
  const std::size_t n = 120000;
  std::vector<double> lr(n, 0.0);
  for (std::size_t i = 0; i < n; ++i) lr[i] = (i % 2 ? 1.0 : -1.0) * 1e-3;
  std::vector<double> lt(n, -0.1);
  auto tl = score_trajectory(lr, lt);
  CHECK(tl.length == n);
  CHECK_FINITE(tl.log_weight);
  CHECK_FINITE(tl.log_target);
  CHECK(tl.nonfinite_steps == 0);
  CHECK(!tl.zero_weight);
  // Even count of alternating steps -> exact cancellation to 0.
  CHECK_SAME_BITS(tl.log_weight, 0.0);
  // Target sum is -0.1 * n evaluated exactly (n even, -0.1 rounded once, so
  // the exact sum is n*(-0.1) which is exact for these values).
  CHECK_NEAR(tl.log_target / -0.1, static_cast<double>(n), 1e-9 * n);
}

TEST_CASE(log_weights_do_not_underflow_at_long_lengths) {
  // Per-step log p_eval = -900 (< log(DBL_TRUE_MIN)); exponentiating per step
  // would give exactly 0 for every step.  In log space the weight is finite.
  const std::size_t n = 20000;
  std::vector<double> log_p_eval(n, -900.0);
  double total = sequence_log_likelihood(log_p_eval.data(), n);
  CHECK_FINITE(total);
  CHECK_NEAR(total, -900.0 * static_cast<double>(n), 1e-9 * 900.0 * n);
}

TEST_CASE(zero_probability_step_flags_zero_weight_finitely) {
  std::vector<double> lr(100, -1.0);
  lr[50] = -kInf;  // p_eval(action) == 0
  auto tl = score_trajectory(lr);
  CHECK(tl.zero_weight);
  CHECK_FINITE(tl.log_weight);         // finite sentinel, not -inf
  CHECK(tl.log_weight == kLogFloor);
  CHECK(tl.zero_probability_steps == 1);
  CHECK(tl.nonfinite_steps == 0);
}

TEST_CASE(nan_and_positive_inf_are_counted_not_propagated) {
  std::vector<double> lr(10, -1.0);
  lr[2] = std::numeric_limits<double>::quiet_NaN();
  lr[7] = kInf;
  auto tl = score_trajectory(lr);
  CHECK_FINITE(tl.log_weight);
  CHECK(tl.nonfinite_steps == 2);
  CHECK(!tl.zero_weight);
  // The eight finite steps remain in the sum.
  CHECK_NEAR(tl.log_weight, -8.0, 1e-12);
}

TEST_CASE(sequence_scoring_is_permutation_invariant) {
  Rng rng(99);
  const std::size_t n = 50000;
  std::vector<double> lr(n), lt(n);
  for (std::size_t i = 0; i < n; ++i) {
    lr[i] = rng.uniform(-3.0, 3.0);
    lt[i] = rng.uniform(-5.0, -0.01);
  }
  auto base = score_trajectory(lr, lt);
  CHECK_FINITE(base.log_weight);
  for (int trial = 0; trial < 6; ++trial) {
    std::vector<double> a = lr, b = lt;
    for (std::size_t i = n; i > 1; --i) {
      std::size_t j = rng.index(i);
      std::swap(a[i - 1], a[j]);
      std::swap(b[i - 1], b[j]);
    }
    auto got = score_trajectory(a, b);
    CHECK_SAME_BITS(got.log_weight, base.log_weight);
    CHECK_SAME_BITS(got.log_target, base.log_target);
  }
}

TEST_CASE(chunked_reduction_matches_whole_sequence) {
  Rng rng(5);
  const std::size_t n = 30000;
  std::vector<double> lr(n);
  for (auto& x : lr) x = rng.uniform(-2.0, 2.0);

  auto whole = score_trajectory(lr);

  // Score it as many small chunks and reduce.
  SequenceLikelihoodAccumulator acc;
  const std::size_t chunk = 997;
  for (std::size_t off = 0; off < n; off += chunk) {
    std::size_t len = std::min(chunk, n - off);
    acc.add_steps(lr.data() + off, nullptr, nullptr, len);
  }
  CHECK_SAME_BITS(acc.sum_log_weight(), whole.log_weight);
  CHECK(acc.total_length() == n);

  // Same chunks, different merge order -> identical.
  SequenceLikelihoodAccumulator a, b;
  for (std::size_t off = 0; off < n; off += chunk * 2) {
    std::size_t len = std::min(chunk, n - off);
    a.add_steps(lr.data() + off, nullptr, nullptr, len);
    std::size_t off2 = off + chunk;
    if (off2 < n)
      b.add_steps(lr.data() + off2, nullptr, nullptr,
                  std::min(chunk, n - off2));
  }
  a.merge(b);
  CHECK_SAME_BITS(a.sum_log_weight(), whole.log_weight);

  // Scoring each chunk independently (rounding each chunk's sum) is a
  // different quantity and is NOT expected to be bit-identical; assert only
  // that it agrees to a tight relative tolerance.
  SequenceLikelihoodAccumulator rounded;
  for (std::size_t off = 0; off < n; off += chunk) {
    std::size_t len = std::min(chunk, n - off);
    rounded.add(score_trajectory(lr.data() + off, nullptr, nullptr, len));
  }
  CHECK_NEAR(rounded.sum_log_weight(), whole.log_weight,
             1e-12 * std::fabs(whole.log_weight) + 1e-12);
}

TEST_CASE(accumulator_carries_zero_weight_and_nonfinite_counts) {
  TrajectoryLikelihood good;
  good.log_weight = -10.0;
  good.log_target = -20.0;
  good.length = 100;

  std::vector<double> zero_lr(50, -kInf);
  TrajectoryLikelihood bad = score_trajectory(zero_lr);

  std::vector<double> nan_lr(5, kNaN);
  TrajectoryLikelihood weird = score_trajectory(nan_lr);

  SequenceLikelihoodAccumulator acc;
  acc.add(good);
  acc.add(bad);
  acc.add(weird);
  CHECK(acc.count() == 3);
  CHECK(acc.zero_weight_count() == 1);
  CHECK(acc.nonfinite_steps() == 5);
  CHECK_FINITE(acc.sum_log_weight());
  CHECK(acc.total_length() == 155);
}

TEST_CASE(deep_underflow_target_likelihood_is_representable_in_log_space) {
  // A trajectory whose target likelihood is ~1e-20000: impossible as a double,
  // but exact in log space.
  const std::size_t n = 10000;
  std::vector<double> lt(n, -2.0);
  double total = sequence_log_likelihood(lt.data(), n);
  CHECK_NEAR(total, -2.0 * static_cast<double>(n), 1e-9 * 2.0 * n);
  CHECK_FINITE(total);
}

int main() {
  RUN_TEST(very_long_sequence_stays_finite);
  RUN_TEST(log_weights_do_not_underflow_at_long_lengths);
  RUN_TEST(zero_probability_step_flags_zero_weight_finitely);
  RUN_TEST(nan_and_positive_inf_are_counted_not_propagated);
  RUN_TEST(sequence_scoring_is_permutation_invariant);
  RUN_TEST(chunked_reduction_matches_whole_sequence);
  RUN_TEST(accumulator_carries_zero_weight_and_nonfinite_counts);
  RUN_TEST(deep_underflow_target_likelihood_is_representable_in_log_space);
  TEST_SUMMARY();
}
