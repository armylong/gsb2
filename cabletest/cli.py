"""命令行入口：

    python -m cabletest compare 记录1.csv 记录2.csv \
        [--unit kV] [--offset 厂商=偏移 ...] [--reference 等级=参考值 ...] \
        [--json 报告.json]

多份输入文件 = 分次导出的记录，读入时合并（同一试片重复测量按口径去重）。
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Dict, List

from .collector import Collector
from .compare import compare, format_report
from .records import CANONICAL_UNIT, read_records


def _parse_kv_pairs(items: List[str], what: str) -> Dict[str, float]:
    out: Dict[str, float] = {}
    for it in items or []:
        if "=" not in it:
            raise SystemExit(f"--{what} 需要 键=值 形式，得到 {it!r}")
        k, v = it.rsplit("=", 1)
        try:
            out[k] = float(v)
        except ValueError:
            raise SystemExit(f"--{what} 的值必须为数值，得到 {it!r}")
    return out


def main(argv: List[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="cabletest", description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    cp = sub.add_parser("compare", help="合并记录并比对两厂商")
    cp.add_argument("files", nargs="+", help="CSV 或 JSONL 记录文件（可多份，分次导出合并）")
    cp.add_argument("--unit", default=CANONICAL_UNIT, help="记录缺省单位（V/kV/MV），记录含 unit 列时以列为准")
    cp.add_argument("--offset", action="append", default=[], metavar="厂商=偏移",
                    help="仪器零点偏移（读数原始单位），分析前扣除")
    cp.add_argument("--reference", action="append", default=[], metavar="等级=参考值",
                    help="各等级独立参考值，用于方向核对")
    cp.add_argument("--json", dest="json_path", default=None, help="把 JSON 报告写到该路径")
    args = ap.parse_args(argv)

    offsets = _parse_kv_pairs(args.offset, "offset")
    references = _parse_kv_pairs(args.reference, "reference")

    collector = Collector()
    collector.add_all(read_records(args.files, default_unit=args.unit, offsets=offsets))
    groups = collector.finalize()
    rep = compare(groups, references=references or None)

    print(f"读入原始记录 {collector.n_raw} 条；合并后分组 {len(groups)} 个")
    print(format_report(rep))
    if args.json_path:
        with open(args.json_path, "w", encoding="utf-8") as fh:
            json.dump(rep.to_dict(), fh, ensure_ascii=False, indent=2)
        print(f"\nJSON 报告已写入 {args.json_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
