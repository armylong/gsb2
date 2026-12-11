"""Unit conversion tests: the same data must survive a change of unit."""

import math
import unittest

from inspection_review.schema import parse_dataset
from inspection_review.units import (
    UNIT_INDEX,
    Unit,
    get_unit,
    try_get_unit,
)

from tests.conftest import demo_payload, demo_payload_in_unit, review


class TestUnitTable(unittest.TestCase):
    def test_every_unit_is_reachable_by_alias(self):
        for unit in UNIT_INDEX.values():
            self.assertIs(get_unit(unit.name), unit)
            for alias in unit.aliases:
                self.assertIs(get_unit(alias), unit)

    def test_unknown_unit_raises(self):
        with self.assertRaises(LookupError):
            get_unit("furlong")
        self.assertIsNone(try_get_unit("furlong"))

    def test_empty_unit_is_dimensionless(self):
        self.assertEqual(get_unit(None).dimension, "count")
        self.assertEqual(get_unit("").dimension, "count")

    def test_temperature_offsets(self):
        c = get_unit("degC")
        f = get_unit("degF")
        k = get_unit("K")
        self.assertAlmostEqual(f.to_canonical(32.0), 0.0, places=12)
        self.assertAlmostEqual(f.to_canonical(212.0), 100.0, places=12)
        self.assertAlmostEqual(k.to_canonical(273.15), 0.0, places=12)
        self.assertAlmostEqual(c.convert_to(100.0, f), 212.0, places=12)
        self.assertAlmostEqual(f.convert_to(212.0, k), 373.15, places=12)
        # Rankine: 491.67 R = 273.15 K
        self.assertAlmostEqual(get_unit("degR").to_canonical(491.67), 0.0, places=9)

    def test_ratio_scales_span_six_orders(self):
        pct = get_unit("percent")
        ppm = get_unit("ppm")
        self.assertAlmostEqual(ppm.to_canonical(1.0), 1e-4)
        self.assertAlmostEqual(
            pct.convert_to(1.0, ppm), 10000.0
        )  # 1% == 10,000 ppm

    def test_cross_dimension_conversion_rejected(self):
        with self.assertRaises(ValueError):
            get_unit("V").convert_to(1.0, get_unit("mm"))

    def test_tolerance_scale_has_no_offset(self):
        f = get_unit("degF")
        # a 2 degC tolerance is 3.6 degF, not (2-32)*5/9
        self.assertAlmostEqual(f.scale_tolerance(2.0), 3.6, places=12)


