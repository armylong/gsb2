"""批量引擎与独立逐条参考的数值对齐测试。"""

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from colorbatch import (  # noqa: E402
    Calibration,
    make_shift,
    merge_outcomes,
    reference_batch,
    run_pipeline,
)

INITIAL = (0.9875, 0.18)


def max_numeric_diff(outcome, ref):
    """返回引擎结果与参考 oracle 在各指标上的最大绝对偏差。"""
    worst = {"gain": 0.0, "offset": 0.0, "calibrated": 0.0,
             "bias": 0.0, "mae": 0.0, "rmse": 0.0, "max_abs": 0.0,
             "pool_bias": 0.0, "pool_mae": 0.0, "pool_rmse": 0.0,
             "pool_max_abs": 0.0}
    worst["gain"] = abs(outcome.theta_after.gain - ref.updated[0])
    worst["offset"] = abs(outcome.theta_after.offset - ref.updated[1])
    for sid, rr in ref.per_id.items():
        er = outcome.results_by_id[sid]
        for key, attr in (("bias", "bias"), ("mae", "mae"),
                          ("rmse", "rmse"), ("max_abs", "max_abs")):
            a = getattr(er.metrics, attr)
            b = rr["metrics"][key]
            if a is None or b is None:
                assert a is None and b is None, sid
            else:
                worst[key] = max(worst[key], abs(a - b))
        for a, b in zip(er.calibrated, rr["calibrated"]):
            if a is None or b is None:
                assert (a is None) == (b is None), sid
            else:
                worst["calibrated"] = max(worst["calibrated"], abs(a - b))
    pl = outcome.reduction.pooled_metrics()
    for key, pk in (("pool_bias", "bias"), ("pool_mae", "mae"),
                    ("pool_rmse", "rmse")):
        worst[key] = max(worst[key], abs(pl[pk] - ref.pooled[pk]))
    worst["pool_max_abs"] = abs(pl["max_abs"] - ref.pooled["max_abs"])
    return worst


class TestReferenceEquivalence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = make_shift(seed=20261212, n_samples=160,
                              n_duplicate_receipts=24, n_conflicts=0,
                              n_all_missing=5)
        cls.ref = reference_batch(cls.data.canonical, *INITIAL)
        cls.canonical_run = run_pipeline(
            cls.data.canonical, Calibration(*INITIAL), batch_size=10**9)

    def test_batch_size_sweep_matches_reference(self):
        for b in (1, 2, 3, 4, 5, 7, 8, 13, 16, 32, 64, 160, 10**9):
            with self.subTest(batch_size=b):
                out = run_pipeline(self.data.canonical, INITIAL, batch_size=b)
                worst = max_numeric_diff(out, self.ref)
                for key, val in worst.items():
                    self.assertLess(val, 1e-9, f"B={b} {key} diff={val}")

    def test_shuffled_receipts_and_orders_align_itemwise(self):
        # 30 轮：每轮随机提交顺序、批大小、块返回顺序。
        for r in range(30):
            rng = random.Random(9000 + r)
            stream = list(self.data.receipts)
            rng.shuffle(stream)
            b = rng.choice([1, 2, 3, 5, 8, 13, 21, 40, rng.randint(1, 60)])
            out = run_pipeline(stream, INITIAL, batch_size=b, rng=rng)
            worst = max_numeric_diff(out, self.ref)
            for key, val in worst.items():
                self.assertLess(val, 1e-5, f"round={r} {key} diff={val}")
            # 逐项结果必须与规范顺序的一次运行完全相等（不只是容差内）。
            for sid, base_res in self.canonical_run.results_by_id.items():
                self.assertEqual(out.results_by_id[sid], base_res,
                                 f"round={r} sid={sid} 逐项结果不一致")

    def test_real_multiprocessing_unordered_matches(self):
        out = run_pipeline(self.data.receipts, INITIAL, batch_size=9,
                           workers=2, rng=random.Random(42))
        worst = max_numeric_diff(out, self.ref)
        for key, val in worst.items():
            self.assertLess(val, 1e-9, f"mp {key} diff={val}")
        for sid, base_res in self.canonical_run.results_by_id.items():
            self.assertEqual(out.results_by_id[sid], base_res)

    def test_duplicates_counted_once_in_update(self):
        # 回执流条数 > 规范样本数，但有效点数与规范集一致。
        out = run_pipeline(self.data.receipts, INITIAL, batch_size=11)
        self.assertEqual(out.dedup.unique_samples, len(self.data.canonical))
        self.assertEqual(out.dedup.receipts_total, len(self.data.receipts))
        self.assertGreater(out.dedup.duplicate_receipts, 0)
        self.assertEqual(out.fit.n_points, self.ref.fit["n_points"])
        self.assertEqual(out.fit.n_points,
                         sum(r.valid_count for r in self.canonical_run.results))

    def test_merge_sharded_outcomes_matches_single_run(self):
        records = self.data.canonical
        shards = [records[0:40], records[40:110], records[110:160]]
        outcomes = [run_pipeline(sh, INITIAL, batch_size=b)
                    for sh, b in zip(shards, (3, 17, 7))]
        merged = merge_outcomes(outcomes)
        worst = max_numeric_diff(merged, self.ref)
        for key, val in worst.items():
            self.assertLess(val, 1e-9, f"merge {key} diff={val}")
        for sid, base_res in self.canonical_run.results_by_id.items():
            self.assertEqual(merged.results_by_id[sid], base_res)
        # 不同初始参数的分片拒绝合并。
        bad = run_pipeline(records[:5], Calibration(1.0, 0.0))
        with self.assertRaises(ValueError):
            merge_outcomes([outcomes[0], bad])


if __name__ == "__main__":
    unittest.main(verbosity=2)
