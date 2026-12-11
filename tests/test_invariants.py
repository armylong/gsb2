"""需求 3：共同温度偏移、时间原点、单位变换下的不变量。"""

import unittest

import numpy as np

from crosscal import solve_arrays, make_readings


CELLS = [
    {"meter": "A", "position": "上层", "window": "W0", "time": 0.0,
     "repeats": 3, "dt": 0.5},
    {"meter": "B", "position": "下层", "window": "W0", "time": 0.0,
     "repeats": 3, "dt": 0.5},
    {"meter": "A", "position": "下层", "window": "W1", "time": 10.0,
     "repeats": 3, "dt": 0.5},
    {"meter": "B", "position": "上层", "window": "W1", "time": 10.0,
     "repeats": 3, "dt": 0.5},
]
PARAMS = {"alpha": 20.0,
          "meter_bias": {"A": 0.10, "B": 0.05},
          "position_effect": {"上层": 0.0, "下层": 0.02},
          "drift_rate": {"A": 0.004, "B": 0.001},
          "window_mean": {"W0": 0.0, "W1": 0.30},
          "default_sigma": 0.01}


def fit(data):
    return solve_arrays(data["meter"], data["position"], data["window"],
                        data["time"], data["value"], sigma=data["sigma"])


def estimable_contrasts(res):
    """提取所有可估对比的 (名称, 估计) 用于不变量比较。"""
    out = {}
    for c in (res.position_diffs() + res.meter_offsets()
              + res.drift_rates()):
        if c.estimable:
            out[c.name] = c.estimate
    return out


class TestInvariants(unittest.TestCase):

    def setUp(self):
        self.base = make_readings(CELLS, PARAMS, noise=True, seed=1)
        self.res = fit(self.base)

    def test_common_offset_leaves_contrasts_unchanged(self):
        """所有读数加一个共同温度偏移 K：所有差/率对比不变。"""
        K = 17.3
        shifted = dict(self.base)
        shifted["value"] = self.base["value"] + K
        res2 = fit(shifted)
        c1, c2 = estimable_contrasts(self.res), estimable_contrasts(res2)
        self.assertEqual(set(c1), set(c2))
        for name in c1:
            self.assertAlmostEqual(c1[name], c2[name], places=10)
        # 窗口截距是绝对水平，整体平移 K；窗口之间的差保持不变
        np.testing.assert_allclose(
            res2.window_intercept - self.res.window_intercept,
            np.full_like(self.res.window_intercept, K), atol=1e-9)

    def test_time_origin_shift_preserves_rates_and_static_contrasts(self):
        """时间原点平移 t→t+T：漂移率、静态偏移差、位置差不变。"""
        T = 1000.0
        moved = dict(self.base)
        moved["time"] = self.base["time"] + T
        res2 = fit(moved)
        # 漂移率（每单位时间）不变
        r1 = {c.name: c.estimate for c in self.res.drift_rates()}
        r2 = {c.name: c.estimate for c in res2.drift_rates()}
        for name in r1:
            self.assertAlmostEqual(r1[name], r2[name], places=10)
        # 位置差不变
        p1 = {c.name: c.estimate for c in self.res.position_diffs()}
        p2 = {c.name: c.estimate for c in res2.position_diffs()}
        for name in p1:
            self.assertAlmostEqual(p1[name], p2[name], places=10)

    def test_unit_conversion_round_trip(self):
        """温度单位整体缩放 s 倍后，对比按 s 缩放；换回来完全对上。"""
        s = 0.5  # 例如换一种单位
        scaled = dict(self.base)
        scaled["value"] = self.base["value"] * s
        scaled["sigma"] = self.base["sigma"] * s
        res_s = fit(scaled)
        # 位置差、偏移差按 s 缩放
        for c0 in self.res.position_diffs():
            cs = next(x for x in res_s.position_diffs()
                      if x.name == c0.name)
            self.assertAlmostEqual(cs.estimate, s * c0.estimate, places=10)
        # 漂移率：值缩放 s、时间单位不变 → 率也缩放 s
        for c0 in self.res.drift_rates():
            cs = next(x for x in res_s.drift_rates()
                      if x.name == c0.name)
            self.assertAlmostEqual(cs.estimate, s * c0.estimate, places=10)
        # 换回来：除以 s 与原始结果一致
        for c0 in self.res.position_diffs():
            cs = next(x for x in res_s.position_diffs()
                      if x.name == c0.name)
            self.assertAlmostEqual(cs.estimate / s, c0.estimate, places=10)

    def test_weight_scale_invariance(self):
        """所有权重同乘常数不改变点估计（只整体缩放标准误尺度）。"""
        factor = 1234.0
        res2 = solve_arrays(
            self.base["meter"], self.base["position"], self.base["window"],
            self.base["time"], self.base["value"],
            weights=(1.0 / self.base["sigma"] ** 2) * factor)
        for c0 in self.res.position_diffs():
            cs = next(x for x in res2.position_diffs()
                      if x.name == c0.name)
            self.assertAlmostEqual(cs.estimate, c0.estimate, places=10)


if __name__ == "__main__":
    unittest.main()
