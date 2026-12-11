#!/usr/bin/env python3
"""收敛与质量守恒验证工具（标准库实现，无第三方依赖）。

用法：
  python3 verify/check.py sweep  <cfg> <out_root> <n1,n2,n3,...> [key=val ...]
      逐网格细化运行 adv2d，解析 summary.txt，计算 L1/L2/Linf 收敛阶，
      并校验通量恒等式、非负性、开放算例入流对账。
  python3 verify/check.py replay <cfg> <out_dir> [key=val ...]
      单次可重放运行，打印全部关键指标。

退出码：所有硬性判据通过返回 0，否则返回 1。
"""
import math
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "build", "adv2d")


def parse_summary(path):
    out = {}
    with open(path) as f:
        for line in f:
            if "=" in line:
                k, v = line.split("=", 1)
                out[k.strip()] = float(v.strip())
    return out


def run(cfg, out_dir, extra):
    os.makedirs(out_dir, exist_ok=True)
    cmd = [BIN, cfg, "out_dir=" + out_dir] + list(extra)
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    if r.returncode != 0:
        sys.stderr.write(r.stdout + r.stderr)
        raise SystemExit("adv2d 运行失败: " + " ".join(cmd))
    return parse_summary(os.path.join(out_dir, "summary.txt"))


def order(prev, cur):
    return math.log(prev / cur) / math.log(2.0)


def cmd_sweep(args):
    cfg, out_root, ns_csv = args[0], args[1], args[2]
    extra = args[3:]
    ns = [int(x) for x in ns_csv.split(",")]
    rows = []
    print(f"{'nx':>5} {'L1':>12} {'p(L1)':>7} {'Linf':>12} {'p(Linf)':>8} "
          f"{'rel_flux':>11} {'min/peak':>11}")
    prev = None
    for n in ns:
        s = run(cfg, os.path.join(out_root, f"n{n}"),
                extra + [f"nx={n}", f"ny={n}"])
        p1 = order(prev["L1_error"], s["L1_error"]) if prev else float("nan")
        pi = order(prev["Linf_error"], s["Linf_error"]) if prev else float("nan")
        peak = max(abs(s["mass0"]), 1.0)
        rows.append((n, s, p1, pi))
        print(f"{n:>5} {s['L1_error']:>12.4e} {p1:>7.3f} "
              f"{s['Linf_error']:>12.4e} {pi:>8.3f} "
              f"{s['rel_flux_residual']:>11.2e} {s['min_value']/peak:>11.2e}")
        prev = s

    # ---------- 硬性判据 ----------
    failures = []
    # 1) 通量恒等式（机器精度量级，给 1e-12 容差）
    for n, s, _, _ in rows:
        if abs(s["rel_flux_residual"]) > 1e-12:
            failures.append(f"n={n} 通量恒等式残差 {s['rel_flux_residual']:.2e} 超 1e-12")
    # 2) 最后两级的 L1 收敛阶 >= 1.8（"至少二阶"目标，限制器激活区允许略低）
    if len(rows) >= 2:
        last_order = rows[-1][2]
        if not math.isfinite(last_order) or last_order < 1.8:
            failures.append(f"末两级 L1 收敛阶 {last_order:.3f} < 1.8")
    # 3) 细化后负浓度相对峰值可忽略（< 1e-4）
    nf, sf, _, _ = rows[-1]
    if sf["min_value"] / max(abs(sf["mass0"]), 1.0) < -1e-4:
        failures.append(f"最细网格负浓度 {sf['min_value']:.2e} 超出 -1e-4 峰值")
    # 4) 开放算例：入流簿记相对偏差随网格下降且末级 < 2%
    if "inflow_bookkeep_rel_error" in rows[-1][1]:
        errs = [r[1]["inflow_bookkeep_rel_error"] for r in rows]
        if abs(errs[-1]) > 0.02:
            failures.append(f"入流对账末级偏差 {errs[-1]:.3%} 超 2%")
        if not (abs(errs[-1]) <= abs(errs[0]) * 1.05):
            failures.append(f"入流对账偏差未随网格改善: {errs}")

    print("\n判据：")
    if failures:
        for x in failures:
            print("  [失败] " + x)
        return 1
    print("  [通过] 通量恒等式 ≤1e-12；末两级 L1 阶 ≥1.8；"
          "负浓度可忽略；（开放算例）入流对账 ≤2% 且收敛")
    return 0


def cmd_replay(args):
    cfg, out_dir = args[0], args[1]
    extra = args[2:]
    s = run(cfg, out_dir, extra)
    for k in sorted(s):
        print(f"{k} = {s[k]:.15g}")
    return 0


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(1)
    mode = sys.argv[1]
    if mode == "sweep":
        raise SystemExit(cmd_sweep(sys.argv[2:]))
    if mode == "replay":
        raise SystemExit(cmd_replay(sys.argv[2:]))
    print(__doc__)
    raise SystemExit(1)


if __name__ == "__main__":
    main()
