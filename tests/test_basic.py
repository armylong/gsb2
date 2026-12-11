"""可逐条核对的小样：手算真值、可估性、锚定、旧法偏差。"""

import math
import unittest

import numpy as np

from crosscal import solve_arrays, make_readings, nightly_zeroing


def fit(data, **kw):
    return solve_arrays(data["meter"], data["position"], data["window"],
                        data["time"], data["value"], sigma=data["sigma"], **kw)


# 2 表 × 2 位置的交叉测段（无噪声）
SWAP_CELLS = [
    {"meter": "A", "position": "上层", "window": "W0", "time": 0.0},
    {"meter": "B", "position": "下层", "window": "W0", "time": 0.0},
    {"meter": "A", "position": "下层", "window": "W1", "time": 10.0},
    {"meter": "B", "position": "上层", "window": "W1", "time": 10.0},
]
STATIC_PARAMS = {"alpha": 20.0,
                 "meter_bias": {"A": 0.10, "B": 0.05},
                 "position_effect": {"上层": 0.0, "下层": 0.02},
                 "window_mean": {"W0": 0.0, "W1": 0.30},
                 "default_sigma": 0.01}
# 期望读数：W0 A上=20.10 B下=20.07；W1 A下=20.42 B上=20.35
EXPECTED_READINGS = np.array([20.10, 20.07, 20.42, 20.35])


class TestHandCheckedSmallSample(unittest.TestCase):

    def setUp(self):
        self.data = make_readings(SWAP_CELLS, STATIC_PARAMS, noise=False)

    def test_readings_match_hand_calc(self):
        np.testing.assert_allclose(self.data["value"], EXPECTED_READINGS,
                                   atol=1e-12)

    def test_estimates_exact_without_noise(self):
        res = fit(self.data, fit_drift=False)
        pd_ = {c.name: c for c in res.position_diffs()}
        mo = {c.name: c for c in res.meter_offsets()}
        self.assertTrue(pd_["位置差 上层 − 下层"].estimable)
        self.assertTrue(mo["表偏移 B − A"].estimable)
        self.assertAlmostEqual(pd_["位置差 上层 − 下层"].estimate,
                               -0.02, places=12)
        self.assertAlmostEqual(mo["表偏移 B − A"].estimate, -0.05, places=12)
        self.assertAlmostEqual(res.rss_scaled * res.wscale, 0.0, places=10)

    def test_prescribed_absolute_error_budget(self):
        """需求 5：规定小样绝对误差 ≤ 1e-5 度。"""
        res = fit(self.data, fit_drift=False)
        pd_ = {c.name: c.estimate for c in res.position_diffs()}
        mo = {c.name: c.estimate for c in res.meter_offsets()}
        self.assertLessEqual(abs(pd_["位置差 上层 − 下层"] - (-0.02)), 1e-5)
        self.assertLessEqual(abs(mo["表偏移 B − A"] - (-0.05)), 1e-5)

    def test_rank_deficiency_is_flagged_not_faked(self):
        """单时刻硬开漂移列：位置差与漂移率完全共线，必须标不可估。"""
        res = fit(self.data, fit_drift=True)
        names = {c.name: c for c in res.position_diffs()}
        con = names["位置差 上层 − 下层"]
        self.assertFalse(con.estimable)
        self.assertTrue(math.isnan(con.estimate))
        self.assertTrue(any(x.startswith("d:") for x in con.confounded_with))

    def test_two_time_points_recover_full_drift_model(self):
        """每窗两个时刻：窗内时间斜率可直接观测，漂移率/偏移/位置差全部可估。"""
        params = dict(STATIC_PARAMS)
        params["drift_rate"] = {"A": 0.004, "B": 0.001}
        cells = [dict(c, repeats=2, dt=0.5) for c in SWAP_CELLS]
        data = make_readings(cells, params, noise=False)
        res = fit(data)

        # 漂移率差，真值 0.001-0.004 = -0.003
        dc = {c.name: c for c in res.drift_rates()}["漂移率差 B − A"]
        self.assertTrue(dc.estimable)
        self.assertAlmostEqual(dc.estimate, -0.003, places=10)

        # 绝对漂移率：窗内斜率是实测的，不与窗口均值混淆
        ds = {d.meter: d for d in res.drifts()}
        self.assertTrue(ds["A"].estimable)
        self.assertTrue(ds["B"].estimable)
        self.assertAlmostEqual(ds["A"].rate, 0.004, places=10)
        self.assertAlmostEqual(ds["B"].rate, 0.001, places=10)

        # 静态偏移差 -0.05，位置差（上−下）-0.02
        mo0 = {c.name: c for c in res.meter_offsets()}
        self.assertAlmostEqual(mo0["表偏移 B − A @t=0"].estimate,
                               -0.05, places=10)
        pd_ = {c.name: c for c in res.position_diffs()}
        self.assertAlmostEqual(pd_["位置差 上层 − 下层"].estimate,
                               -0.02, places=10)

        # 外推 t=10：(bB-bA)+(dB-dA)*10 = -0.05 - 0.03 = -0.08
        mo10 = {c.name: c for c in res.meter_offsets(t=10.0)}
        self.assertTrue(mo10["表偏移 B − A @t=10"].estimable)
        self.assertAlmostEqual(mo10["表偏移 B − A @t=10"].estimate,
                               -0.08, places=10)

        # 无噪声：预测应完全复现读数，残差为零
        pred = res.predict(data["meter"], data["position"],
                           data["window"], data["time"])
        np.testing.assert_allclose(pred, data["value"], atol=1e-9)
        self.assertAlmostEqual(res.rss_scaled * res.wscale, 0.0, places=8)

    def test_single_time_flags_all_aliased_quantities(self):
        """单时刻设计：表/位置/漂移三类对比互相共线，全部标不可估而非硬给数。"""
        params = dict(STATIC_PARAMS)
        params["drift_rate"] = {"A": 0.004, "B": 0.001}
        data = make_readings(SWAP_CELLS, params, noise=False)
        res = fit(data)
        self.assertFalse(any(c.estimable for c in res.drift_rates()))
        self.assertFalse(any(c.estimable for c in res.position_diffs()))
        self.assertFalse(any(c.estimable for c in res.meter_offsets()))
        self.assertFalse(any(d.estimable for d in res.drifts()))
        # 所有不可估量都返回 NaN，并说明混淆对象
        for c in res.position_diffs():
            self.assertTrue(math.isnan(c.estimate))
            self.assertTrue(c.confounded_with)

    def test_anchor_on_gauge_coordinate_preserves_invariants(self):
        """锚定真正的规范坐标（表偏移基准 b_A=0），可估对比与预测全部不变。"""
        params = dict(STATIC_PARAMS)
        params["drift_rate"] = {"A": 0.004, "B": 0.001}
        cells = [dict(c, repeats=2, dt=0.5) for c in SWAP_CELLS]
        data = make_readings(cells, params, noise=False)
        res = fit(data)
        anchored = res.anchored_solution(known={"b:A": 0.0})
        # 锚点被严格固定
        self.assertAlmostEqual(anchored["b:A"], 0.0, places=12)
        # 所有可估对比保持物理真值
        self.assertAlmostEqual(
            anchored["c:上层"] - anchored["c:下层"], -0.02, places=10)
        self.assertAlmostEqual(
            anchored["b:B"] - anchored["b:A"], -0.05, places=10)
        self.assertAlmostEqual(
            anchored["d:B"] - anchored["d:A"], -0.003, places=10)
        self.assertAlmostEqual(anchored["d:A"], 0.004, places=10)
        # 拟合优度不变：预测精确复现读数
        pred = res.predict(data["meter"], data["position"],
                           data["window"], data["time"])
        np.testing.assert_allclose(pred, data["value"], atol=1e-10)

    def test_anchor_on_estimable_parameter_is_rejected(self):
        """对可估参数施加不相容锚定必须报错，而不是给出扭曲解。"""
        params = dict(STATIC_PARAMS)
        params["drift_rate"] = {"A": 0.004, "B": 0.001}
        cells = [dict(c, repeats=2, dt=0.5) for c in SWAP_CELLS]
        data = make_readings(cells, params, noise=False)
        res = fit(data)
        # 双时刻下 d_A 可估（≈0.004），硬锚到 0 与数据不相容
        with self.assertRaises(ValueError):
            res.anchored_solution(known={"d:A": 0.0})

    def test_anchor_cannot_recover_unidentifiable_rate(self):
        """单时刻下率差本就不可估，任何锚定都无法还原物理漂移率。"""
        params = dict(STATIC_PARAMS)
        params["drift_rate"] = {"A": 0.004, "B": 0.001}
        data = make_readings(SWAP_CELLS, params, noise=False)
        res = fit(data)
        # 单时刻下 b_A 是规范坐标，锚定可给出数值解
        anchored = res.anchored_solution(known={"b:A": 0.0})
        # 但 d_B 没有数据支撑，不等于物理真值 0.001
        self.assertNotAlmostEqual(anchored["d:B"], 0.001, places=3)
        # 换锚点结果就变 —— 证明该量在当前记录下不可识别
        anchored2 = res.anchored_solution(known={"b:A": 0.02})
        self.assertNotAlmostEqual(anchored["d:B"], anchored2["d:B"],
                                  places=6)


