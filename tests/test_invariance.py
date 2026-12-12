"""不变量测试（需求 3）：同一组物理数据
- 更换计量单位（kV <-> V），
- 加上已知仪器零点偏移再还原，
- 合并分次导出的记录，
之后厂商方向与区间换回后不变。
"""

import csv
import os
import random
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from cabletest.collector import Collector
from cabletest.compare import compare
from cabletest.records import read_records


def _make_rows(seed=7, n_per=120):
    """生成两厂商、三等级的确定性数据（canonical kV）。"""
    rng = random.Random(seed)
    rows = []
    for vendor, mean in (("甲", 20.0), ("乙", 21.5)):
        for level in ("1", "2", "3"):
            for i in range(n_per):
                v = rng.expovariate(1.0 / mean)
                censored = v > 30.0
                rows.append({
                    "vendor": vendor,
                    "batch": f"b{i % 5}",
                    "level": level,
                    "specimen": f"s{i}",
                    "value": min(v, 30.0) if censored else v,
                    "censored": "1" if censored else "0",
                    "weight": round(rng.uniform(0.5, 2.0), 3),
                })
    return rows


def _write_csvs(rows, dirpath, n_files, unit=None, transform=None):
    """把记录打乱后分 n_files 份写出。transform 作用于 value。"""
    rows = list(rows)
    random.Random(99).shuffle(rows)
    paths = []
    chunks = [rows[i::n_files] for i in range(n_files)]
    fields = ["vendor", "batch", "level", "specimen", "value", "censored", "weight"]
    if unit:
        fields.append("unit")
    for k, chunk in enumerate(chunks):
        p = os.path.join(dirpath, f"part{k}.csv")
        with open(p, "w", newline="", encoding="utf-8") as fh:
            w = csv.DictWriter(fh, fieldnames=fields)
            w.writeheader()
            for r in chunk:
                r = dict(r)
                if transform:
                    r["value"] = transform(r["value"], r["vendor"])
                if unit:
                    r["unit"] = unit
                w.writerow(r)
        paths.append(p)
    return paths


def _run(paths, unit="kV", offsets=None):
    c = Collector()
    c.add_all(read_records(paths, default_unit=unit, offsets=offsets or {}))
    return compare(c.finalize())


def _pairs(rep):
    out = {}
    for lv in rep.levels:
        for p in lv.pairs:
            out[lv.level] = p
    return out


class TestInvariance(unittest.TestCase):
    def test_unit_offset_splitmerge_invariance(self):
        rows = _make_rows()
        with tempfile.TemporaryDirectory() as d:
            # 基线：kV、无偏移、单文件
            base_paths = _write_csvs(rows, d, 1)
            rep_base = _run(base_paths, unit="kV")

            # 变换：换单位 V（×1000）、每厂商加已知零点偏移（V 单位）、分 4 次导出
            offsets_v = {"甲": 150.0, "乙": -80.0}  # V 单位的零点偏移
            paths = _write_csvs(
                rows, d, 4, unit="V",
                transform=lambda v, vendor: v * 1000.0 + offsets_v[vendor],
            )
            rep_tr = _run(paths, unit="V", offsets=offsets_v)

        base = _pairs(rep_base)
        tr = _pairs(rep_tr)
        self.assertEqual(set(base), set(tr))
        for level in base:
            pb, pt = base[level], tr[level]
            # 厂商方向不变
            self.assertEqual(
                (pb.diff > 0) - (pb.diff < 0),
                (pt.diff > 0) - (pt.diff < 0),
                msg=f"等级 {level} 方向翻转",
            )
            # 差与区间换回后一致（浮点容差）
            self.assertAlmostEqual(pb.diff, pt.diff, places=9)
            self.assertAlmostEqual(pb.diff_ci[0], pt.diff_ci[0], places=9)
            self.assertAlmostEqual(pb.diff_ci[1], pt.diff_ci[1], places=9)

    def test_merge_of_split_exports_equals_single(self):
        rows = _make_rows()
        with tempfile.TemporaryDirectory() as d:
            rep_one = _run(_write_csvs(rows, d, 1))
            rep_many = _run(_write_csvs(rows, d, 5))
        p1, p2 = _pairs(rep_one), _pairs(rep_many)
        for level in p1:
            self.assertAlmostEqual(p1[level].diff, p2[level].diff, places=12)


if __name__ == "__main__":
    unittest.main()
