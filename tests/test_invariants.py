"""需求 2/3/4 的行为不变量测试：分片合并、四类扰动、极端权重主导。"""

import math
import random
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from calcheck.analyze import CheckState, analyze_file, finalize_report  # noqa: E402
from calcheck.ingest import iter_records  # noqa: E402
from tests.helpers import assert_close  # noqa: E402

HEADER = "station,time,baseline,x,y,weight,id"


def write_csv(path: Path, lines):
    path.write_text(HEADER + "\n" + "\n".join(lines) + "\n", encoding="utf-8")


def run_state(lines, **kw):
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "d.csv"
        write_csv(p, lines)
        return analyze_file(str(p), **kw)


class PerturbationTest(unittest.TestCase):
    BASE_LINES = [
        "A,t1,10.0,10.10,10.20,1,r1",
        "A,t2,10.0,10.20,10.10,2,r2",
        "A,t3,10.0,9.90,9.90,1,r3",
        "B,t1,0.01,0.0101,0.0102,1,r4",
        "B,t2,0.01,0.0102,0.0101,1,r5",
        "B,t3,0.01,0.0099,0.0099,1,r6",
    ]

    def test_baseline_raise_shifts_bias_but_not_correlation(self):
        """基准整体 +C：绝对偏差相关不变；x-b 的带符号偏差恰好 -C。"""
        base = run_state(self.BASE_LINES)
        rep0 = finalize_report(base)
        c0 = rep0["correlation"]
        bias0 = rep0["errors"]["x_vs_baseline"]["bias"]

        shifted = []
        for ln in self.BASE_LINES:
            parts = ln.split(",")
            parts[2] = f"{float(parts[2]) + 50.0:.6f}"
            shifted.append(",".join(parts))
        rep1 = finalize_report(run_state(shifted))
        c1 = rep1["correlation"]
        self.assertAlmostEqual(c1["raw_readings"]["r"], c0["raw_readings"]["r"], places=12)
        self.assertAlmostEqual(c1["absolute_deviation"]["r"],
                               c0["absolute_deviation"]["r"], places=12)
        bias0 = rep0["errors"]["x_vs_baseline"]["bias"]
        rmse0 = rep0["errors"]["x_vs_baseline"]["rmse"]
        self.assertAlmostEqual(rep1["errors"]["x_vs_baseline"]["bias"],
                               bias0 - 50.0, places=9)
        # e' = e - C：RMSE^2 按 (rmse0^2 - 2C*bias0 + C^2) 精确变化
        expected_rmse = math.sqrt(max(0.0, rmse0 * rmse0 - 2 * 50.0 * bias0 + 2500.0))
        self.assertAlmostEqual(rep1["errors"]["x_vs_baseline"]["rmse"],
                               expected_rmse, places=8)

    def test_unit_scale_proportional(self):
        """所有电压量 ×1000（V->mV 类单位换算）：相关全部不变，
        绝对误差 ×1000，相对误差不变。"""
        rep0 = finalize_report(run_state(self.BASE_LINES))
        scaled = []
        for ln in self.BASE_LINES:
            p = ln.split(",")
            for i in (2, 3, 4):
                p[i] = f"{float(p[i]) * 1000.0:.10g}"
            scaled.append(",".join(p))
        rep1 = finalize_report(run_state(scaled))
        for key in ("raw_readings", "absolute_deviation", "relative_deviation"):
            r0 = rep0["correlation"][key]["r"]
            r1 = rep1["correlation"][key]["r"]
            self.assertIsNotNone(r0)
            assert_close(self, r1, r0, rel=1e-12, abs_tol=1e-12, msg=key)
        assert_close(self, rep1["errors"]["x_vs_baseline"]["rmse"],
                     rep0["errors"]["x_vs_baseline"]["rmse"] * 1000.0, rel=1e-10)
        assert_close(self, rep1["errors"]["relative_x"]["rmse"],
                     rep0["errors"]["relative_x"]["rmse"], rel=1e-12)
        self.assertEqual(rep1["counts"]["valid_records"],
                         rep0["counts"]["valid_records"])

    def test_constant_pairs_reported_undefined(self):
        lines = ["A,t1,1.0,5.0,5.0,1,c1", "A,t2,1.0,5.0,5.0,1,c2",
                 "A,t3,1.0,5.0,5.0,2,c3"]
        rep = finalize_report(run_state(lines))
        for key in ("raw_readings", "absolute_deviation", "relative_deviation"):
            block = rep["correlation"][key]
            self.assertIsNone(block["r"], key)
            self.assertEqual(block["status"], "undefined")
        self.assertEqual(rep["errors"]["pair_disagreement"]["rmse"], 0.0)
        self.assertTrue(any("无法计算" in w for w in rep["warnings"]))

    def test_one_sided_missing_counts_and_pair_stats(self):
        lines = [
            "A,t1,10,1,2,1,m1",
            "A,t2,10,2,,1,m2",      # y 缺
            "A,t3,10,,4,1,m3",      # x 缺
            "A,t4,10,4,5,1,m4",
        ]
        st = run_state(lines)
        rep = finalize_report(st)
        c = rep["counts"]
        self.assertEqual(c["data_rows"], 4)
        self.assertEqual(c["missing_y"], 1)
        self.assertEqual(c["missing_x"], 1)
        self.assertEqual(c["paired_complete"], 2)
        self.assertEqual(c["valid_records"], 2)
        # 仅有的两个完整点 (1,2),(4,5) 严格共线，r=1
        self.assertAlmostEqual(rep["correlation"]["raw_readings"]["r"], 1.0, places=12)


