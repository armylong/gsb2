"""测试共用的小工具。"""

import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from falseaudit.engine import analyze_tables  # noqa: E402
from falseaudit.simulate import make_curated_tables  # noqa: E402


def run_curated(outdir=None):
    return analyze_tables(make_curated_tables(), outdir=outdir)


def shift_row(report, shift_id):
    for s in report["shifts"]:
        if s["shift_id"] == shift_id:
            return s
    raise KeyError(shift_id)


def cell_row(report, shift_id, station_id, condition):
    for c in report["condition_cells"]:
        if (c["shift_id"] == shift_id and c["station_id"] == station_id
                and c["condition"] == condition):
            return c
    raise KeyError((shift_id, station_id, condition))


def canonical(report, drop_meta_counts=True):
    """把报告转成可比较的规范结构 (去掉路径/输入行数等易变字段)。"""
    r = json_safe(report)
    meta = r.get("meta", {})
    meta.pop("input_counts", None)
    meta.pop("dispute_csv", None)
    meta.pop("audit_csv", None)
    meta.pop("strata_csv", None)
    r.pop("output_files", None)
    r["disputes"].pop("csv", None)
    return r


def json_safe(obj):
    import json
    return json.loads(json.dumps(obj, ensure_ascii=False, allow_nan=False, sort_keys=True))
