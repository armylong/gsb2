import json
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.sequential import (
    AlwaysValidSequential, GroupSequentialTest, reduce_ratio,
    group_sequential, run_always_valid,
)


def _null_stream(seed, n_users, p, ratio_pattern=(0, 1)):
    rng = random.Random(seed)
    out = []
    half = n_users // 2
    for i in range(n_users):
        arm = "control" if i % 2 == 0 else "treatment"
        out.append((arm, 1 if rng.random() < p else 0))
    return out


class TestRatioReduction(unittest.TestCase):
    def test_reduce(self):
        self.assertEqual(reduce_ratio((0.5, 0.5)), (1, 1))
        self.assertEqual(reduce_ratio((0.9, 0.1)), (9, 1))
        self.assertEqual(reduce_ratio((0.6, 0.4)), (3, 2))
        self.assertEqual(reduce_ratio((99, 1)), (99, 1))
        self.assertEqual(reduce_ratio((4, 6)), (2, 3))

    def test_bad_ratio(self):
        with self.assertRaises(ValueError):
            reduce_ratio((0.0, 1.0))
        with self.assertRaises(ValueError):
            reduce_ratio((1,))


class TestAlwaysValidDeterministic(unittest.TestCase):
    def test_threshold_and_init(self):
        seq = AlwaysValidSequential(alpha=0.05)
        v = seq.verdict()
        self.assertFalse(v.reject)
        self.assertAlmostEqual(v.threshold, 20.0)
        self.assertEqual(v.anytime_p, 1.0)

    def test_strong_effect_crosses(self):
        rng = random.Random(42)
        seq = AlwaysValidSequential(alpha=0.05, side="two-sided")
        recs = []
        for i in range(6000):
            arm = "control" if i % 2 == 0 else "treatment"
            p = 0.10 if arm == "control" else 0.22
            recs.append((arm, 1 if rng.random() < p else 0))
        v = seq.feed_records(recs)
        self.assertTrue(v.reject)
        self.assertLessEqual(v.crossed_block, v.n_blocks)
        self.assertEqual(v.direction, "treatment_higher")
        self.assertLess(v.anytime_p, 0.05)

    def test_null_long_run_does_not_crash_and_state_grows(self):
        recs = _null_stream(7, 8000, 0.05)
        v = run_always_valid(recs, alpha=0.05)
        self.assertEqual(v.engine, "always_valid_betting_v1")
        self.assertEqual(v.n_blocks, 4000)
        self.assertTrue(0.0 <= v.anytime_p <= 1.0)

    def test_one_sided_orientation(self):
        rng = random.Random(11)
        seq_up = AlwaysValidSequential(alpha=0.05, side="greater")
        seq_down = AlwaysValidSequential(alpha=0.05, side="less")
        recs = []
        for i in range(6000):
            arm = "control" if i % 2 == 0 else "treatment"
            p = 0.10 if arm == "control" else 0.20
            recs.append((arm, 1 if rng.random() < p else 0))
        seq_up.feed_records(recs)
        seq_down.feed_records(recs)
        self.assertTrue(seq_up.verdict().reject)
        self.assertFalse(seq_down.verdict().reject)

    def test_invalid_block_diff(self):
        seq = AlwaysValidSequential()
        with self.assertRaises(ValueError):
            seq.add_block_diff(1.5)

    def test_serialization_roundtrip_and_resume(self):
        rng = random.Random(3)
        seq = AlwaysValidSequential(alpha=0.05, ratio=(1, 1), n_lambda_mag=12)
        first = [("control" if i % 2 == 0 else "treatment",
                  1 if rng.random() < 0.1 else 0) for i in range(2000)]
        seq.feed_records(first)
        text = seq.to_json()
        json.loads(text)  # valid JSON
        restored = AlwaysValidSequential.from_json(text)
        self.assertAlmostEqual(restored.verdict().peak_e, seq.verdict().peak_e, places=12)

        extra = [("control" if i % 2 == 0 else "treatment",
                  1 if rng.random() < 0.12 else 0) for i in range(1000)]
        seq.feed_records(extra)
        restored.feed_records(extra)
        self.assertAlmostEqual(restored.verdict().peak_e, seq.verdict().peak_e, places=10)
        self.assertEqual(restored.verdict().crossed_block,
                         seq.verdict().crossed_block)

    def test_dict_records_and_determinism(self):
        recs = [{"arm": "control" if i % 2 == 0 else "treatment",
                 "converted": (i * 7 % 13 == 0)} for i in range(1000)]
        s1 = AlwaysValidSequential()
        s2 = AlwaysValidSequential()
        v1 = s1.feed_records(recs)
        v2 = s2.feed_records(recs)
        self.assertEqual(v1.peak_e, v2.peak_e)