class FragmentationTest(unittest.TestCase):
    def test_random_line_chunks_and_order_match_unified(self):
        rng = random.Random(2026)
        lines = [
            f"S{i % 5},2026-12-11T08:{i // 60:02d}:{i % 60:02d},"
            f"{10 ** ((i % 7) - 3):.6g},{1.0 + rng.gauss(0, 0.02):.6f},"
            f"{1.0 + rng.gauss(0, 0.02):.6f},{1 + (i % 4)},{i}"
            for i in range(3000)
        ]
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            whole = td / "whole.csv"
            write_csv(whole, lines)
            unified = analyze_file(str(whole))
            rep_u = finalize_report(unified)

            # 随机切点（按行），每片带表头
            cuts = sorted(rng.sample(range(1, len(lines)), 12))
            bounds = [0] + cuts + [len(lines)]
            parts = []
            for k in range(len(bounds) - 1):
                chunk = lines[bounds[k]:bounds[k + 1]]
                p = td / f"part{k}.csv"
                write_csv(p, chunk)
                parts.append(analyze_file(str(p)))

            orders = [list(range(len(parts))),
                      list(reversed(range(len(parts))))]
            shuffled = list(range(len(parts)))
            rng.shuffle(shuffled)
            orders.append(shuffled)
            for order in orders:
                self.assertEqual(sorted(order), list(range(len(parts))))
                merged = CheckState()
                for idx in order:
                    merged.merge(parts[idx])
                rep_m = finalize_report(merged)
                self.assertEqual(rep_m["counts"]["valid_records"],
                                 rep_u["counts"]["valid_records"])
                self.assertEqual(rep_m["counts"]["data_rows"],
                                 rep_u["counts"]["data_rows"])
                for key in ("raw_readings", "absolute_deviation",
                            "relative_deviation"):
                    ru = rep_u["correlation"][key]["r"]
                    rm = rep_m["correlation"][key]["r"]
                    self.assertIsNotNone(ru, key)
                    assert_close(self, rm, ru, rel=1e-10, abs_tol=1e-10,
                                 msg=f"order {order} key {key}")
                for ek in ("relative_x", "relative_y", "pair_disagreement"):
                    eu = rep_u["errors"][ek]["rmse"]
                    em = rep_m["errors"][ek]["rmse"]
                    if eu is not None and em is not None:
                        assert_close(self, em, eu, rel=1e-10, abs_tol=1e-12, msg=ek)

    def test_cli_split_merge_end_to_end(self):
        """通过真实 CLI 把文件切片、分别出包、乱序 merge，比对统一包。"""
        sample = ROOT / "samples" / "fixed_small.csv"
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            full_bundle = td / "full.json"
            env = {"PYTHONPATH": str(ROOT), "PATH": "/usr/bin:/bin"}
            cmd_full = [sys.executable, "-m", "calcheck", "check",
                        str(sample), "--json", str(full_bundle)]
            r = subprocess.run(cmd_full, cwd=str(ROOT), env=env,
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)

            text = sample.read_text(encoding="utf-8").splitlines()
            header, body = text[0], text[1:]
            cuts = [4, 9, 13]
            chunk_paths = []
            bounds = [0] + cuts + [len(body)]
            for k in range(len(bounds) - 1):
                cp = td / f"chunk{k}.csv"
                cp.write_text(header + "\n" + "\n".join(body[bounds[k]:bounds[k + 1]]) + "\n",
                              encoding="utf-8")
                bp = td / f"p{k}.json"
                rr = subprocess.run(
                    [sys.executable, "-m", "calcheck", "check", str(cp),
                     "--json", str(bp)], cwd=str(ROOT), env=env,
                    capture_output=True, text=True)
                self.assertEqual(rr.returncode, 0, rr.stderr)
                chunk_paths.append(bp)

            merged_out = td / "merged.json"
            rr = subprocess.run(
                [sys.executable, "-m", "calcheck", "merge",
                 str(chunk_paths[3]), str(chunk_paths[1]),
                 str(chunk_paths[0]), str(chunk_paths[2]),
                 "--json", str(merged_out)],
                cwd=str(ROOT), env=env, capture_output=True, text=True)
            self.assertEqual(rr.returncode, 0, rr.stderr)

            import json
            full = json.loads(full_bundle.read_text())["report"]
            merged = json.loads(merged_out.read_text())["report"]
            self.assertEqual(merged["counts"]["valid_records"],
                             full["counts"]["valid_records"])
            for key in ("raw_readings", "absolute_deviation", "relative_deviation"):
                self.assertAlmostEqual(
                    merged["correlation"][key]["r"],
                    full["correlation"][key]["r"], places=10, msg=key)


class ExtremeWeightTest(unittest.TestCase):
    def test_single_dominant_sample_explicitly_flagged(self):
        lines = ["X,t1,1.0,1.001,1.002,1000000000000,BIG"]
        rng = random.Random(3)
        for i in range(2000):
            lines.append(
                f"X,t{i+2},1.0,{1 + rng.gauss(0, 1e-3):.8f},"
                f"{1 + rng.gauss(0, 1e-3):.8f},1,W{i}")
        rep = finalize_report(run_state(lines))
        d = rep["dominance"]
        self.assertTrue(d["flag"])
        self.assertEqual(d["level"], "critical")
        self.assertGreater(d["max_share"], 0.999)
        self.assertLess(d["ess"], 1.01)
        self.assertEqual(d["max_record_id"], "BIG")
        self.assertIn("几乎全部信息", d["message"])
        self.assertTrue(any("单样本极端主导" in w for w in rep["warnings"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
