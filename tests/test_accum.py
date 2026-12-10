"""累加器的数学正确性与合并等价性测试。"""

import math
import random
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from calcheck.accum import (  # noqa: E402
    CompensatedSum,
    FingerprintSet64,
    PairMoments,
    UniMoments,
    WeightLeader,
)
from tests.helpers import assert_close  # noqa: E402


def naive_pearson(xs, ys, ws=None):
    n = len(xs)
    if ws is None:
        ws = [1.0] * n
    W = sum(ws)
    sx = sum(w * x for w, x in zip(ws, xs))
    sy = sum(w * y for w, y in zip(ws, ys))
    sxx = sum(w * x * x for w, x in zip(ws, xs))
    syy = sum(w * y * y for w, y in zip(ws, ys))
    sxy = sum(w * x * y for w, x, y in zip(ws, xs, ys))
    vx = W * sxx - sx * sx
    vy = W * syy - sy * sy
    cov = W * sxy - sx * sy
    return cov / math.sqrt(vx * vy)


class PairMomentsTest(unittest.TestCase):
    def test_perfect_positive_and_negative(self):
        pm = PairMoments()
        for x, y in ((1, 2), (2, 4), (3, 6)):
            pm.add(x, y)
        r, reason = pm.correlation()
        self.assertIsNone(reason)
        self.assertAlmostEqual(r, 1.0, places=12)
        slope, intercept = pm.regression()
        self.assertAlmostEqual(slope, 2.0, places=12)
        self.assertAlmostEqual(intercept, 0.0, places=12)

        pm2 = PairMoments()
        for x, y in ((1, 6), (2, 4), (3, 2)):
            pm2.add(x, y)
        r2, _ = pm2.correlation()
        self.assertAlmostEqual(r2, -1.0, places=12)
        slope2, _ = pm2.regression()
        self.assertAlmostEqual(slope2, -2.0, places=12)

    def test_constant_pairs_are_undefined_not_zero(self):
        pm = PairMoments()
        for _ in range(5):
            pm.add(5.0, 7.0)
        r, reason = pm.correlation()
        self.assertIsNone(r)
        self.assertIn(reason, ("constant_pair", "zero_variance_x", "zero_variance_y"))

        pm_xc = PairMoments()
        for i in range(5):
            pm_xc.add(3.0, float(i))
        r, reason = pm_xc.correlation()
        self.assertIsNone(r)
        self.assertEqual(reason, "zero_variance_x")

    def test_weighted_matches_hand_computed(self):
        # 与 fixed_small 中 4 行冒烟子集同构：u=[.01,.02,.03,.01]
        # v=[.02,.01,.03,.02], w=[1,2,1,1] -> r = 8e-5 / 2.8e-4 = 2/7
        pm = PairMoments()
        for u, v, w in ((0.01, 0.02, 1), (0.02, 0.01, 2),
                        (0.03, 0.03, 1), (0.01, 0.02, 1)):
            pm.add(u, v, w)
        r, _ = pm.correlation()
        self.assertAlmostEqual(r, 2.0 / 7.0, places=12)
        self.assertAlmostEqual(pm.w, 5.0, places=12)
        self.assertAlmostEqual(pm.mx, 0.018, places=12)
        self.assertAlmostEqual(pm.my, 0.018, places=12)

    def test_merge_equals_direct_any_order(self):
        rng = random.Random(42)
        rows = [(rng.uniform(-10, 10), rng.uniform(-10, 10),
                 rng.choice([0.5, 1.0, 2.0, 10.0])) for _ in range(5000)]
        direct = PairMoments()
        for x, y, w in rows:
            direct.add(x, y, w)
        r_direct, _ = direct.correlation()

        # 切成 7 片，按多种顺序合并
        chunks = [rows[i::7] for i in range(7)]
        for order in (range(7), reversed(range(7)),
                      [3, 0, 6, 1, 5, 2, 4]):
            merged = PairMoments()
            for ci in order:
                part = PairMoments()
                for x, y, w in chunks[ci]:
                    part.add(x, y, w)
                merged.merge(part)
            r_merged, reason = merged.correlation()
            self.assertIsNone(reason)
            assert_close(self, r_merged, r_direct, rel=1e-12, abs_tol=1e-12)
            self.assertEqual(merged.n, direct.n)
            assert_close(self, merged.w, direct.w, rel=1e-12)

    def test_merge_extreme_weights(self):
        # 一个 1e12 权重 + 大量小权重，合并顺序不应产生 NaN / 溢出
        big = PairMoments()
        big.add(1.001, 1.002, 1e12)
        small = PairMoments()
        rng = random.Random(7)
        for _ in range(10000):
            small.add(1.0 + rng.gauss(0, 1e-3), 1.0 + rng.gauss(0, 1e-3), 1.0)
        m1 = PairMoments()
        m1.merge(big)
        m1.merge(small)
        r1, reason = m1.correlation()
        self.assertIsNone(reason)
        self.assertTrue(math.isfinite(r1))
        m2 = PairMoments()
        m2.merge(small)
        m2.merge(big)
        r2, _ = m2.correlation()
        assert_close(self, r1, r2, rel=1e-12, abs_tol=1e-12)

    def test_state_roundtrip(self):
        pm = PairMoments()
        for i in range(100):
            pm.add(i * 0.5, math.sin(i) * 2, 1 + (i % 5))
        st = pm.to_state()
        pm2 = PairMoments.from_state(st)
        r1, _ = pm.correlation()
        r2, _ = pm2.correlation()
        self.assertAlmostEqual(r1, r2, places=14)


