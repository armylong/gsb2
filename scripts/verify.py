#!/usr/bin/env python3
"""一键交付验证:

  1. 确认 C++ 内核已构建(缺失时自动调用 scripts/build.sh);
  2. 运行 tests/test_suite.py 全部 18 项测试(含百万级三套实现对齐、边界、ASan 无关);
  3. 跑一次百万级混合数据集的精度报告: ReferenceWindowEngine(口径 oracle)
     vs FastWindowEngine(C++), 逐字段输出最大误差, 并做列式路径键级对齐;
  4. 写出 reports/verification_report.json。

退出码 0 表示全部通过。用法: python3 scripts/verify.py [--n 1000000] [--skip-tests]
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

REPORTS = os.path.join(ROOT, "reports")


def ensure_core() -> bool:
    try:
        from sensor_window.fast import core_available
        if core_available():
            return True
    except Exception:
        pass
    print("[verify] 原生内核缺失, 执行 bash scripts/build.sh ...", flush=True)
    r = subprocess.run(["bash", os.path.join(ROOT, "scripts", "build.sh")],
                       cwd=ROOT)
    if r.returncode != 0:
        return False
    # 本进程可能已缓存"内核不可用"的 fast 模块导入; 构建成功后重启自身,
    # 让测试子进程与精度报告都在全新解释器中加载刚构建的扩展。
    os.execv(sys.executable, [sys.executable, os.path.abspath(sys.argv[0]), *sys.argv[1:]])
    return True  # 不可达(execv 成功则替换进程)


def run_tests() -> bool:
    print("\n" + "=" * 72, flush=True)
    print("[verify] 运行测试套件 tests/test_suite.py", flush=True)
    print("=" * 72, flush=True)
    r = subprocess.run([sys.executable, os.path.join(ROOT, "tests", "test_suite.py")],
                       cwd=ROOT)
    return r.returncode == 0


def precision_report(n: int) -> dict:
    from sensor_window.data import (
        build_dataset, build_columnar, default_limits,
        DEFAULT_WINDOW_SEC, DEFAULT_QUANTILES, DEFAULT_CONSECUTIVE,
    )
    from sensor_window.reference import ReferenceWindowEngine
    from sensor_window.fast import FastWindowEngine, run_columnar
    from sensor_window.alignment import compare_results

    print("\n" + "=" * 72)
    print(f"[verify] 百万级精度报告 (n={n}, seed=20261210)")
    print("=" * 72)

    t0 = time.perf_counter()
    events = build_dataset(n)
    gen_s = time.perf_counter() - t0
    print(f"数据生成: {gen_s:.2f}s, 实际事件数={len(events)}")

    cfg = dict(window_sec=DEFAULT_WINDOW_SEC, quantiles=DEFAULT_QUANTILES,
               consecutive=DEFAULT_CONSECUTIVE, limits=default_limits())

    t0 = time.perf_counter()
    ref = ReferenceWindowEngine(**cfg).run(events)
    ref_s = time.perf_counter() - t0
    t0 = time.perf_counter()
    fast = FastWindowEngine(**cfg).run(events)
    fast_s = time.perf_counter() - t0
    print(f"纯 Python 口径 oracle: {ref_s*1000:.1f} ms | C++ 行式: {fast_s*1000:.1f} ms")
    print(f"分组数={len(fast.groups)}  告警条数: ref={len(ref.alerts)} fast={len(fast.alerts)}")

    rep = compare_results(ref, fast, rel_tol=1e-12, abs_tol=1e-12)

    # 逐字段最大绝对/相对误差(预期全部为 0.0, 即逐位一致)
    fields = {"mean": (), "variance": (), "std": ()}
    max_abs = {k: 0.0 for k in fields}
    max_rel = {k: 0.0 for k in fields}
    q_max_abs = 0.0
    q_max_rel = 0.0
    ref_by = {g.group: g for g in ref.groups}
    for fg in fast.groups:
        rg = ref_by[fg.group]
        for k in fields:
            a, b = getattr(rg, k), getattr(fg, k)
            if a is None:
                continue
            d = abs(a - b)
            max_abs[k] = max(max_abs[k], d)
            max_rel[k] = max(max_rel[k], d / max(1.0, abs(a), abs(b)))
        for a, b in zip(rg.quantiles, fg.quantiles):
            if a is None:
                continue
            d = abs(a - b)
            q_max_abs = max(q_max_abs, d)
            q_max_rel = max(q_max_rel, d / max(1.0, abs(a), abs(b)))

    print("\n逐字段最大误差 (ref vs C++):")
    for k in ("mean", "variance", "std"):
        print(f"  {k:9s} max_abs={max_abs[k]:.3e}  max_rel={max_rel[k]:.3e}")
    print(f"  quantiles max_abs={q_max_abs:.3e}  max_rel={q_max_rel:.3e}")
    print(f"  告警明细逐条完全一致: {len(ref.alerts) == len(fast.alerts) and rep.alert_mismatches == []}")

    # 列式路径键级对齐(分组顺序为 key_table 顺序, 按组名比较)
    ts, gids, vals, table, limits = build_columnar(n)
    col = run_columnar(ts, gids, vals, table, **cfg)
    row_by = {g.group: g for g in fast.groups}
    col_by = {g.group: g for g in col.groups}
    col_ok = (
        set(row_by) == set(col_by)
        and [a.as_tuple() for a in col.alerts] == [a.as_tuple() for a in fast.alerts]
        and all(row_by[k].mean == col_by[k].mean
                and row_by[k].variance == col_by[k].variance
                and row_by[k].quantiles == col_by[k].quantiles
                for k in row_by)
    )
    print(f"  列式零拷贝路径与行式结果键级完全一致: {col_ok}")

    verdict = rep.ok and col_ok
    report = {
        "n": len(events),
        "generation_sec": round(gen_s, 3),
        "reference_row_sec": round(ref_s, 4),
        "fast_row_sec": round(fast_s, 4),
        "groups": len(fast.groups),
        "alerts": len(fast.alerts),
        "alignment_ok": rep.ok,
        "columnar_alignment_ok": col_ok,
        "max_abs_error": {"mean": max_abs["mean"], "variance": max_abs["variance"],
                          "std": max_abs["std"], "quantiles": q_max_abs},
        "max_rel_error": {"mean": max_rel["mean"], "variance": max_rel["variance"],
                          "std": max_rel["std"], "quantiles": q_max_rel},
        "alert_mismatches": len(rep.alert_mismatches),
    }
    os.makedirs(REPORTS, exist_ok=True)
    with open(os.path.join(REPORTS, "verification_report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    print(f"\n[verify] 报告已写入 reports/verification_report.json")
    print("[verify] 精度与对齐结论:", "PASS ✅" if verdict else "FAIL ❌")
    return verdict


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=1_000_000)
    ap.add_argument("--skip-tests", action="store_true")
    args = ap.parse_args()

    if not ensure_core():
        print("FATAL: 内核构建失败")
        return 2
    if not args.skip_tests and not run_tests():
        print("\n[verify] 测试套件存在失败")
        return 1
    if not precision_report(args.n):
        return 1
    print("\n" + "=" * 72)
    print("VERIFY ALL PASSED: 口径对齐 / 严格精度 / 边界稳定性 均通过")
    print("=" * 72)
    return 0


if __name__ == "__main__":
    sys.exit(main())
