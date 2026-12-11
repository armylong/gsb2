"""端到端故事不变量：稀有真值、抽查加权、颜色集中、三类一致状态。"""

import tempfile
import unittest
from pathlib import Path

from ceramic_review.analysis import pair_metrics
from ceramic_review.synthetic import PICK_MIX, WorldProfile, write_demo_bundle
from ceramic_review.verification import (
    compute_true_standardized_mr,
    run_review_pipeline,
)


class TestPairMetrics(unittest.TestCase):
    def test_all_pass_degenerate_kappa_is_none(self):
        m = pair_metrics([100, 0, 0, 0])  # 00 格 100，其余 0
        self.assertEqual(m["agreement"], 1.0)
        self.assertIsNone(m["kappa"])
        self.assertIn("退化", m["kappa_note"])

    def test_known_table(self):
        # i<j：cell0=00=80, cell1=(i合,j退)=5, cell2=(i退,j合)=7, cell3=11=8
        m = pair_metrics([80, 5, 7, 8])
        self.assertAlmostEqual(m["agreement"], 0.88)
        self.assertAlmostEqual(m["disagree_rate"], 0.12)
        self.assertAlmostEqual(m["agree_pass_pass"], 0.80)
        self.assertAlmostEqual(m["pass_rate_i"], 0.85)  # (80+5)/100
        self.assertAlmostEqual(m["pass_rate_j"], 0.87)  # (80+7)/100


class TestStoryBundle(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.profile = WorldProfile.make(n_stations=20, seed=20261212)
        cls.bundle = cls.root / "bundle"
        write_demo_bundle(
            cls.bundle, n_pieces=8000, shards=3, seed=20261212,
            profile=cls.profile, include_baseline=True,
        )
        _acc, cls.res, _paths = run_review_pipeline(
            cls.bundle, cls.root / "review", bootstrap_reps=120, seed=5,
        )
        cls.cmap = {c["color"]: c for c in cls.res.color_rows}
        cls.smap = {s["station"]: s for s in cls.res.station_rows}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_never_sampled_color_is_explicit_no_data(self):
        row = self.cmap["酱釉"]
        self.assertEqual(row["agreement_status"], "no_data")
        self.assertEqual(row["manual_audited"], 0)
        self.assertTrue(row["plan_layers"])
        self.assertTrue(all(layer["sampled_n"] == 0 for layer in row["plan_layers"]))

    def test_blind_station_dominates_batch_miss_rate(self):
        s7 = self.smap["检台07"]
        self.assertIsNotNone(s7["miss_rate_weighted_batch"])
        self.assertGreater(s7["miss_rate_weighted_batch"], 0.40)
        for st, row in self.smap.items():
            if st == "检台07" or row["miss_rate_weighted_batch"] is None:
                continue
            self.assertLess(
                row["miss_rate_weighted_batch"],
                s7["miss_rate_weighted_batch"] - 0.20,
                f"{st} 的加权漏报率不应接近盲区台",
            )

    def test_disagreement_concentrates_in_hard_color(self):
        self.assertEqual(self.res.concentration[0]["color"], "霁蓝")
        focus = next(f for f in self.res.station_focus if f["station"] == "检台07")
        self.assertEqual(focus["top_color"], "霁蓝")
        self.assertGreater(focus["top_color_share"], 0.5)

    def test_weighted_estimate_recovers_full_truth(self):
        # 批次漏报率的正确对照是“按实际缺陷颜色分布加权”的逐色真实漏报率，
        # 而不是按片数颜色混合 PICK_MIX 加权（各色缺陷率差异很大）。
        info = compute_true_standardized_mr(
            sorted((self.bundle / "judgments").glob("*.csv")),
            self.bundle / "ground_truth.csv",
            self.profile.stations, dict(PICK_MIX),
        )
        cells = info["true_mr"]["检台07"]["cells"]
        defect_counts = info["defect_pieces_by_color"]
        total_defects = sum(defect_counts)
        self.assertGreater(total_defects, 100)
        true_batch_mr = sum(
            defect_counts[i] * cells.get(color, 0.0)
            for i, color in enumerate(info["colors"])
        ) / total_defects
        est_s7 = self.smap["检台07"]["miss_rate_weighted_batch"]
        self.assertAlmostEqual(est_s7, true_batch_mr, delta=0.10)

    def test_three_required_agreement_distinctions_all_present(self):
        statuses = {c["agreement_status"] for c in self.res.color_rows}
        self.assertIn("no_data", statuses)
        self.assertIn("verified_agreement", statuses)
        self.assertIn("majority_pass_agreement", statuses)
        self.assertIn("disputed_reviewed", statuses)

    def test_majority_pass_color_has_hidden_ordinary_misses(self):
        tea = self.cmap["茶叶末"]
        self.assertEqual(tea["agreement_status"], "majority_pass_agreement")
        self.assertGreaterEqual(tea["ordinary_hidden_misses"], 1)

    def test_report_artifacts_written(self):
        out = self.root / "review"
        self.assertTrue((out / "report.md").exists())
        self.assertTrue((out / "report.json").exists())
        self.assertTrue((out / "station_metrics.csv").exists())
        self.assertTrue((out / "color_breakdown.csv").exists())
        self.assertTrue((out / "paired_review.csv").exists())


if __name__ == "__main__":
    unittest.main()
