"""CLI behaviour: formats, streaming, exit codes, demo and self-check."""

import json
import os
import tempfile
import unittest

from tests.conftest import demo_payload, run_cli


class TestReviewCommand(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "demo.json")
        with open(self.path, "w", encoding="utf-8") as fh:
            json.dump(demo_payload(), fh)

    def tearDown(self):
        self.tmp.cleanup()

    def test_text_output(self):
        result = run_cli("review", self.path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("group", result.stdout)
        self.assertIn("GLOBAL", result.stdout)
        self.assertIn("P01", result.stdout)
        self.assertIn("tolerance", result.stdout)

    def test_json_output_is_parseable(self):
        result = run_cli("review", self.path, "--format", "json")
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["unit"], "kPa")
        self.assertIn("stations", data)
        self.assertIn("global", data)
        for key in ("deviation", "interval", "pass_rate", "verdict"):
            self.assertIn(key, data["global"])

    def test_bad_file_exits_nonzero(self):
        result = run_cli("review", os.path.join(self.tmp.name, "missing.json"))
        self.assertEqual(result.returncode, 2)
        self.assertIn("error", result.stderr)

    def test_invalid_json_exits_nonzero(self):
        bad = os.path.join(self.tmp.name, "bad.json")
        with open(bad, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        result = run_cli("review", bad)
        self.assertEqual(result.returncode, 2)
        self.assertIn("error", result.stderr)

    def test_cli_overrides_tolerance_and_unit(self):
        result = run_cli(
            "review", self.path, "--format", "json",
            "--tolerance", "0.5", "--unit", "MPa",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["unit"], "MPa")
        self.assertAlmostEqual(data["tolerance"], 0.0005)

    def test_reference_override_in_unit(self):
        result = run_cli(
            "review", self.path, "--format", "json",
            "--reference", "100000", "--reference-unit", "Pa",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertAlmostEqual(data["reference"], 100.0)


class TestStreaming(unittest.TestCase):
    def test_jsonl_stream_matches_materialised(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "demo.jsonl")
            with open(path, "w", encoding="utf-8") as fh:
                for row in demo_payload()["records"]:
                    fh.write(json.dumps(row) + "\n")
            streamed = run_cli(
                "review", path, "--format", "json",
                "--tolerance", "0.05",
                "--reference", "100",
                "--reference-unit", "kPa",
            )
            self.assertEqual(streamed.returncode, 0, streamed.stderr)
            data = json.loads(streamed.stdout)
            self.assertEqual(data["total_n"], 3481)
            # P03 is the genuinely failing station in the demo
            p03 = next(s for s in data["stations"] if s["group"] == "P03")
            self.assertEqual(p03["verdict"], "fail")

    def test_stdin(self):
        payload = json.dumps({"report": {"tolerance": 1.0}, "records": [
            {"station": "S", "value": 0.1},
            {"station": "S", "value": 0.2},
        ]})
        result = run_cli("review", "-", "--format", "json", stdin=payload)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["stations"][0]["group"], "S")

    def test_stream_flag_for_unknown_extension(self):
        payload = "\n".join(
            json.dumps({"station": "S", "value": v}) for v in (0.1, 0.2)
        )
        result = run_cli(
            "review", "-", "--stream", "--format", "json",
            "--tolerance", "1.0", stdin=payload,
        )
        self.assertEqual(result.returncode, 0, result.stderr)


class TestAuxCommands(unittest.TestCase):
    def test_demo_writes_valid_payload(self):
        result = run_cli("demo")
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertIn("records", data)
        self.assertGreater(len(data["records"]), 1000)

    def test_selfcheck_small_run_passes(self):
        result = run_cli("selfcheck", "--readings", "20000", timeout=120)
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = json.loads(result.stdout)
        self.assertTrue(summary["checks"]["split_merge_consistent"])
        self.assertTrue(summary["checks"]["unit_control_consistent"])
        self.assertTrue(summary["checks"]["memory_within_budget"])
        self.assertEqual(summary["global"]["n"], 20000)


if __name__ == "__main__":
    unittest.main()
