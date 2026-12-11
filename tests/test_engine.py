"""Engine behaviour: deviations, intervals, batch weighting, edge groups."""

import random
import unittest

from inspection_review.engine import (
    FAIL,
    INDETERMINATE,
    NO_TOLERANCE,
    PASS,
    ReviewBuilder,
    ReviewError,
    review_dataset,
)
from inspection_review.schema import parse_dataset

from tests.conftest import review


def _station(result, name):
    for s in result.to_dict()["stations"]:
        if s["group"] == name:
            return s
    raise KeyError(name)


class TestBasicDeviation(unittest.TestCase):
    def test_deviation_is_mean_minus_reference(self):
        r = review(
            {
                "report": {"reference": 10.0, "tolerance": 0.5},
                "records": [
                    {"station": "S", "value": 10.1},
                    {"station": "S", "value": 10.3},
                ],
            }
        )
        s = _station(r, "S")
        self.assertAlmostEqual(s["mean"], 10.2)
        self.assertAlmostEqual(s["deviation"], 0.2)
        self.assertEqual(s["n"], 2)
        self.assertEqual(s["verdict"], INDETERMINATE)  # interval is wide

    def test_narrow_interval_passes(self):
        rng = random.Random(11)
        r = review(
            {
                "report": {"reference": 5.0, "tolerance": 0.1},
                "records": [
                    {"station": "S", "value": 5.0 + rng.gauss(0, 0.001)}
                    for _ in range(200)
                ],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["verdict"], PASS)
        self.assertLess(s["interval"]["low"], s["interval"]["high"])
        self.assertGreater(s["interval"]["low"], 4.9)

    def test_narrow_interval_fails(self):
        rng = random.Random(12)
        r = review(
            {
                "report": {"reference": 5.0, "tolerance": 0.01},
                "records": [
                    {"station": "S", "value": 5.05 + rng.gauss(0, 0.0005)}
                    for _ in range(200)
                ],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["verdict"], FAIL)
        self.assertGreater(s["interval"]["low"], 5.01)

    def test_no_tolerance_is_reported_not_guessed(self):
        r = review({"records": [{"station": "S", "value": 1.0 }]})
        self.assertEqual(_station(r, "S")["verdict"], NO_TOLERANCE)

    def test_global_is_merge_of_stations(self):
        r = review(
            {
                "records": [
                    {"station": "A", "value": 1.0},
                    {"station": "A", "value": 3.0},
                    {"station": "B", "value": 5.0},
                ]
            }
        )
        g = r.to_dict()["global"]
        self.assertEqual(g["n"], 3)
        self.assertAlmostEqual(g["mean"], 3.0)


class TestUnequalBatches(unittest.TestCase):
    """The original bug: a tiny batch must not distort the pooled report."""

    def _payload(self):
        # big batch is on target; tiny batch is far off
        return {
            "report": {"reference": 0.0, "tolerance": 0.1},
            "batches": [
                {"station": "S", "n": 10000, "mean": 0.0, "variance": 0.01},
                {"station": "S", "n": 3, "mean": 0.5, "variance": 0.01},
            ],
        }

    def test_pooled_mean_ignores_batch_weighting(self):
        r = review(self._payload())
        s = _station(r, "S")
        # pooled: (10000*0.0 + 3*0.5)/10003
        expected = 3 * 0.5 / 10003
        self.assertAlmostEqual(s["mean"], expected, places=9)
        self.assertAlmostEqual(s["deviation"], expected, places=9)

    def test_naive_batch_average_is_exposed(self):
        r = review(self._payload())
        s = _station(r, "S")
        comp = s["batch_comparison"]
        self.assertAlmostEqual(comp["equal_batch_deviation"], 0.25, places=9)
        self.assertAlmostEqual(comp["gap"], 0.25 - 3 * 0.5 / 10003, places=9)
        self.assertTrue(comp["verdict_differs"])  # 0.25 > tol, pooled does not

    def test_pooled_verdict_is_the_reported_one(self):
        r = review(self._payload())
        s = _station(r, "S")
        self.assertNotEqual(s["verdict"], FAIL)
        self.assertEqual(s["pass_rate"], None)  # summaries give no individual values


class TestSplitMergeInvariance(unittest.TestCase):
    def test_shard_reviews_reproduce_whole(self):
        from inspection_review.engine import split_dataset

        payload = {
            "report": {"reference": 0.0, "tolerance": 0.1},
            "records": [
                {"station": "A", "value": float(i % 17) / 100.0}
                for i in range(400)
            ]
            + [
                {"station": "B", "value": float(i % 23) / 200.0}
                for i in range(400)
            ],
        }
        ds = parse_dataset(payload)
        whole = review_dataset(ds).to_dict()
        for shards in (2, 3, 7, 16):
            parts = split_dataset(ds, shards)
            merged = ReviewBuilder()
            for part in parts:
                builder = ReviewBuilder()
                builder.load_dataset(part)
                merged.merge(builder)
            got = merged.finalize().to_dict()
            self.assertEqual([s["verdict"] for s in got["stations"]],
                             [s["verdict"] for s in whole["stations"]])
            for a, b in zip(got["stations"], whole["stations"]):
                self.assertAlmostEqual(a["mean"], b["mean"], places=9)
                self.assertAlmostEqual(a["interval"]["low"],
                                       b["interval"]["low"], places=9)
            self.assertAlmostEqual(got["global"]["mean"],
                                   whole["global"]["mean"], places=9)


class TestDegenerateGroups(unittest.TestCase):
    def test_constant_group(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.01},
                "records": [{"station": "S", "value": 0.005}] * 40,
            }
        )
        s = _station(r, "S")
        self.assertTrue(s["constant"])
        self.assertEqual(s["interval"]["method"], "constant")
        self.assertEqual(s["interval"]["low"], s["interval"]["high"])
        self.assertEqual(s["verdict"], PASS)
        self.assertIn("identical", " ".join(s["notes"]))

    def test_constant_group_outside_tolerance_fails(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.01},
                "records": [{"station": "S", "value": 0.02}] * 10,
            }
        )
        self.assertEqual(_station(r, "S")["verdict"], FAIL)

    def test_single_observation(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.1},
                "records": [{"station": "S", "value": 0.05}],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["interval"]["method"], "point")
        self.assertEqual(s["verdict"], PASS)
        self.assertTrue(any("one observation" in n for n in s["notes"]))

    def test_missing_variance_is_indeterminate_but_mean_exact(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.1},
                "batches": [
                    {"station": "S", "n": 500, "mean": 0.01},
                    {"station": "S", "n": 20, "mean": 0.02},
                ],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["variance"], "none")
        self.assertEqual(s["interval"]["method"], "unavailable")
        self.assertEqual(s["verdict"], INDETERMINATE)
        expected = (500 * 0.01 + 20 * 0.02) / 520
        self.assertAlmostEqual(s["mean"], expected, places=9)
        self.assertEqual(s["pass_rate_bounds"], [0.0, 1.0])
        self.assertIsNone(s["pass_rate"])

    def test_missing_variance_with_range_can_still_pass(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.1},
                "batches": [
                    {"station": "S", "n": 100, "mean": 0.01, "min": -0.05, "max": 0.06},
                    {"station": "S", "n": 50, "mean": 0.02, "min": -0.03, "max": 0.07},
                ],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["verdict"], PASS)
        self.assertEqual(s["pass_rate"], 1.0)

    def test_missing_variance_with_range_outside_fails(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.1},
                "batches": [
                    {"station": "S", "n": 100, "mean": 0.3, "min": 0.2, "max": 0.5},
                ],
            }
        )
        s = _station(r, "S")
        # mean 0.3 is outside +/-0.1, so the verdict is decidable even
        # without variance: the point mean alone decides it
        self.assertEqual(s["verdict"], FAIL)


