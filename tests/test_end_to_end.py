"""端到端：生成极小真值数据集 -> 包分析 -> 独立参考对拍 -> 拆合/CLI/不变量。"""

import csv
import importlib.util
import json
import shutil
import tempfile
import unittest
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

from powder_audit.generate import RecipeSpec, _write_dataset
from powder_audit.pipeline import analyze_path
from powder_audit.cli import main as cli_main
from powder_audit.verify import TRANSFORMS, _write_transformed

REPO_ROOT = Path(__file__).resolve().parents[1]


def load_reference():
    spec = importlib.util.spec_from_file_location(
        "highprec_reference_under_test", REPO_ROOT / "tools" / "highprec_reference.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


HP = load_reference()


def make_dataset(tmp: Path, kind: str) -> Path:
    if kind == "const":
        recipes = [RecipeSpec("R001", 0, "const_temp", 160, target_a=500_000),
                   RecipeSpec("R002", 1, "const_temp", 160, target_a=520_000)]
        mode = "case_const_temp"
    elif kind == "zero":
        recipes = [RecipeSpec("R001", 0, "zero", 64, target_a=500_000),
                   RecipeSpec("R002", 1, "zero", 64, target_a=520_000)]
        mode = "case_temp_explains_all"
    elif kind == "positive":
        recipes = [RecipeSpec("R001", 0, "positive", 120, target_a=500_000)]
        mode = "case_temp_most_independent"
    elif kind == "negative":
        recipes = [RecipeSpec("R001", 0, "negative", 120, target_a=500_000)]
        mode = "case_negative_signal"
    elif kind == "extreme_zero":
        recipes = [RecipeSpec("R126", 126, "extreme_zero", 64, target_a=0)]
        mode = "benchmark"
    elif kind == "extreme_nonzero":
        recipes = [RecipeSpec("R127", 127, "extreme_nonzero", 120, target_a=0)]
        mode = "benchmark"
    else:
        raise ValueError(kind)
    ds = tmp / kind
    _write_dataset(ds, name=kind, seed=12345 + len(kind), recipes=recipes,
                   num_reports=2 if kind not in ("extreme_zero", "extreme_nonzero") else 1,
                   mode=mode, inject_invalid=False)
    return ds


def assert_matches_reference(testcase: unittest.TestCase, pkg: dict, ref: dict,
                              rel_tol="1e-12", zero_tol="1e-12"):
    for rid, pr in pkg["by_recipe"].items():
        rr = ref["recipes"][rid]
        for key in ("scale_pair_after_temperature", "humidity_drop_after_temperature"):
            a = Decimal(pr["relationships"][key]["r_hp"] or "0")
            b = Decimal(rr["relationships"][key]["r_partial_hp"] or "0")
            if b == 0:
                testcase.assertLess(abs(a - b), Decimal(zero_tol), f"{rid}/{key} zero")
            else:
                testcase.assertLess(abs(a - b) / abs(b), Decimal(rel_tol),
                                    f"{rid}/{key}: {a} vs {b}")
        for ch in ("humidity", "temperature", "reading_a", "reading_b"):
            a = Decimal(pr["channels"][ch]["std_hp"])
            b = Decimal(rr["channels"][ch]["std_ticks_hp"])
            if b != 0:
                testcase.assertLess(abs(a - b) / abs(b), Decimal(rel_tol),
                                    f"{rid}/{ch} std")


class TestScenarioEndToEnd(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="pa_test_"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_const_temp_scenario(self):
        ds = make_dataset(self.tmp, "const")
        pkg = analyze_path(ds)
        ref = HP.run(ds)
        self.assertEqual(pkg["counts"]["valid"], 320)
        for rid, r in pkg["by_recipe"].items():
            sp = r["relationships"]["scale_pair_after_temperature"]
            self.assertEqual(sp["status"], "constant_control_raw")
            self.assertEqual(sp["verdict"], "positive")
            self.assertGreater(Decimal(sp["r_hp"]), Decimal("0.5"))
        assert_matches_reference(self, pkg, ref)

    def test_zero_temp_explains_all_scenario(self):
        ds = make_dataset(self.tmp, "zero")
        pkg = analyze_path(ds)
        ref = HP.run(ds)
        self.assertEqual(pkg["counts"]["valid"], 128)
        for rid, r in pkg["by_recipe"].items():
            sp = r["relationships"]["scale_pair_after_temperature"]
            hd = r["relationships"]["humidity_drop_after_temperature"]
            self.assertEqual(sp["r_hp"], "0")
            self.assertEqual(hd["r_hp"], "0")
            self.assertEqual(sp["verdict"], "undecidable")
            self.assertGreater(Decimal(sp["r_raw_hp"]), Decimal("0.9"))
        assert_matches_reference(self, pkg, ref)

    def test_positive_and_negative_scenarios(self):
        for kind, expect in (("positive", "positive"), ("negative", "negative")):
            ds = make_dataset(self.tmp / kind, kind)
            pkg = analyze_path(ds)
            ref = HP.run(ds)
            r = pkg["by_recipe"]["R001"]
            sp = r["relationships"]["scale_pair_after_temperature"]
            hd = r["relationships"]["humidity_drop_after_temperature"]
            self.assertEqual(sp["verdict"], expect)
            self.assertEqual(hd["verdict"], expect)
            self.assertNotEqual(sp["r_hp"], "0")
            assert_matches_reference(self, pkg, ref)

    def test_extreme_huge_origin_short_span(self):
        for kind, zero in (("extreme_zero", True), ("extreme_nonzero", False)):
            ds = make_dataset(self.tmp / kind, kind)
            pkg = analyze_path(ds)
            ref = HP.run(ds)
            r = pkg["by_recipe"]["R126" if zero else "R127"]
            sp = r["relationships"]["scale_pair_after_temperature"]
            if zero:
                self.assertEqual(sp["r_hp"], "0")
                self.assertEqual(r["relationships"]["humidity_drop_after_temperature"]["r_hp"], "0")
            else:
                self.assertGreater(abs(Decimal(sp["r_hp"])), Decimal("0.1"))
            # 即使数值量级到 1e16、温区只有 3~4 格，仍与 80 位参考一致。
            assert_matches_reference(self, pkg, ref, rel_tol="1e-12", zero_tol="1e-12")

    def test_split_reports_merge_equals_full_file(self):
        ds = make_dataset(self.tmp, "positive")  # 自带 2 份班报
        split = analyze_path(ds)
        merged_dir = self.tmp / "merged"
        merged_dir.mkdir()
        with open(merged_dir / "all_records.csv", "w", encoding="utf-8", newline="") as out:
            first = True
            for f in sorted((ds / "reports").glob("*.csv")):
                lines = f.read_text(encoding="utf-8").splitlines(keepends=True)
                out.writelines(lines if first else lines[1:])
                first = False
        merged = analyze_path(merged_dir)
        self.assertEqual(split["counts"]["valid"], merged["counts"]["valid"])
        for rid in split["by_recipe"]:
            a = split["by_recipe"][rid]
            b = merged["by_recipe"][rid]
            for key in ("scale_pair_after_temperature", "humidity_drop_after_temperature"):
                self.assertEqual(a["relationships"][key]["r_hp"],
                                 b["relationships"][key]["r_hp"])
            for ch in ("humidity", "temperature", "reading_a", "reading_b"):
                self.assertEqual(a["channels"][ch]["mean_exact"],
                                 b["channels"][ch]["mean_exact"])

    def test_affine_transform_invariance_and_scale_back(self):
        ds = make_dataset(self.tmp, "positive")
        orig = analyze_path(ds)
        for tname, transform in TRANSFORMS.items():
            dst = self.tmp / f"tr_{tname}"
            _write_transformed(ds, dst, transform)
            tr = analyze_path(dst)
            for rid, op in orig["by_recipe"].items():
                tp = tr["by_recipe"][rid]
                for key in ("scale_pair_after_temperature", "humidity_drop_after_temperature"):
                    self.assertEqual(op["relationships"][key]["verdict"],
                                     tp["relationships"][key]["verdict"], tname)
                    a = Decimal(op["relationships"][key]["r_hp"] or "0")
                    b = Decimal(tp["relationships"][key]["r_hp"] or "0")
                    self.assertLess(abs(a - b), Decimal("1e-40"), tname)
                for ch, (mul, add) in transform.items():
                    oc = op["channels"][ch]
                    tc = tp["channels"][ch]
                    self.assertEqual(Fraction(tc["mean_exact"]),
                                     mul * Fraction(oc["mean_exact"]) + add, tname)
                    self.assertEqual(Fraction(tc["variance_exact"]),
                                     mul * mul * Fraction(oc["variance_exact"]), tname)

    def test_cli_analyze_smoke(self):
        ds = make_dataset(self.tmp, "const")
        out = self.tmp / "cli_report.json"
        rc = cli_main(["analyze", str(ds), "--out", str(out), "--measure-rss"])
        self.assertEqual(rc, 0)
        report = json.loads(out.read_text(encoding="utf-8"))
        self.assertIn("process", report)
        self.assertLess(report["process"]["peak_rss_mib"], 96)


if __name__ == "__main__":
    unittest.main()
