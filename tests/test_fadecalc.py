"""fadecalc 测试套件。

运行：python3 -m unittest discover -s tests -v
"""

import json
import math
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fadecalc.model import merge_configs, parse_config
from fadecalc.core import estimate_formula, estimate_all, clopper_pearson
from fadecalc.report import format_report, results_to_json
from fadecalc.cli import main as cli_main


def binom_tail_exact(m, q, k_min):
    """P(K >= k_min)，K ~ Bin(m, q)，对数空间精确求和。"""
    terms = [
        (math.lgamma(m + 1) - math.lgamma(k + 1) - math.lgamma(m - k + 1)
         + k * math.log(q) + (m - k) * math.log1p(-q))
        for k in range(k_min, m + 1)
    ]
    c = max(terms)
    return math.exp(c) * sum(math.exp(t - c) for t in terms)


def two_point_config(m, q, b, taus, name="F"):
    """支撑 {0: 1-q, b: q}（每时段剂量单位 J/m2），slot_seconds=1。"""
    return {
        "period": {"slots": m, "slot_seconds": 1},
        "formulas": [{
            "name": name,
            "intensity": [
                {"value": 0.0, "weight": 1 - q},
                {"value": b, "weight": q},
            ],
            "thresholds": list(taus),
        }],
    }


class TestKnownResults(unittest.TestCase):
    """要求 2：有已知结果的简单分布，相对误差不超过 5%，且概率为正。"""

    def test_binomial_tail_matches_exact(self):
        m, q, b = 2000, 0.002, 1.0
        # D = K（K 为高强度时段数），tau = 17.5 -> P(K >= 18) ≈ 2.4e-7
        tau = 17.5
        exact = binom_tail_exact(m, q, 18)
        self.assertLess(exact, 1e-6, "构造的用例本身应在百万分之一以下")
        period, formulas = parse_config(two_point_config(m, q, b, [tau]))
        r = estimate_formula(formulas[0], period, budget=400_000)
        self.assertGreater(r.prob, 0.0, "百万分之一以下的概率也必须为正")
        rel = abs(r.prob - exact) / exact
        self.assertLessEqual(rel, 0.05,
                             f"相对误差 {rel:.2%} 超过 5%（估计 {r.prob:.4g}，精确 {exact:.4g}）")
        self.assertLessEqual(r.mc_rse, 0.05)

    def test_moderate_probability_matches_exact(self):
        m, q, b = 500, 0.05, 2.0
        tau = 61.0  # D = 2K，P(K >= 31)
        exact = binom_tail_exact(m, q, 31)
        period, formulas = parse_config(two_point_config(m, q, b, [tau]))
        r = estimate_formula(formulas[0], period, budget=200_000)
        self.assertLessEqual(abs(r.prob - exact) / exact, 0.05)

    def test_concentrated_loss_heavy_tail(self):
        """损耗集中在少数高强度时段：99.9% 时间低强度，0.1% 时间极高强度。"""
        m = 3000
        cfg = {
            "period": {"slots": m, "slot_seconds": 1},
            "formulas": [{
                "name": "spiky",
                "intensity": [
                    {"value": 1.0, "weight": 0.999},
                    {"value": 500.0, "weight": 0.001},
                ],
                "thresholds": [4500.0],  # 需要 >= 4 个高强度时段
            }],
        }
        exact = binom_tail_exact(m, 0.001, 4)
        period, formulas = parse_config(cfg)
        r = estimate_formula(formulas[0], period, budget=200_000)
        self.assertGreater(r.prob, 0.0)
        self.assertLessEqual(abs(r.prob - exact) / exact, 0.05)