class TestLegacyBias(unittest.TestCase):
    """不平衡交叉设计：旧法把位置差泄漏到"坏表"，全局 WLS 不受影响。"""

    def setUp(self):
        cells = list(SWAP_CELLS) + [
            # W2：B 缺轮，只有 A 在上层 —— 旧法在这个单边窗口被带偏
            {"meter": "A", "position": "上层", "window": "W2", "time": 20.0},
        ]
        params = dict(STATIC_PARAMS)
        params["window_mean"] = {"W0": 0.0, "W1": 0.30, "W2": 0.05}
        self.data = make_readings(cells, params, noise=False)

    def test_global_wls_recovers_truth(self):
        res = fit(self.data, fit_drift=False)
        p = {c.name: c.estimate for c in res.position_diffs()}
        m = {c.name: c.estimate for c in res.meter_offsets()}
        self.assertAlmostEqual(p["位置差 上层 − 下层"], -0.02, places=10)
        self.assertAlmostEqual(m["表偏移 B − A"], -0.05, places=10)

    def test_legacy_zeroing_is_biased(self):
        d = self.data
        old = nightly_zeroing(d["meter"], d["position"], d["window"],
                              d["value"], sigma=d["sigma"])
        legacy_meter = (old["meter_zeroed_mean"]["B"]
                        - old["meter_zeroed_mean"]["A"])
        legacy_pos = (old["position_zeroed_mean"]["下层"]
                      - old["position_zeroed_mean"]["上层"])
        # 真值 -0.05 / +0.02；旧法受 W2 单边窗口污染（5 条读数手算）
        self.assertNotAlmostEqual(legacy_meter, -0.05, places=3)
        self.assertNotAlmostEqual(legacy_pos, 0.02, places=3)
        self.assertAlmostEqual(legacy_meter, -0.0416666667, places=6)
        self.assertAlmostEqual(legacy_pos, 0.0166666667, places=6)


if __name__ == "__main__":
    unittest.main()
