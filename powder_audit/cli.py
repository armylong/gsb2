"""命令行入口。

子命令:
    generate   生成场景真值数据或 200 万行基准
    analyze    对本地数据集执行分析并写出 JSON 报告（可附带 Markdown 摘要）
    reference 调用独立高精度参考工具（薄封装，便于统一入口）
    verify     运行全部验收检查（不变量 / 拆合一致 / 精度 / 三场景 / 内存）

示例:
    python3 -m powder_audit.cli generate scenarios --out data/scenarios
    python3 -m powder_audit.cli analyze data/scenarios/case_temp_most_independent \
        --out verification/case3_report.json --markdown verification/case3_report.md
    python3 -m powder_audit.cli verify --full
"""

from __future__ import annotations

import argparse
import json
import resource
import sys
import time
from pathlib import Path
from typing import Optional, Sequence

from . import __version__
from .generate import (
    SCENARIO_KINDS,
    generate_benchmark,
    generate_scenarios,
)
from .pipeline import analyze_path


def _cmd_generate(args: argparse.Namespace) -> int:
    out = Path(args.out)
    if args.kind == "scenarios":
        generate_scenarios(out)
    elif args.kind == "benchmark":
        generate_benchmark(out, rows=args.rows, n_recipes=args.recipes,
                            num_reports=args.reports)
    elif args.kind == "all":
        generate_scenarios(out / "scenarios")
        generate_benchmark(out / "benchmark_2m", rows=args.rows,
                           n_recipes=args.recipes, num_reports=args.reports)
    else:
        raise SystemExit(f"未知生成类型: {args.kind}")
    return 0


def _rss_mib() -> float:
    # macOS 上 ru_maxrss 单位为字节，Linux 上为 KiB；用已知基线量级自适应。
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return raw / (1024 * 1024)
    return raw / 1024.0


def _render_markdown(report: dict) -> str:
    lines = ["# 粉末配料分析报告", ""]
    c = report["counts"]
    lines += [
        f"- 输入: `{report['input']['path']}`",
        f"- 班报文件数: {c['files']}；读取行数: {c['rows_read']}；"
        f"有效样本: {c['valid']}；无效: {c['invalid']}（{c['invalid_reasons']}）",
        f"- 配方数: {c['n_recipes']}；班报数: {c['n_reports']}；班次: {c['n_shifts']}",
        f"- 耗时: {report['timing_seconds']}s",
        "",
        "## 各配方结果",
        "",
        "| 配方 | 有效n | 总权重kg | A均值 | A波动 | B均值 | B波动 | r(A,B\\|T) | 判定 | r(H,偏差\\|T) | 判定 |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---|",
    ]
    for rid, r in report["by_recipe"].items():
        ch = r["channels"]
        wp = r["total_weight"]
        sp = r["relationships"]["scale_pair_after_temperature"]
        hd = r["relationships"]["humidity_drop_after_temperature"]
        lines.append(
            f"| {rid} | {r['n_valid']} | {wp['total_engineering_hp'][:12]} | "
            f"{ch['reading_a']['mean_engineering_hp'][:10]} | {ch['reading_a']['std_engineering_hp'][:10]} | "
            f"{ch['reading_b']['mean_engineering_hp'][:10]} | {ch['reading_b']['std_engineering_hp'][:10]} | "
            f"{sp['r_hp'] if sp['r_hp'] is not None else 'NA'} | {sp['verdict']} | "
            f"{hd['r_hp'] if hd['r_hp'] is not None else 'NA'} | {hd['verdict']} |"
        )
    p = report["within_recipe_pooled"]["relationships"]
    lines += [
        "",
        "## 组内合并（控制配方与温度）",
        "",
        f"- r(读数A, 读数B | 温度) = {p['scale_pair_after_temperature']['r_hp']} "
        f"→ **{p['scale_pair_after_temperature']['verdict']}**；"
        f"原始 r = {p['scale_pair_after_temperature']['r_raw_hp']}",
        f"- r(湿度, 落料偏差 | 温度) = {p['humidity_drop_after_temperature']['r_hp']} "
        f"→ **{p['humidity_drop_after_temperature']['verdict']}**；"
        f"原始 r = {p['humidity_drop_after_temperature']['r_raw_hp']}",
        f"- 组内总权重 kg = {report['within_recipe_pooled']['grand_total_weight_kg_hp']}",
        "",
    ]
    return "\n".join(lines)