class UniMomentsTest(unittest.TestCase):
    def test_known_moments(self):
        u = UniMoments()
        for z in (1.0, 2.0, 3.0):
            u.add(z)
        self.assertAlmostEqual(u.bias(), 2.0, places=12)
        self.assertAlmostEqual(u.rmse_about_zero(), math.sqrt(14 / 3), places=12)
        self.assertAlmostEqual(u.mae(), 2.0, places=12)
        self.assertAlmostEqual(u.max_abs, 3.0, places=12)

    def test_weighted_merge(self):
        a = UniMoments()
        a.add(1.0, 1.0)
        a.add(3.0, 1.0)
        b = UniMoments()
        b.add(2.0, 2.0)  # 权重 2
        m = UniMoments()
        m.merge(a)
        m.merge(b)
        # W=4, mean=(1+3+2*2)/4=2
        self.assertAlmostEqual(m.bias(), 2.0, places=12)
        self.assertAlmostEqual(m.rmse_about_zero(),
                               math.sqrt((1 + 9 + 2 * 4) / 4), places=12)


class CompensatedSumTest(unittest.TestCase):
    def test_matches_fsum_on_hostile_sequence(self):
        vals = [1e16, 1.0, 1.0, -1e16, 0.5, 0.5] * 100
        cs = CompensatedSum()
        for v in vals:
            cs.add(v)
        assert_close(self, cs.value(), math.fsum(vals), rel=1e-15)


class WeightLeaderTest(unittest.TestCase):
    def test_ess_and_share(self):
        wl = WeightLeader()
        wl.add(1e12, line=10, rec_id="BIG")
        for i in range(9999):
            wl.add(1.0, line=100 + i)
        self.assertGreater(wl.max_share(), 0.999999)
        self.assertLess(wl.ess(), 1.01)
        self.assertEqual(wl.max_line, 10)
        self.assertEqual(wl.max_id, "BIG")


class FingerprintSetTest(unittest.TestCase):
    def test_dedup_and_size(self):
        fs = FingerprintSet64(initial_cap=1024)
        self.assertTrue(fs.add_key("a"))
        self.assertFalse(fs.add_key("a"))
        self.assertTrue(fs.add_key("b"))
        for i in range(5000):
            fs.add_key(f"key-{i}")
        self.assertEqual(len(fs), 5002)
        self.assertFalse(fs.add_key("key-42"))


class TrapReproductionTest(unittest.TestCase):
    """复现题述故障：大基准 + 微小相关信号下，原始矩公式掉零，
    稳定 Welford 中心矩仍能恢复相关。"""

    def test_naive_raw_moments_fail_but_stable_works(self):
        rng = random.Random(11)
        c = 1e9
        xs, ys = [], []
        for _ in range(4000):
            a = rng.gauss(0, 1)
            b = rng.gauss(0, 1)
            xs.append(c + 1e-6 * a)
            ys.append(c + 1e-6 * (0.99 * a + 0.141 * b))
        try:
            r_naive = naive_pearson(xs, ys)
            naive_broken = (not math.isfinite(r_naive)) or abs(r_naive) < 0.2
        except (ValueError, ZeroDivisionError):
            naive_broken = True
        self.assertTrue(naive_broken, "原始矩公式应当在该条件下失效（复现故障）")

        pm = PairMoments()
        for x, y in zip(xs, ys):
            pm.add(x, y)
        r_stable, reason = pm.correlation()
        self.assertIsNone(reason)
        self.assertGreater(r_stable, 0.9)


if __name__ == "__main__":
    unittest.main(verbosity=2)
