"""Reports for degenerate groups and diagnosability statements."""

import unittest

from tests.conftest import demo_batches, demo_payload, review


def _station(result, name):
    for s in result.to_dict()["stations"]:
        if s["group"] == name:
            return s
    raise KeyError(name)


class TestMissingVariance(unittest.TestCase):
    def test_reports_exactly_what_is_determinable(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 10.0},
                "batches": [
                    {"station": "S", "n": 1000, "mean": 0.5},
                    {"station": "S", "n": 5, "mean": 0.5},
                ],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["variance"], "none")
        self.assertEqual(s["interval"]["method"], "unavailable")
        self.assertIsNone(s["interval"]["low"])
        self.assertIsNone(s["sd"])
        self.assertAlmostEqual(s["mean"], 0.5, places=9)
        # the verdict is honestly indeterminate even though the mean is tiny
        self.assertEqual(s["verdict"], "indeterminate")
        text = " ".join(s["notes"]).lower()
        self.assertIn("variance", text)
        self.assertIn("interval", text)

    def test_all_unknown_but_certainly_outside_fails(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.1},
                "batches": [
                    {"station": "S", "n": 100, "mean": 5.0},
                    {"station": "S", "n": 100, "mean": 6.0},
                ],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["verdict"], "fail")

    def test_variance_known_subset_is_shown_but_flagged(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 10.0},
                "records": [
                    {"station": "S", "value": 0.1},
                    {"station": "S", "value": 0.2},
                    {"station": "S", "value": 0.3},
                ],
                "batches": [{"station": "S", "n": 10, "mean": 0.25}],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["variance"], "partial")
        self.assertEqual(s["known"], 3)
        self.assertEqual(s["unknown"], 10)
        self.assertIsNotNone(s["sd"])
        text = " ".join(s["notes"]).lower()
        self.assertIn("diagnosis", text)

    def test_pass_rate_bounds_cover_unknown_samples(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 1.0},
                "records": [{"station": "S", "value": 0.0}] * 6,
                "batches": [{"station": "S", "n": 50, "mean": 0.5}],
            }
        )
        s = _station(r, "S")
        self.assertIsNone(s["pass_rate"])
        # 6 certain in-tolerance values; the 50-sample batch has no range
        self.assertAlmostEqual(s["pass_rate_bounds"][0], 6 / 56, places=8)
        self.assertEqual(s["pass_rate_bounds"][1], 1.0)


class TestConstantGroups(unittest.TestCase):
    def test_constant_group_is_flagged(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 1.0},
                "records": [{"station": "S", "value": 0.2}] * 50,
            }
        )
        s = _station(r, "S")
        self.assertTrue(s["constant"])
        self.assertEqual(s["sd"], 0.0)
        self.assertEqual(s["interval"]["method"], "constant")
        self.assertEqual(s["interval"]["low"], s["interval"]["high"])
        self.assertEqual(s["verdict"], "pass")
        text = " ".join(s["notes"]).lower()
        self.assertIn("identical", text)

    def test_constant_group_with_tiny_offset(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.1},
                "records": [{"station": "S", "value": 0.100001}] * 20,
            }
        )
        s = _station(r, "S")
        self.assertTrue(s["constant"])
        self.assertEqual(s["verdict"], "fail")
        self.assertGreater(s["deviation"], 0.1)

    def test_constant_batch_summary(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.1},
                "batches": [
                    {"station": "S", "n": 10, "mean": 0.05, "variance": 0.0},
                    {"station": "S", "n": 90, "mean": 0.05, "variance": 0.0},
                ],
            }
        )
        s = _station(r, "S")
        self.assertTrue(s["constant"])
        self.assertEqual(s["verdict"], "pass")
        self.assertIsNotNone(s["interval"])
        self.assertEqual(s["interval"]["method"], "constant")


class TestSmallSamples(unittest.TestCase):
    def test_single_reading(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.5},
                "records": [{"station": "S", "value": 0.1}],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["n"], 1)
        self.assertEqual(s["interval"]["method"], "point")
        self.assertEqual(s["verdict"], "pass")
        self.assertEqual(s["pass_rate"], 1.0)
        self.assertTrue(any("one observation" in n for n in s["notes"]))

    def test_two_readings_have_wide_interval(self):
        r = review(
            {
                "report": {"reference": 0.0, "tolerance": 0.5},
                "records": [
                    {"station": "S", "value": 0.4},
                    {"station": "S", "value": 0.6},
                ],
            }
        )
        s = _station(r, "S")
        self.assertEqual(s["n"], 2)
        self.assertEqual(s["verdict"], "indeterminate")
        # with n=2 the t interval is extremely wide
        self.assertGreater(
            s["interval"]["width"], 0.5
        )


class TestDemoReports(unittest.TestCase):
    def test_demo_flags_the_batch_trap(self):
        r = review(demo_batches()).to_dict()
        # P01 has batches 900,900,700,6 -> unequal, the 6 must not rule
        p01 = next(s for s in r["stations"] if s["group"] == "P01")
        comp = p01["batch_comparison"]
        self.assertEqual(comp["batches"], 4)
        self.assertGreater(comp["imbalance_ratio"], 100)
        self.assertFalse(comp["verdict_differs"])

    def test_demo_reports_unknown_variance_group(self):
        r = review(demo_payload())
        p04 = _station(r, "P04")
        self.assertEqual(p04["variance"], "none")
        self.assertEqual(p04["verdict"], "indeterminate")
        self.assertEqual(p04["pass_rate_bounds"], [0.0, 1.0])

    def test_demo_constant_station(self):
        r = review(demo_payload())
        p05 = _station(r, "P05")
        self.assertTrue(p05["constant"])

    def test_global_result_notes_unknown_variance(self):
        r = review(demo_payload()).to_dict()
        self.assertIn("variance", " ".join(r["global"]["notes"]).lower())
        self.assertTrue(any("variance information missing" in n for n in r["notes"]))


if __name__ == "__main__":
    unittest.main()
