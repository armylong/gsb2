"""随机交叉设计、缺轮/单边/换位、近零位置差下的恢复能力与不确定度。"""

import math
import unittest

import numpy as np

from crosscal import solve_arrays, make_readings, random_crossover


def fit(data, **kw):
    return solve_arrays(data["meter"], data["position"], data["window"],
                        data["time"], data["value"], sigma=data["sigma"], **kw)


class TestRandomCrossoverRecovery(unittest.TestCase):
    """多表随机交叉，噪声下各可估对比的统计一致性与标准误。"""

    def test_recovers_truth_within_uncertainty(self):
        data = random_crossover(n_meters=3, n_windows=12, seed=42)
        res = fit(data)
        truth = data["truth"]
        # 位置差
        for con in res.position_diffs():
            p_hi, p_lo = con.name.split("位置差 ")[1].split(" − ")
            true_diff = truth["position_effect"][p_hi] - truth["position_effect"][p_lo]
            self.assertTrue(con.estimable)
            # 3σ 宽松界，避免随机失败
            self.assertLess(abs(con.estimate - true_diff),
                            max(3e-4, 4 * con.se))

        # 漂移率差
        rate = truth["drift_rate"]
        for con in res.drift_rates():
            m_hi, m_lo = con.name.split("漂移率差 ")[1].split(" − ")
            true_diff = rate[m_hi] - rate[m_lo]
            self.assertTrue(con.estimable)
            self.assertLess(abs(con.estimate - true_diff),
                            max(3e-4, 4 * con.se))

        # 表偏移差（t0 处）
        bias = truth["meter_bias"]
        for con in res.meter_offsets():
            m_hi = con.name.split("表偏移 ")[1].split(" − ")[0]
            m_lo = res.ref_meter
            true_diff = bias[m_hi] - bias[m_lo]
            self.assertTrue(con.estimable)
            self.assertLess(abs(con.estimate - true_diff),
                            max(3e-4, 4 * con.se))

    def test_standard_errors_are_finite_and_positive(self):
        data = random_crossover(n_meters=3, n_windows=10, seed=7)
        res = fit(data)
        for con in (res.position_diffs() + res.meter_offsets()
                    + res.drift_rates()):
            if con.estimable:
                self.assertTrue(math.isfinite(con.se) and con.se > 0)
                self.assertLess(con.ci_low, con.estimate)
                self.assertGreater(con.ci_high, con.estimate)
        self.assertTrue(math.isfinite(res.sigma2) and res.sigma2 > 0)

    def test_drift_span_uncertainty(self):
        data = random_crossover(n_meters=3, n_windows=10, seed=11)
        res = fit(data)
        for d in res.drifts():
            if d.estimable:
                # 累计漂移不确定度 = 率标准误 × 时间跨度
                self.assertAlmostEqual(d.span_drift_se,
                                       d.rate_se * d.span, places=12)
                self.assertGreater(d.span, 0.0)


