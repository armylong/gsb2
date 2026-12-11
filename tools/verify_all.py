#!/usr/bin/env python3
"""verify_all.py —— 一键跑完整交付自检。

步骤：
  0. 若 data/scale/manifest.json 不存在，先运行 tools/make_scale.py 生成规模样片；
  1. tools/verify_samples.py  四组小样 C++ vs 独立 NumPy 参考（含翻卷镜像）；
  2. tools/verify_scale.py    7200 全量期望比对 + 96 个分层 NumPy 复核；
  3. tools/verify_order.py    批次乱序/拆批/跨卷交错等价；
  4. tools/run_benchmark.py   整轮耗时 <=12s、峰值内存 <=256MiB、全量正确性。

任一步失败即整体退出非 0。汇总写入 reports/verify_all.json。
"""
from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
TOOLS = REPO / "tools"
REPORTS = REPO / "reports"

STEPS = [
    ("samples", "verify_samples.py"),
    ("scale", "verify_scale.py"),
    ("order", "verify_order.py"),
    ("benchmark", "run_benchmark.py"),
]


def run_step(name: str, script: str) -> dict:
    t0 = time.perf_counter()
    proc = subprocess.run([sys.executable, str(TOOLS / script)], cwd=str(REPO))
    dt = time.perf_counter() - t0
    ok = proc.returncode == 0
    print(f"\n[verify_all] step '{name}' {'PASS' if ok else 'FAIL'} ({dt:.1f}s)\n",
          flush=True)
    return {"name": name, "script": script, "ok": ok, "seconds": round(dt, 2),
            "returncode": proc.returncode}


def main() -> int:
    scale_manifest = REPO / "data" / "scale" / "manifest.json"
    if not scale_manifest.exists():
        print("[verify_all] 规模数据不存在，先运行 make_scale.py（约 25s）...", flush=True)
        proc = subprocess.run([sys.executable, str(TOOLS / "make_scale.py")],
                             cwd=str(REPO))
        if proc.returncode != 0:
            print("[verify_all] 规模数据生成失败")
            return 2

    results = []
    for name, script in STEPS:
        results.append(run_step(name, script))
        if not results[-1]["ok"]:
            break

    REPORTS.mkdir(exist_ok=True)
    summary = {"ok": all(r["ok"] for r in results) and len(results) == len(STEPS),
               "steps": results}
    (REPORTS / "verify_all.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=" * 70)
    for r in results:
        print(f"  {'PASS' if r['ok'] else 'FAIL'}  {r['name']:<10s} "
              f"{r['seconds']:6.1f}s  {r['script']}")
    print("=" * 70)
    if summary["ok"]:
        print("交付自检全部通过。")
        return 0
    print("交付自检存在失败步骤，见上方输出与 reports/verify_all.json")
    return 1


if __name__ == "__main__":
    sys.exit(main())