class TestExactZeroAndDegenerate(unittest.TestCase):
    """要求 4：精确零不垫小数；退化分布给精确区间。"""

    def test_never_fading_is_exact_zero(self):
        cfg = {
            "period": {"slots": 100, "slot_seconds": 3600},
            "formulas": [{
                "name": "stable",
                "intensity": [{"value": 10.0, "weight": 1.0}],
                "thresholds": [1e9, 2e9],  # 最大可能剂量 3.6e6，远低于边界
            }],
        }
        period, formulas = parse_config(cfg)
        r = estimate_formula(formulas[0], period, budget=100_000)
        self.assertEqual(r.prob, 0.0)
        self.assertEqual(r.ci_lo, 0.0)
        self.assertEqual(r.ci_hi, 0.0)
        self.assertEqual(r.judgments, 0, "确定结论不应消耗判定预算")
        self.assertNotEqual(r.prob, 1e-12, "精确零不得用小数垫替")

    def test_always_fading_is_exact_one(self):
        cfg = {
            "period": {"slots": 100, "slot_seconds": 3600},
            "formulas": [{
                "name": "fragile",
                "intensity": [{"value": 10.0, "weight": 1.0}],
                "thresholds": [1.0, 2.0],  # 最小可能剂量 3.6e6，高于全部边界
            }],
        }
        period, formulas = parse_config(cfg)
        r = estimate_formula(formulas[0], period, budget=100_000)
        self.assertEqual(r.prob, 1.0)

    def test_degenerate_distribution_exact_interval(self):
        """强度分布退化为单点：剂量确定，失色比例给 Clopper-Pearson 区间。"""
        dose = 100 * 3600 * 10.0  # 3.6e6
        taus = [dose - 1.0] * 3 + [dose + 1.0] * 7  # 10 块样板，3 块失色
        cfg = {
            "period": {"slots": 100, "slot_seconds": 3600},
            "formulas": [{
                "name": "deg",
                "intensity": [{"value": 10.0, "weight": 1.0}],
                "thresholds": taus,
            }],
        }
        period, formulas = parse_config(cfg)
        r = estimate_formula(formulas[0], period, budget=100_000)
        self.assertAlmostEqual(r.prob, 0.3)
        lo, hi = clopper_pearson(3, 10)
        self.assertAlmostEqual(r.ci_lo, lo)
        self.assertAlmostEqual(r.ci_hi, hi)
        self.assertEqual(r.judgments, 0)

    def test_narrow_vs_never_fading_distinguished(self):
        """很窄的分布与完全不失色的配方必须区分开。"""
        base = {
            "period": {"slots": 1000, "slot_seconds": 1},
            "formulas": [
                {"name": "narrow",
                 "intensity": [{"value": 100.0, "weight": 0.999},
                               {"value": 100.4, "weight": 0.001}],
                 "thresholds": [100_004.6]},   # 需要 >= 12 个高强度时段
                {"name": "never",
                 "intensity": [{"value": 100.0, "weight": 0.999},
                               {"value": 100.4, "weight": 0.001}],
                 "thresholds": [1e12]},
            ],
        }
        period, formulas = parse_config(base)
        r_narrow = estimate_formula(formulas[0], period, budget=200_000)
        r_never = estimate_formula(formulas[1], period, budget=200_000)
        # 窄分布：概率约 8e-10，微小但为正
        exact = binom_tail_exact(1000, 0.001, 12)
        self.assertLess(exact, 1e-6)
        self.assertGreater(r_narrow.prob, 0.0)
        self.assertLessEqual(abs(r_narrow.prob - exact) / exact, 0.05)
        self.assertEqual(r_never.prob, 0.0)
        self.assertNotEqual(r_narrow.prob, r_never.prob)

    def test_overlapping_thresholds(self):
        """重叠（重复）的失色边界按重数计入。"""
        m, q = 500, 0.05
        cfg = two_point_config(m, q, 2.0, [61.0, 61.0, 61.0, 2000.0])
        period, formulas = parse_config(cfg)
        r = estimate_formula(formulas[0], period, budget=200_000)
        exact = binom_tail_exact(m, q, 31)
        # 3 条相同边界 + 1 条不可达边界
        expect = 0.75 * exact
        self.assertLessEqual(abs(r.prob - expect) / expect, 0.05)


