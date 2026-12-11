#!/usr/bin/env python3
"""run_benchmark.py —— 4 卷 7200 色标整轮性能/内存门限 + 全量正确性比对。

计时区间（题目第 5 条）：从 Python 读入 manifest、逐版读入 8192×1024 图、
失效掩码和 64×64 校样，到 C++ 核对完成、所有位置与计数成为 Python 端对象
（MarkReport/Candidate，可直接读取）。不含数据生成与报告文件写入。

门限：
  耗时 <= 12.0 s（本机）
  峰值 RSS <= 256 MiB
同时把 C++ 结果与 make_scale 用独立 NumPy 参考写入 manifest 的 expected
逐个色标、逐个最佳候选 (dx,dy,V,M) 比对（含 R4 镜像归一化后的纸面坐标）。

产物：reports/scale/scale_report.jsonl、scale_candidates.csv、scale_marks.csv、
      reports/benchmark.json。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "tools"))

from regcheck.native import RegCheckError, library  # noqa: E402
from regcheck.runner import write_report_bundle  # noqa: E402
from scale_common import (  # noqa: E402
    SCALE_MANIFEST, compare_reports_to_manifest, coverage_stats,
    max_rss_mib, run_timed_round,
)

TIME_LIMIT_S = 12.0
MEM_LIMIT_MIB = 256.0


def ensure_native_lib() -> None:
    try:
        library()
        return
    except RegCheckError:
        print("native library missing; running scripts/build.sh ...", flush=True)
        subprocess.run(["bash", str(REPO / "scripts" / "build.sh")],
                       check=True, cwd=str(REPO))
        # 强制重新加载
        import regcheck.native as native
        native._LIB = None
        native.library()


def main() -> int:
    if not SCALE_MANIFEST.exists():
        print(f"缺少规模数据 {SCALE_MANIFEST}；请先运行 `python3 tools/make_scale.py` "
              f"或 `make scale`。")
        return 2
    ensure_native_lib()

    threads = os.environ.get("REGCHECK_THREADS")
    print(f"manifest: {SCALE_MANIFEST}")
    print(f"threads override: {threads or '(C++ default)'}")

    reports, elapsed, wall_read_round, manifest = run_timed_round(
        SCALE_MANIFEST, normalize_mirror=True,
        threads=int(threads) if threads else None)
    rss = max_rss_mib()

    print(f"\n整轮（Python 读入图/校样 -> 全部结果可读）耗时: {elapsed:.3f} s "
          f"(含外层计时 {wall_read_round:.3f} s)")
    print(f"峰值 RSS: {rss:.1f} MiB")
    print(f"色标报告数: {len(reports)}")

    problems = compare_reports_to_manifest(reports, manifest)
    cov = coverage_stats(manifest, reports)
    print("\n覆盖统计（manifest 独立期望）:")
    print(json.dumps(cov, ensure_ascii=False, indent=2))

    out_paths = write_report_bundle(reports, REPO / "reports" / "scale", name="scale")
    print("\n报告产物:")
    for k, v in out_paths.items():
        print(f"  {k}: {v}")

    time_ok = elapsed <= TIME_LIMIT_S
    mem_ok = rss <= MEM_LIMIT_MIB
    correct_ok = not problems
    result = {
        "ok": time_ok and mem_ok and correct_ok,
        "elapsed_seconds": round(elapsed, 4),
        "wall_seconds": round(wall_read_round, 4),
        "time_limit_seconds": TIME_LIMIT_S,
        "time_pass": time_ok,
        "peak_rss_mib": round(rss, 1),
        "memory_limit_mib": MEM_LIMIT_MIB,
        "memory_pass": mem_ok,
        "marks": len(reports),
        "correctness_pass": correct_ok,
        "mismatch_count": len(problems),
        "mismatches_first_20": problems[:20],
        "coverage": cov,
        "threads": int(threads) if threads else "default",
        "outputs": {k: str(v) for k, v in out_paths.items()},
    }
    (REPO / "reports" / "benchmark.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n" + "=" * 64)
    print(f"正确性: {'PASS' if correct_ok else f'FAIL ({len(problems)} 处)'}")
    if problems[:10]:
        for p in problems[:10]:
            print("  -", p)
    print(f"耗时门限 <= {TIME_LIMIT_S}s: {'PASS' if time_ok else 'FAIL'} "
          f"({elapsed:.3f}s)")
    print(f"内存门限 <= {MEM_LIMIT_MIB}MiB: {'PASS' if mem_ok else 'FAIL'} "
          f"({rss:.1f}MiB)")
    print(f"benchmark 明细: reports/benchmark.json")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
