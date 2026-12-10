"""calcheck 命令行入口。

用法示例
--------
    python3 -m calcheck check samples/fixed_small.csv
    python3 -m calcheck check big.csv --json /tmp/bundle.json --measure-memory
    python3 -m calcheck check part1.csv --json p1.json
    python3 -m calcheck check part2.csv --json p2.json
    python3 -m calcheck merge p1.json p2.json --json merged.json
    python3 -m calcheck merge merged.json            # 直接看合并后的文本报告
"""

from __future__ import annotations

import argparse
import csv
import json
import resource
import sys
import tracemalloc
from typing import Any, Dict, List, Optional

from . import __version__
from .analyze import (
    BUNDLE_FORMAT,
    analyze_file,
    finalize_report,
    make_bundle,
    merge_bundles,
)
from .ingest import build_alias_map, detect_columns, normalize_header
from .render import render_text


def _rss_bytes() -> int:
    ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS 的 ru_maxrss 单位是字节；Linux 是 KiB。
    return int(ru) if sys.platform == "darwin" else int(ru) * 1024


def _probe_columns(path: str, fmt: str, delimiter: str) -> Dict[str, str]:
    """返回 canonical -> 实际表头名（仅用于报告展示）。"""
    try:
        if fmt == "jsonl":
            with open(path, "r", encoding="utf-8-sig") as fh:
                for line in fh:
                    if line.strip():
                        obj = json.loads(line)
                        if isinstance(obj, dict):
                            amap = build_alias_map()
                            out: Dict[str, str] = {}
                            for k in obj.keys():
                                canon = amap.get(normalize_header(k))
                                if canon and canon not in out:
                                    out[canon] = str(k)
                            return out
                        break
            return {}
        with open(path, "r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.reader(fh, delimiter=delimiter)
            header = next(reader, [])
        idx = detect_columns(header)
        return {canon: header[i] for canon, i in idx.items()}
    except Exception:
        return {}


def _add_column_args(p: argparse.ArgumentParser) -> None:
    for canon, flag in (
        ("station", "--col-station"),
        ("time", "--col-time"),
        ("base", "--col-base"),
        ("x", "--col-x"),
        ("y", "--col-y"),
        ("weight", "--col-weight"),
        ("id", "--col-id"),
    ):
        p.add_argument(flag, dest=f"col_{canon}", default=None,
                       help=f"指定 {canon} 列的表头名（默认自动识别中英文别名）")


def _overrides(args: argparse.Namespace) -> Optional[Dict[str, str]]:
    ov = {}
    for canon in ("station", "time", "base", "x", "y", "weight", "id"):
        val = getattr(args, f"col_{canon}", None)
        if val:
            ov[canon] = val
    return ov or None


def _write_outputs(bundle: Dict[str, Any], report: Dict[str, Any],
                  json_out: Optional[str], as_json_stdout: bool) -> int:
    if json_out:
        text = json.dumps(bundle, ensure_ascii=False, indent=2, allow_nan=False)
        if json_out == "-":
            sys.stdout.write(text + "\n")
        else:
            with open(json_out, "w", encoding="utf-8") as fh:
                fh.write(text + "\n")
            print(f"已写入核对结果包: {json_out}", file=sys.stderr)
        return 0
    sys.stdout.write(render_text(report))
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    path = args.input
    try:
        import os
        if not os.path.isfile(path):
            print(f"错误: 找不到输入文件 {path}", file=sys.stderr)
            return 2
        fmt = args.format
        if fmt == "auto":
            low = path.lower()
            fmt = "jsonl" if low.endswith((".jsonl", ".ndjson", ".json")) else "csv"
        overrides = _overrides(args)
        columns = _probe_columns(path, fmt, args.delimiter)
        if overrides:
            columns.update({k: v for k, v in overrides.items()})

        mem = None
        if args.measure_memory:
            tracemalloc.start()
        state = analyze_file(
            path, fmt=fmt, overrides=overrides,
            delimiter=args.delimiter, encoding=args.encoding,
            dominant_threshold=args.dominant_threshold,
            track_duplicates=(args.dup == "hash"),
        )
        if args.measure_memory:
            _cur, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            rss = _rss_bytes()
            mem = {
                "tracemalloc_peak_bytes": peak,
                "tracemalloc_peak_mb": round(peak / (1024 * 1024), 3),
                "max_rss_bytes": rss,
                "max_rss_mb": round(rss / (1024 * 1024), 2),
            }
        source = {
            "path": path, "format": fmt, "delimiter": args.delimiter,
            "encoding": args.encoding, "columns": columns,
        }
        report = finalize_report(state, source=source, memory=mem)
        bundle = make_bundle(state, report)
        return _write_outputs(bundle, report, args.json, args.json == "-")
    except FileNotFoundError as exc:
        print(f"错误: 文件不存在: {exc}", file=sys.stderr)
        return 2
    except (UnicodeDecodeError, csv.Error, json.JSONDecodeError) as exc:
        print(f"错误: 输入解析失败: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 3
    except Exception as exc:  # 顶层兜底，给出可诊断信息
        print(f"错误: 核对失败: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 4


def cmd_merge(args: argparse.Namespace) -> int:
    bundles: List[Dict[str, Any]] = []
    for path in args.bundles:
        try:
            with open(path, "r", encoding="utf-8") as fh:
                b = json.load(fh)
        except (OSError, json.JSONDecodeError) as exc:
            print(f"错误: 无法读取结果包 {path}: {exc}", file=sys.stderr)
            return 2
        if b.get("format") != BUNDLE_FORMAT or "state" not in b:
            print(f"错误: {path} 不是 calcheck check 产出的结果包", file=sys.stderr)
            return 2
        bundles.append(b)
    state = merge_bundles(bundles, dominant_threshold=args.dominant_threshold)
    report = finalize_report(
        state,
        source={"merged_from": args.bundles, "format": "bundle-merge"},
    )
    bundle = make_bundle(state, report)
    return _write_outputs(bundle, report, args.json, args.json == "-")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="calcheck",
        description="校准记录核对工具：缺测/重复时间/不同权重的成对读数，"
                    "流式、可分片合并的加权相关与误差核对。",
    )
    parser.add_argument("--version", action="version", version=f"calcheck {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p_check = sub.add_parser("check", help="核对一个 CSV/JSONL 输入文件")
    p_check.add_argument("input", help="输入文件路径（.csv 或 .jsonl/.json）")
    p_check.add_argument("--format", choices=["auto", "csv", "jsonl"], default="auto")
    p_check.add_argument("--delimiter", default=",", help="CSV 分隔符（默认逗号）")
    p_check.add_argument("--encoding", default="auto",
                         help="文件编码，默认自动嗅探（utf-8-sig/utf-8/gb18030）")
    p_check.add_argument("--dup", choices=["hash", "off"], default="hash",
                         help="重复时间键统计方式：紧凑 64 位指纹表（默认）或关闭")
    p_check.add_argument("--dominant-threshold", type=float, default=0.5,
                         help="单样本权重占比超过该值即报告主导（默认 0.5）")
    p_check.add_argument("--json", dest="json", default=None,
                         help="把可合并的结果包写入该 JSON 路径；'-' 表示输出到 stdout")
    p_check.add_argument("--measure-memory", action="store_true",
                         help="在报告中附带 tracemalloc 峰值与进程峰值 RSS")
    _add_column_args(p_check)
    p_check.set_defaults(func=cmd_check)

    p_merge = sub.add_parser("merge", help="合并多个 check 结果包（任意顺序）")
    p_merge.add_argument("bundles", nargs="+", help="check --json 产出的结果包")
    p_merge.add_argument("--dominant-threshold", type=float, default=None)
    p_merge.add_argument("--json", dest="json", default=None,
                         help="合并后的结果包写入路径；'-' 输出到 stdout")
    p_merge.set_defaults(func=cmd_merge)
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