class TestVerdictsSurviveUnitChange(unittest.TestCase):
    """Requirement 2/3: identical data in another unit must agree."""

    def _verdicts(self, payload):
        # pin the display unit so deviations are comparable across input units
        return {
            s["group"]: (s["verdict"], s["deviation"], s["n"])
            for s in review(payload, display_unit="MPa").to_dict()["stations"]
        }

    def test_pressure_units_agree(self):
        base = self._verdicts(demo_payload())
        for unit in ("MPa", "bar", "psi"):
            other = self._verdicts(demo_payload_in_unit(unit))
            self.assertEqual(
                {k: v[0] for k, v in base.items()},
                {k: v[0] for k, v in other.items()},
                msg=f"unit {unit} changed verdicts",
            )
            for name in base:
                a, b = base[name][1], other[name][1]
                if a is None or b is None:
                    self.assertEqual(a, b)
                    continue
                self.assertAlmostEqual(
                    a, b, delta=max(abs(a), abs(b)) * 1e-9 + 1e-15,
                )

    def test_large_scale_span_control(self):
        # percent <-> ppm is a 1e4 span; percent <-> ppb is 1e7
        payload = {
            "report": {"unit": "percent", "reference": 0.0, "tolerance": 0.5},
            "records": [
                {"station": "S", "value": 0.1},
                {"station": "S", "value": 0.2},
                {"station": "S", "value": 0.15},
                {"station": "S", "value": 0.12},
            ],
        }
        pct = review(payload)
        for unit in ("ppm", "ppb"):
            shifted = {
                "report": {
                    "unit": unit,
                    "reference": 0.0,
                    "tolerance": 0.5,
                },
                "records": [
                    {"unit": unit, "value": row["value"]}
                    for row in payload["records"]
                ],
            }
            # the numbers above are already in the target unit's
            # convention (0.1 percent == 1000 ppm == 1e6 ppb); scale
            # them explicitly rather than reusing the percent values
            conv = get_unit("percent").convert_to(1.0, get_unit(unit))
            shifted["report"]["tolerance"] = 0.5 * conv
            shifted["records"] = [
                {"station": row["station"], "unit": unit, "value": row["value"] * conv}
                for row in payload["records"]
            ]
            other = review(shifted)
            pct_stations = review(payload, display_unit="percent").to_dict()["stations"]
            other_stations = review(shifted, display_unit="percent").to_dict()["stations"]
            self.assertEqual(
                [s["verdict"] for s in pct_stations],
                [s["verdict"] for s in other_stations],
            )
            for a, b in zip(pct_stations, other_stations):
                self.assertAlmostEqual(
                    a["deviation"], b["deviation"], delta=1e-12,
                    msg=f"deviation changed at span {conv:g}",
                )

    def test_temperature_offset_does_not_change_deviation(self):
        # 100 degC +/- 0.5, then the same values in degF
        c_payload = {
            "report": {"unit": "degC", "reference": 100.0, "tolerance": 0.5},
            "records": [
                {"station": "S", "value": 100.1},
                {"station": "S", "value": 100.2},
                {"station": "S", "value": 100.15},
                {"station": "S", "value": 100.05},
            ],
        }
        c = get_unit("degC")
        f = get_unit("degF")
        f_payload = {
            "report": {
                "unit": "degF",
                "reference": f.from_canonical(c.to_canonical(100.0)),
                # tolerance is a magnitude -> 0.5 degC == 0.9 degF
                "tolerance": c.to_canonical_delta(0.5) / f.scale,
            },
            "records": [
                {"station": "S", "unit": "degF",
                 "value": f.from_canonical(c.to_canonical(row["value"]))}
                for row in c_payload["records"]
            ],
        }
        a = review(c_payload, display_unit="degC").to_dict()
        b = review(f_payload, display_unit="degC").to_dict()
        self.assertEqual(
            [s["verdict"] for s in a["stations"]],
            [s["verdict"] for s in b["stations"]],
        )
        self.assertAlmostEqual(a["stations"][0]["deviation"],
                               b["stations"][0]["deviation"], delta=1e-12)

    def test_display_unit_changes_presentation_only(self):
        r = review(demo_payload())
        r_mpa = review(demo_payload(), display_unit="MPa")
        self.assertEqual(
            [s["verdict"] for s in r.to_dict()["stations"]],
            [s["verdict"] for s in r_mpa.to_dict()["stations"]],
        )
        # means are presented in the display unit: kPa value / 1000
        for a, b in zip(r.to_dict()["stations"], r_mpa.to_dict()["stations"]):
            self.assertAlmostEqual(b["mean"], a["mean"] / 1000.0, places=9)
            self.assertEqual(b["unit"], "MPa")


class TestUnitErrors(unittest.TestCase):
    def test_unknown_data_unit_is_rejected(self):
        with self.assertRaises(LookupError):
            review({"unit": "furlong", "records": [{"value": 1.0}]})

    def test_tolerance_unit_must_match_data_unit(self):
        with self.assertRaises(Exception):
            review(
                {
                    "report": {"unit": "V", "tolerance": 1.0},
                    "records": [{"unit": "V", "value": 1.0}],
                },
                tolerance=1.0,
                tolerance_unit="mm",
            )


class TestConversionRounding(unittest.TestCase):
    def test_roundtrip_is_stable_for_large_spans(self):
        base = get_unit("percent")
        for name in ("ppm", "ppb"):
            target = get_unit(name)
            for value in (1e-6, 1e-3, 1.0, 1e3):
                got = target.convert_to(base.convert_to(value, target), base)
                self.assertAlmostEqual(got, value, delta=abs(value) * 1e-14)


if __name__ == "__main__":
    unittest.main()
