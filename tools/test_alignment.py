#!/usr/bin/env python3
"""对齐引擎与合成数据的不变量测试（纯 Python，不需要浏览器）。

运行：python3 tools/test_alignment.py
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from climb.alignment import build_alignment, resolve_step_for_frame  # noqa: E402

CATALOG = json.loads((ROOT / "data" / "catalog.json").read_text(encoding="utf-8"))


def route(rid: str) -> dict:
    return next(r for r in CATALOG["routes"] if r["id"] == rid)


class AlignmentInvariants(unittest.TestCase):
    def test_all_pairs_build_and_markers_exact(self):
        for r in CATALOG["routes"]:
            sids = [s["id"] for s in r["sessions"]]
            for i, a in enumerate(sids):
                for b in sids[i + 1:]:
                    al = build_alignment(r, a, b)
                    self.assertGreaterEqual(len(al["common"]), 2, r["id"])
                    self.assertEqual(len(al["steps"]), len({s["i"] for s in al["steps"]}))
                    # 每个共有标记行必须严格落在两侧数据给定的原始帧。
                    for mid in al["common"]:
                        rows = [s for s in al["steps"] if s.get("moveId") == mid and s["kind"] == "marker"]
                        self.assertEqual(len(rows), 1, (r["id"], a, b, mid))
                        row = rows[0]
                        sa = next(s for s in r["sessions"] if s["id"] == a)
                        sb = next(s for s in r["sessions"] if s["id"] == b)
                        self.assertEqual(row["frames"][a], sa["markers"][mid])
                        self.assertEqual(row["frames"][b], sb["markers"][mid])

    def test_frames_monotonic_and_in_range(self):
        for r in CATALOG["routes"]:
            sids = [s["id"] for s in r["sessions"]]
            for i, a in enumerate(sids):
                for b in sids[i + 1:]:
                    al = build_alignment(r, a, b)
                    meta = {s["id"]: s for s in r["sessions"]}
                    for sid in (a, b):
                        seq = [s["frames"][sid] for s in al["steps"] if sid in s.get("frames", {})]
                        self.assertTrue(all(x <= y for x, y in zip(seq, seq[1:])),
                                        f"{r['id']} {sid} 帧号非单调")
                        self.assertTrue(all(0 <= f < meta[sid]["frameCount"] for f in seq))

    def test_rich_route_covers_all_phenomena(self):
        r = route("dawn-eave")
        al = build_alignment(r, "try-1018", "try-1102")
        by_id = {e["id"]: e for e in al["entries"]}
        # C04 被 B 跳过：该动作行 A 有精确帧 58，B 缺失且有原因。
        c04 = al["steps"][by_id["move-C04"]["step"]]
        self.assertEqual(c04["frames"]["try-1018"], 58)
        self.assertNotIn("try-1102", c04["frames"])
        self.assertIn("跳过", c04["missing"]["try-1102"])
        # B 独有绕点片段：B 有帧，A 缺失且原因说明是独有片段。
        beta = al["steps"][by_id["b-beta"]["step"]]
        self.assertEqual(beta["frames"]["try-1102"], 45)
        self.assertNotIn("try-1018", beta["frames"])
        self.assertIn("独有", beta["missing"]["try-1018"])
        # A 的停住区间逐行给出 84..100 的原始帧，同时 B 仍有映射帧（不是缺失）。
        hold_steps = [s for s in al["steps"] if s.get("unitId") == "a-rest-c05"]
        self.assertEqual(hold_steps[0]["frames"]["try-1018"], 84)
        self.assertEqual(hold_steps[-1]["frames"]["try-1018"], 100)
        self.assertTrue(all("try-1102" in s["frames"] for s in hold_steps))
        # B 的长停住在另一个位置（C07 区间）。
        bh = [s for s in al["steps"] if s.get("unitId") == "b-rest-c07"]
        self.assertEqual(bh[0]["frames"]["try-1102"], 116)
        self.assertEqual(bh[-1]["frames"]["try-1102"], 140)
        # A 独有擦粉片段。
        chalk = al["steps"][by_id["a-chalk"]["step"]]
        self.assertEqual(chalk["frames"]["try-1018"], 158)
        self.assertNotIn("try-1102", chalk["frames"])

    def test_entry_steps_point_to_matching_rows(self):
        r = route("dawn-eave")
        for pair in [("try-1018", "try-1102"), ("try-1018", "try-1123"), ("try-1102", "try-1123")]:
            al = build_alignment(r, *pair)
            for e in al["entries"]:
                self.assertGreaterEqual(e["step"], 0)
                self.assertLess(e["step"], len(al["steps"]))
                self.assertEqual(al["steps"][e["step"]]["i"], e["step"])

    def test_resolve_note_frame_roundtrip(self):
        r = route("dawn-eave")
        al = build_alignment(r, "try-1018", "try-1102")
        for sid, f in [("try-1018", 58), ("try-1102", 45), ("try-1102", 140), ("try-1018", 214)]:
            idx = resolve_step_for_frame(al, sid, f)
            self.assertIsNotNone(idx)
            self.assertEqual(al["steps"][idx]["frames"][sid], f)

    def test_pose_tables_match_frame_counts(self):
        for r in CATALOG["routes"]:
            for s in r["sessions"]:
                poses = json.loads((ROOT / "data" / "poses" / f"{s['id']}.json").read_text(encoding="utf-8"))
                self.assertEqual(len(poses), s["frameCount"], s["id"])
                self.assertTrue(all(len(p) == 14 for p in poses), s["id"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
