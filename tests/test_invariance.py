import copy
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from support import canonical  # noqa: E402
from falseaudit.engine import analyze_tables  # noqa: E402
from falseaudit.simulate import make_curated_tables  # noqa: E402


def _split_intervals(rows, n=3):
    out = []
    for r in rows:
        s, e = r["start"], r["end"]
        # 测试里直接用秒数值 (curated 表是 ISO 字符串, 这里统一解析)
        from falseaudit.timeutil import parse_time
        s, e = parse_time(s), parse_time(e)
        if n <= 1:
            out.append(dict(r)); continue
        bounds = [s + (e - s) * i / n for i in range(n + 1)]
        for i in range(n):
            nr = dict(r)
            # 写回数字秒, rows_from_dicts 同样接受
            nr["start"], nr["end"] = bounds[i], bounds[i + 1]
            out.append(nr)
    return out


def _merge_touching(rows, key_label=None):
    """把同 (station[,condition]) 且首尾相接的区间合并。"""
    groups = {}
    order = []
    for r in rows:
        k = (r["station_id"], r.get(key_label)) if key_label else (r["station_id"],)
        if k not in groups:
            groups[k] = []; order.append(k)
        groups[k].append(r)
    out = []
    from falseaudit.timeutil import parse_time
    for k in order:
        rs = sorted(groups[k], key=lambda r: parse_time(r["start"]))
        cur = None
        for r in rs:
            s, e = parse_time(r["start"]), parse_time(r["end"])
            if cur is None:
                cur = dict(r); cur["_s"], cur["_e"] = s, e
            elif s <= cur["_e"] + 1e-9 and (key_label is None or r.get(key_label) == cur.get(key_label)):
                cur["_e"] = max(cur["_e"], e)
            else:
                cur["start"], cur["end"] = cur["_s"], cur["_e"]
                out.append({kk: vv for kk, vv in cur.items() if not kk.startswith("_")})
                cur = dict(r); cur["_s"], cur["_e"] = s, e
        if cur is not None:
            cur["start"], cur["end"] = cur["_s"], cur["_e"]
            out.append({kk: vv for kk, vv in cur.items() if not kk.startswith("_")})
    return out


def _assert_close(a, b, path=""):
    if isinstance(a, float) or isinstance(b, float):
        assert isinstance(b, float), path
        assert abs(a - b) <= max(1e-9, abs(a) * 1e-12), f"float diff at {path}: {a} != {b}"
    elif isinstance(a, dict):
        assert set(a.keys()) == set(b.keys()), f"keys at {path}"
        for k in a:
            _assert_close(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list):
        assert len(a) == len(b), f"list len at {path}"
        for i, (x, y) in enumerate(zip(a, b)):
            _assert_close(x, y, f"{path}[{i}]")
    else:
        assert a == b, f"value at {path}: {a!r} != {b!r}"


class TestSplitMergeAndOrderInvariance(unittest.TestCase):
    def test_split_running_and_conditions(self):
        base = make_curated_tables()
        r0 = analyze_tables(base)
        variant = copy.deepcopy(base)
        variant["running"] = _split_intervals(base["running"], 3)
        variant["conditions"] = _split_intervals(base["conditions"], 2)
        r1 = analyze_tables(variant)
        _assert_close(canonical(r0), canonical(r1))

    def test_merge_adjacent_periods(self):
        base = make_curated_tables()
        r0 = analyze_tables(base)
        variant = copy.deepcopy(base)
        variant["running"] = _merge_touching(base["running"])
        variant["conditions"] = _merge_touching(base["conditions"], key_label="condition")
        r1 = analyze_tables(variant)
        _assert_close(canonical(r0), canonical(r1))

    def test_row_shuffle_order_independent(self):
        base = make_curated_tables()
        r0 = analyze_tables(base)
        rng = random.Random(20261212)
        variant = copy.deepcopy(base)
        for name in variant:
            rng.shuffle(variant[name])
        r1 = analyze_tables(variant)
        _assert_close(canonical(r0), canonical(r1))

    def test_split_half_then_merge_gives_same_line(self):
        # 任意切分运行时段, 全线数字不变 (直接核对关键指标)
        base = make_curated_tables()
        variant = copy.deepcopy(base)
        variant["running"] = _split_intervals(base["running"], 7)
        r = analyze_tables(variant)
        line = r["line"]
        self.assertAlmostEqual(line["production_seconds"], 169200)
        self.assertAlmostEqual(line["false_duration_hat_seconds"], 520)
        self.assertAlmostEqual(line["dispute_seconds"], 90)


if __name__ == "__main__":
    unittest.main()