class TestAlwaysValidNullFPRMonteCarlo(unittest.TestCase):
    """Small Monte Carlo guard; the full proof lives in scripts/validate.py."""

    def test_null_fpr_below_loose_bound(self):
        reps, n, p = 120, 2400, 0.08
        fp = 0
        for r in range(reps):
            seq = AlwaysValidSequential(alpha=0.05, n_lambda_mag=12)
            seq.feed_records(_null_stream(1000 + r, n, p))
            if seq.verdict().reject:
                fp += 1
        rate = fp / reps
        # Exact Ville guarantee => true rate <= 0.05; allow MC slack in unit
        # tests.  A regression that breaks the martingale blows far past this.
        self.assertLessEqual(rate, 0.12, f"FPR={rate:.3f}")


class TestGroupSequential(unittest.TestCase):
    def test_obf_boundaries_decrease(self):
        res = group_sequential(
            [(1000, 80, 1000, 80), (2000, 170, 2000, 180),
             (3000, 260, 3000, 290), (4000, 360, 4000, 380),
             (5000, 470, 5000, 520)],
            alpha=0.05, spending="obf")
        zb = [l["boundary_z"] for l in res["looks"]]
        for a, b in zip(zb, zb[1:]):
            self.assertGreaterEqual(a, b - 0.05)
        # Final OBF boundary near the fixed-sample 1.96 (recursion + grid).
        self.assertAlmostEqual(zb[-1], 2.0, delta=0.25)
        self.assertEqual(res["reject"], any(l["crossed"] for l in res["looks"]))

    def test_pocock_near_constant(self):
        res = group_sequential(
            [(1000, 80, 1000, 90), (2000, 170, 2000, 190),
             (3000, 260, 3000, 300), (4000, 360, 4000, 420),
             (5000, 470, 5000, 550)], alpha=0.05, spending="pocock")
        zb = [l["boundary_z"] for l in res["looks"]]
        self.assertTrue(all(2.0 < z < 2.8 for z in zb))
        self.assertTrue(res["reject"])

    def test_roundtrip(self):
        gs = GroupSequentialTest(alpha=0.05, spending="obf", k_looks=3,
                                 grid_step=0.05)
        for snap in [(500, 20, 500, 25), (1000, 45, 1000, 60),
                     (1500, 70, 1500, 95)]:
            gs.add_look(*snap)
        data = gs.to_dict()
        json.dumps(data)
        gs2 = GroupSequentialTest.from_dict(data)
        self.assertEqual(gs2.reject, gs.reject)
        self.assertEqual(len(gs2.looks), 3)
        self.assertAlmostEqual(gs2.looks[-1].boundary_z,
                               gs.looks[-1].boundary_z, places=6)

    def test_info_fraction_required_or_given(self):
        gs = GroupSequentialTest()
        with self.assertRaises(ValueError):
            gs.add_look(100, 5, 100, 6)
        gs2 = GroupSequentialTest()
        r = gs2.add_look(100, 5, 100, 6, info_fraction=0.5)
        self.assertTrue(r.boundary_z > 0)

    def test_null_monte_carlo_loose(self):
        reps = 100
        fp = 0
        for r in range(reps):
            rng = random.Random(3000 + r)
            gs = GroupSequentialTest(alpha=0.05, spending="obf", k_looks=4,
                                     grid_step=0.05)
            nc = nt = xc = xt = 0
            for _L in range(4):
                for _ in range(250):
                    nc += 1
                    xc += 1 if rng.random() < 0.1 else 0
                    nt += 1
                    xt += 1 if rng.random() < 0.1 else 0
                gs.add_look(nc, xc, nt, xt)
            fp += int(gs.reject)
        self.assertLessEqual(fp / reps, 0.15)


if __name__ == "__main__":
    unittest.main(verbosity=2)
