"""偏相关公式对拍独立 Fraction 残差化真值，以及边界分支测试。"""

import math
import random
import unittest
from decimal import Decimal, getcontext
from fractions import Fraction

from powder_audit.moments import MomentAccumulator
from powder_audit.partial import partial_correlation, pearson

getcontext().prec = 80


def brute_partial(rows: list[dict[str, int]], x: str, y: str, t: str | None):
    """用精确 Fraction 做 O(n) 残差回归，返回 (r_decimal, status)。"""
    n = len(rows)
    if t is None:
        xs = [Fraction(r[x]) for r in rows]
        ys = [Fraction(r[y]) for r in rows]
        mx = sum(xs) / n
        my = sum(ys) / n
        rx = [v - mx for v in xs]
        ry = [v - my for v in ys]
    else:
        ts = [Fraction(r[t]) for r in rows]
        mt = sum(ts) / n
        tc = [v - mt for v in ts]
        stt = sum(v * v for v in tc)
        if stt == 0:  # 控制变量恒定 -> 普通相关
            return brute_partial(rows, x, y, None)
        xs = [Fraction(r[x]) for r in rows]
        ys = [Fraction(r[y]) for r in rows]
        mx = sum(xs) / n
        my = sum(ys) / n
        bx = sum(tc[i] * (xs[i] - mx) for i in range(n)) / stt
        by = sum(tc[i] * (ys[i] - my) for i in range(n)) / stt
        rx = [xs[i] - mx - bx * tc[i] for i in range(n)]
        ry = [ys[i] - my - by * tc[i] for i in range(n)]
    num = sum(a * b for a, b in zip(rx, ry))
    dx = sum(a * a for a in rx)
    dy = sum(b * b for b in ry)
    if dx == 0 or dy == 0:
        return None, "undefined"
    if num == 0:
        return Decimal(0), "zero"
    num_dec = Decimal(num.numerator) / Decimal(num.denominator)
    dx_dec = Decimal(dx.numerator) / Decimal(dx.denominator)
    dy_dec = Decimal(dy.numerator) / Decimal(dy.denominator)
    r = num_dec / (dx_dec * dy_dec).sqrt()
    return r, "ok"


def acc_from_rows(rows, channels=("humidity", "temperature", "reading_a", "reading_b", "deviation")):
    acc = MomentAccumulator(channels)
    for r in rows:
        acc.add_values([r[c] for c in channels])
    return acc


class TestPartialAgainstOracle(unittest.TestCase):
    def test_random_integer_data_matches_fraction_oracle(self):
        rng = random.Random(20261212)
        for trial in range(6):
            n = rng.randint(50, 400)
            rows = []
            for i in range(n):
                t = rng.randint(-5000, 5000) + 25000
                s = rng.randint(-300, 300)
                rows.append({
                    "humidity": 4500 + t // 25 + s + rng.randint(-120, 120),
                    "temperature": t,
                    "reading_a": 500000 + 3 * t + s + rng.randint(-200, 200),
                    "reading_b": 500120 + 4 * t + 2 * s + rng.randint(-200, 200),
                    "deviation": None,
                })
            for r in rows:
                r["deviation"] = r["reading_b"] - r["reading_a"]
            acc = acc_from_rows(rows)
            for x, y in (("reading_a", "reading_b"), ("humidity", "deviation")):
                res = partial_correlation(acc, x, y, "temperature")
                truth, status = brute_partial(rows, x, y, "temperature")
                self.assertEqual(res.status, "ok")
                self.assertEqual(res.verdict, "positive")
                got = Decimal(res.r_hp)
                self.assertLess(abs(got - truth), Decimal("1e-30"),
                                f"trial {trial} {x}-{y}: {got} vs {truth}")

    def test_constant_control_falls_back_to_pearson(self):
        rows = [{"temperature": 25000, "reading_a": 1000 + i, "reading_b": 2000 + 2 * i + (i % 3),
                 "humidity": 4000 + i % 7, "deviation": 1000 + i + (i % 3)}
                for i in range(200)]
        acc = acc_from_rows(rows)
        res = partial_correlation(acc, "reading_a", "reading_b", "temperature")
        self.assertEqual(res.status, "constant_control_raw")
        pea = pearson(acc, "reading_a", "reading_b")
        self.assertEqual(res.r_hp, pea.r_hp)
        self.assertIn(res.verdict, ("positive", "undecidable"))

    def test_perfectly_explained_residual_undefined(self):
        # y = 2t 完全线性：剔除 t 后 y 残差为 0。
        rows = [{"temperature": i, "reading_a": i + 1, "reading_b": 2 * i,
                 "humidity": i, "deviation": i - 1} for i in range(50)]
        acc = acc_from_rows(rows)
        res = partial_correlation(acc, "reading_a", "reading_b", "temperature")
        self.assertEqual(res.status, "undefined_residual")
        self.assertIsNone(res.r)
        self.assertEqual(res.verdict, "undecidable")

    def test_orthogonal_block_exact_zero(self):
        u = (1, -1, -1, 1)
        v = (1, -3, 3, -1)
        rows = []
        for _ in range(500):  # 500 个重复正交块
            for p in range(4):
                rows.append({
                    "temperature": 25000 + p,
                    "humidity": 4200 + 40 * p + 200 * u[p] + 40 * v[p],
                    "reading_a": 500000 + 600 * p + 40 * u[p],
                    "reading_b": 500120 + 1800 * p + 40 * v[p],
                    "deviation": 0,
                })
        for r in rows:
            r["deviation"] = r["reading_b"] - r["reading_a"]
        acc = acc_from_rows(rows)
        res = partial_correlation(acc, "reading_a", "reading_b", "temperature")
        self.assertEqual(res.numerator, 0)
        self.assertEqual(res.r_hp, "0")
        self.assertEqual(res.r, 0.0)
        self.assertEqual(res.verdict, "undecidable")
        # 但原始相关很强（共同温度负载）——这正是“假象反向/另一个值”的来源。
        self.assertGreater(float(res.r_raw_hp), 0.99)

    def test_negative_verdict(self):
        rng = random.Random(7)
        rows = []
        for i in range(3000):
            t = rng.randint(-4000, 4000)
            s = rng.randint(-350, 350)
            rows.append({
                "temperature": 25000 + t,
                "humidity": 4500 + s + rng.randint(-200, 200),
                "reading_a": 500000 + 3 * t + s + rng.randint(-300, 300),
                "reading_b": 500120 + 4 * t - 2 * s + rng.randint(-300, 300),
                "deviation": 0,
            })
        for r in rows:
            r["deviation"] = r["reading_b"] - r["reading_a"]
        acc = acc_from_rows(rows)
        res = partial_correlation(acc, "reading_a", "reading_b", "temperature")
        self.assertEqual(res.verdict, "negative")
        self.assertLess(res.r, -0.3)
        self.assertIsNotNone(res.ci95)
        self.assertLess(res.ci95[1], 0)


if __name__ == "__main__":
    unittest.main()
