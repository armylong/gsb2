"""配对关系、列联计数、长/宽表等价、状态落盘与合并测试。"""

import csv
import json
import tempfile
import unittest
from pathlib import Path

from ceramic_review.accum import Accumulator
from ceramic_review.labels import LabelVocab


def _wide_acc():
    acc = Accumulator(["台A", "台B", "台C"])
    # 片1：A退 B合 C合 -> (A,B) cell2=(1,0)；(A,C) cell2；(B,C) cell0
    acc.add_piece("p1", "红", "b1", [1, 0, 0])
    # 片2：全合格
    acc.add_piece("p2", "红", "b1", [0, 0, 0])
    # 片3：A合 B退 C退
    acc.add_piece("p3", "蓝", "b1", [0, 1, 1])
    # 片4：A退 B退 C合
    acc.add_piece("p4", "蓝", "b2", [1, 1, 0])
    return acc


class TestAccumulator(unittest.TestCase):
    def test_pair_cells_preserve_paired_relationship(self):
        acc = _wide_acc()
        ci_red = acc.cidx["红"]
        ci_blue = acc.cidx["蓝"]
        # 对 (台A,台B) 是 pairs[0]
        self.assertEqual(acc.pair_cell(ci_red, 0), (1, 0, 1, 0))  # p1 cell2, p2 cell0
        self.assertEqual(acc.pair_cell(ci_blue, 0), (0, 1, 0, 1))  # p3 cell1(0,1), p4 cell3(1,1)
        # 颜色计数
        self.assertEqual(int(acc.color_n[ci_red]), 2)
        self.assertEqual(int(acc.color_n[ci_blue]), 2)
        # 分歧片分类：p1、p3、p4 有分歧；p2 全合格
        self.assertEqual(int(acc.c_disputed[ci_red]), 1)
        self.assertEqual(int(acc.c_allpass[ci_red]), 1)
        self.assertEqual(int(acc.c_disputed[ci_blue]), 2)
        self.assertEqual(acc.total_pieces, 4)
        self.assertEqual(dict(acc.batch_counts), {"b1": 3, "b2": 1})

    def test_missing_station_pairwise_exclusion(self):
        acc = Accumulator(["A", "B", "C"])
        acc.add_piece("p1", "c", None, [1, None, 0])
        # (A,B) 缺 B 不计；(A,C) cell2；(B,C) 缺 B 不计
        self.assertEqual(acc.pair_cell(0, 0), (0, 0, 0, 0))
        self.assertEqual(acc.pair_cell(0, 1), (0, 0, 1, 0))
        self.assertEqual(acc.pair_cell(0, 2), (0, 0, 0, 0))
        self.assertEqual(int(acc.sc_n[0 * 3 + 1]), 0)  # B 无读数

    def test_long_and_wide_equivalent(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            wide = td / "wide.csv"
            with open(wide, "w", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                w.writerow(["piece_id", "color", "batch", "台A", "台B"])
                w.writerow(["p1", "红", "b", "退回", "合格"])
                w.writerow(["p2", "红", "b", "合格", "退回"])
                w.writerow(["p3", "蓝", "b", "合格", "合格"])
            long = td / "long.csv"
            with open(long, "w", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                w.writerow(["piece_id", "color", "batch", "station", "decision"])
                for pid, color, rows in [
                    ("p1", "红", [("台A", "退回"), ("台B", "合格")]),
                    ("p2", "红", [("台A", "合格"), ("台B", "退回")]),
                    ("p3", "蓝", [("台A", "合格"), ("台B", "合格")]),
                ]:
                    for st, dec in rows:
                        w.writerow([pid, color, "b", st, dec])
            acc_w = Accumulator(["台A", "台B"]).ingest_paths([wide])
            acc_l = Accumulator(["台A", "台B"]).ingest_paths([long])
            self.assertEqual(list(acc_w.pair_counts), list(acc_l.pair_counts))
            self.assertEqual(list(acc_w.color_n), list(acc_l.color_n))
            self.assertEqual(acc_w.total_pieces, 3)
            self.assertEqual(acc_l.total_pieces, 3)

    def test_state_roundtrip_and_merge(self):
        acc = _wide_acc()
        with tempfile.TemporaryDirectory() as td:
            state = Path(td) / "state.json"
            acc.save_state(state)
            restored = Accumulator.load_state(state)
            self.assertEqual(list(restored.pair_counts), list(acc.pair_counts))
            self.assertEqual(restored.stations, acc.stations)
            self.assertEqual(restored.colors, acc.colors)
            self.assertEqual(restored.total_pieces, 4)
            # 合并两个同构累加器
            acc2 = _wide_acc()
            merged = Accumulator(["台A", "台B", "台C"])
            merged.merge(acc)
            merged.merge(acc2)
            self.assertEqual(merged.total_pieces, 8)
            self.assertEqual(int(merged.color_n[0]), 4)

    def test_manual_audit_capture_and_weights_inputs(self):
        vocab = LabelVocab.default()
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            jf = td / "j.csv"
            with open(jf, "w", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                w.writerow(["piece_id", "color", "S1", "S2"])
                w.writerow(["a1", "红", "0", "1"])
                w.writerow(["a2", "红", "0", "0"])
            mf = td / "m.csv"
            with open(mf, "w", encoding="utf-8", newline="") as f:
                w = csv.writer(f)
                w.writerow(["piece_id", "manual_truth", "review_class"])
                w.writerow(["a1", "色差", "争议"])
                w.writerow(["a2", "正常", "普通"])
            acc = Accumulator(["S1", "S2"], vocab=vocab)
            acc.attach_manual(mf)
            acc.ingest_paths([jf])
            self.assertEqual(len(acc.audit), 2)
            by_pid = {a.pid: a for a in acc.audit}
            self.assertEqual(by_pid["a1"].truth, 1)
            self.assertEqual(by_pid["a2"].truth, 0)
            # a1: S1=0(bit0=0), S2=1(bit1=1) -> bits=2
            self.assertEqual(by_pid["a1"].bits, 2)
            self.assertEqual(by_pid["a1"].decision_code(0), 0)
            self.assertEqual(by_pid["a1"].decision_code(1), 1)
            self.assertEqual(by_pid["a1"].rclass, 1)  # disputed


if __name__ == "__main__":
    unittest.main()
