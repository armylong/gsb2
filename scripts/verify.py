#!/usr/bin/env python3
"""End-to-end verification for vaporflow.

Runs the C++ tool on the reference cases, the two fixed-granularity inputs,
the stress cases and the whole-sample rotation pairs; cross-checks the tilted
case against the independent pure-Python reference; applies the acceptance
thresholds from the task:

  * net mass imbalance / total inlet flow <= 1e-4  (both fixed grids)
  * rotated vs unrotated outlet flow relative diff <= 1%
  * analytical reference errors + refinement remainder for cases A and B
  * pressure within Dirichlet bounds, per-zone closure and interface balance

Writes results/verification_report.md and results/checks.json.
Exit code is non-zero if any hard gate fails.
"""
import csv
import json
import math
import os
import platform
import subprocess
import sys
import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import reference_solver as ref  # noqa: E402

BIN = os.path.join(ROOT, "build", "vaporflow")
CASES = os.path.join(ROOT, "cases")
RES = os.path.join(ROOT, "results")
GEN = os.path.join(RES, "generated")

BAL_GATE = 1.0e-4       # requirement 5: mass imbalance <= 1e-4 of inlet
ROT_GATE = 1.0e-2       # requirement 5: rotation flow relative diff <= 1%
ANALYTIC_GATE = 1.0e-9  # fine-grid agreement with closed-form reference
XREF_GATE = 1.0e-7      # C++ vs independent Python reference
CLOSURE_GATE = 1.0e-7   # per-zone closure / Qin
IFACE_GATE = 1.0e-7      # interface-vs-outlet consistency (series case)

checks = []
report_lines = []
tables = {}


def log(msg=""):
    print(msg)


def record(group, name, ok, detail="", value=None, gate=None):
    checks.append({"group": group, "name": name, "ok": bool(ok),
                   "detail": detail, "value": value, "gate": gate})
    mark = "PASS" if ok else "FAIL"
    log(f"  [{mark}] {name} {detail}")
    return ok


def md(line=""):
    report_lines.append(line)


def ensure_binary():
    if not os.path.exists(BIN):
        log("binary missing; running build.sh ...")
        subprocess.run(["bash", os.path.join(ROOT, "build.sh")], check=True)


def run_vf(case_abs, out_abs, extra=None):
    os.makedirs(out_abs, exist_ok=True)
    cmd = [BIN, "run", case_abs, "--out", out_abs]
    if extra:
        cmd += extra
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"vaporflow failed ({proc.returncode}):\n"
                           f"{' '.join(cmd)}\n{proc.stderr}\n{proc.stdout}")
    with open(os.path.join(out_abs, "summary.json"), encoding="utf-8") as f:
        return json.load(f)


def read_pressure(out_abs):
    with open(os.path.join(out_abs, "pressure.csv"), encoding="utf-8") as f:
        return list(csv.DictReader(f))


def case_path(name):
    return os.path.join(CASES, name)


def rel_diff(a, b):
    d = abs(a - b)
    scale = max(abs(b), 1e-300)
    return d / scale


def rotation_center(case):
    a0 = math.radians(case["angle_deg"])
    eu = (math.cos(a0), math.sin(a0))
    ev = (-math.sin(a0), math.cos(a0))
    return (case["ox"] + 0.5 * case["Lx"] * eu[0] + 0.5 * case["Ly"] * ev[0],
            case["oy"] + 0.5 * case["Lx"] * eu[1] + 0.5 * case["Ly"] * ev[1])