def _cmd_analyze(args: argparse.Namespace) -> int:
    t0 = time.perf_counter()
    report = analyze_path(
        args.input,
        recipe_filter=args.recipe or None,
        shift_filter=args.shift or None,
        report_filter=args.report or None,
    )
    if args.measure_rss:
        report["process"] = {
            "peak_rss_mib": round(_rss_mib(), 3),
            "peak_rss_raw": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            "platform": sys.platform,
            "wall_seconds_including_startup": round(time.perf_counter() - t0, 3),
        }
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text, encoding="utf-8")
        print(f"[analyze] 报告已写入 {out}（有效 {report['counts']['valid']} 行, "
              f"{report['counts']['n_recipes']} 配方, {report['timing_seconds']}s）")
    else:
        print(text)
    if args.markdown:
        md = Path(args.markdown)
        md.parent.mkdir(parents=True, exist_ok=True)
        md.write_text(_render_markdown(report), encoding="utf-8")
        print(f"[analyze] Markdown 摘要已写入 {md}")
    if args.measure_rss:
        print(f"[analyze] 进程峰值 RSS ≈ {report['process']['peak_rss_mib']} MiB",
              file=sys.stderr)
    return 0


def _cmd_reference(args: argparse.Namespace) -> int:
    # 直接转调独立脚本，保证参考实现不经过包代码。
    import subprocess
    root = Path(__file__).resolve().parents[1]
    script = root / "tools" / "highprec_reference.py"
    cmd = [sys.executable, "-I", str(script), args.dataset, "--out", args.out]
    return subprocess.call(cmd, cwd=str(root))


def _cmd_verify(args: argparse.Namespace) -> int:
    from .verify import run_verification
    report = run_verification(
        repo_root=Path(__file__).resolve().parents[1],
        full=args.full,
        keep_benchmark=args.keep_benchmark,
    )
    out = Path(args.out) if args.out else Path(
        Path(__file__).resolve().parents[1] / "verification" / "acceptance_report.json"
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[verify] 验收报告: {out}")
    print(f"[verify] {'全部通过 ✅' if report['ok'] else '存在失败 ❌'} "
          f"({sum(1 for c in report['checks'] if c['ok'])}/{len(report['checks'])} checks)")
    return 0 if report["ok"] else 1


def _cmd_report(args: argparse.Namespace) -> int:
    from .report_md import build_report
    repo = Path(__file__).resolve().parents[1]
    md = build_report(repo)
    out = Path(args.out) if args.out else repo / "REPORT.md"
    out.write_text(md, encoding="utf-8")
    print(f"[report] 已生成 {out} ({len(md)} 字符)")
    return 0


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="powder_audit",
                                description="粉末配料班报：温度剔除偏相关与尺度不变量分析")
    ap.add_argument("--version", action="version", version=__version__)
    sub = ap.add_subparsers(dest="command", required=True)

    g = sub.add_parser("generate", help="生成确定性本地记录")
    gsub = g.add_subparsers(dest="kind", required=True)
    for kind in ("scenarios", "benchmark", "all"):
        p = gsub.add_parser(kind)
        p.add_argument("--out", default="data")
        p.add_argument("--rows", type=int, default=2_000_000)
        p.add_argument("--recipes", type=int, default=128)
        p.add_argument("--reports", type=int, default=16)
        p.set_defaults(func=_cmd_generate)

    a = sub.add_parser("analyze", help="分析本地数据集")
    a.add_argument("input")
    a.add_argument("--out", default=None)
    a.add_argument("--markdown", default=None)
    a.add_argument("--recipe", action="append", default=[])
    a.add_argument("--shift", action="append", default=[])
    a.add_argument("--report", action="append", default=[])
    a.add_argument("--measure-rss", action="store_true")
    a.set_defaults(func=_cmd_analyze)

    r = sub.add_parser("reference", help="运行独立高精度参考")
    r.add_argument("dataset")
    r.add_argument("--out", required=True)
    r.set_defaults(func=_cmd_reference)

    v = sub.add_parser("verify", help="运行验收检查")
    v.add_argument("--full", action="store_true", help="包含 200 万行 / 128 配方规模与内存测量")
    v.add_argument("--keep-benchmark", action="store_true", help="验收后保留基准数据")
    v.add_argument("--out", default=None)
    v.set_defaults(func=_cmd_verify)

    rp = sub.add_parser("report", help="依据验收产物生成 REPORT.md")
    rp.add_argument("--out", default=None)
    rp.set_defaults(func=_cmd_report)
    return ap


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
