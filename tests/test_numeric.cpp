// test_numeric.cpp -- exact/order-invariant summation and finite-safe primitives.
#include "ope/numeric.h"

#include "test_util.h"

using namespace ope;
using testutil::Rng;

namespace {

std::vector<double> make_values(std::size_t n, Rng& rng, bool hard) {
  std::vector<double> v(n);
  for (std::size_t i = 0; i < n; ++i) {
    double u = rng.uniform();
    if (hard) {
      // Wide dynamic range: magnitudes from 1e-300 to 1e+300, mixed signs.
      double mag = std::pow(10.0, rng.uniform(-300.0, 300.0));
      v[i] = (u < 0.5 ? -mag : mag);
    } else if (u < 0.5) {
      v[i] = rng.normal() * 1e6;
    } else {
      v[i] = rng.uniform();
    }
  }
  return v;
}

/// Sum of absolute values (the natural absolute-error scale for a sum).
long double abs_scale(const std::vector<double>& v) {
  long double s = 0.0L;
  for (double x : v) s += std::fabs(static_cast<long double>(x));
  return s;
}

/// Neumaier compensated sum: robust O(n eps) reference for general doubles.
double compensated_sum(const std::vector<double>& v) {
  double s = 0.0, c = 0.0;
  for (double x : v) {
    double t = s + x;
    if (std::fabs(s) >= std::fabs(x))
      c += (s - t) + x;
    else
      c += (x - t) + s;
    s = t;
  }
  return s + c;
}

}  // namespace

TEST_CASE(exact_sum_matches_compensated_reference) {
  Rng rng(12345);
  for (int trial = 0; trial < 20; ++trial) {
    auto v = make_values(1000, rng, trial % 2 == 1);
    double got = exact_sum(v);
    double ref = compensated_sum(v);
    double scale = std::fabs(ref) > 0 ? std::fabs(ref) : 1.0;
    CHECK(std::isfinite(got));
    // O(n eps) is the compensated reference's own error bound; exact_sum
    // should sit well inside it.
    CHECK(std::fabs(got - ref) <= 1e-13 * static_cast<double>(abs_scale(v)) +
                                      1e-300);
    CHECK(std::fabs(got - ref) <= 1e-13 * scale * 1000.0);
  }
}

TEST_CASE(exact_sum_exact_on_representable_values) {
  // Values are integer multiples of eps_scale; the exact sum is an integer
  // multiple too, and is representable when |total| < 2^53.  Then a correctly
  // rounded exact accumulator must reproduce it bit-for-bit -- this catches
  // any lost low-order bits that a tolerance test would hide.
  const double eps_scale = std::ldexp(1.0, -40);
  Rng rng(424242);
  for (int trial = 0; trial < 30; ++trial) {
    std::size_t n = 200 + rng.index(800);
    long long exact = 0;
    std::vector<double> v(n);
    for (std::size_t i = 0; i < n; ++i) {
      long long k = static_cast<long long>(rng.index(1u << 22)) - (1 << 21);
      if (rng.uniform() < 0.5) k = -k;
      v[i] = static_cast<double>(k) * eps_scale;
      exact += k;
    }
    double expected = static_cast<double>(exact) * eps_scale;
    double got = exact_sum(v);
    CHECK(std::fabs(static_cast<double>(exact)) < 9.0e15);  // fits in 2^53
    CHECK_SAME_BITS(got, expected);
  }
}

TEST_CASE(exact_sum_matches_math_fsum_semantics) {
  // math.fsum returns the correctly rounded exact sum.  Check value() against
  // independent exact arithmetic via Python-independent means: a known fsum
  // rounding case (sum([1e-16, 1, 1e16]) == 1e16 + 2, not 1e16), plus the
  // canonical "one ulp after merge" regression from the development log.
  {
    std::vector<double> v{1e-16, 1.0, 1e16};
    // fsum rounds *up* to ...002 because the tiny term makes the true sum
    // closer to the next representable double.
    double got = exact_sum(v);
    double expected = 1e16 + 2.0;
    CHECK_SAME_BITS(got, expected);
  }
  {
    // Merge exactly the partials produced by two independent batches; the
    // merged value must be the correctly rounded exact sum.
    std::vector<double> v{-3.1086244689504383e-15, -80.167187396610089,
                          9.7699626167013776e-15, -138.2738618402189};
    double direct = exact_sum(v);
    ExactSum a, b;
    a.add(v[0]); a.add(v[1]);
    b.add(v[2]); b.add(v[3]);
    a.merge(b);
    CHECK_SAME_BITS(a.value(), direct);
    CHECK_SAME_BITS(a.value(), -218.44104923682897);
  }
  {
    // 1 ulp neighbours must round the same way under reordering.
    std::vector<double> v{-7.5495165674510645e-15, -218.44104923682897};
    CHECK_SAME_BITS(exact_sum(v), -218.44104923682897);
  }
}

TEST_CASE(exact_sum_is_permutation_invariant) {
  Rng rng(777);
  std::vector<double> v = make_values(5000, rng, true);
  double base = exact_sum(v);
  CHECK(std::isfinite(base));
  for (int trial = 0; trial < 10; ++trial) {
    std::vector<double> p = v;
    // Fisher-Yates shuffle with the deterministic generator.
    for (std::size_t i = p.size(); i > 1; --i) {
      std::size_t j = rng.index(i);
      std::swap(p[i - 1], p[j]);
    }
    CHECK_SAME_BITS(exact_sum(p), base);
  }
}

