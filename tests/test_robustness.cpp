// test_robustness.cpp -- randomized adversarial inputs.  The public contract
// is "every reported number is finite"; this exercises it over thousands of
// datasets mixing NaN, +/-inf, denormals and values at the extremes of the
// double range.
#include "ope/ope.h"

#include "test_util.h"

#include <cmath>
#include <vector>

using namespace ope;
using testutil::Rng;

namespace {

double pathological_weight(Rng& rng) {
  switch (rng.index(8)) {
    case 0: return -1e308;
    case 1: return 1e308;
    case 2: return -kInf;
    case 3: return kInf;
    case 4: return kNaN;
    case 5: return std::ldexp(-1.0, -1074);           // smallest denormal
    case 6: return 0.0;
    default: return rng.normal() * rng.uniform(1.0, 700.0);
  }
}

double pathological_reward(Rng& rng) {
  switch (rng.index(8)) {
    case 0: return kMaxFinite;
    case 1: return -kMaxFinite;
    case 2: return 1e-300;
    case 3: return kInf;
    case 4: return kNaN;
    case 5: return 0.0;
    default: return rng.normal() * std::pow(10.0, rng.uniform(-300.0, 300.0));
  }
}

}  // namespace

TEST_CASE(estimator_contracts_hold_on_adversarial_inputs) {
  Rng rng(31337);
  for (int t = 0; t < 2500; ++t) {
    std::size_t n = rng.index(60);
    std::vector<Sample> s(n);
    for (auto& p : s) {
      p.log_weight = pathological_weight(rng);
      p.reward = pathological_reward(rng);
    }
    for (auto kind : {EstimatorKind::Unnormalized, EstimatorKind::Weighted}) {
      auto e = estimate(s, kind, 0.95);
      CHECK_MSG(e.all_finite(), "t=" + std::to_string(t) + " n=" +
                                    std::to_string(n));
      CHECK(e.ess_ratio >= 0.0 && e.ess_ratio <= 1.0);
      CHECK(e.effective_sample_size >= 0.0);
      CHECK(e.effective_sample_size <= static_cast<double>(e.n));
      CHECK(e.max_weight_share >= 0.0 && e.max_weight_share <= 1.0);
      CHECK(e.weight_cv2 >= 0.0);
      CHECK(e.bias_order >= 0.0);
      CHECK(e.log_abs_value >= kLogFloor);
    }
  }
}

TEST_CASE(trajectory_contracts_hold_on_adversarial_inputs) {
  Rng rng(9182);
  for (int t = 0; t < 1500; ++t) {
    std::size_t n = rng.index(80);
    std::vector<double> lr(n), lt(n);
    for (std::size_t i = 0; i < n; ++i) {
      lr[i] = rng.uniform() < 0.1 ? pathological_weight(rng)
                                  : rng.uniform(-1e3, 1e3);
      lt[i] = rng.uniform() < 0.1 ? pathological_reward(rng)
                                  : rng.uniform(-1e3, 0.0);
    }
    auto tl = score_trajectory(lr, lt);
    CHECK_FINITE(tl.log_weight);
    CHECK_FINITE(tl.log_target);
    CHECK(tl.nonfinite_steps <= 2 * n);
  }
}

TEST_CASE(accumulator_merge_is_safe_on_adversarial_inputs) {
  Rng rng(4242);
  for (int t = 0; t < 400; ++t) {
    PolicyValueAccumulator a, b;
    std::size_t na = rng.index(40), nb = rng.index(40);
    for (std::size_t i = 0; i < na; ++i)
      a.add(pathological_weight(rng), pathological_reward(rng));
    for (std::size_t i = 0; i < nb; ++i)
      b.add(pathological_weight(rng), pathological_reward(rng));
    a.merge(b);
    auto e = a.finalize(EstimatorKind::Weighted);
    CHECK(e.all_finite());
  }
}

int main() {
  RUN_TEST(estimator_contracts_hold_on_adversarial_inputs);
  RUN_TEST(trajectory_contracts_hold_on_adversarial_inputs);
  RUN_TEST(accumulator_merge_is_safe_on_adversarial_inputs);
  TEST_SUMMARY();
}