class TestInvariance(unittest.TestCase):
    """要求 3：单位换算、录入顺序、分批录入不改变结论。"""

    def _cfg(self, iu, tu, ipts, ths, name="A"):
        return {
            "period": {"slots": 200, "slot_seconds": 3600},
            "formulas": [{
                "name": name,
                "intensity_unit": iu,
                "threshold_unit": tu,
                "intensity": ipts,
                "thresholds": ths,
            }],
        }

    def test_unit_invariance(self):
        ipts_si = [{"value": 120.0, "weight": 0.9}, {"value": 950.0, "weight": 0.1}]
        ths_si = [8.0e8, 8.3e8, 8.6e8, 8.9e8]
        variants = [
            self._cfg("W/m2", "J/m2", ipts_si, ths_si),
            self._cfg("kW/m2", "MJ/m2",
                      [{"value": 0.12, "weight": 0.9}, {"value": 0.95, "weight": 0.1}],
                      [800.0, 830.0, 860.0, 890.0]),
            self._cfg("mW/m2", "kJ/m2",
                      [{"value": 120000.0, "weight": 0.9}, {"value": 950000.0, "weight": 0.1}],
                      [8.0e5, 8.3e5, 8.6e5, 8.9e5]),
            self._cfg({"name": "自定义", "to_si": 2.0}, "J/m2",
                      [{"value": 60.0, "weight": 0.9}, {"value": 475.0, "weight": 0.1}],
                      ths_si),
        ]
        probs = []
        for cfg in variants:
            period, formulas = parse_config(cfg)
            r = estimate_formula(formulas[0], period, budget=100_000)
            probs.append(r.prob)
        for p in probs[1:]:
            self.assertEqual(p, probs[0], "换单位后结论必须逐位一致")

    def test_order_and_batch_invariance(self):
        f1 = {"name": "甲", "intensity": [{"value": 5.0, "weight": 3},
                                          {"value": 50.0, "weight": 1}],
              "thresholds": [3.0e4, 3.5e4, 4.0e4]}
        f2 = {"name": "乙", "intensity": [{"value": 8.0, "weight": 1}],
              "thresholds": [2.0e4, 2.5e4]}
        whole = {"period": {"slots": 100, "slot_seconds": 60},
                 "formulas": [f1, f2]}
        shuffled = {"period": {"slots": 100, "slot_seconds": 60},
                    "formulas": [
                        {"name": "乙", "intensity": f2["intensity"],
                         "thresholds": [2.5e4, 2.0e4]},
                        {"name": "甲",
                         "intensity": [{"value": 50.0, "weight": 1},
                                       {"value": 5.0, "weight": 3}],
                         "thresholds": [4.0e4, 3.0e4, 3.5e4]},
                    ]}
        batch1 = {"period": {"slots": 100, "slot_seconds": 60},
                  "formulas": [
                      {"name": "甲", "intensity": [{"value": 5.0, "weight": 3}],
                       "thresholds": [3.0e4]},
                      {"name": "乙", "intensity": f2["intensity"],
                       "thresholds": [2.0e4, 2.5e4]},
                  ]}
        batch2 = {"period": {"slots": 100, "slot_seconds": 60},
                  "formulas": [
                      {"name": "甲", "intensity": [{"value": 50.0, "weight": 1}],
                       "thresholds": [3.5e4, 4.0e4]},
                  ]}
        results = []
        for cfgs in ([whole], [shuffled], [batch1, batch2], [batch2, batch1]):
            period, formulas = merge_configs(list(cfgs))
            rs = estimate_all(formulas, period, total_budget=400_000)
            results.append([(r.name, r.prob, r.ci_lo, r.ci_hi) for r in rs])
        for other in results[1:]:
            self.assertEqual(other, results[0],
                             "录入顺序或分批方式改变了估计结果")

    def test_repeated_runs_identical(self):
        cfg = two_point_config(300, 0.01, 3.0, [40.0, 50.0])
        period, formulas = parse_config(cfg)
        r1 = estimate_formula(formulas[0], period, budget=100_000)
        r2 = estimate_formula(formulas[0], period, budget=100_000)
        self.assertEqual((r1.prob, r1.ci_lo, r1.ci_hi),
                         (r2.prob, r2.ci_lo, r2.ci_hi))


class TestBudgetAndReport(unittest.TestCase):
    """要求 5：四个相邻配方在两百万次判定内完成比较，报告可辨认精度。"""

    def test_four_adjacent_formulas_within_budget(self):
        m = 2000
        formulas = []
        for i, tmul in enumerate([1.00, 1.02, 1.04, 1.06]):
            formulas.append({
                "name": f"F{i}",
                "intensity": [{"value": 100.0, "weight": 0.97},
                              {"value": 700.0, "weight": 0.03}],
                "thresholds": [round(2.36e5 * tmul * (1 + 0.004 * j), 3)
                               for j in range(10)],
            })
        cfg = {"period": {"slots": m, "slot_seconds": 1}, "formulas": formulas}
        period, fs = parse_config(cfg)
        results = estimate_all(fs, period, total_budget=2_000_000)
        total = sum(r.judgments for r in results)
        self.assertLessEqual(total, 2_000_000,
                             f"判定总数 {total} 超出两百万预算")
        for r in results:
            self.assertGreater(r.prob, 0.0)
            self.assertLessEqual(r.mc_rse, 0.05,
                                 f"{r.name} 相对标准误差 {r.mc_rse:.2%} 未达标")
        # 相邻配方应被区分开
        probs = [r.prob for r in results]
        self.assertEqual(len(set(probs)), 4, "四个相邻配方的估计应互不相同")
        self.assertTrue(all(a > b for a, b in zip(probs, probs[1:])),
                        "边界越高概率应越低")
        # 报告必须包含精度与判定数信息
        text = format_report(results, budget=2_000_000, target_rse=0.05)
        self.assertIn("MC相对标准误差", text)
        self.assertIn("样片判定总数", text)
        self.assertIn("达标", text)
        js = json.loads(results_to_json(results, budget=2_000_000, target_rse=0.05))
        self.assertTrue(js["within_budget"])
        self.assertEqual(len(js["formulas"]), 4)
        for f in js["formulas"]:
            self.assertIn("mc_rse", f)
            self.assertIn("judgments", f)

    def test_cli_end_to_end(self):
        cfg = two_point_config(500, 0.05, 2.0, [61.0, 70.0])
        with tempfile.TemporaryDirectory() as d:
            inp = os.path.join(d, "in.json")
            outp = os.path.join(d, "out.json")
            with open(inp, "w") as fh:
                json.dump(cfg, fh)
            rc = cli_main([inp, "--budget", "200000", "--json", outp])
            self.assertEqual(rc, 0)
            with open(outp) as fh:
                js = json.load(fh)
            self.assertEqual(js["formulas"][0]["name"], "F")
            self.assertGreater(js["formulas"][0]["probability"], 0.0)


if __name__ == "__main__":
    unittest.main()
