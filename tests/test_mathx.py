import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats import mathx as mx


class TestNormal(unittest.TestCase):
    def test_ppf_known_values(self):
        cases = {
            0.975: 1.959963984540054,
            0.95: 1.6448536269514722,
            0.995: 2.5758293035489004,
            0.025: -1.959963984540054,
            0.5: 0.0,
        }
        for p, expected in cases.items():
            self.assertAlmostEqual(mx.norm_ppf(p), expected, places=9, msg=p)

    def test_cdf_matches_erf_and_roundtrip(self):
        import math
        for z in [-4.0, -2.3, -1.96, 0.0, 0.7, 1.96, 3.5]:
            self.assertAlmostEqual(
                mx.norm_cdf(z), 0.5 * (1 + math.erf(z / math.sqrt(2))), places=12)
            self.assertAlmostEqual(mx.norm_ppf(mx.norm_cdf(z)), z, places=8)

    def test_sf_tail_accuracy(self):
        self.assertAlmostEqual(mx.norm_sf(1.9599639845), 0.025, places=6)
        self.assertGreater(mx.norm_sf(6.0), 0.0)  # no underflow exception


class TestGammaChi2(unittest.TestCase):
    def test_chi2_critical(self):
        self.assertAlmostEqual(mx.chi2_sf(3.8414588207, 1), 0.05, places=6)
        self.assertAlmostEqual(mx.chi2_sf(5.9914645471, 2), 0.05, places=6)
        self.assertAlmostEqual(mx.chi2_sf(7.8147279033, 3), 0.05, places=6)
        self.assertEqual(mx.chi2_sf(0.0, 1), 1.0)

    def test_gamma_identity(self):
        self.assertAlmostEqual(mx.gammainc_lower(2.0, 2.0) + mx.gammainc_upper(2.0, 2.0),
                               1.0, places=10)
        # P(1, x) = 1 - exp(-x)
        self.assertAlmostEqual(mx.gammainc_lower(1.0, 3.0), 1 - __import__("math").exp(-3),
                               places=12)


class TestBeta(unittest.TestCase):
    def test_analytic_cases(self):
        import math
        self.assertAlmostEqual(mx.betainc(1, 1, 0.5), 0.5, places=12)
        self.assertAlmostEqual(mx.betainc(2, 2, 0.3), 3 * 0.09 - 2 * 0.027, places=12)
        for b in (2, 10, 1000):
            for x in (1e-4, 0.01, 0.3, 0.8):
                self.assertAlmostEqual(mx.betainc(1, b, x), 1 - (1 - x) ** b,
                                       places=10)
        for a in (2, 5, 50):
            self.assertAlmostEqual(mx.betainc(a, 1, 0.7), 0.7 ** a, places=10)

    def test_ppf_roundtrip_skewed(self):
        import random
        rng = random.Random(123)
        for _ in range(60):
            a = rng.choice([0.5, 1.0, 2.0, rng.uniform(0.3, 30)])
            b = rng.choice([0.5, 1.0, 2.0, rng.uniform(0.3, 500)])
            p = rng.uniform(1e-5, 1 - 1e-5)
            q = mx.beta_ppf(p, a, b)
            self.assertAlmostEqual(mx.betainc(a, b, q), p, delta=1e-7)

    def test_t_table(self):
        self.assertAlmostEqual(mx.t_sf_two_sided(2.7764451, 4), 0.05, places=5)
        self.assertAlmostEqual(mx.t_sf_two_sided(12.7062, 1), 0.05, places=4)
        self.assertAlmostEqual(mx.t_sf_two_sided(0.0, 10), 1.0)


class TestMisc(unittest.TestCase):
    def test_logsumexp(self):
        import math
        self.assertAlmostEqual(mx.logsumexp([0.0, 0.0]), math.log(2), places=12)
        self.assertAlmostEqual(mx.logsumexp([-1000.0, -1001.0]),
                               -1000.0 + math.log1p(math.exp(-1)), places=10)

    def test_log_comb(self):
        self.assertAlmostEqual(mx.log_comb(10, 3), math.log(120), places=12)
        self.assertAlmostEqual(mx.log_comb(100000, 1), math.log(100000), places=9)


if __name__ == "__main__":
    unittest.main(verbosity=2)
