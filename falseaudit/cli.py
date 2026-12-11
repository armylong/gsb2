"""命令行入口:

    python3 -m falseaudit analyze --config example.json --out out/
    python3 -m falseaudit analyze --shifts shifts.csv --running running.csv \
        --alarms alarms.csv --rounds rounds.csv --segments segments.csv \
        --reviews reviews.csv [--conditions conditions.csv] --out out/
    python3 -m falseaudit simulate --kind curated --out examples/demo_data
    python3 -m falseaudit demo --out examples/demo
    python3 -m falseaudit mc [--reps 1000]
    python3 -m falseaudit bench [--alarms 1000000] [--segments 20000]
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from typing import Any, Dict, List, Optional

from .engine import AnalyzeError, analyze_files
from .report import write_json, write_text_report
from .schema import InputError, write_csv
from .simulate import TABLE_NAMES, make_curated_tables

CSV_HEADERS: Dict[str, List[str]] = {
    "shifts": ["shift_id", "start", "end"],
    "running": ["station_id", "start", "end"],
    "conditions": ["station_id", "start", "end", "condition"],
    "alarms": ["alarm_id", "station_id", "start", "end", "condition"],
    "rounds": ["round_id", "shift_id", "station_id", "scope_start", "scope_end", "probability"],
    "segments": ["segment_id", "round_id", "station_id", "start", "end"],
    "reviews": ["segment_id", "alarm_id", "reviewer_id", "verdict"],
}

PATH_ARGS = {
    "shifts": "--shifts", "running": "--running", "conditions": "--conditions",
    "alarms": "--alarms", "rounds": "--rounds", "segments": "--segments",
    "reviews": "--reviews",
}

REQUIRED_FOR_ANALYZE = ("running", "alarms", "segments", "reviews")


def _write_table_csv(out_dir: str, table: str, rows: List[Dict[str, Any]]) -> str:
    path = os.path.join(out_dir, f"{table}.csv")
    header = CSV_HEADERS[table]
    write_csv(path, header, ([r.get(k, "") for k in header] for r in rows))
    return path


def _cmd_simulate(args: argparse.Namespace) -> int:
    if args.kind != "curated":
        raise SystemExit(f"目前 simulate 只支持 --kind curated (随机千次验证用 `python3 -m falseaudit mc`)")
    os.makedirs(args.out, exist_ok=True)
    tables = make_curated_tables()
    for name in TABLE_NAMES:
        _write_table_csv(args.out, name, tables[name])
    print(f"手工精算小样已写出到 {args.out}/: " +
          ", ".join(f"{n}.csv({len(tables[n])}行)" for n in TABLE_NAMES))
    print(f"下一步: python3 -m falseaudit analyze --config {os.path.join(args.out, 'config.json')} "
          f"--out {os.path.join(args.out, 'report')}")
    config = {n: os.path.abspath(os.path.join(args.out, f"{n}.csv")) for n in TABLE_NAMES}
    with open(os.path.join(args.out, "config.json"), "w", encoding="utf-8") as fh:
        json.dump(config, fh, ensure_ascii=False, indent=2)
    return 0


def _cmd_demo(args: argparse.Namespace) -> int:
    data_dir = os.path.join(args.out, "data")
    report_dir = os.path.join(args.out, "report")
    os.makedirs(data_dir, exist_ok=True)
    tables = make_curated_tables()
    paths = {}
    for name in TABLE_NAMES:
        paths[name] = _write_table_csv(data_dir, name, tables[name])
    report = analyze_files(paths, outdir=report_dir, confidence=args.confidence)
    write_json(report, os.path.join(report_dir, "report.json"))
    write_text_report(report, os.path.join(report_dir, "report.txt"))
    # 随示例附一份可直接复用的 config (相对 config 所在目录解析, 可移植)
    with open(os.path.join(args.out, "config.json"), "w", encoding="utf-8") as fh:
        json.dump({name: os.path.join("data", f"{name}.csv") for name in TABLE_NAMES
                   if name in paths}, fh, ensure_ascii=False, indent=2)
    line = report["line"]
    print(f"示例完成: {args.out}/report/report.txt")
    print(f"全线误报时长率 {line['false_time_rate'] * 100:.4f}% "
          f"(95%CI {line['false_time_rate_ci95']['low'] * 100:.4f}%"
          f"-{line['false_time_rate_ci95']['high'] * 100:.4f}%); "
          f"误报时长 {line['false_duration_hat_seconds']:.0f}s; "
          f"争议 {line['dispute_alarm_count']} 条/{line['dispute_seconds']:.0f}s; "
          f"未覆盖单元格 {len(report['coverage_gaps'])} 个")
    return 0


def _resolve_paths(args: argparse.Namespace) -> Dict[str, str]:
    paths: Dict[str, str] = {}
    if args.config:
        with open(args.config, encoding="utf-8") as fh:
            cfg = json.load(fh)
        # 兼容 bench 生成的 {"paths": {表名: 路径}, ...} 嵌套配置
        if isinstance(cfg.get("paths"), dict):
            cfg = cfg["paths"]
        for name in TABLE_NAMES:
            if cfg.get(name):
                p = cfg[name]
                if not os.path.isabs(p):
                    p = os.path.join(os.path.dirname(os.path.abspath(args.config)), p)
                paths[name] = p
    for name, flag in PATH_ARGS.items():
        val = getattr(args, name, None)
        if val:
            paths[name] = val
    missing = [n for n in REQUIRED_FOR_ANALYZE if not paths.get(n)]
    if missing:
        raise InputError("analyze 缺少必需输入: " + ", ".join(missing) +
                         " (可用 --config 或对应 --xxx 参数)")
    return paths


def _cmd_analyze(args: argparse.Namespace) -> int:
    paths = _resolve_paths(args)
    outdir = args.out or os.path.join(os.getcwd(), "falseaudit_report")
    report = analyze_files(paths, outdir=outdir, confidence=args.confidence)
    write_json(report, os.path.join(outdir, "report.json"))
    write_text_report(report, os.path.join(outdir, "report.txt"))
    line = report["line"]
    print(f"报告已写出: {os.path.join(outdir, 'report.txt')} / report.json")
    if line["false_time_rate"] is not None and line["false_time_rate_ci95"]:
        ci = line["false_time_rate_ci95"]
        print(f"全线误报时长率 {line['false_time_rate'] * 100:.4f}%  "
              f"95%CI [{ci['low'] * 100:.4f}%, {ci['high'] * 100:.4f}%]  "
              f"误报时长估计 {line['false_duration_hat_seconds']:.1f}s / "
              f"生产 {line['production_seconds']:,.0f}s")
    else:
        print(f"全线没有可用的复核证据, 误报率不可估计; 见报告中的未覆盖工况与识别界 "
              f"(生产 {line['production_seconds']:,.0f}s)")
    print(f"班次 {len(report['shifts'])} 个; 工况 {len(report['conditions'])} 类; "
          f"争议 {line['dispute_alarm_count']} 条/{line['dispute_seconds']:.0f}s; "
          f"未覆盖/未观测单元格 {len(report['coverage_gaps'])} 个")
    for w in report["meta"]["warnings"]:
        print(f"  ! {w}", file=sys.stderr)
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="falseaudit",
                               description="探头误报抽查的生产时间口径校正工具")
    sub = p.add_subparsers(dest="command", required=True)

    pa = sub.add_parser("analyze", help="对 CSV 输入做复核校正分析")
    pa.add_argument("--config", help="JSON 配置, 键为表名, 值为 CSV 路径")
    for name, flag in PATH_ARGS.items():
        pa.add_argument(f"--{name.replace('_', '-')}", dest=name, help=f"{name}.csv 路径")
    pa.add_argument("--out", default=None, help="输出目录 (默认 ./falseaudit_report)")
    pa.add_argument("--confidence", type=float, default=0.95)
    pa.set_defaults(func=_cmd_analyze)

    ps = sub.add_parser("simulate", help="生成合成小样数据")
    ps.add_argument("--kind", choices=["curated"], default="curated")
    ps.add_argument("--out", default=os.path.join("examples", "demo_data"))
    ps.set_defaults(func=_cmd_simulate)

    pd = sub.add_parser("demo", help="生成手工精算小样并直接分析")
    pd.add_argument("--out", default=os.path.join("examples", "demo"))
    pd.add_argument("--confidence", type=float, default=0.95)
    pd.set_defaults(func=_cmd_demo)

    pm = sub.add_parser("mc", help="1000 次已知真值蒙特卡洛验收")
    pm.add_argument("--reps", type=int, default=1000)
    pm.add_argument("--seed", type=int, default=71129)
    pm.add_argument("--confidence", type=float, default=0.95)
    pm.add_argument("--out", default=os.path.join("report", "mc_1000.json"))
    pm.set_defaults(func=_cmd_mc)

    pb = sub.add_parser("bench", help="百万报警规模/内存基准")
    pb.add_argument("--out", default=os.path.join("tmp", "bench"))
    pb.add_argument("--alarms", type=int, default=1_000_000)
    pb.add_argument("--segments", type=int, default=20_000)
    pb.add_argument("--seed", type=int, default=20261212)
    pb.add_argument("--reuse", action="store_true")
    pb.set_defaults(func=_cmd_bench)
    return p


def _cmd_mc(args: argparse.Namespace) -> int:
    from .mc import main as mc_main
    return mc_main([ "--reps", str(args.reps), "--seed", str(args.seed),
                     "--confidence", str(args.confidence), "--out", args.out ])


def _cmd_bench(args: argparse.Namespace) -> int:
    from .bench import main as bench_main
    argv = ["--out", args.out, "--alarms", str(args.alarms),
            "--segments", str(args.segments), "--seed", str(args.seed)]
    if args.reuse:
        argv.append("--reuse")
    return bench_main(argv)


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except (InputError, AnalyzeError, sqlite3.Error) as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