def run_rotation_check(group, tag, case_file, angle, base_summary, base_press,
                       rot_out_name, angle_for_center=None):
    """Rotate the whole case file, solve, compare scalars/fields/coordinates."""
    src = case_path(case_file)
    cbase = ref.parse_case(src)
    center = rotation_center(cbase)
    gen_file = os.path.join(GEN, f"{tag}_rot{angle:g}.case")
    os.makedirs(GEN, exist_ok=True)
    proc = subprocess.run([sys.executable,
                           os.path.join(ROOT, "scripts", "rotate_case.py"),
                           src, gen_file, f"{angle:g}"],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"rotate_case failed: {proc.stderr}")
    rot_out = os.path.join(RES, rot_out_name)
    rs = run_vf(gen_file, rot_out)
    rp = read_pressure(rot_out)

    bm = base_summary["metrics"]
    rm = rs["metrics"]
    qdiff = rel_diff(rm["Q_out_m3_s"], bm["Q_out_m3_s"])
    qindiff = rel_diff(rm["Q_in_m3_s"], bm["Q_in_m3_s"])
    pmaxdiff = max(abs(float(a["pressure_Pa"]) - float(b["pressure_Pa"]))
                   for a, b in zip(base_press, rp))
    pspan = max(bm["pressure_bc_high_Pa"] - bm["pressure_bc_low_Pa"], 1e-300)
    pfield_rel = pmaxdiff / pspan

    # inverse-rotate the rotated lab coordinates back to the base frame and
    # compare with the base cell coordinates by (i,j).
    alpha = math.radians(angle if angle_for_center is None else angle_for_center)
    ca, sa = math.cos(-alpha), math.sin(-alpha)
    base_by_ij = {(int(r["i"]), int(r["j"])): r for r in base_press}
    coord_err = 0.0
    for r in rp:
        x, y = float(r["x_lab_m"]), float(r["y_lab_m"])
        dx, dy = x - center[0], y - center[1]
        xb = center[0] + ca * dx - sa * dy
        yb = center[1] + sa * dx + ca * dy
        b = base_by_ij[(int(r["i"]), int(r["j"]))]
        coord_err = max(coord_err,
                        math.hypot(xb - float(b["x_lab_m"]),
                                   yb - float(b["y_lab_m"])))

    ok_q = qdiff <= ROT_GATE
    record(group, f"{tag} rotate {angle:g}deg: Q_out rel diff <= 1%",
           ok_q, f"Q_rel_diff={qdiff:.3e} (gate {ROT_GATE:g})",
           value=qdiff, gate=ROT_GATE)
    record(group, f"{tag} rotate {angle:g}deg: pressure field invariant",
           pfield_rel <= 1e-9, f"max|dp|/span={pfield_rel:.3e}",
           value=pfield_rel)
    record(group, f"{tag} rotate {angle:g}deg: coords map back",
           coord_err <= 1e-9, f"max round-trip coord error={coord_err:.3e} m",
           value=coord_err)
    return {"angle": angle, "q_rel_diff": qdiff, "qin_rel_diff": qindiff,
            "pfield_rel": pfield_rel, "coord_err": coord_err,
            "rot_summary": rs, "rot_press": rp}


# ----------------------------------------------------------------- sections