class TestMissingAndOneSided(unittest.TestCase):
    """缺轮、单边窗口、中途换位：仍能比较的差 vs 无法定出的量。"""

    def test_meter_missing_whole_round_still_estimable(self):
        # M1 缺 W2 一轮，但与其它表在其余窗口共现，偏移差仍可估
        cells = [
            {"meter": "M1", "position": "上层", "window": "W0", "time": 0.0},
            {"meter": "M2", "position": "下层", "window": "W0", "time": 0.0},
            {"meter": "M1", "position": "下层", "window": "W1", "time": 10.0},
            {"meter": "M2", "position": "上层", "window": "W1", "time": 10.0},
            # W2 只有 M2
            {"meter": "M2", "position": "下层", "window": "W2", "time": 20.0},
            {"meter": "M1", "position": "上层", "window": "W3", "time": 30.0},
            {"meter": "M2", "position": "下层", "window": "W3", "time": 30.0},
        ]
        params = {"alpha": 20.0,
                  "meter_bias": {"M1": 0.08, "M2": -0.03},
                  "position_effect": {"上层": 0.0, "下层": 0.015},
                  "window_mean": {f"W{i}": 0.1 * i for i in range(4)}}
        data = make_readings(cells, params, noise=False)
        res = fit(data, fit_drift=False)
        mo = {c.name: c for c in res.meter_offsets()}
        pd_ = {c.name: c for c in res.position_diffs()}
        self.assertTrue(mo["表偏移 M2 − M1"].estimable)
        self.assertAlmostEqual(mo["表偏移 M2 − M1"].estimate,
                               -0.11, places=9)
        self.assertTrue(pd_["位置差 上层 − 下层"].estimable)

    def test_one_sided_window_does_not_break_crossed_contrast(self):
        # 加一个只有单边的窗口，交叉窗口得到的位置差仍精确
        cells = [
            {"meter": "M1", "position": "上层", "window": "W0", "time": 0.0},
            {"meter": "M2", "position": "下层", "window": "W0", "time": 0.0},
            {"meter": "M1", "position": "下层", "window": "W1", "time": 10.0},
            {"meter": "M2", "position": "上层", "window": "W1", "time": 10.0},
            {"meter": "M1", "position": "上层", "window": "W2", "time": 20.0},
        ]
        params = {"alpha": 20.0,
                  "meter_bias": {"M1": 0.08, "M2": -0.03},
                  "position_effect": {"上层": 0.0, "下层": 0.015},
                  "window_mean": {"W0": 0.0, "W1": 0.2, "W2": -0.1}}
        data = make_readings(cells, params, noise=False)
        res = fit(data, fit_drift=False)
        pd_ = {c.name: c for c in res.position_diffs()}
        self.assertAlmostEqual(pd_["位置差 上层 − 下层"].estimate,
                               -0.015, places=9)

    def test_disconnected_meters_flagged(self):
        # 两台表从不在同一窗口出现：它们的偏移差不可估
        cells = [
            {"meter": "M1", "position": "上层", "window": "W0", "time": 0.0},
            {"meter": "M1", "position": "下层", "window": "W1", "time": 10.0},
            {"meter": "M2", "position": "上层", "window": "W2", "time": 20.0},
            {"meter": "M2", "position": "下层", "window": "W3", "time": 30.0},
        ]
        params = {"alpha": 20.0,
                  "meter_bias": {"M1": 0.08, "M2": -0.03},
                  "position_effect": {"上层": 0.0, "下层": 0.015},
                  "window_mean": {f"W{i}": 0.1 * i for i in range(4)}}
        data = make_readings(cells, params, noise=False)
        res = fit(data, fit_drift=False)
        comps = res.components["meter_co_occurrence_components"]
        self.assertEqual(len(comps), 2)  # 两个不连通块
        mo = {c.name: c for c in res.meter_offsets()}
        self.assertFalse(mo["表偏移 M2 − M1"].estimable)
        self.assertTrue(math.isnan(mo["表偏移 M2 − M1"].estimate))

    def test_midway_swap_is_handled(self):
        # 两表在 W2 中途换位（位置互换），模型按 (表,位置) 分别建模，不受影响
        cells = [
            {"meter": "M1", "position": "上层", "window": "W0", "time": 0.0},
            {"meter": "M2", "position": "下层", "window": "W0", "time": 0.0},
            {"meter": "M1", "position": "上层", "window": "W1", "time": 10.0},
            {"meter": "M2", "position": "下层", "window": "W1", "time": 10.0},
            {"meter": "M1", "position": "下层", "window": "W2", "time": 20.0},
            {"meter": "M2", "position": "上层", "window": "W2", "time": 20.0},
        ]
        params = {"alpha": 20.0,
                  "meter_bias": {"M1": 0.08, "M2": -0.03},
                  "position_effect": {"上层": 0.0, "下层": 0.015},
                  "window_mean": {f"W{i}": 0.1 * i for i in range(3)}}
        data = make_readings(cells, params, noise=False)
        res = fit(data, fit_drift=False)
        pd_ = {c.name: c for c in res.position_diffs()}
        mo = {c.name: c for c in res.meter_offsets()}
        self.assertAlmostEqual(pd_["位置差 上层 − 下层"].estimate,
                               -0.015, places=9)
        self.assertAlmostEqual(mo["表偏移 M2 − M1"].estimate,
                               -0.11, places=9)


class TestNearZeroPositionDifference(unittest.TestCase):
    """位置差接近零时仍给出有意义（有限、带不确定度）结果。"""

    def test_exact_zero_position_effect(self):
        data = random_crossover(n_meters=3, n_windows=10, seed=3,
                                params=None)
        # 把位置效应改成精确 0
        params = dict(data["truth"])
        params["position_effect"] = {"上层": 0.0, "下层": 0.0}
        cells = data["cells"]
        zero_data = make_readings(cells, params, noise=True, seed=99)
        res = fit(zero_data)
        for con in res.position_diffs():
            self.assertTrue(con.estimable)
            self.assertTrue(math.isfinite(con.estimate))
            self.assertTrue(math.isfinite(con.se) and con.se > 0)
            # 估计在 0 附近的几个标准误内
            self.assertLess(abs(con.estimate), 5 * con.se)

    def test_tiny_position_effect_resolved(self):
        cells = [
            {"meter": "M1", "position": "上层", "window": "W0", "time": 0.0,
             "repeats": 200, "dt": 0.1},
            {"meter": "M2", "position": "下层", "window": "W0", "time": 0.0,
             "repeats": 200, "dt": 0.1},
            {"meter": "M1", "position": "下层", "window": "W1", "time": 10.0,
             "repeats": 200, "dt": 0.1},
            {"meter": "M2", "position": "上层", "window": "W1", "time": 10.0,
             "repeats": 200, "dt": 0.1},
        ]
        # 1e-4 度的微小位置差，σ=1e-3，每格重复 200 次
        params = {"alpha": 20.0,
                  "meter_bias": {"M1": 0.0, "M2": 0.0},
                  "position_effect": {"上层": 0.0, "下层": 1e-4},
                  "window_mean": {"W0": 0.0, "W1": 0.0},
                  "default_sigma": 1e-3}
        data = make_readings(cells, params, noise=True, seed=5)
        res = fit(data, fit_drift=False)
        # 位置差对比的方向按位置首次出现顺序，取"下层 − 上层"并相应定符号
        con = next(c for c in res.position_diffs()
                   if set(c.name.split("位置差 ")[1].split(" − "))
                   == {"上层", "下层"})
        sign = 1.0 if con.name.startswith("位置差 下层") else -1.0
        estimate_lower_minus_upper = sign * con.estimate
        self.assertTrue(con.estimable)
        # 理论 se ≈ σ/√(200) ≈ 7e-5，小于 1e-4 的效应，能可靠分辨
        self.assertLess(con.se, 1e-4)
        self.assertLess(abs(estimate_lower_minus_upper - 1e-4), 3 * con.se)


if __name__ == "__main__":
    unittest.main()
