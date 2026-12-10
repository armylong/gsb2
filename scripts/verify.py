#!/usr/bin/env python3
"""calcheck 端到端验收：把 prompt 的五条要求变成可重复的检查。

运行:
    python3 scripts/verify.py                 # 全套（含 200 万行，约 1-3 分钟）
    python3 scripts/verify.py --skip-bench    # 跳过 2M 规模场景
    CALCHECK_BENCH_ROWS=20000 python3 scripts/verify.py   # 快速冒烟

所有大文件都写到仓库 tmp/acceptance/（已被 .gitignore 忽略）。
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import random
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from decimal import Decimal

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "benchmarks"))

import bench_2m  # noqa: E402
from calcheck.accum import PairMoments  # noqa: E402

CHECKS: List[Tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> bool:
    CHECKS.append((name, bool(ok), detail))
    mark = "PASS" if ok else "FAIL"
    print(f"  [{mark}] {name}" + (f"  -- {detail}" if detail else ""))
    return bool(ok)


def section(title: str) -> None:
    print("\n" + "=" * 78)
    print(title)
    print("=" * 78)


def run_cli(*args: str, timeout: int = 900) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(ROOT) + os.pathsep + env.get("PYTHONPATH", "")
    cmd = [sys.executable, "-m", "calcheck", *args]
    p = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True,
                      text=True, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError(f"命令失败: {' '.join(cmd)}\nstdout={p.stdout}\nstderr={p.stderr}")
    return p


def run_check(path: Path, bundle: Path, measure: bool = True,
              extra: Optional[List[str]] = None) -> Dict[str, Any]:
    args = ["check", str(path), "--json", str(bundle)]
    if measure:
        args.append("--measure-memory")
    if extra:
        args.extend(extra)
    run_cli(*args)
    return json.loads(bundle.read_text(encoding="utf-8"))["report"]


def rel_err(tool: float, ref: float) -> float:
    return abs(tool - ref) / max(abs(ref), 1e-300)


def compare_oracle(label: str, rep: Dict[str, Any], ref: Dict[str, Any],
                   tol: float = 1e-9) -> None:
    pairs = [
        ("r_raw", rep["correlation"]["raw_readings"]["r"], ref["r_raw"]),
        ("r_abs_dev", rep["correlation"]["absolute_deviation"]["r"], ref["r_abs_dev"]),
        ("r_relative", rep["correlation"]["relative_deviation"]["r"], ref["r_relative"]),
        ("rel_x_bias", rep["errors"]["relative_x"]["bias"], ref["rel_x_bias"]),
        ("rel_x_rmse", rep["errors"]["relative_x"]["rmse"], ref["rel_x_rmse"]),
        ("rel_x_mae", rep["errors"]["relative_x"]["mae"], ref["rel_x_mae"]),
        ("rel_y_rmse", rep["errors"]["relative_y"]["rmse"], ref["rel_y_rmse"]),
        ("ess", rep["weights"]["ess"], ref["ess"]),
        ("max_share", rep["weights"]["max_share"], ref["max_weight_share"]),
    ]
    worst = 0.0
    for key, tv, rv in pairs:
        if rv is None:
            ok = tv is None
            detail = f"{key}=None"
        else:
            err = rel_err(float(tv), float(rv))
            worst = max(worst, err)
            ok = err <= tol
            detail = f"{key}: tool={tv!r} ref={float(rv):.12g} relerr={err:.3e}"
        check(f"{label} :: {key} 对 Decimal 高精度对照", ok, detail)
    check(f"{label} :: 关键统计量最大相对误差 {worst:.3e} <= {tol:.0e}", worst <= tol)
    check(f"{label} :: 有效记录数一致",
          rep["counts"]["valid_records"] == ref["counts"]["valid_records"],
          f"tool={rep['counts']['valid_records']} ref={ref['counts']['valid_records']}")
    check(f"{label} :: 相对统计记录数一致",
          rep["counts"]["relative_records"] == ref["counts"]["relative_records"],
          f"tool={rep['counts']['relative_records']} ref={ref['counts']['relative_records']}")


# ---------------------------------------------------------------- scenarios
def scenario_units(skip: bool) -> None:
    section("场景 0：unittest 单元/集成测试套件（34 项）")
    if skip:
        check("单元测试套件（--skip-units 跳过）", True, "skipped")
        return
    p = subprocess.run(
        [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-t", "."],
        cwd=str(ROOT), capture_output=True, text=True, timeout=300)
    tail = (p.stdout + p.stderr).strip().splitlines()[-3:]
    check("python3 -m unittest discover -s tests -t . 全部通过",
          p.returncode == 0, " | ".join(tail))


def scenario_fixed_sample(work: Path) -> None:
    section("场景 1：可人工核对的固定小样 samples/fixed_small.csv（16 行，含缺测/重复时间/变权重）")
    sample = ROOT / "samples" / "fixed_small.csv"
    bundle = work / "fixed.bundle.json"
    rep = run_check(sample, bundle)
    ref = bench_2m.decimal_reference(sample)

    c = rep["counts"]
    check("计数口径（16 行/14 有效对/13 相对/缺 x1 缺 y1 缺基准1/重复多出1）",
          (c["data_rows"] == 16 and c["valid_records"] == 14
           and c["relative_records"] == 13 and c["missing_x"] == 1
           and c["missing_y"] == 1 and c["missing_base"] == 1
           and c["duplicate_extra"] == 1),
          json.dumps(c, ensure_ascii=False))
    check("手工锚点 Σw u=0.145, W=17 -> rel_x bias=0.0085294118",
          abs(rep["errors"]["relative_x"]["bias"] - 0.145 / 17) < 1e-12,
          f"bias={rep['errors']['relative_x']['bias']}")
    check("固定小样 r_relative = 0.61295977（与 samples/fixed_small.expected.json 同源 oracle）",
          abs(rep["correlation"]["relative_deviation"]["r"] - 0.6129597674805951) < 1e-9)
    compare_oracle("固定小样", rep, ref, tol=1e-9)
    print("\n  固定小样文本报告关键行：")
    print("    " + f"r_raw={rep['correlation']['raw_readings']['r']:.10f}  "
                  f"r_abs_dev={rep['correlation']['absolute_deviation']['r']:.10f}  "
                  f"r_rel={rep['correlation']['relative_deviation']['r']:.10f}")
    print(f"    权重: W={rep['weights']['weight_sum']} ESS={rep['weights']['ess']} "
          f"max_share={rep['weights']['max_share']}")


def scenario_fragmentation(work: Path) -> None:
    section("场景 2：任意切片 + 任意顺序合并，与统一读取一致（CLI 全链路）")
    sample = ROOT / "samples" / "fixed_small.csv"
    text = sample.read_text(encoding="utf-8").splitlines()
    header, body = text[0], text[1:]
    rng = random.Random(50170)
    cuts = sorted(rng.sample(range(1, len(body)), 8))
    bounds = [0] + cuts + [len(body)]
    part_bundles: List[Path] = []
    for k in range(len(bounds) - 1):
        cp = work / f"frag_{k}.csv"
        cp.write_text(header + "\n" + "\n".join(body[bounds[k]:bounds[k + 1]]) + "\n",
                     encoding="utf-8")
        bp = work / f"frag_{k}.json"
        run_check(cp, bp, measure=False)
        part_bundles.append(bp)

    full_rep = run_check(sample, work / "frag_full.json", measure=False)
    orders = [list(range(len(part_bundles))),
              list(reversed(range(len(part_bundles))))]
    shuf = list(range(len(part_bundles)))
    rng.shuffle(shuf)
    orders.append(shuf)
    for oi, order in enumerate(orders):
        out = work / f"frag_merge_{oi}.json"
        run_cli("merge", *[str(part_bundles[i]) for i in order], "--json", str(out))
        merged = json.loads(out.read_text(encoding="utf-8"))["report"]
        ok_counts = merged["counts"]["valid_records"] == full_rep["counts"]["valid_records"] == 14
        max_err = 0.0
        for key in ("raw_readings", "absolute_deviation", "relative_deviation"):
            a = merged["correlation"][key]["r"]
            b = full_rep["correlation"][key]["r"]
            max_err = max(max_err, abs(a - b))
        ok = ok_counts and max_err < 1e-10
        check(f"合并顺序 {oi} {order} 与统一读取一致（计数 + 三个 r，最大差 {max_err:.2e}）", ok)

    # 库级：同一工位数据随机分片合并
    from calcheck.analyze import CheckState, analyze_file, finalize_report as _fr
    rep_lib_full = _fr(analyze_file(str(sample)))
    chunks = [body[i::3] for i in range(3)]
    states = []
    for ch in chunks:
        p = work / "station_split.csv"
        p.write_text(header + "\n" + "\n".join(ch) + "\n", encoding="utf-8")
        states.append(analyze_file(str(p)))
    m = CheckState()
    for s in reversed(states):
        m.merge(s)
    rm = _fr(m)
    check("库级三分片逆序合并 r_rel 与整文件一致",
          abs(rm["correlation"]["relative_deviation"]["r"]
              - rep_lib_full["correlation"]["relative_deviation"]["r"]) < 1e-12)


def _write_mutated(work: Path, name: str, mutate) -> Path:
    src = ROOT / "samples" / "fixed_small.csv"
    rows = list(csv.reader(src.open(encoding="utf-8")))
    header, data = rows[0], rows[1:]
    out = work / name
    with out.open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        for r in data:
            w.writerow(mutate(r))
    return out


def scenario_mutations(work: Path) -> None:
    section("场景 3：四类扰动下统计结果符合实际数据变化（对 Decimal oracle 逐案核对）")

    # 3a 成对常量
    p = work / "mut_constant.csv"
    p.write_text(
        "station,time,baseline,x,y,weight,id\n"
        "C,t1,1.0,5.0,5.0,1,k1\nC,t2,1.0,5.0,5.0,1,k2\n"
        "C,t3,1.0,5.0,5.0,3,k3\n", encoding="utf-8")
    rep = run_check(p, work / "mut_constant.json", measure=False)
    corr_keys = ("raw_readings", "absolute_deviation", "relative_deviation")
    undef = all(rep["correlation"][k]["r"] is None for k in corr_keys)
    check("成对常量：三个相关均为 undefined（不是 0），且有中文警告",
          undef and any("无法计算" in w for w in rep["warnings"]),
          f"reasons={[rep['correlation'][k]['reason'] for k in corr_keys]}")
    check("成对常量：互差 RMSE=0；权重 [1,1,3] 的 ESS=W^2/Σw²=25/11",
          rep["errors"]["pair_disagreement"]["rmse"] == 0.0
          and abs(rep["weights"]["ess"] - 25.0 / 11.0) < 1e-10,
          f"ess={rep['weights']['ess']}")

    # 3b 单侧缺测
    p = work / "mut_missing.csv"
    p.write_text(
        "station,time,baseline,x,y,weight,id\n"
        "M,t1,10,1,2,1,m1\nM,t2,10,2,,1,m2\nM,t3,10,,4,1,m3\nM,t4,10,4,5,1,m4\n",
        encoding="utf-8")
    rep = run_check(p, work / "mut_missing.json", measure=False)
    check("单侧缺测：4 行 / 有效对 2 / 缺 x=1 缺 y=1；两个完整点严格共线 r=1",
          rep["counts"]["valid_records"] == 2
          and rep["counts"]["missing_x"] == 1 and rep["counts"]["missing_y"] == 1
          and abs(rep["correlation"]["raw_readings"]["r"] - 1.0) < 1e-12)

    # 3c 基准整体升高 +50
    raise_path = _write_mutated(work, "mut_base_raise.csv",
                                lambda r: [r[0], r[1],
                                           f"{float(r[2]) + 50.0:.6f}" if r[2] else r[2],
                                           r[3], r[4], r[5], r[6]])
    rep0 = run_check(ROOT / "samples" / "fixed_small.csv", work / "m0.json", measure=False)
    rep1 = run_check(raise_path, work / "mut_base_raise.json", measure=False)
    ref1 = bench_2m.decimal_reference(raise_path)
    inv = (abs(rep1["correlation"]["raw_readings"]["r"]
               - rep0["correlation"]["raw_readings"]["r"]) < 1e-12
           and abs(rep1["correlation"]["absolute_deviation"]["r"]
                   - rep0["correlation"]["absolute_deviation"]["r"]) < 1e-12)
    check("基准整体 +50：原始 r 与绝对偏差 r 严格不变（平移不变量）", inv)
    expected_bias = rep0["errors"]["x_vs_baseline"]["bias"] - 50.0
    check("基准整体 +50：x-b 带符号偏差恰好平移 -50",
          abs(rep1["errors"]["x_vs_baseline"]["bias"] - expected_bias) < 1e-9,
          f"new={rep1['errors']['x_vs_baseline']['bias']} expected={expected_bias}")
    compare_oracle("基准升高突变", rep1, ref1, tol=1e-9)

    # 3d 测量单位成比例 ×1000（基准与两读数一起换算）
    scale_path = _write_mutated(
        work, "mut_unit_scale.csv",
        lambda r: [r[0], r[1],
                   f"{float(r[2]) * 1000:.10g}" if r[2] else r[2],
                   f"{float(r[3]) * 1000:.10g}" if r[3] else r[3],
                   f"{float(r[4]) * 1000:.10g}" if r[4] else r[4],
                   r[5], r[6]])
    rep2 = run_check(scale_path, work / "mut_unit_scale.json", measure=False)
    ref2 = bench_2m.decimal_reference(scale_path)
    scale_inv = all(abs(rep2["correlation"][k]["r"] - rep0["correlation"][k]["r"]) < 1e-10
                    for k in ("raw_readings", "absolute_deviation", "relative_deviation"))
    check("单位成比例 ×1000：三个相关全部不变（尺度不变量）", scale_inv)
    check("单位成比例 ×1000：绝对 RMSE ×1000、相对 RMSE 不变",
          abs(rep2["errors"]["x_vs_baseline"]["rmse"]
              - rep0["errors"]["x_vs_baseline"]["rmse"] * 1000) /
          max(rep0["errors"]["x_vs_baseline"]["rmse"] * 1000, 1e-30) < 1e-9
          and abs(rep2["errors"]["relative_x"]["rmse"]
                  - rep0["errors"]["relative_x"]["rmse"]) < 1e-12)
    compare_oracle("单位缩放突变", rep2, ref2, tol=1e-9)


def scenario_extreme(work: Path, rows: int) -> None:
    section(f"场景 4：极端权重长流（{rows} 行，含一条 1e12 权重样本）")
    path = work / "extreme_long.csv"
    info = bench_2m.write_extreme_long_csv(path, n=rows)
    t0 = time.time()
    rep = run_check(path, work / "extreme_long.json")
    tool_s = time.time() - t0
    ref = bench_2m.decimal_reference(path)
    d = rep["dominance"]
    check("明确报告单样本主导：level=critical 且文案含“几乎全部信息”",
          d["level"] == "critical" and d["flag"]
          and "几乎全部信息" in d["message"]
          and d["max_record_id"] == "BIG-ONE-LONG",
          d["message"][:160])
    check("主导样本定位到生成的固定行号",
          d["max_line"] == info["heavy_index"] + 2,
          f"report line={d['max_line']} expected={info['heavy_index'] + 2}")
    check("最大权重占比 > 0.999999，ESS < 1.01",
          d["max_share"] > 0.999999 and d["ess"] < 1.01,
          f"share={d['max_share']} ess={d['ess']}")
    err = rel_err(rep["correlation"]["relative_deviation"]["r"], float(ref["r_relative"]))
    check(f"极端权重长流 r_rel 对 Decimal 误差 {err:.3e} <= 1e-6（工具耗时 {tool_s:.1f}s，"
          f"oracle 见下）", err <= 1e-6,
          f"tool={rep['correlation']['relative_deviation']['r']} ref={float(ref['r_relative']):.12g}")
    print(f"    主导报告: {d['message']}")


def scenario_bench_2m(work: Path, rows: int) -> None:
    section(f"场景 5：{rows:,} 条输入 —— 32MB 额外内存上限 + 关键统计量 1e-6 精度")
    path = work / f"bench_{rows}.csv"
    t0 = time.time()
    gen_info = bench_2m.write_bench_csv(path, n=rows)
    gen_s = time.time() - t0
    size_mb = path.stat().st_size / (1024 * 1024)
    print(f"  生成 {rows:,} 行 -> {path.name} {size_mb:.1f} MiB，用时 {gen_s:.1f}s；"
          f"基准跨 {math.log10(gen_info['baseline_max'] / gen_info['baseline_min']):.0f} 个数量级")

    bundle = work / f"bench_{rows}.bundle.json"
    t0 = time.time()
    rep = run_check(path, bundle)
    tool_s = time.time() - t0
    mem = rep.get("memory", {})
    peak_mb = mem.get("tracemalloc_peak_mb")
    rss_mb = mem.get("max_rss_mb")
    check("工具流式处理 2M 行正常完成", rep["counts"]["data_rows"] == rows,
          f"tool 用时 {tool_s:.1f}s")
    check("额外 Python 分配峰值 tracemalloc <= 32 MiB",
          peak_mb is not None and peak_mb <= 32.0,
          f"tracemalloc_peak={peak_mb} MiB；进程峰值 RSS={rss_mb} MiB（含解释器）")
    print(f"  内存: tracemalloc 峰值 {peak_mb} MiB；进程峰值 RSS {rss_mb} MiB")

    t0 = time.time()
    ref = bench_2m.decimal_reference(path)
    ref_s = time.time() - t0
    print(f"  Decimal(60 位) 对照完成，用时 {ref_s:.1f}s")

    worst = 0.0
    for key, tv, rv in (
        ("r_raw", rep["correlation"]["raw_readings"]["r"], ref["r_raw"]),
        ("r_abs_dev", rep["correlation"]["absolute_deviation"]["r"], ref["r_abs_dev"]),
        ("r_relative", rep["correlation"]["relative_deviation"]["r"], ref["r_relative"]),
        ("rel_x_rmse", rep["errors"]["relative_x"]["rmse"], ref["rel_x_rmse"]),
        ("rel_y_rmse", rep["errors"]["relative_y"]["rmse"], ref["rel_y_rmse"]),
        ("rel_x_bias", rep["errors"]["relative_x"]["bias"], ref["rel_x_bias"]),
    ):
        err = rel_err(float(tv), float(rv))
        worst = max(worst, err)
        check(f"2M :: {key} 相对误差 {err:.3e} <= 1e-6", err <= 1e-6,
              f"tool={tv!r} ref={float(rv):.15g}")
    check("2M :: 有效记录数 / 相对记录数与 oracle 完全一致",
          rep["counts"]["valid_records"] == ref["counts"]["valid_records"]
          and rep["counts"]["relative_records"] == ref["counts"]["relative_records"],
          f"valid={rep['counts']['valid_records']}/{ref['counts']['valid_records']} "
          f"rel={rep['counts']['relative_records']}/{ref['counts']['relative_records']}")
    print(f"\n  2M 关键结果: r_raw={rep['correlation']['raw_readings']['r']:.12f} "
          f"r_abs={rep['correlation']['absolute_deviation']['r']:.12f} "
          f"r_rel={rep['correlation']['relative_deviation']['r']:.12f}")
    print(f"  最大相对误差={worst:.3e}（要求 <=1e-6）")
    (work / f"bench_{rows}.result.json").write_text(json.dumps({
        "rows": rows, "size_mb": size_mb, "tool_seconds": tool_s,
        "decimal_reference_seconds": ref_s, "memory": mem,
        "worst_rel_err": worst,
        "tool": {k: rep["correlation"][k]["r"] for k in
                 ("raw_readings", "absolute_deviation", "relative_deviation")},
        "reference": {k: (str(v) if isinstance(v, Decimal) else v)
                      for k, v in ref.items()},
    }, ensure_ascii=False, indent=2, default=str), encoding="utf-8")


def scenario_trap_demo() -> None:
    section("场景 6：题述故障复现 —— 大基准 + 微小相关信号下原始矩公式掉零")
    rng = random.Random(11)
    c = 1e9
    xs, ys = [], []
    for _ in range(4000):
        a = rng.gauss(0, 1)
        b = rng.gauss(0, 1)
        xs.append(c + 1e-6 * a)
        ys.append(c + 1e-6 * (0.99 * a + 0.141 * b))

    def naive(xs, ys):
        n = len(xs)
        sx, sy = sum(xs), sum(ys)
        sxx = sum(x * x for x in xs)
        syy = sum(y * y for y in ys)
        sxy = sum(x * y for x, y in zip(xs, ys))
        vx = n * sxx - sx * sx
        vy = n * syy - sy * sy
        cov = n * sxy - sx * sy
        return cov / math.sqrt(vx * vy)

    try:
        r_naive = naive(xs, ys)
        naive_ok = (not math.isfinite(r_naive)) or abs(r_naive) < 0.2
        naive_txt = f"r_naive={r_naive:.6g}"
    except (ValueError, ZeroDivisionError) as exc:
        naive_ok = True
        naive_txt = f"naive 公式异常 {type(exc).__name__}: {exc}"
    pm = PairMoments()
    for x, y in zip(xs, ys):
        pm.add(x, y)
    r_stable, reason = pm.correlation()
    check("教科书原始矩公式在该数据上失效（复现“相关掉到零/NaN”）", naive_ok, naive_txt)
    check("calcheck 稳定中心矩恢复真实高相关 r>0.9", r_stable is not None and r_stable > 0.9,
          f"r_stable={r_stable} reason={reason}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workdir", default=str(ROOT / "tmp" / "acceptance"))
    ap.add_argument("--skip-units", action="store_true")
    ap.add_argument("--skip-bench", action="store_true")
    ap.add_argument("--bench-rows", type=int,
                    default=int(os.environ.get("CALCHECK_BENCH_ROWS", "2000000")))
    ap.add_argument("--extreme-rows", type=int, default=300000)
    args = ap.parse_args()

    work = Path(args.workdir)
    work.mkdir(parents=True, exist_ok=True)
    t_start = time.time()
    print(f"calcheck 验收开始；工作目录 {work}；Python {sys.version.split()[0]}")

    scenario_units(args.skip_units)
    scenario_fixed_sample(work)
    scenario_fragmentation(work)
    scenario_mutations(work)
    scenario_extreme(work, args.extreme_rows)
    scenario_trap_demo()
    if not args.skip_bench:
        scenario_bench_2m(work, args.bench_rows)
    else:
        section("场景 5：2M 规模（--skip-bench 已跳过）")

    passed = sum(1 for _, ok, _ in CHECKS if ok)
    failed = [(n, d) for n, ok, d in CHECKS if not ok]
    section(f"验收汇总：{passed}/{len(CHECKS)} 项检查通过，用时 {time.time() - t_start:.0f}s")
    for n, d in failed:
        print(f"  FAIL: {n}  {d}")
    (work / "verify_result.json").write_text(json.dumps({
        "passed": passed, "total": len(CHECKS),
        "failures": [{"name": n, "detail": d} for n, d in failed],
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
