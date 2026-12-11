"""命令行：python -m regcheck.cli run --manifest samples/ghost/manifest.json \
        --out reports/ghost

给下一班的交接产物：<name>_report.jsonl（每色标完整候选）、
<name>_candidates.csv（每候选一行）、<name>_marks.csv（每色标一行）、
<name>_summary.json（状态计数）。
"""
from __future__ import annotations

import argparse
import json
import resource
import sys
import time
from pathlib import Path

from .runner import run_manifest, write_report_bundle, summarize
from . import version


def _max_rss_mib() -> float:
    ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS/BSD 的 ru_maxrss 单位是字节；Linux 是 KiB。
    if sys.platform == "darwin":
        return ru / (1024 * 1024)
    return ru / 1024.0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="色标套准核对（C++ 核心）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_run = sub.add_parser("run", help="按 manifest 跑完整轮核对")
    p_run.add_argument("--manifest", required=True, help="manifest.json 路径")
    p_run.add_argument("--out", default="reports", help="报告输出目录")
    p_run.add_argument("--name", default="registration", help="报告文件名前缀")
    p_run.add_argument("--threads", type=int, default=None)
    p_run.add_argument("--no-mirror-normalize", action="store_true",
                       help="不把 rtl 卷镜像换回纸面方向（按读入方向直接核对）")
    p_run.add_argument("--progress", action="store_true")

    p_ver = sub.add_parser("version", help="打印核心版本")

    args = ap.parse_args(argv)
    if args.cmd == "version":
        print(version())
        return 0

    t0 = time.perf_counter()
    reports, elapsed = run_manifest(
        args.manifest,
        normalize_mirror=not args.no_mirror_normalize,
        threads=args.threads,
        progress=args.progress,
    )
    paths = write_report_bundle(reports, args.out, name=args.name)
    wall = time.perf_counter() - t0
    summary = summarize(reports)
    rss = _max_rss_mib()
    print(json.dumps({
        "core_version": version(),
        "marks": summary["marks"],
        "by_status": summary["by_status"],
        "problem_marks": summary["problem_marks"],
        "check_seconds": round(elapsed, 4),
        "wall_seconds_with_write": round(wall, 4),
        "peak_rss_mib": round(rss, 1),
        "outputs": {k: str(v) for k, v in paths.items()},
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
