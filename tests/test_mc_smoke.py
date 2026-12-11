import unittest

from falseaudit.mc import run_mc


class TestMonteCarloSmoke(unittest.TestCase):
    """小规模冒烟: 保证 1000 次验收所用的同一条引擎链路在少量重复下也无偏、覆盖合理。

    正式的 1000 次门槛由 `python3 -m falseaudit.mc` 执行并把结果存入
    report/mc_1000.json (偏差 <=0.5pp, 覆盖率 92%-98%)。
    """

    def test_60_reps_bias_and_coverage_smoke(self):
        s = run_mc(reps=60, seed_base=71129, verbose=False)
        t = s["time_rate"]
        self.assertLess(abs(t["bias_pp"]), 1.0)
        self.assertGreaterEqual(t["ci95_coverage"], 0.80)
        self.assertLessEqual(t["ci95_coverage"], 1.0)
        # 加权估计必须显著优于朴素等权报告的偏差校正方向
        self.assertGreater(s["naive_vs_true_alarm_rate_gap_pp"], 0.0)


if __name__ == "__main__":
    unittest.main()
