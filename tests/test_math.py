"""数值工具测试：Beta 分位数、区间、极端概率可解释性。"""

import math
import unittest

from ceramic_review.mathutil import (
    beta_ppf,
    betainc,
    clopper_pearson_interval,
    beta_posterior_interval,
    wilson_interval,
    quantile,
    _norm_ppf,
)


class TestMath(unittest.TestCase):
    def test_normal_ppf(self):
        self.assertAlmostEqual(_norm_ppf(0.975), 1.9599639845, places=5)
        self.assertAlmostEqual(_norm_ppf(0.5), 0.0, places=6)

    def test_beta_cdf_ppf_roundtrip(self):
        for a, b, p in [(2, 3, 0.3), (0.5, 0.5, 0.1), (10, 2, 0.8), (1, 1, 0.5)]:
            x = beta_ppf(p, a, b)
            self.assertAlmostEqual(betainc(a, b, x), p, places=8)

    def test_beta_ppf_known_values(self):
        # Beta(1,n) 的 95% 分位 = 1 - 0.05^(1/n)
        self.assertAlmostEqual(beta_ppf(0.95, 1, 10), 1 - 0.05 ** 0.1, places=6)
        # Beta(1,1) 即均匀分布
        self.assertAlmostEqual(beta_ppf(0.25, 1, 1), 0.25, places=12)

    def test_zero_events_have_finite_upper_bound(self):
        lo, hi = clopper_pearson_interval(0, 12)
        self.assertEqual(lo, 0.0)
        self.assertTrue(0.2 < hi < 0.4)  # rule of three ~ 3/12 = 0.25
        lo2, hi2 = beta_posterior_interval(0, 12, prior=0.5)
        self.assertGreater(hi2, 0.0)
        self.assertLess(hi2, 1.0)
        # 0/N 不应产生 nan
        self.assertFalse(math.isnan(hi2))

    def test_all_success_interval(self):
        lo, hi = clopper_pearson_interval(20, 20)
        self.assertEqual(hi, 1.0)
        self.assertGreater(lo, 0.7)

    def test_wilson_basic(self):
        lo, hi = wilson_interval(3, 10)
        self.assertAlmostEqual(lo, 0.1078, places=3)
        self.assertAlmostEqual(hi, 0.6032, places=3)
        self.assertEqual(wilson_interval(0, 0), (0.0, 1.0))

    def test_quantile(self):
        self.assertEqual(quantile([1, 2, 3, 4], 0.5), 2.5)
        self.assertEqual(quantile([7], 0.9), 7.0)


if __name__ == "__main__":
    unittest.main()