TEST_CASE(exact_sum_batch_merge_is_bit_identical) {
  Rng rng(2024);
  std::vector<double> v = make_values(4000, rng, true);
  double whole = exact_sum(v);

  // Split into many random batches, merge in arbitrary order.
  for (int trial = 0; trial < 8; ++trial) {
    std::vector<ExactSum> parts(37);
    for (std::size_t i = 0; i < v.size(); ++i) parts[rng.index(37)].add(v[i]);
    // Merge in a shuffled order.
    std::vector<std::size_t> order(37);
    for (std::size_t i = 0; i < order.size(); ++i) order[i] = i;
    for (std::size_t i = order.size(); i > 1; --i) {
      std::size_t j = rng.index(i);
      std::swap(order[i - 1], order[j]);
    }
    ExactSum total;
    for (std::size_t idx : order) total.merge(parts[idx]);
    CHECK_SAME_BITS(total.value(), whole);
  }
}

TEST_CASE(exact_sum_known_cancellation) {
  // 1e100 + 1 - 1e100 == 1 exactly only with an exact accumulator.
  std::vector<double> v{1e100, 1.0, -1e100};
  CHECK_SAME_BITS(exact_sum(v), 1.0);
  std::vector<double> v2{-1e100, 1.0, 1e100};
  CHECK_SAME_BITS(exact_sum(v2), 1.0);
}

TEST_CASE(exact_sum_never_returns_nan_or_inf) {
  std::vector<double> v{kMaxFinite, kMaxFinite, -kMaxFinite};
  double s = exact_sum(v);
  CHECK_FINITE(s);
  std::vector<double> nan_v{std::numeric_limits<double>::quiet_NaN(), 1.0};
  CHECK_FINITE(exact_sum(nan_v));  // NaN -> 0
  std::vector<double> inf_v{kInf, 1.0};
  CHECK(std::isfinite(exact_sum(inf_v)));
}

TEST_CASE(mean_and_variance_finite_and_order_invariant) {
  Rng rng(31);
  auto v = make_values(3000, rng, false);
  double m = exact_mean(v);
  double var = exact_sample_variance(v.data(), v.size(), m);
  CHECK_FINITE(m);
  CHECK_FINITE(var);
  CHECK(var >= 0.0);
  std::vector<double> p = v;
  for (std::size_t i = p.size(); i > 1; --i) std::swap(p[i - 1], p[rng.index(i)]);
  CHECK_SAME_BITS(exact_mean(p), m);
  CHECK_SAME_BITS(exact_sample_variance(p.data(), p.size(), m), var);
}

TEST_CASE(logsumexp_is_order_invariant_and_finite) {
  Rng rng(55);
  for (int trial = 0; trial < 10; ++trial) {
    std::vector<double> v(2000);
    for (auto& x : v) x = rng.uniform(-800.0, 100.0);
    double base = logsumexp(v);
    CHECK_FINITE(base);
    std::vector<double> p = v;
    for (std::size_t i = p.size(); i > 1; --i)
      std::swap(p[i - 1], p[rng.index(i)]);
    CHECK_SAME_BITS(logsumexp(p), base);
  }
  // All -inf must give the finite floor.
  std::vector<double> z(100, -kInf);
  CHECK_FINITE(logsumexp(z));
  // Huge positive values must not overflow.
  std::vector<double> big(10, 1e300);
  CHECK_FINITE(logsumexp(big));
}

TEST_CASE(safe_exp_and_log_saturate) {
  CHECK_FINITE(safe_exp(1e9));
  CHECK_SAME_BITS(safe_exp(1e9), kMaxFinite);
  CHECK_SAME_BITS(safe_exp(-1e9), 0.0);
  CHECK_SAME_BITS(safe_exp(kNaN), 0.0);
  CHECK_FINITE(safe_log(0.0));
  CHECK_FINITE(safe_log(-1.0));
  CHECK_FINITE(safe_log(kNaN));
  CHECK_FINITE(log_add_exp(1e308, 1e308));
  CHECK_FINITE(log_add_exp(-kInf, -kInf));
}

TEST_CASE(inverse_normal_cdf_known_values) {
  CHECK_NEAR(inverse_normal_cdf(0.5), 0.0, 1e-12);
  CHECK_NEAR(inverse_normal_cdf(0.975), 1.959963984540054, 2e-7);
  CHECK_NEAR(inverse_normal_cdf(0.95), 1.6448536269514722, 2e-7);
  CHECK_NEAR(inverse_normal_cdf(0.01), -2.3263478740408408, 3e-7);
  CHECK(std::isfinite(inverse_normal_cdf(0.0)));
  CHECK(std::isfinite(inverse_normal_cdf(1.0)));
}

int main() {
  RUN_TEST(exact_sum_matches_compensated_reference);
  RUN_TEST(exact_sum_matches_math_fsum_semantics);
  RUN_TEST(exact_sum_exact_on_representable_values);
  RUN_TEST(exact_sum_is_permutation_invariant);
  RUN_TEST(exact_sum_batch_merge_is_bit_identical);
  RUN_TEST(exact_sum_known_cancellation);
  RUN_TEST(exact_sum_never_returns_nan_or_inf);
  RUN_TEST(mean_and_variance_finite_and_order_invariant);
  RUN_TEST(logsumexp_is_order_invariant_and_finite);
  RUN_TEST(safe_exp_and_log_saturate);
  RUN_TEST(inverse_normal_cdf_known_values);
  TEST_SUMMARY();
}
