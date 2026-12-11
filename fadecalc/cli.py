"""命令行入口。

用法：
    python -m fadecalc 输入1.json [输入2.json ...] [--budget N] [--target-rse 0.05] [--json 输出.json]

多个输入文件视为同一实验的分批录入，合并后估计，结果与单批录入一致。
"""

from __future__ import annotations

import argparse
import json
import sys

from .model import merge_configs
from .core import estimate_all
from .report import format_report, results_to_json


def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="fadecalc",
        description="材料房样片失色概率估计（稀有事件重要抽样）")
    ap.add_argument("inputs", nargs="+", help="输入 JSON 文件（可多个，视为分批录入）")
    ap.add_argument("--budget", type=int, default=2_000_000,
                    help="样片判定总预算（默认 2,000,000）")
    ap.add_argument("--target-rse", type=float, default=0.05,
                    help="蒙特卡洛相对标准误差目标（默认 0.05）")
    ap.add_argument("--json", dest="json_out", default=None,
                    help="同时把机器可读结果写入该文件")
    args = ap.parse_args(argv)

    configs = []
    for path in args.inputs:
        with open(path, "r", encoding="utf-8") as fh:
            configs.append(json.load(fh))

    try:
        period, formulas = merge_configs(configs)
    except ValueError as exc:
        print(f"输入错误：{exc}", file=sys.stderr)
        return 2

    results = estimate_all(formulas, period, total_budget=args.budget,
                           target_rse=args.target_rse)
    print(format_report(results, budget=args.budget, target_rse=args.target_rse))
    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            fh.write(results_to_json(results, budget=args.budget,
                                     target_rse=args.target_rse))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