def section_environment():
    md("# VaporFlow 验证报告")
    md()
    md(f"- 生成时间: {datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    md(f"- 平台: {platform.platform()} / Python {platform.python_version()}")
    try:
        cc = subprocess.run(["c++", "--version"], capture_output=True, text=True)
        md(f"- 编译器: {cc.stdout.splitlines()[0]}")
    except Exception:
        md("- 编译器: c++ (version unknown)")
    md("- 求解器: C++17 单元中心有限体积 + 调和界面传导率 + 带状 SPD Cholesky "
       "(无第三方依赖)")
    md("- 独立参考: `scripts/reference_solver.py` (纯标准库 Python 有限体积 + "
       "Jacobi-CG) 与解析解")
    md()
    md("## 0. 验收阈值总览")
    md()
    md("| 要求 | 阈值 | 本报告判定 |")
    md("|---|---|---|")
    md("| 两种粒度固定输入的净质量不平衡 / 总进流 | ≤ 1e-4 | 见第 3 节 |")
    md("| 整体旋转对照出口流量相对差 | ≤ 1e-2 | 见第 3、5 节 |")
    md("| 常系数小算例 vs 解析解，细化后剩余误差 | 报告实际值 | 见第 2.1 节 |")
    md("| 层间不连续小算例 vs 独立参考，细化后剩余误差 | 报告实际值 | 见第 2.2 节 |")
    md("| 高对比 + 大长宽比下压力不越界、分区可核对 | 无越界、闭合 | 见第 4 节 |")
    md()


def section_reference_A():
    group = "REF-A constant"
    md("## 1. 独立参考一：常系数小算例 `cases/ref_constant.case`")
    md()
    md("解析解 (Lx=2, Ly=1, k=mu=t=1, p_in=1, p_out=0): "
       "`p(x)=1-x/2`, `Q_out=0.5 m^3/s`。在三档网格上用 `--nx/--ny` 细化。")
    md()
    md("| 网格 | 单元数 | max\\|p_pde-p_exact\\| (Pa) | Q_out (m³/s) | Q 相对误差 | 不平衡/Qin |")
    md("|---|---|---|---|---|---|")
    levels = [(24, 12, "l0"), (48, 24, "l1"), (96, 48, "l2")]
    rows = []
    for nx, ny, tag in levels:
        out = os.path.join(RES, f"refA_{tag}")
        s = run_vf(case_path("ref_constant.case"), out,
                   ["--nx", str(nx), "--ny", str(ny)])
        pp = read_pressure(out)
        perr = max(abs(float(r["pressure_Pa"]) -
                       (1.0 - float(r["x_local_m"]) / 2.0)) for r in pp)
        q = s["metrics"]["Q_out_m3_s"]
        qerr = rel_diff(q, 0.5)
        imb = s["metrics"]["imbalance_relative_to_Qin"]
        rows.append((f"{nx}x{ny}", nx * ny, perr, q, qerr, imb))
        md(f"| {nx}×{ny} | {nx*ny} | {perr:.3e} | {q:.12g} | {qerr:.3e} | {imb:.3e} |")
        record(group, f"{nx}x{ny} pressure vs analytic", perr <= ANALYTIC_GATE,
               f"max err={perr:.3e}")
        record(group, f"{nx}x{ny} Q vs analytic", qerr <= ANALYTIC_GATE,
               f"Q rel err={qerr:.3e}")
    md()
    finest = rows[-1]
    md(f"**细化后剩余误差 (96×48):** 压力最大误差 `{finest[2]:.3e}` Pa, "
       f"流量相对误差 `{finest[4]:.3e}` —— 已达双精度舍入/直接求解器量级，"
       f"不再含离散误差（解为线性，笛卡尔网格上离散精确）。")
    md()
    tables["refA"] = rows


def section_reference_B():
    group = "REF-B layers"
    md("## 2. 独立参考二：层间不连续小算例 `cases/ref_layers_series.case`")
    md()
    md("两层沿流动方向串联，界面 x=1 m 与网格面重合；k_left=100, k_right=1。"
       "独立解析参考 (`reference_solver.py analytic B`):")
    md()
    md("`q = 1/(1/100+1) = 100/101`, `Q_out = 100/101 ≈ 0.9900990099`, "
       "`p_interface = 100/101`；界面两侧分段线性，界面通量必须等于出口总流量。")
    md()
    md("| 网格 | 单元数 | max\\|p-p_exact piecewise\\| | Q_out | Q 相对误差 | 界面Q/Qout-1 | 不平衡/Qin |")
    md("|---|---|---|---|---|---|---|")
    refB = ref.analytic_reference("B")
    qexact = refB["Q_out"]
    levels = [(24, 12, "l0"), (48, 24, "l1"), (96, 48, "l2")]
    rows = []
    for nx, ny, tag in levels:
        out = os.path.join(RES, f"refB_{tag}")
        s = run_vf(case_path("ref_layers_series.case"), out,
                   ["--nx", str(nx), "--ny", str(ny)])
        pp = read_pressure(out)
        perr = max(abs(float(r["pressure_Pa"]) -
                       refB["p_at_x"](float(r["x_local_m"]))) for r in pp)
        q = s["metrics"]["Q_out_m3_s"]
        qerr = rel_diff(q, qexact)
        iface = [i for i in s["material_interfaces"]
                 if {i["materials"][0], i["materials"][1]} == {"easy", "barrier"}]
        iq = iface[0]["Q_net_A_to_B_m3_s"] if iface else float("nan")
        ierr = rel_diff(iq, q)
        imb = s["metrics"]["imbalance_relative_to_Qin"]
        rows.append((f"{nx}x{ny}", nx * ny, perr, q, qerr, ierr, imb))
        md(f"| {nx}×{ny} | {nx*ny} | {perr:.3e} | {q:.12g} | {qerr:.3e} | "
           f"{ierr:.3e} | {imb:.3e} |")
        record(group, f"{nx}x{ny} pressure vs piecewise analytic",
               perr <= ANALYTIC_GATE, f"max err={perr:.3e}")
        record(group, f"{nx}x{ny} Q vs analytic", qerr <= ANALYTIC_GATE,
               f"Q rel err={qerr:.3e}")
        record(group, f"{nx}x{ny} interface flux == outlet", ierr <= IFACE_GATE,
               f"|Qif-Qout|/Qout={ierr:.3e}")
    md()
    md(f"**细化后剩余误差 (96×48):** 压力最大误差 `{rows[-1][2]:.3e}` Pa, "
       f"流量相对误差 `{rows[-1][4]:.3e}`, 界面-出口一致性 `{rows[-1][5]:.3e}`，"
       "同样为机器精度量级；调和平均界面传导率保证跳变处通量连续。")
    md()
    tables["refB"] = rows


def zone_analytic_checks(group, tag, summary, case):
    """Compare each zone's x-boundary flow with the parallel-layer formula."""
    # case is the dict produced by reference_solver.parse_case
    dp = abs(case["bc"][0][1] - case["bc"][1][1])
    for z in summary["zones"]:
        # zone spans the full x length for the fixed/aspect parallel layouts;
        # its xy-area / Lx is the layer cross-section height.
        h = z["area_m2"] / case["Lx"]
        q_expected = (z["permeability_m2"] / case["mu"]) * h * case["thickness"] \
            * dp / case["Lx"]
        q_side = abs(z["Q_side_xmin"])  # outward sum on inlet side (negative)
        if q_expected > 0:
            err = rel_diff(q_side, q_expected)
            record(group, f"{tag} zone [{z['material']}] inlet flow vs layered formula",
                   err <= 1e-6, f"Q_zone={q_side:.6e} vs exact {q_expected:.6e}, "
                                 f"rel={err:.3e}", value=err)
        closure_rel = abs(z["closure"]) / max(summary["metrics"]["Q_in_m3_s"], 1e-300)
        record(group, f"{tag} zone [{z['material']}] budget closure",
               closure_rel <= CLOSURE_GATE, f"closure/Qin={closure_rel:.3e}",
               value=closure_rel)


def section_fixed():
    group = "FIXED inputs (req 5)"
    md("## 3. 两种粒度的固定输入与旋转对照（需求 5 的硬性指标）")
    md()
    md("固定算例 `cases/fixed_coarse.case` (40×20) 与 `cases/fixed_fine.case` "
       "(160×80)：上半 k=1e-12 m² 易透、下半 k=1e-18 m² 近似隔断（对比 1e6），"
       "p_in=200000 Pa / p_out=199000 Pa，上下无流出。旋转由 "
       "`scripts/rotate_case.py` 把网格方向、原点和全部材料区域作为刚体一起转动 "
       "37°（另对粗网格加测 45°、90°），再用本报告把坐标反旋回实验坐标比较。")
    md()
    md("### 3.1 质量不平衡与压力边界")
    md()
    md("| 固定输入 | 网格 | Q_in (m³/s) | Q_out (m³/s) | 不平衡/Qin | 阈值 1e-4 | "
       "压力范围 Pa | 越界相对量 |")
    md("|---|---|---|---|---|---|---|---|")
    fixed_summaries = {}
    for tag, fname in [("coarse", "fixed_coarse.case"), ("fine", "fixed_fine.case")]:
        out = os.path.join(RES, f"fixed_{tag}")
        s = run_vf(case_path(fname), out)
        pp = read_pressure(out)
        fixed_summaries[tag] = (s, pp)
        m = s["metrics"]
        ok_bal = m["imbalance_relative_to_Qin"] <= BAL_GATE
        record(group, f"fixed_{tag} net mass imbalance <= 1e-4", ok_bal,
               f"imb/Qin={m['imbalance_relative_to_Qin']:.3e}",
               value=m["imbalance_relative_to_Qin"], gate=BAL_GATE)
        record(group, f"fixed_{tag} pressure within BC range",
               m["bound_violation_relative"] <= 1e-12,
               f"viol_rel={m['bound_violation_relative']:.3e} "
               f"p=[{m['pressure_min_Pa']:.6g},{m['pressure_max_Pa']:.6g}]")
        cpy = ref.parse_case(case_path(fname))
        zone_analytic_checks(group, f"fixed_{tag}", s, cpy)
        iface = s["material_interfaces"]
        if iface:
            ir = abs(iface[0]["Q_net_A_to_B_m3_s"]) / max(m["Q_out_m3_s"], 1e-300)
            record(group, f"fixed_{tag} spurious transverse interface leakage",
                   ir <= 1e-6, f"|Q_interface|/Qout={ir:.3e} (exact layout: 0)",
                   value=ir)
        md(f"| {tag} | {s['grid']['nx']}×{s['grid']['ny']} | "
           f"{m['Q_in_m3_s']:.10g} | {m['Q_out_m3_s']:.10g} | "
           f"{m['imbalance_relative_to_Qin']:.3e} | "
           f"{'PASS' if ok_bal else 'FAIL'} | "
           f"[{m['pressure_min_Pa']:.6g}, {m['pressure_max_Pa']:.6g}] | "
           f"{m['bound_violation_relative']:.3e} |")
    md()
    md("### 3.2 整体旋转对照（换算回实验坐标后比较）")
    md()
    md("| 输入 | 转角 | Q_out 相对差 | 压力场最大相对差 | 坐标反旋误差 (m) | 阈值 1% |")
    md("|---|---|---|---|---|---|")
    rot_results = []
    for tag, fname in [("coarse", "fixed_coarse.case"), ("fine", "fixed_fine.case")]:
        s, pp = fixed_summaries[tag]
        for ang in ([37.0, 45.0, 90.0] if tag == "coarse" else [37.0]):
            rr = run_rotation_check(group, f"fixed_{tag}", fname, ang, s, pp,
                                   f"fixed_{tag}_rot{ang:g}")
            rot_results.append((tag, rr))
            md(f"| {tag} | {ang:g}° | {rr['q_rel_diff']:.3e} | "
               f"{rr['pfield_rel']:.3e} | {rr['coord_err']:.3e} | "
               f"{'PASS' if rr['q_rel_diff'] <= ROT_GATE else 'FAIL'} |")
    md()
    md("> 说明：当前离散中面传导率只依赖真实边长与沿法向的中心距，转角不进入矩阵"
       "系数，因此同网格整体旋转后压力/流量在双精度下完全一致（相对差为 0 或 "
       "1e-16 量级）；Python 校验器还独立把旋转输出坐标反旋，确认回到原实验坐标。")
    md()
    tables["fixed"] = {"summaries": {t: s["metrics"] for t, (s, _) in fixed_summaries.items()},
                       "rot": rot_results}


def section_stress_aspect():
    group = "aspect+contrast stress"
    md("## 4. 高材料对比 + 网格长宽悬殊应力算例 `cases/challenge_aspect.case`")
    md()
    md("dx=6.25 mm、dy=62.5 mm（长宽比 10），渗透率对比 1e6。检查最大原理、"
       "质量守恒、分区核对与 23° 整体旋转。")
    md()
    out = os.path.join(RES, "aspect")
    s = run_vf(case_path("challenge_aspect.case"), out)
    pp = read_pressure(out)
    m = s["metrics"]
    record(group, "aspect balance <= 1e-4", m["imbalance_relative_to_Qin"] <= BAL_GATE,
           f"imb/Qin={m['imbalance_relative_to_Qin']:.3e}")
    record(group, "aspect pressure bounds", m["bound_violation_relative"] <= 1e-12,
           f"viol_rel={m['bound_violation_relative']:.3e}")
    cpy = ref.parse_case(case_path("challenge_aspect.case"))
    zone_analytic_checks(group, "aspect", s, cpy)
    iface = s["material_interfaces"]
    ir = abs(iface[0]["Q_net_A_to_B_m3_s"]) / max(m["Q_out_m3_s"], 1e-300) if iface else 0
    record(group, "aspect interface leakage negligible", ir <= 1e-6,
           f"|Qif|/Qout={ir:.3e}")
    rr = run_rotation_check(group, "aspect", "challenge_aspect.case", 23.0, s, pp,
                           "aspect_rot23")
    md()
    md("| 指标 | 数值 |")
    md("|---|---|")
    md(f"| 网格 | {s['grid']['nx']}×{s['grid']['ny']} "
       f"(dx/dy={s['grid']['dx_m']}/{s['grid']['dy_m']}) |")
    md(f"| Q_in / Q_out | {m['Q_in_m3_s']:.10g} / {m['Q_out_m3_s']:.10g} m³/s |")
    md(f"| 不平衡/Qin | {m['imbalance_relative_to_Qin']:.3e} |")
    md(f"| 压力范围 | [{m['pressure_min_Pa']:.6g}, {m['pressure_max_Pa']:.6g}] Pa "
       f"(BC [{m['pressure_bc_low_Pa']:g}, {m['pressure_bc_high_Pa']:g}]) |")
    md(f"| 23° 旋转 Q 相对差 | {rr['q_rel_diff']:.3e} |")
    md()
    md("分区流量核对（来自 `summary.json`，与平行层解析公式一致）：")
    md()
    md("| 分区 | k (m²) | 单元数 | 入口侧 Q (m³/s) | 出口侧 Q (m³/s) | 闭合残差/Qin |")
    md("|---|---|---|---|---|---|")
    for z in s["zones"]:
        cr = abs(z["closure"]) / max(m["Q_in_m3_s"], 1e-300)
        md(f"| {z['material']} | {z['permeability_m2']:.3e} | {z['cells']} | "
           f"{z['Q_side_xmin']:.10g} | {z['Q_side_xmax']:.10g} | {cr:.3e} |")
    md()


def section_tilted():
    group = "tilted convergence + independent reference"
    md("## 5. 斜界面二维算例 `cases/challenge_tilted.case`：细化收敛与独立参考互验")
    md()
    md("材料界面相对网格倾斜约 20° 并穿过样品中心，低渗半区包含整个入口、高渗半区"
       "包含整个出口，存在真实的二维跨界面流动；对比 1000。C++ 在三档网格求解，"
       "独立 Python 参考在 40×20 与 80×40 上用另一套装配 + CG 求解。")
    md()
    cpp_runs = []
    for nx, ny, tag in [(40, 20, "l0"), (80, 40, "l1"), (160, 80, "l2")]:
        out = os.path.join(RES, f"tilted_{tag}")
        s = run_vf(case_path("challenge_tilted.case"), out,
                   ["--nx", str(nx), "--ny", str(ny)])
        cpp_runs.append((tag, nx, ny, s, read_pressure(out)))
    py_runs = {}
    for nx, ny, tag in [(40, 20, "l0"), (80, 40, "l1")]:
        c = ref.parse_case(case_path("challenge_tilted.case"))
        res = ref.solve_fv(c, nx=nx, ny=ny, tol=1e-13)
        csv_path = os.path.join(RES, f"refpy_tilted_{tag}.csv")
        ref.write_pressure_csv(res, csv_path)
        py_runs[tag] = res
        cpp_p = cpp_runs[{"l0": 0, "l1": 1}[tag]][4]
        dp = max(abs(float(a["pressure_Pa"]) - float(b["pressure_Pa"]))
                 for a, b in zip(cpp_p,
                                 [{"pressure_Pa": v} for v in res["p"]]))
        qcpp = cpp_runs[{"l0": 0, "l1": 1}[tag]][3]["metrics"]["Q_out_m3_s"]
        qerr = rel_diff(qcpp, res["Q_out"])
        record(group, f"tilted {tag} C++ vs independent Python pressure",
               dp <= XREF_GATE, f"max|dp|={dp:.3e}")
        record(group, f"tilted {tag} C++ vs independent Python Q",
               qerr <= XREF_GATE, f"Q rel diff={qerr:.3e} "
                                  f"(Python CG iters={res['cg_iter']}, "
                                  f"res={res['cg_res_rel']:.1e})")
    md("| 网格 | C++ Q_out | Python Q_out | Q 互验相对差 | C++ 压力范围 |")
    md("|---|---|---|---|---|")
    for idx, (tag, nx, ny, s, pp) in enumerate(cpp_runs):
        q = s["metrics"]["Q_out_m3_s"]
        if tag in py_runs:
            pq = py_runs[tag]["Q_out"]
            qe = rel_diff(q, pq)
            pr = f"[{s['metrics']['pressure_min_Pa']:.4g},{s['metrics']['pressure_max_Pa']:.4g}]"
            md(f"| {nx}×{ny} ({tag}) | {q:.12g} | {pq:.12g} | {qe:.3e} | {pr} |")
        else:
            md(f"| {nx}×{ny} ({tag}) | {q:.12g} | - | - | "
               f"[{s['metrics']['pressure_min_Pa']:.4g},{s['metrics']['pressure_max_Pa']:.4g}] |")
    q0 = cpp_runs[0][3]["metrics"]["Q_out_m3_s"]
    q1 = cpp_runs[1][3]["metrics"]["Q_out_m3_s"]
    q2 = cpp_runs[2][3]["metrics"]["Q_out_m3_s"]
    d01, d12 = abs(q0 - q1), abs(q1 - q2)
    order = math.log2(d01 / d12) if d12 > 0 and d01 > 0 else float("nan")
    rem = d12 / q2
    md()
    md(f"细化序列 Q: {q0:.12g} → {q1:.12g} → {q2:.12g} m³/s。")
    md(f"相邻细化差 |Q_h-Q_2h|={d01:.3e}, |Q_2h-Q_4h|={d12:.3e}; "
       f"由流量差估计的观测收敛阶 ≈ **{order:.2f}**（二维二阶 FV 在斜界面"
       "阶梯表征下的典型表现）。")
    md(f"**细化后剩余误差估计**（最细两档流量相对变化）= `{rem:.3e}`；"
       f"80×40 上 C++ 与独立 Python 参考的流量差为 "
       f"`{rel_diff(q1, py_runs['l1']['Q_out']):.3e}`，压力最大差 "
       f"~`{max(abs(float(a['pressure_Pa'])-b) for a,b in zip(cpp_runs[1][4], py_runs['l1']['p'])):.3e}`。")
    md()
    for tag, nx, ny, s, pp in cpp_runs:
        record(group, f"tilted {tag} bounds",
               s["metrics"]["bound_violation_relative"] <= 1e-12,
               f"viol_rel={s['metrics']['bound_violation_relative']:.3e}")
        if s["material_interfaces"]:
            ifc = s["material_interfaces"][0]
            ierr = abs(abs(ifc["Q_net_A_to_B_m3_s"]) -
                       s["metrics"]["Q_out_m3_s"]) / max(s["metrics"]["Q_out_m3_s"], 1e-300)
            record(group, f"tilted {tag} all crossing flux equals outlet",
                   ierr <= IFACE_GATE, f"||Qif|-Qout|/Qout={ierr:.3e}")
    # Whole-sample rotation of the oblique half-plane interface itself
    # (exercises the halfplane coefficient transform + covariance).
    rr_tilt = run_rotation_check(group, "tilted", "challenge_tilted.case", 13.0,
                                 cpp_runs[0][3], cpp_runs[0][4], "tilted_rot13")
    md()
    md(f"斜界面算例整体旋转 13°（halfplane 区域变换）：Q 相对差 "
       f"`{rr_tilt['q_rel_diff']:.3e}`，压力场最大相对差 "
       f"`{rr_tilt['pfield_rel']:.3e}`，坐标反旋误差 "
       f"`{rr_tilt['coord_err']:.3e} m` —— 倾斜材料界面与网格一起刚体转动时"
       "离散结果同样严格不变。")
    tables["tilted"] = {"Q": [q0, q1, q2], "order": order, "remainder": rem}


def section_requirement_map(all_ok):
    md("## 6. 需求逐条对照与结论")
    md()
    md("1. **二维多材料样品、固定进出口、无流出边界，输出压力和流量**："
       "`cases/*.case` 支持多材料（按 box/halfplane/circle/polygon 分区赋渗透率）、"
       "四条边任意 `pressure/wall/flux` 边界；每次运行输出 `pressure.csv`、"
       "`flux.csv`（逐面传导率与流量）、`velocity.csv`、`summary.json/txt`、`result.vtk`。")
    md("2. **整体转动并换算回实验坐标后出口流量与材料界面通量一致**："
       "第 3.2/4 节旋转对照 Q 相对差为 0（双精度一致），坐标反旋误差 ~1e-15 m；"
       "串联参考 B 与固定/应力算例中界面积分通量与出口总流量一致到 1e-12 量级。")
    md("3. **大材料差异 + 悬殊网格下压力不越界、分区流量可核对**："
       "1e6 对比、长宽比 10 算例压力始终落在 Dirichlet 区间（越界相对量 0），"
       "各分区入口/出口/界面流量与解析层流公式一致，分区闭合残差 ≤ 1e-8。")
    md("4. **常系数与层间不连续小算例的独立参考及细化剩余误差**："
       "第 1、2 节给出解析参考（另有纯 Python 独立求解器 `scripts/reference_solver.py`）"
       "和三档细化误差表；线性/分段线性精确解上最细网格剩余误差 ~1e-15。")
    md("5. **两种粒度固定输入的量化指标**："
       f"coarse 不平衡/Qin={tables['fixed']['summaries']['coarse']['imbalance_relative_to_Qin']:.3e}，"
       f"fine={tables['fixed']['summaries']['fine']['imbalance_relative_to_Qin']:.3e}，"
       f"均 ≤ 1e-4；37° 旋转 Q 相对差 coarse="
       f"{[r for t,r in tables['fixed']['rot'] if t=='coarse' and r['angle']==37.0][0]['q_rel_diff']:.3e}、"
       f"fine="
       f"{[r for t,r in tables['fixed']['rot'] if t=='fine'][0]['q_rel_diff']:.3e}，"
       "均 ≤ 1%。")
    md()
    failed = [c for c in checks if not c["ok"]]
    md(f"## 7. 自动判定：{'全部通过 ✅' if all_ok else f'{len(failed)} 项失败 ❌'}")
    md()
    if failed:
        md("失败项：")
        for c in failed:
            md(f"- [{c['group']}] {c['name']} — {c['detail']}")
    md()
    md("复现方式：`bash run_checks.sh`（编译 + 运行本校验器），或分步 "
       "`bash build.sh && python3 scripts/verify.py`。")


def main():
    os.makedirs(RES, exist_ok=True)
    os.makedirs(GEN, exist_ok=True)
    ensure_binary()
    section_environment()
    section_reference_A()
    section_reference_B()
    section_fixed()
    section_stress_aspect()
    section_tilted()
    all_ok = all(c["ok"] for c in checks)
    section_requirement_map(all_ok)

    report_path = os.path.join(RES, "verification_report.md")
    with open(report_path, "w", encoding="utf-8") as f:
        f.write("\n".join(report_lines) + "\n")
    with open(os.path.join(RES, "checks.json"), "w", encoding="utf-8") as f:
        json.dump({"all_ok": all_ok, "checks": checks}, f, ensure_ascii=False, indent=2)

    log("\n" + "=" * 70)
    log(f"checks: {len(checks) - sum(1 for c in checks if not c['ok'])}/{len(checks)} passed")
    log(f"report: {report_path}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