class TestMixedSummaryAndReadings(unittest.TestCase):
    def test_partial_spread_and_bounds(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 1.0},
                "records": [{"station": "S", "value": 0.0}] * 3
                + [{"station": "S", "value": 0.5}],
                "batches": [{"station": "S", "n": 100, "mean": 10.0}],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["variance"], "partial")
        self.assertEqual(s["known"], 4)
        self.assertEqual(s["unknown"], 100)
        # pass-rate bounds: the 4 individual readings are exactly counted
        # (3 in), while the 100-readings batch is unknown individually
        self.assertEqual(s["pass_rate_bounds"], [0.03846153846, 1.0])
        self.assertIsNone(s["pass_rate"])
        # mean is 9.6 -> outside tolerance, decided by the point mean
        self.assertEqual(s["verdict"], FAIL)


class TestValidation(unittest.TestCase):
    def test_mixed_dimensions_rejected(self):
        with self.assertRaises(ReviewError):
            review(
                {
                    "records": [
                        {"unit": "V", "value": 1.0},
                        {"unit": "mm", "value": 1.0},
                    ]
                }
            )

    def test_bad_confidence_rejected(self):
        with self.assertRaises(ReviewError):
            ReviewBuilder(confidence=1.5)

    def test_bad_tolerance_rejected(self):
        with self.assertRaises(ReviewError):
            ReviewBuilder(tolerance=-1.0)

    def test_reference_unit_mismatch_rejected(self):
        with self.assertRaises(ReviewError):
            review(
                {
                    "report": {"unit": "V"},
                    "records": [{"unit": "V", "value": 1.0}],
                },
                reference=1.0,
                reference_unit="mm",
            )

    def test_empty_builder_rejected(self):
        with self.assertRaises(ReviewError):
            ReviewBuilder().finalize()

    def test_merging_different_dimensions_rejected(self):
        a, b = ReviewBuilder(), ReviewBuilder()
        a.add_reading(1.0, "S", "V")
        b.add_reading(1.0, "S", "mm")
        with self.assertRaises(ReviewError):
            a.merge(b)


if __name__ == "__main__":
    unittest.main()
