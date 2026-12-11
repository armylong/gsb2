"""校准拟合、2pp 门槛、极端格与抽查深度不确定性测试。"""

import tempfile
import unittest
from pathlib import Path

from ceramic_review.calibrate import (
    audit_depth_study,
    fit_calibration,
    validate_model,
)
from ceramic_review.synthetic import COMPOSITION_Q, WorldProfile, make_calibration_scenarios
from ceramic_review.verification import profile_truth_gate


class TestCalibration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.profile = WorldProfile.make(n_stations=20, seed=555)
        train, val = make_calibration_scenarios(
            cls.profile, seed=555001,
            train_high_n=80_000, train_low_n=200_000, val_n=200_000,
        )
        cls.train, cls.val = train, val
        cls.model = fit_calibration(train)
        cls.validation = validate_model(cls.model, val)
        cls.param_gate = profile_truth_gate(cls.profile, cls.model, dict(COMPOSITION_Q))

    def test_gate_within_two_pp_against_mechanism_truth(self):
        self.assertTrue(
            self.param_gate["gate_pass"],
            f"机制真值最大误差 {self.param_gate['max_abs_error'] * 100:.2f} pp 超过 2pp",
        )
        self.assertLessEqual(self.param_gate["max_abs_error"], 0.02 + 1e-12)

    def test_empirical_heldout_gate_with_large_scenarios(self):
        # 验证场景足够大时，经验真实率本身噪声很小，2pp 门槛也应成立
        self.assertTrue(
            self.validation["gate_two_pp_pass"],
            f"经验验证最大误差 {self.validation['max_abs_error'] * 100:.2f} pp",
        )
        self.assertEqual(self.validation["n_cases"], 40)  # 20 台 × 2 场景

    def test_blind_station_cell_recovered(self):
        # 检台07 在霁蓝上的真实漏报率约 0.78，拟合应明显高于普通台
        s7 = self.model.stations.index("检台07")
        jl = self.model.colors.index("霁蓝")
        self.assertGreater(self.model.miss_rate(s7, jl), 0.6)
        s1 = self.model.stations.index("检台01")
        self.assertLess(self.model.miss_rate(s1, jl), 0.1)

    def test_extreme_cells_remain_finite_and_interpretable(self):
        # 模型概率始终在 (0,1)，区间有限
        for s in range(len(self.model.stations)):
            for c in range(len(self.model.colors)):
                p = self.model.se[s][c]
                self.assertTrue(0.0 < p < 1.0)
                lo, hi = self.model.se_interval(s, c)
                self.assertTrue(0.0 <= lo <= p <= hi <= 1.0)

    def test_model_save_load_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "model.json"
            self.model.save(path)
            loaded = type(self.model).load(path)
            self.assertEqual(loaded.stations, self.model.stations)
            self.assertAlmostEqual(loaded.se[6][7], self.model.se[6][7], places=12)

    def test_audit_depth_uncertainty_shrinks(self):
        rows = audit_depth_study(0.5, depths=(10, 50, 200), reps=60, seed=7)
        widths = [r["median_ci_width"] for r in rows]
        self.assertGreater(widths[0], widths[2])  # 样本越多区间越窄
        self.assertGreater(rows[0]["median_ci_width"], 0.20)  # 10 个缺陷时很宽
        self.assertLess(rows[-1]["median_ci_width"], 0.20)    # 200 个时明显收窄


if __name__ == "__main__":
    unittest.main()
