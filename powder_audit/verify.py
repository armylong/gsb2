"""验收编排：把题目五条具体要求变成可重复执行的检查。

运行 ``python3 -m powder_audit.cli verify`` 执行场景 / 不变量 / 拆合 /
单测检查；加 ``--full`` 额外执行 200 万行 / 128 配方的精度、拆合与
96 MiB 内存检查。结果写入 ``verification/acceptance_report.json``。

所有数值比对都以 ``tools/highprec_reference.py``（独立进程、80 位
Decimal）为高精度参考；阈值严格按题意：非零结果相对误差 ≤ 1e-6，
真值为零绝对误差 ≤ 1e-9。
"""

from __future__ import annotations

import csv
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from decimal import Decimal
from fractions import Fraction
from pathlib import Path
from typing import Any, Optional

from .generate import SCENARIO_KINDS, generate_scenarios

REL_TOL = Decimal("1e-6")
ZERO_ABS_TOL = Decimal("1e-9")
MEMORY_LIMIT_MIB = 96.0

RELATION_KEYS = (
    "scale_pair_after_temperature",
    "humidity_drop_after_temperature",
)
COMPARE_CHANNELS = ("humidity", "temperature", "reading_a", "reading_b")


class CheckCollector:
    def __init__(self) -> None:
        self.checks: list[dict[str, Any]] = []

    def add(self, cid: str, name: str, ok: bool, detail: str = "",
            metrics: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        check = {"id": cid, "name": name, "ok": bool(ok),
                 "detail": detail, "metrics": metrics or {}}
        self.checks.append(check)
        return check

    @property
    def ok(self) -> bool:
        return all(c["ok"] for c in self.checks)


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[1]


def _run(cmd: list[str], cwd: Path, timeout: int = 900) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True,
                          timeout=timeout)


def _load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def compare_reports(pkg: dict[str, Any], ref: dict[str, Any]) -> dict[str, Any]:
    """逐配方 / 组内比较包报告与高精度参考，返回误差统计与不一致明细。"""
    max_rel = 0.0
    max_zero_abs = Decimal(0)
    n_compared = 0
    failures: list[str] = []
    worst_rel_loc = ""

    def cmp_scalar(mine: Any, truth: Any, loc: str) -> None:
        nonlocal max_rel, max_zero_abs, n_compared, worst_rel_loc
        if mine is None or truth is None:
            return
        a = Decimal(str(mine))
        b = Decimal(str(truth))
        err = abs(a - b)
        n_compared += 1
        if b == 0:
            if err > max_zero_abs:
                max_zero_abs = err
            if err > ZERO_ABS_TOL:
                failures.append(f"{loc}: 零真值绝对误差 {err} > {ZERO_ABS_TOL}")
        else:
            rel = err / abs(b)
            if float(rel) > max_rel:
                max_rel = float(rel)
                worst_rel_loc = loc
            if rel > REL_TOL:
                failures.append(f"{loc}: 相对误差 {rel} > {REL_TOL} (mine={a}, ref={b})")

    for rid, pr in pkg.get("by_recipe", {}).items():
        rr = ref.get("recipes", {}).get(rid)
        if rr is None:
            failures.append(f"参考缺少配方 {rid}")
            continue
        for key in RELATION_KEYS:
            p = pr["relationships"][key]
            r = rr["relationships"][key]
            cmp_scalar(p.get("r_hp"), r.get("r_partial_hp"), f"{rid}.{key}.r_partial")
            cmp_scalar(p.get("r_raw_hp"), r.get("r_raw_hp"), f"{rid}.{key}.r_raw")
        for ch in COMPARE_CHANNELS:
            pc = pr["channels"][ch]
            rc = rr["channels"][ch]
            cmp_scalar(pc["mean_hp"], rc["mean_ticks_hp"], f"{rid}.{ch}.mean")
            cmp_scalar(pc["std_hp"], rc["std_ticks_hp"], f"{rid}.{ch}.std")
            cmp_scalar(pc["mean_engineering_hp"], rc["mean_eng_hp"], f"{rid}.{ch}.mean_eng")
            cmp_scalar(pc["std_engineering_hp"], rc["std_eng_hp"], f"{rid}.{ch}.std_eng")
        cmp_scalar(pr["total_weight"]["total_engineering_hp"],
                   rr["total_weight_kg_hp"], f"{rid}.total_weight_kg")

    pp = pkg.get("within_recipe_pooled", {}).get("relationships", {})
    rp = ref.get("within_recipe_pooled", {}).get("relationships", {})
    for key in RELATION_KEYS:
        if key in pp and key in rp:
            cmp_scalar(pp[key].get("r_hp"), rp[key].get("r_partial_hp"),
                       f"pooled.{key}.r_partial")

    return {
        "n_compared": n_compared,
        "max_relative_error": max_rel,
        "max_abs_error_at_zero": str(max_zero_abs),
        "worst_rel_location": worst_rel_loc,
        "failures": failures,
    }


