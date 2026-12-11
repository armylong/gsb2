import unittest

from rdreview.tdist import t_cdf, t_critical, t_ppf


class StudentTTest(unittest.TestCase):
    def test_known_quantiles(self):
        expected = {
            1: 12.706205,
            2: 4.302653,
            5: 2.570582,
            10: 2.228139,
            30: 2.042272,
            100: 1.983972,
        }
        for df, value in expected.items():
            self.assertAlmostEqual(t_critical(0.05, df), value, places=5)

    def test_cdf_symmetry(self):
        for df in (1, 3, 12, 60):
            for t in (0.1, 0.75, 1.9):
                self.assertAlmostEqual(t_cdf(-t, df) + t_cdf(t, df), 1.0, places=12)

    def test_ppf_inverts_cdf(self):
        for df in (1, 2, 7, 25, 400):
            for p in (0.01, 0.2, 0.5, 0.8, 0.975, 0.999):
                value = t_ppf(p, df)
                self.assertAlmostEqual(t_cdf(value, df), p, places=9)

    def test_normal_limit(self):
        self.assertAlmostEqual(t_critical(0.05, 1_000_000), 1.959964, places=4)

    def test_invalid_arguments(self):
        with self.assertRaises(ValueError):
            t_ppf(0.5, 0)
        with self.assertRaises(ValueError):
            t_ppf(1.5, 5)


if __name__ == "__main__":
    unittest.main()
