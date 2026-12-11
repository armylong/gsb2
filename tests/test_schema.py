"""Schema / import tests: record rows, batch rows, JSONL, metadata."""

import json
import unittest

from inspection_review.schema import (
    Dataset,
    GLOBAL_STATION,
    canonical_row,
    decode_json_text,
    iter_rows,
    load_json_text,
    parse_dataset,
)


def _ds(payload):
    return parse_dataset(payload)


class TestRecordImport(unittest.TestCase):
    def test_records_and_stations(self):
        ds = _ds(
            {
                "records": [
                    {"station": "S1", "value": 1.0},
                    {"station": "S1", "value": 2.0},
                    {"station": "S2", "value": 3.0},
                ]
            }
        )
        self.assertEqual(ds.total_n(), 3)
        self.assertEqual(ds.station_names(), ["S1", "S2"])

    def test_missing_station_folds_into_global(self):
        ds = _ds([{"value": 1.0}, {"station": "S2", "value": 2.0}])
        self.assertIn(GLOBAL_STATION, ds.station_names())
        self.assertEqual(ds.total_n(), 2)

    def test_kind_inference_from_fields(self):
        ds = _ds([{"value": 1.0}, {"n": 10, "mean": 2.0}])
        self.assertEqual(len(ds.readings), 1)
        self.assertEqual(len(ds.batches), 1)

    def test_non_positive_batch_rejected(self):
        for bad in (0, -3):
            with self.assertRaises(ValueError):
                _ds([{"kind": "batch", "n": bad, "mean": 1.0}])

    def test_batch_sum_is_converted_to_mean(self):
        ds = _ds([{"kind": "batch", "n": 4, "sum": 40.0}])
        self.assertAlmostEqual(ds.batches[0].mean, 10.0)

    def test_batch_variance_and_sd_produce_m2(self):
        ds = _ds(
            [
                {"kind": "batch", "n": 11, "mean": 5.0, "variance": 2.0},
                {"kind": "batch", "n": 11, "mean": 5.0, "sd": 2.0},
            ]
        )
        self.assertAlmostEqual(ds.batches[0].m2, 20.0)
        self.assertAlmostEqual(ds.batches[1].m2, 40.0)

    def test_batch_without_variance_is_kept_as_unknown(self):
        ds = _ds([{"kind": "batch", "n": 100, "mean": 5.0}])
        self.assertIsNone(ds.batches[0].m2)

    def test_negative_m2_is_rejected(self):
        with self.assertRaises(ValueError):
            _ds([{"kind": "batch", "n": 5, "mean": 1.0, "m2": -100.0}])

    def test_per_station_batch_fanout(self):
        ds = _ds(
            [
                {
                    "kind": "batch",
                    "stations": {
                        "S1": {"n": 60, "mean": 5.1, "sd": 0.1},
                        "S2": {"n": 40, "mean": 4.9},
                    },
                }
            ]
        )
        self.assertEqual(len(ds.batches), 2)
        self.assertEqual(ds.station_names(), ["S1", "S2"])
        self.assertAlmostEqual(ds.batches[0].n, 60)
        self.assertIsNone(ds.batches[1].m2)

    def test_record_kind_cannot_carry_station_summaries(self):
        with self.assertRaises(ValueError):
            _ds([{"kind": "record", "value": 1.0, "stations": {"S": {"n": 1}}}])


class TestMetadata(unittest.TestCase):
    def test_report_envelope(self):
        ds = _ds(
            {
                "report": {
                    "unit": "V",
                    "tolerance": 0.05,
                    "reference": 5.0,
                    "title": "t",
                },
                "records": [{"value": 5.0}],
            }
        )
        self.assertEqual(ds.unit, "V")
        self.assertEqual(ds.tolerance, 0.05)
        self.assertEqual(ds.reference, 5.0)
        self.assertEqual(ds.title, "t")

    def test_default_station_unit_is_stamped(self):
        ds = _ds({"unit": "kPa", "records": [{"value": 100.0}]})
        self.assertEqual(ds.readings[0].unit, "kPa")

    def test_mixed_units_are_visible(self):
        ds = _ds(
            {
                "records": [
                    {"unit": "kPa", "value": 100.0},
                    {"unit": "MPa", "value": 0.1},
                ]
            }
        )
        self.assertEqual(ds.units, ["MPa", "kPa"])
        self.assertIsNone(ds.unit)


class TestJsonDecoding(unittest.TestCase):
    def test_json_lines(self):
        text = '{"value": 1.0}\n{"value": 2.0}\n\n{"station": "S", "value": 3.0}\n'
        ds = load_json_text(text)
        self.assertEqual(ds.total_n(), 3)
        self.assertEqual(ds.station_names(), ["S", GLOBAL_STATION])

    def test_bom_is_tolerated(self):
        ds = load_json_text("﻿[{\"value\": 1}]")
        self.assertEqual(ds.total_n(), 1)

    def test_bad_json_reports_line_number(self):
        with self.assertRaises(ValueError) as ctx:
            load_json_text('{"value": 1}\nnot-json\n')
        self.assertIn("line 2", str(ctx.exception))

    def test_empty_input_rejected(self):
        with self.assertRaises(ValueError):
            load_json_text("")

    def test_no_data_rows_rejected(self):
        with self.assertRaises(ValueError):
            _ds({"records": []})

    def test_unknown_kind_rejected(self):
        with self.assertRaises(ValueError):
            _ds([{"kind": "mystery", "value": 1.0}])


class TestCanonicalRow(unittest.TestCase):
    def test_direct_call_matches_iter_rows(self):
        row = {"station": "A", "value": 2.5, "unit": "V"}
        kind, canon = canonical_row(row, None, None)
        self.assertEqual(kind, "record")
        self.assertEqual(canon["value"], 2.5)
        self.assertEqual(canon["station"], "A")

    def test_iter_rows_order_is_stable(self):
        rows = [{"value": float(i)} for i in range(5)]
        out = list(iter_rows(rows))
        self.assertEqual([c["value"] for _, c in out], [0.0, 1.0, 2.0, 3.0, 4.0])


if __name__ == "__main__":
    unittest.main()
