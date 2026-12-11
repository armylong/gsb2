"""业务不变量测试：长短混杂对齐、缺测零影响、乱序/重复/冲突诊断。"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from colorbatch import (  # noqa: E402
    Calibration,
    deduplicate_receipts,
    run_pipeline,
)

THETA = Calibration(0.9875, 0.18)


def short_sample():
    # 一个只有 3 个位置、其中 1 个缺测的短样本。
    return {"sample_id": "SHORT-1",
            "readings": [12.10, 12.42, None],
            "references": [12.05, 12.38, 12.90],
            "missing": [False, False, True]}


def long_sample():
    # 一个 40 位置的长样本，末尾若干缺测。
    import math
    xs, ys, ms = [], [], []
    for j in range(40):
        g = 20.0 + j * 0.7 + 0.3 * math.sin(j)
        x = (g + 0.06) / 1.0125
        xs.append(x)
        ys.append(g)
        ms.append(j >= 36)
    return {"sample_id": "LONG-9", "readings": xs, "references": ys, "missing": ms}


class TestMixingInvariance(unittest.TestCase):
    def test_short_result_identical_alone_or_mixed(self):
        short = short_sample()
        long = long_sample()

        alone = run_pipeline([short], THETA, batch_size=1)
        mixed_long_first = run_pipeline([long, short], THETA, batch_size=2)
        mixed_short_first = run_pipeline([short, long], THETA, batch_size=2)
        # 拆成很小的批次、不同批大小也一样。
        split = run_pipeline([long, short], THETA, batch_size=1)

        base = alone.results_by_id["SHORT-1"]
        for out in (mixed_long_first, mixed_short_first, split):
            self.assertEqual(out.results_by_id["SHORT-1"], base)
            self.assertEqual(
                out.results_by_id["LONG-9"].calibrated,
                run_pipeline([long], THETA).results_by_id["LONG-9"].calibrated)

    def test_missing_positions_do_not_move_update(self):
        short = short_sample()
        long = long_sample()
        # 只有有效位置参与更新：在短样本里把缺测位置换成“脏填充值”
        # 并保持 missing=True，更新必须与 null 缺测完全相同。
        short_dirty = {"sample_id": "SHORT-1",
                       "readings": [12.10, 12.42, 9999.0],
                       "references": [12.05, 12.38, 9999.0],
                       "missing": [False, False, True]}
        out_a = run_pipeline([long, short], THETA, batch_size=2)
        out_b = run_pipeline([long, short_dirty], THETA, batch_size=2)
        self.assertEqual(out_a.fit.n_points, out_b.fit.n_points)
        self.assertAlmostEqual(out_a.theta_after.gain,
                               out_b.theta_after.gain, places=14)
        self.assertAlmostEqual(out_a.theta_after.offset,
                               out_b.theta_after.offset, places=14)
        # 短样本自身的误差也不受填充值影响。
        self.assertEqual(out_a.results_by_id["SHORT-1"],
                         out_b.results_by_id["SHORT-1"])

    def test_batch_partition_does_not_change_final_params(self):
        import random
        receipts = []
        for i in range(60):
            r = dict(long_sample() if i % 3 == 0 else short_sample())
            r["sample_id"] = f"S-{i:04d}"  # 全部改成稳定唯一编号
            receipts.append(r)
        ref = run_pipeline(receipts, THETA, batch_size=10**9,
                            rng=random.Random(0))
        for b in (1, 2, 3, 7, 13):
            rng = random.Random(b)
            out = run_pipeline(receipts, THETA, batch_size=b, rng=rng)
            self.assertLess(abs(out.theta_after.gain - ref.theta_after.gain),
                             1e-10)
            self.assertLess(abs(out.theta_after.offset - ref.theta_after.offset),
                            1e-10)
            for sid, res in ref.results_by_id.items():
                self.assertEqual(out.results_by_id[sid], res)


class TestDuplicatesAndOrder(unittest.TestCase):
    def test_exact_duplicate_receipts_diagnosed_and_once_counted(self):
        s = short_sample()
        receipts = [s, dict(s), dict(s), long_sample()]
        segs, report = deduplicate_receipts(receipts)
        self.assertEqual(report.receipts_total, 4)
        self.assertEqual(report.unique_samples, 2)
        self.assertEqual(report.duplicate_receipts, 2)
        self.assertEqual(report.exact_duplicate_receipts, 2)
        self.assertEqual(report.conflicting_receipts, 0)
        self.assertEqual(report.conflicting_sample_ids, [])
        ids = {s.sample_id for s in segs}
        self.assertEqual(ids, {"SHORT-1", "LONG-9"})

        out = run_pipeline(receipts, THETA, batch_size=1)
        once = run_pipeline([s, long_sample()], THETA, batch_size=1)
        self.assertEqual(out.fit.n_points, once.fit.n_points)
        self.assertEqual(out.theta_after, once.theta_after)
        self.assertEqual(out.results_by_id["SHORT-1"],
                         once.results_by_id["SHORT-1"])

    def test_conflicting_receipts_diagnosed_and_canonical_order_stable(self):
        s1 = short_sample()
        s1_bad = dict(s1)
        s1_bad["readings"] = [12.10, 99.0, None]  # 改一个有效位置
        s1_bad["conflict"] = "corrected"
        s2 = long_sample()

        stream_a = [s1, s2, s1_bad]
        stream_b = [s1_bad, s2, s1]  # 次序完全反过来
        segs_a, rep_a = deduplicate_receipts(stream_a)
        segs_b, rep_b = deduplicate_receipts(stream_b)

        self.assertEqual(rep_a.unique_samples, 2)
        self.assertEqual(rep_a.conflicting_sample_ids, ["SHORT-1"])
        self.assertEqual(rep_a.conflicting_receipts, 1)
        self.assertEqual(len(rep_a.events), 4)  # 3 接收 + 1 冲突诊断事件

        # fingerprint 策略：两种到达顺序选出的规范段必须是同一个。
        chosen_a = next(s for s in segs_a if s.sample_id == "SHORT-1")
        chosen_b = next(s for s in segs_b if s.sample_id == "SHORT-1")
        self.assertEqual(chosen_a.readings, chosen_b.readings)

        out_a = run_pipeline(stream_a, THETA, duplicate_policy="fingerprint")
        out_b = run_pipeline(stream_b, THETA, duplicate_policy="fingerprint")
        self.assertEqual(out_a.results_by_id["SHORT-1"],
                         out_b.results_by_id["SHORT-1"])
        self.assertEqual(out_a.theta_after, out_b.theta_after)

    def test_first_policy_follows_arrival(self):
        s1 = short_sample()
        s1_bad = dict(s1)
        s1_bad["readings"] = [12.10, 99.0, None]
        segs_first, rep = deduplicate_receipts(
            [s1, s1_bad], policy="first")
        chosen = next(s for s in segs_first if s.sample_id == "SHORT-1")
        self.assertEqual(chosen.readings[1], 12.42)  # 先到的原载荷
        self.assertEqual(rep.conflicting_receipts, 1)

    def test_empty_and_all_missing_batch(self):
        out = run_pipeline([], THETA)
        self.assertEqual(len(out.results_by_id), 0)
        self.assertFalse(out.fit.applied)
        self.assertEqual(out.theta_after, THETA)
        self.assertEqual(out.reduction.pooled_metrics()["n_points"], 0)

        miss = {"sample_id": "ALL-MISS", "readings": [1, 2],
                "references": [3, 4], "missing": [True, True]}
        out2 = run_pipeline([miss], THETA)
        self.assertEqual(out2.results_by_id["ALL-MISS"].status,
                         "no_valid_measurements")
        self.assertFalse(out2.fit.applied)
        self.assertEqual(out2.theta_after, THETA)
        self.assertEqual(out2.summary()["counts"]["all_missing"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