# ---------------------------------------------------------------- 场景检查
def _run_reference(repo: Path, dataset: Path) -> dict[str, Any]:
    out = dataset / "truth" / "reference.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    proc = _run([sys.executable, "-I", str(repo / "tools" / "highprec_reference.py"),
                 str(dataset), "--out", str(out)], cwd=repo, timeout=1200)
    if proc.returncode != 0:
        raise RuntimeError(f"参考实现失败 {dataset}: {proc.stderr[-2000:]}")
    return _load_json(out)


def _run_analyzer_cli(repo: Path, dataset: Path, out: Path,
                      measure_rss: bool = False, timeout: int = 1200) -> dict[str, Any]:
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [sys.executable, "-m", "powder_audit.cli", "analyze", str(dataset),
           "--out", str(out)]
    if measure_rss:
        cmd.append("--measure-rss")
    proc = _run(cmd, cwd=repo, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError(f"分析 CLI 失败 {dataset}: {proc.stderr[-2000:]}\n{proc.stdout[-1000:]}")
    return _load_json(out)


def _check_scenarios(col: CheckCollector, repo: Path, runs_dir: Path) -> dict[str, dict]:
    data_root = repo / "data" / "scenarios"
    if not data_root.exists() or not all((data_root / k).is_dir() for k in SCENARIO_KINDS):
        generate_scenarios(data_root)
    reports: dict[str, dict] = {}
    for kind in SCENARIO_KINDS:
        ds = data_root / kind
        ref = _run_reference(repo, ds)
        pkg = _run_analyzer_cli(repo, ds, runs_dir / f"{kind}.report.json")
        reports[kind] = pkg
        cmp_res = compare_reports(pkg, ref)
        ok = not cmp_res["failures"]
        col.add(
            f"precision::{kind}",
            f"[{kind}] 与80位高精度参考一致（阈值 rel≤1e-6 / zero abs≤1e-9）",
            ok,
            "; ".join(cmp_res["failures"][:5]) or (
                f"比对 {cmp_res['n_compared']} 项，最大相对误差 "
                f"{cmp_res['max_relative_error']:.3e}（{cmp_res['worst_rel_location']}），"
                f"零值最大绝对误差 {cmp_res['max_abs_error_at_zero']}"),
            {k: v for k, v in cmp_res.items() if k != "failures"},
        )
        _check_scenario_semantics(col, kind, ds, pkg)
        _check_design_verdicts(col, kind, ds, pkg)
    return reports


def _check_design_verdicts(col: CheckCollector, kind: str, ds: Path, pkg: dict) -> None:
    design = _load_json(ds / "truth" / "design.json")
    mismatches = []
    checked = 0
    for rc in design["recipes"]:
        rid = rc["recipe_id"]
        expected = rc.get("expected_verdict", {})
        actual = pkg["by_recipe"].get(rid, {})
        for key, exp_v in expected.items():
            got = actual.get("relationships", {}).get(key, {}).get("verdict")
            checked += 1
            if got != exp_v:
                mismatches.append(f"{rid}.{key}: 设计期望 {exp_v}, 实得 {got}")
    col.add(
        f"truth_verdict::{kind}",
        f"[{kind}] 每个配方的方向判定与 truth/design.json 结构真值一致",
        not mismatches,
        "; ".join(mismatches[:8]) or f"{checked} 个配方×关系判定全部一致",
        {"checked": checked},
    )


def _check_scenario_semantics(col: CheckCollector, kind: str, ds: Path, pkg: dict) -> None:
    """题目第 3 条点名的三种温度情形必须给出合理报告。"""
    recipes = pkg["by_recipe"]
    if kind == "case_const_temp":
        bad = [rid for rid, r in recipes.items()
               if r["relationships"]["scale_pair_after_temperature"]["status"] != "constant_control_raw"]
        vals = [Decimal(r["relationships"]["scale_pair_after_temperature"]["r_hp"])
                for r in recipes.values()]
        positive = all(v > Decimal("0.5") for v in vals)
        col.add(
            "semantics::const_temp",
            "情形1 温度完全相同：识别零方差协变量，退化为普通相关且方向为正",
            not bad and positive,
            f"status 异常配方={bad}; 各配方 r(A,B|T)= {[str(v)[:8] for v in vals]}",
        )
    elif kind == "case_temp_explains_all":
        ab_zero = all(r["relationships"]["scale_pair_after_temperature"]["r_hp"] == "0"
                      for r in recipes.values())
        hd_zero = all(r["relationships"]["humidity_drop_after_temperature"]["r_hp"] == "0"
                      for r in recipes.values())
        raw_strong = all(Decimal(r["relationships"]["scale_pair_after_temperature"]["r_raw_hp"]) > Decimal("0.9")
                         for r in recipes.values())
        verdicts = {r["relationships"]["scale_pair_after_temperature"]["verdict"]
                    for r in recipes.values()}
        col.add(
            "semantics::temp_explains_all",
            "情形2 波动全由温度解释：原始相关很强但剔除温度后偏相关严格为0，判无法判断方向",
            ab_zero and hd_zero and raw_strong and verdicts == {"undecidable"},
            f"AB偏相关全零={ab_zero}; HD偏相关全零={hd_zero}; 原始r均>0.9={raw_strong}; 判定集合={verdicts}",
        )
    elif kind == "case_temp_most_independent":
        sp = [r["relationships"]["scale_pair_after_temperature"] for r in recipes.values()]
        hd = [r["relationships"]["humidity_drop_after_temperature"] for r in recipes.values()]
        ab_ok = all(s["verdict"] == "positive" and Decimal(s["r_hp"]) > Decimal("0.25")
                    and Decimal(s["r_raw_hp"]) > Decimal(s["r_hp"]) for s in sp)
        hd_ok = all(h["verdict"] == "positive" and Decimal(h["r_hp"]) > Decimal("0.2") for h in hd)
        col.add(
            "semantics::temp_most_independent",
            "情形3 温度解释大部分但仍有独立信号：剔除后仍为显著正相关，且原始相关被温度放大",
            ab_ok and hd_ok,
            "AB partial 区间=[" + ",".join(str(s["r_hp"])[:6] for s in sp) +
            "]; HD partial 区间=[" + ",".join(str(h["r_hp"])[:6] for h in hd) + "]",
        )
    elif kind == "case_negative_signal":
        sp = [r["relationships"]["scale_pair_after_temperature"] for r in recipes.values()]
        hd = [r["relationships"]["humidity_drop_after_temperature"] for r in recipes.values()]
        ok = all(s["verdict"] == "negative" and Decimal(s["r_hp"]) < Decimal("-0.2") for s in sp)
        ok2 = all(h["verdict"] == "negative" and Decimal(h["r_hp"]) < Decimal("-0.2") for h in hd)
        col.add(
            "semantics::negative",
            "附加负相关场景：工具能正确判负（证明不止会报正）",
            ok and ok2,
            "AB partial=[" + ",".join(str(s["r_hp"])[:7] for s in sp) +
            "]; HD partial=[" + ",".join(str(h["r_hp"])[:7] for h in hd) + "]",
        )


# ---------------------------------------------------------------- 尺度不变
# 尺度变换矩阵。题目第 2 条说的是“统一改读数原点或换单位”，因此同一
# 台秤的两种读数使用共同的仿射参数（否则 B−A 落料偏差的含义会被改变，
# 那已经是另一个量）。另外单列“只给一号秤加临时配重”的情形：纯平移
# 对任何相关都严格不变，用于复现题述旧报告反方向的故障现象。
_COUNTERWEIGHT = 10_000_000_000_000_000  # > 2^53，float64 相邻格不可区分
TRANSFORMS = {
    "counterweight_both_readings": {
        "reading_a": (1, _COUNTERWEIGHT),
        "reading_b": (1, _COUNTERWEIGHT),
    },
    "counterweight_reading_a_only": {
        "reading_a": (1, _COUNTERWEIGHT),
    },
    "unit_x1000_all_channels": {ch: (1000, 0) for ch in COMPARE_CHANNELS},
    "combined_uniform_affine": {
        "reading_a": (7, _COUNTERWEIGHT + 123_456_789),
        "reading_b": (7, _COUNTERWEIGHT + 123_456_789),
        "humidity": (3, 1_000_000),
        "temperature": (5, 9_000_000_000_000_000),
    },
}


def _write_transformed(src: Path, dst: Path, transform: dict[str, tuple[int, int]]) -> None:
    src_reports = src / "reports"
    dst_reports = dst / "reports"
    dst_reports.mkdir(parents=True, exist_ok=True)
    for csv_path in sorted(src_reports.glob("*.csv")):
        with open(csv_path, encoding="utf-8", newline="") as fh:
            reader = csv.reader(fh)
            rows = list(reader)
        header = rows[0]
        idx = {name: i for i, name in enumerate(header)}
        out_rows = [header]
        for row in rows[1:]:
            if len(row) != len(header):
                out_rows.append(row)  # 非法短行原样保留
                continue
            for ch, (mul, add) in transform.items():
                if ch in idx and row[idx[ch]].lstrip("-").isdigit():
                    z = int(row[idx[ch]])
                    row[idx[ch]] = str(mul * z + add)
            out_rows.append(row)
        with open(dst_reports / csv_path.name, "w", encoding="utf-8", newline="") as fh:
            csv.writer(fh).writerows(out_rows)


def _frac(s: str) -> Fraction:
    return Fraction(s)


def _check_invariance(col: CheckCollector, repo: Path, reports: dict[str, dict],
                      work: Path) -> None:
    from .pipeline import analyze_path
    for tname, transform in TRANSFORMS.items():
        all_ok = True
        details = []
        max_r_diff = Decimal(0)
        for kind in SCENARIO_KINDS:
            src = repo / "data" / "scenarios" / kind
            dst = work / "invariance" / tname / kind
            if dst.exists():
                shutil.rmtree(dst)
            _write_transformed(src, dst, transform)
            tr = analyze_path(dst)
            orig = reports[kind]
            for rid, op in orig["by_recipe"].items():
                tp = tr["by_recipe"].get(rid)
                if tp is None:
                    all_ok = False
                    details.append(f"{kind}/{rid} 变换后缺配方")
                    continue
                for key in RELATION_KEYS:
                    o = op["relationships"][key]
                    t = tp["relationships"][key]
                    if o["verdict"] != t["verdict"]:
                        all_ok = False
                        details.append(f"{kind}/{rid}/{key} 判定变化 {o['verdict']}->{t['verdict']}")
                    if o["r_hp"] is not None and t["r_hp"] is not None:
                        d = abs(Decimal(o["r_hp"]) - Decimal(t["r_hp"]))
                        max_r_diff = max(max_r_diff, d)
                        if d > Decimal("1e-40"):
                            all_ok = False
                            details.append(f"{kind}/{rid}/{key} r 变化 {d}")
                # 换回原尺度：均值精确反演、方差按倍率平方、总权重线性反演。
                for ch, (mul, add) in transform.items():
                    oc = op["channels"][ch]
                    tc = tp["channels"][ch]
                    if _frac(tc["mean_exact"]) != mul * _frac(oc["mean_exact"]) + add:
                        all_ok = False
                        details.append(f"{kind}/{rid}/{ch} 均值尺度回代失败")
                    if _frac(tc["variance_exact"]) != mul * mul * _frac(oc["variance_exact"]):
                        all_ok = False
                        details.append(f"{kind}/{rid}/{ch} 方差尺度回代失败")
                if "reading_a" in transform:
                    mul, add = transform["reading_a"]
                    n = op["n_valid"]
                    ot = op["total_weight"]["total_ticks"]
                    tt = tp["total_weight"]["total_ticks"]
                    if tt != mul * ot + add * n:
                        all_ok = False
                        details.append(f"{kind}/{rid} 总权重尺度回代失败")
        col.add(
            f"invariance::{tname}",
            f"尺度不变性 [{tname}]：相关方向/判定不变，均值方差总权重可精确换回原尺度",
            all_ok,
            "; ".join(details[:6]) or f"4 场景全部配方通过；偏相关最大数值差 {max_r_diff}",
            {"max_r_hp_diff": str(max_r_diff)},
        )


def _check_tick_separation(col: CheckCollector, work: Path) -> None:
    """极大整数刻度下相差一格的合法读数必须能被分开。"""
    import statistics
    from .pipeline import analyze_path
    base = 10_000_000_000_000_000  # > 2^53：此处 float64 ULP=2
    # 8 行里第 2 行的超大刻度取 base+1（A）或 base（B），两者恰好差一格，
    # 而 float64 把 base+1 舍入成 base。
    def rows_with(second_a: int) -> list[list]:
        return [
            ["T0", "R1", "早班", "BR1", "20260101060000", 4500, 25000, base + 0, 500000],
            ["T1", "R1", "早班", "BR1", "20260101060100", 4510, 25001, second_a, 500100],
            ["T2", "R1", "早班", "BR1", "20260101060200", 4490, 24999, base + 2, 499900],
            ["T3", "R1", "早班", "BR1", "20260101060300", 4505, 25000, base + 3, 500050],
            ["T4", "R1", "早班", "BR1", "20260101060400", 4502, 25001, base + 100, 500200],
            ["T5", "R1", "早班", "BR1", "20260101060500", 4498, 24999, base + 101, 499800],
            ["T6", "R1", "早班", "BR1", "20260101060600", 4501, 25000, base + 102, 500100],
            ["T7", "R1", "早班", "BR1", "20260101060700", 4499, 25001, base + 103, 499900],
        ]

    reports = []
    float_means = {}
    for variant, second_a in (("a_tick_plus_1", base + 1), ("b_tick_zero", base)):
        d = work / "ticksep" / variant / "reports"
        d.mkdir(parents=True, exist_ok=True)
        with open(d / "t.csv", "w", encoding="utf-8", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["id", "recipe", "shift", "report", "ts",
                        "humidity", "temperature", "reading_a", "reading_b"])
            w.writerows(rows_with(second_a))
        reports.append(analyze_path(d.parent))
        float_means[variant] = statistics.mean(float(r[7]) for r in rows_with(second_a))
    ra, rb = reports
    ma = Fraction(ra["by_recipe"]["R1"]["channels"]["reading_a"]["mean_exact"])
    mb = Fraction(rb["by_recipe"]["R1"]["channels"]["reading_a"]["mean_exact"])
    pipeline_separates = (ma - mb) == Fraction(1, 8)
    naive_collides = float(base + 1) == float(base)
    naive_same = float_means["a_tick_plus_1"] == float_means["b_tick_zero"]
    ok = pipeline_separates and naive_collides and naive_same
    col.add(
        "tick_separation_large_scale",
        "极大整数刻度（>2^53）下相差一格的读数：整数管线可分，float64 朴素法相撞",
        ok,
        f"精确均值差 A-B={float(ma - mb):.3e}（应为 1/8=0.125 tick）；"
        f"float(base+1)==float(base): {naive_collides}；朴素 float 均值两份相同: {naive_same}",
        {"exact_mean_delta": str(ma - mb), "naive_float_collision": naive_collides},
    )


# ---------------------------------------------------------------- 拆合一致
def _check_split_merge_small(col: CheckCollector, work: Path) -> None:
    import random
    from .pipeline import analyze_path
    rng = random.Random(424242)
    header = ["id", "recipe", "shift", "report", "ts",
              "humidity", "temperature", "reading_a", "reading_b"]
    all_rows = []
    for i in range(360):
        rid = f"R{(i % 2) + 1:03d}"
        h = 4500 + rng.randint(-300, 300)
        t = 25000 + rng.randint(-800, 800)
        a = 500000 + rng.randint(-5000, 5000)
        b = 500100 + 2 * (h - 4500) + rng.randint(-4000, 4000)
        all_rows.append([f"S{i:06d}", rid, "早班", "BR-SPLIT", f"2026010106{i % 60:02d}00",
                         h, t, a, b])
    split_dir = work / "split_small" / "split" / "reports"
    split_dir.mkdir(parents=True, exist_ok=True)
    for k in range(3):  # 拆成 3 份班报
        with open(split_dir / f"report_{k+1:02d}.csv", "w", encoding="utf-8", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(header)
            for row in all_rows[k * 120:(k + 1) * 120]:
                w.writerow(row)
    merged_dir = work / "split_small" / "merged"
    merged_dir.mkdir(parents=True, exist_ok=True)
    with open(merged_dir / "all_records.csv", "w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        w.writerows(all_rows)
    r_split = analyze_path(split_dir.parent)
    r_merge = analyze_path(merged_dir)
    diffs = []
    if r_split["counts"]["valid"] != r_merge["counts"]["valid"]:
        diffs.append("valid 计数不一致")
    for rid in r_split["by_recipe"]:
        a = r_split["by_recipe"][rid]
        b = r_merge["by_recipe"][rid]
        for key in RELATION_KEYS:
            if a["relationships"][key]["r_hp"] != b["relationships"][key]["r_hp"]:
                diffs.append(f"{rid}/{key} r_hp 不一致")
        for ch in COMPARE_CHANNELS:
            if a["channels"][ch]["mean_exact"] != b["channels"][ch]["mean_exact"]:
                diffs.append(f"{rid}/{ch} mean_exact 不一致")
            if a["channels"][ch]["variance_exact"] != b["channels"][ch]["variance_exact"]:
                diffs.append(f"{rid}/{ch} variance_exact 不一致")
        if a["total_weight"]["total_ticks"] != b["total_weight"]["total_ticks"]:
            diffs.append(f"{rid} total_ticks 不一致")
    col.add(
        "split_merge_small",
        "小规模：3 份班报分别读取后按配方合并 == 单文件全批（整数充分统计量逐位一致）",
        not diffs,
        "; ".join(diffs[:6]) or f"valid={r_split['counts']['valid']}，全部精确字段一致",
    )


# ---------------------------------------------------------------- 全量基准
def _concat_reports(repo_dataset: Path, out_csv: Path) -> int:
    """把 reports 下所有班报拼成一个全批 CSV（只写一次表头）。"""
    out_csv.parent.mkdir(parents=True, exist_ok=True)
    files = sorted((repo_dataset / "reports").glob("*.csv"))
    n = 0
    with open(out_csv, "w", encoding="utf-8", newline="") as out:
        first = True
        for f in files:
            with open(f, encoding="utf-8", newline="") as fh:
                lines = fh.readlines()
            if first:
                out.writelines(lines)
                first = False
            else:
                out.writelines(lines[1:])  # 跳过该文件表头
            n += len(lines) - 1
    return n


def _check_benchmark(col: CheckCollector, repo: Path, work: Path) -> None:
    ds = repo / "data" / "benchmark_2m"
    if not (ds / "reports").is_dir() or not list((ds / "reports").glob("*.csv")):
        proc = _run([sys.executable, "-m", "powder_audit.cli", "generate",
                     "benchmark", "--out", str(ds)], cwd=repo, timeout=1800)
        if proc.returncode != 0:
            raise RuntimeError(f"基准生成失败: {proc.stderr[-2000:]}")

    t_ref = time.perf_counter()
    ref = _run_reference(repo, ds)
    ref_time = time.perf_counter() - t_ref

    bench_report_path = repo / "verification" / "benchmark_report.json"
    t_an = time.perf_counter()
    pkg = _run_analyzer_cli(repo, ds, bench_report_path, measure_rss=True, timeout=1800)
    an_time = time.perf_counter() - t_an

    cmp_res = compare_reports(pkg, ref)
    bench_metrics: dict[str, Any] = {k: v for k, v in cmp_res.items() if k != "failures"}
    bench_metrics.update({
        "reference_seconds": round(ref_time, 2),
        "analyze_seconds": round(an_time, 2),
        "rows_read": pkg["counts"]["rows_read"],
        "valid": pkg["counts"]["valid"],
    })
    col.add(
        "precision_2m_128",
        "200万行/128配方：包结果对80位高精度参考满足 1e-6 相对 / 1e-9 零绝对误差",
        not cmp_res["failures"],
        "; ".join(cmp_res["failures"][:5]) or (
            f"比对 {cmp_res['n_compared']} 项；最大相对误差 "
            f"{cmp_res['max_relative_error']:.3e}（{cmp_res['worst_rel_location']}）；"
            f"零值最大绝对误差 {cmp_res['max_abs_error_at_zero']}"),
        bench_metrics,
    )

    # 类别真值核对（design.json 的期望判定 + 严格零配方）。
    design = _load_json(ds / "truth" / "design.json")
    verdict_bad, zero_bad, class_detail = [], [], []
    for rc in design["recipes"]:
        rid, cls = rc["recipe_id"], rc["class"]
        pr = pkg["by_recipe"][rid]
        sp = pr["relationships"]["scale_pair_after_temperature"]
        hd = pr["relationships"]["humidity_drop_after_temperature"]
        exp = rc["expected_verdict"]
        if sp["verdict"] != exp["scale_pair_after_temperature"]:
            verdict_bad.append(f"{rid}({cls}) AB {sp['verdict']}!={exp['scale_pair_after_temperature']}")
        if hd["verdict"] != exp["humidity_drop_after_temperature"]:
            verdict_bad.append(f"{rid}({cls}) HD {hd['verdict']}!={exp['humidity_drop_after_temperature']}")
        if cls in ("zero", "extreme_zero"):
            if sp["r_hp"] != "0" or hd["r_hp"] != "0":
                zero_bad.append(f"{rid}({cls}) AB={sp['r_hp']} HD={hd['r_hp']}")
        class_detail.append(f"{rid}:{cls}:{sp['verdict']}/{sp['r_hp'][:7]}")
    col.add(
        "truth_classes_2m",
        "128 配方真值类别全部复现：64正/32负/31严格零(含极端精度组)/1极端非零",
        not verdict_bad and not zero_bad,
        (f"判定不符 {len(verdict_bad)}: {verdict_bad[:4]}; 零配方非零 {len(zero_bad)}: {zero_bad[:4]}"
         if (verdict_bad or zero_bad) else "128 组方向判定与零真值全部正确（含 R126 极大原点+3温级）"),
        {"verdict_mismatches": verdict_bad[:10], "zero_violations": zero_bad[:10]},
    )

    # 内存预算。
    rss = pkg.get("process", {}).get("peak_rss_mib")
    mem_ok = rss is not None and rss <= MEMORY_LIMIT_MIB
    col.add(
        "memory_96mib_2m",
        f"200万行分析进程峰值 RSS ≤ {MEMORY_LIMIT_MIB:.0f} MiB（流式累加，不载入行数据）",
        mem_ok,
        f"实测峰值 RSS = {rss} MiB（ru_maxrss，{pkg.get('process', {}).get('platform')}）；"
        f"分析耗时 {an_time:.1f}s",
        {"peak_rss_mib": rss, "limit_mib": MEMORY_LIMIT_MIB,
         "wall_seconds": pkg.get("process", {}).get("wall_seconds_including_startup")},
    )

    # 拆班报合并 vs 全批单文件。拼接文件放在临时目录，必须显式带上原数据集
    # 的清单与配方表，否则注入的未知配方非法行会在“裸文件”口径下被当成有效。
    from .dataset import load_manifest
    from .pipeline import analyze_path
    concat_csv = work / "benchmark_concat" / "all_records.csv"
    n_concat = _concat_reports(ds, concat_csv)
    concat_report = analyze_path(concat_csv, manifest=load_manifest(ds))
    diffs = []
    if concat_report["counts"]["valid"] != pkg["counts"]["valid"]:
        diffs.append(
            f"valid {concat_report['counts']['valid']} != {pkg['counts']['valid']} "
            f"(invalid {concat_report['counts']['invalid']} vs {pkg['counts']['invalid']})")
    for rid, op in pkg["by_recipe"].items():
        tp = concat_report["by_recipe"].get(rid)
        if tp is None:
            diffs.append(f"合并文件缺 {rid}")
            continue
        for key in RELATION_KEYS:
            if op["relationships"][key]["r_hp"] != tp["relationships"][key]["r_hp"]:
                diffs.append(f"{rid}/{key} r_hp 不同")
        for ch in COMPARE_CHANNELS:
            if op["channels"][ch]["mean_exact"] != tp["channels"][ch]["mean_exact"]:
                diffs.append(f"{rid}/{ch} mean_exact 不同")
    col.add(
        "split_merge_2m",
        "200万行：16份班报目录分析与拼接成全批单文件分析结果逐字段一致（同配方表口径）",
        not diffs and n_concat == pkg["counts"]["rows_read"],
        "; ".join(diffs[:6]) or f"拼接 {n_concat} 行，valid={pkg['counts']['valid']}，"
                                f"{len(pkg['by_recipe'])} 配方全部精确一致",
        {"concat_rows": n_concat, "concat_valid": concat_report["counts"]["valid"]},
    )


# ---------------------------------------------------------------- 单测
def _check_unittest(col: CheckCollector, repo: Path) -> None:
    log_path = repo / "verification" / "unittest_output.txt"
    proc = _run([sys.executable, "-m", "unittest", "discover", "-s", "tests",
                 "-p", "test_*.py", "-v"], cwd=repo, timeout=900)
    log_path.write_text(proc.stdout + "\n" + proc.stderr, encoding="utf-8")
    tail = (proc.stdout + proc.stderr)[-1200:]
    ran = 0
    for token in (proc.stdout + proc.stderr).splitlines():
        if token.startswith("Ran "):
            try:
                ran = int(token.split()[1])
            except (IndexError, ValueError):
                pass
    col.add(
        "unittest_suite",
        "内置 unittest 套件全部通过（精确矩/偏相关/不变量/拆合/三场景/极端精度）",
        proc.returncode == 0,
        f"Ran {ran} tests; returncode={proc.returncode}; 日志 verification/unittest_output.txt",
        {"tests_run": ran, "log": str(log_path.relative_to(repo)), "tail": tail[-400:]},
    )


def run_verification(repo_root: Path | str, full: bool = False,
                     keep_benchmark: bool = False) -> dict[str, Any]:
    repo = Path(repo_root)
    col = CheckCollector()
    runs_dir = repo / "verification" / "runs"
    runs_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir = repo / "tmp"
    tmp_dir.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="powder_verify_", dir=str(tmp_dir)))
    try:
        reports = _check_scenarios(col, repo, runs_dir)
        _check_invariance(col, repo, reports, work)
        _check_tick_separation(col, work)
        _check_split_merge_small(col, work)
        _check_unittest(col, repo)
        if full:
            _check_benchmark(col, repo, work)
        else:
            col.add(
                "benchmark_2m_skipped",
                "200万行/128配方全量检查（加 --full 执行）",
                True,
                "本次未运行；交付的 verification/acceptance_report.json 为 --full 运行产物时含此项",
            )
    finally:
        shutil.rmtree(work, ignore_errors=True)

    return {
        "tool": "powder_audit.verify",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "python": sys.version.split()[0],
        "platform": sys.platform,
        "full": full,
        "thresholds": {"nonzero_relative": str(REL_TOL), "zero_absolute": str(ZERO_ABS_TOL),
                       "memory_mib": MEMORY_LIMIT_MIB},
        "ok": col.ok,
        "n_checks": len(col.checks),
        "n_passed": sum(1 for c in col.checks if c["ok"]),
        "checks": col.checks,
    }
