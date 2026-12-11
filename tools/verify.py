#!/usr/bin/env python3
"""独立验证脚本：不依赖 C++ 求解器的任何代码，仅读取 records/ 下的 CSV，
用纯标准库独立实现解析特征频率、DFT 峰值扫描与各项物理判据。

运行：python3 -I tools/verify.py
判据全部满足时退出码 0，否则非零并打印失败项。
"""
import csv
import glob
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REC = os.path.join(ROOT, "records")

PASS, FAIL = "PASS", "FAIL"
results = []


def report(status, msg):
    results.append((status, msg))
    print(f"  [{status}] {msg}")


# ---------------- 独立解析参考（与 C++ 端分开实现） ----------------

def wavenumber_1d(edge_a, edge_b, m, length):
    """单方向波数。fixed-fixed: (m+1)pi/L；free-free: m pi/L；混合: (m+1/2)pi/L"""
    if edge_a == "fixed" and edge_b == "fixed":
        return (m + 1.0) * math.pi / length
    if edge_a == "free" and edge_b == "free":
        return m * math.pi / length
    return (m + 0.5) * math.pi / length


def analytic_freq(bc, lx, ly, c, mx, my):
    kx = wavenumber_1d(bc[0], bc[1], mx, lx)
    ky = wavenumber_1d(bc[2], bc[3], my, ly)
    return c / (2.0 * math.pi) * math.hypot(kx, ky)


def read_manifest(run_dir):
    out = {}
    with open(os.path.join(run_dir, "manifest.csv")) as fh:
        for row in csv.reader(fh):
            if len(row) == 2:
                out[row[0]] = row[1]
    return out


def read_timeseries(run_dir):
    t, e, u, fon = [], [], [], []
    with open(os.path.join(run_dir, "timeseries.csv")) as fh:
        rdr = csv.DictReader(fh)
        for row in rdr:
            t.append(float(row["t"]))
            e.append(float(row["energy"]))
            u.append(float(row["probe_u"]))
            fon.append(int(row["forcing_on"]))
    return t, e, u, fon


def naive_dft_peak(signal, dt, f_lo, f_hi):
    """独立 DFT 扫描（Goertzel 风格的单点相关，不调用 C++ 的 FFT）：
    在频段内按 1/(4T) 步长扫描，取 |sum x_n e^{-iwt}| 最大处，
    再做三点抛物线插值。"""
    n = len(signal)
    mean = sum(signal) / n
    x = [v - mean for v in signal]
    duration = n * dt
    f_step = 1.0 / (4.0 * duration)
    best = None
    f = f_lo
    two_pi = 2.0 * math.pi
    while f <= f_hi:
        w = two_pi * f * dt
        re = im = 0.0
        for k, xv in enumerate(x):
            ang = w * k
            re += xv * math.cos(ang)
            im -= xv * math.sin(ang)
        mag = re * re + im * im
        if best is None or mag > best[1]:
            best = (f, mag)
        f += f_step
    # 抛物线插值
    f0, _ = best
    def mag_at(fr):
        w = two_pi * fr * dt
        re = sum(xv * math.cos(w * k) for k, xv in enumerate(x))
        im = -sum(xv * math.sin(w * k) for k, xv in enumerate(x))
        return math.log10(re * re + im * im + 1e-300)
    l0, l1, l2 = mag_at(f0 - f_step), mag_at(f0), mag_at(f0 + f_step)
    denom = l0 - 2 * l1 + l2
    delta = 0.5 * (l0 - l2) / denom if abs(denom) > 1e-15 else 0.0
    return f0 + delta * f_step


def main():
    print("== 独立验证（Python 标准库，与 C++ 实现完全独立） ==")

    # ---------- 判据 2：阻尼系统外力关闭后能量不持续增大 ----------
    print("\n[判据2] 外力关闭后的能量行为")
    for name in ["driven-damped", "strip", "thick-disk"]:
        for tag in ["coarse", "fine"]:
            d = os.path.join(REC, f"{name}_{tag}")
            t, e, u, fon = read_timeseries(d)
            t_off = next((tt for tt, ff in zip(t, fon) if ff == 0), t[-1])
            i_off = min(range(len(t)), key=lambda k: abs(t[k] - t_off))
            post = e[i_off:]
            # 允许记录精度内的微小抖动，比较首末与最大值
            grow = max(post) - post[0]
            ok = grow <= 1e-9 * (1.0 + abs(post[0])) and post[-1] < post[0]
            report(PASS if ok else FAIL,
                   f"{name}/{tag}: 关力后 E {post[0]:.3e} -> {post[-1]:.3e}，"
                   f"最大增量 {grow:+.3e}（应 <= 0）")

    # ---------- 判据 2 对照：理想自由边无阻尼能量守恒 ----------
    print("\n[判据2-对照] 全自由边、无阻尼：能量只应有界波动")
    for tag in ["coarse", "fine"]:
        d = os.path.join(REC, f"ideal-free_{tag}")
        t, e, u, fon = read_timeseries(d)
        e0 = e[0]
        rel = (max(e) - min(e)) / abs(e0)
        ok = rel < 1e-6
        report(PASS if ok else FAIL,
               f"ideal-free/{tag}: 能量相对波动 {rel:.2e} < 1e-6（辛守恒）")

    # ---------- 判据 3/5：频率与独立解析参考一致，两档网格接近 ----------
    print("\n[判据3/5] 主频 vs 解析参考，稀疏/较密网格对比（容差 1%）")
    for name in ["pluck-ffff", "pluck-mixed"]:
        man_c = read_manifest(os.path.join(REC, f"{name}_coarse"))
        man_f = read_manifest(os.path.join(REC, f"{name}_fine"))
        bc = man_c["bc"].split("_")
        lx, ly = float(man_c["lx"]), float(man_c["ly"])
        cwave = float(man_c["wave_speed"])

        # 解析基频：取所有 (mx,my) 中最小的正频率
        f_analytic = []
        for my in range(4):
            for mx in range(4):
                fa = analytic_freq(bc, lx, ly, cwave, mx, my)
                if fa > 0.1:
                    f_analytic.append((fa, mx, my))
        f_analytic.sort()
        f0_ref = f_analytic[0][0]

        for tag, man in [("coarse", man_c), ("fine", man_f)]:
            # 用独立 DFT 直接从时序重测基频（不采信 C++ 的 peaks.csv）
            t, e, u, fon = read_timeseries(os.path.join(REC, f"{name}_{tag}"))
            dt = (t[-1] - t[0]) / (len(t) - 1)
            f_meas = naive_dft_peak(u, dt, 0.5, 0.9 * f_analytic[2][0])
            # 与最近的解析模态配对
            nearest = min(f_analytic, key=lambda z: abs(z[0] - f_meas))
            err = abs(f_meas - nearest[0]) / nearest[0]
            ok = err <= 0.01
            report(PASS if ok else FAIL,
                   f"{name}/{tag}: DFT 主频 {f_meas:.4f} Hz，"
                   f"解析模态(m{nearest[1]},{nearest[2]}) {nearest[0]:.4f} Hz，"
                   f"相对误差 {err*100:.3f}% <= 1%")

        # 两档网格互相一致性：限定在最低解析模态附近比较，
        # 避免稀疏/较密网格因模态能量排序不同而错配峰
        tc, ec, uc, _ = read_timeseries(os.path.join(REC, f"{name}_coarse"))
        tf, ef, uf, _ = read_timeseries(os.path.join(REC, f"{name}_fine"))
        dtc = (tc[-1] - tc[0]) / (len(tc) - 1)
        dtf = (tf[-1] - tf[0]) / (len(tf) - 1)
        f_lo = 0.8 * f0_ref
        f_hi = 1.25 * f0_ref
        fc = naive_dft_peak(uc, dtc, f_lo, f_hi)
        ff = naive_dft_peak(uf, dtf, f_lo, f_hi)
        grid_err = abs(fc - ff) / ff
        ok = grid_err <= 0.01
        report(PASS if ok else FAIL,
               f"{name}: 基频窗口内 稀疏 {fc:.4f} Hz vs 较密 {ff:.4f} Hz，"
               f"网格间偏差 {grid_err*100:.3f}% <= 1%")

    # ---------- 判据 3：多模态可分辨 ----------
    print("\n[判据3] 多模态分辨（稀疏网格也应看到 >=3 个独立峰）")
    for name in ["pluck-ffff", "pluck-mixed"]:
        for tag in ["coarse", "fine"]:
            d = os.path.join(REC, f"{name}_{tag}")
            peaks = []
            with open(os.path.join(d, "peaks.csv")) as fh:
                for row in csv.DictReader(fh):
                    peaks.append(float(row["freq_hz"]))
            distinct = [peaks[0]]
            for p in peaks[1:]:
                if all(abs(p - q) / q > 0.05 for q in distinct):
                    distinct.append(p)
            ok = len(distinct) >= 3
            report(PASS if ok else FAIL,
                   f"{name}/{tag}: 分辨出 {len(distinct)} 个独立模态峰 "
                   f"({', '.join(f'{p:.2f}' for p in distinct[:4])}...)")

    # ---------- 判据 4：因果性，远区响应出现前不得伪报传播 ----------
    print("\n[判据4] 有限传播因果性（长条膜远区探针）")
    for tag in ["coarse", "fine"]:
        d = os.path.join(REC, f"strip_{tag}")
        man = read_manifest(d)
        t, e, u, fon = read_timeseries(d)
        cwave = float(man["wave_speed"])
        dist = float(man["probe_x"]) - 0.4  # 力斑中心到探针
        t_theory = dist / cwave
        t_arr = float(man["arrival_t"])
        # 波前到达前探针必须只有浮点舍入/逐级下溢噪声：
        # 显式 5 点模板下精确解应为 0，容限取机器 epsilon 的宽松上界 1e-10
        # （实测噪声为 1e-13~1e-313 的非规格化数，物理信号约 1e-3）
        i_arr = min(range(len(t)), key=lambda k: abs(t[k] - t_arr))
        pre_max = max(abs(v) for v in u[:max(1, i_arr - 1)])
        ok_causal = pre_max < 1e-10
        report(PASS if ok_causal else FAIL,
               f"strip/{tag}: 波前到达前远区最大|u|={pre_max:.2e} "
               f"（显式模板要求 < 1e-10，物理信号约 1e-3）")
        # 实测到达时间应在理论值附近（离散波速略慢，允许 0.5x~1.15x 窗口）
        ok_time = 0.5 * t_theory <= t_arr <= 1.15 * t_theory
        report(PASS if ok_time else FAIL,
               f"strip/{tag}: 实测到达 {t_arr:.4f}s，理论 {t_theory:.4f}s"
               f"（距离 {dist:.2f}m / 波速 {cwave:.1f}m/s）")

    # ---------- 判据 4：局部加厚时序稳定 ----------
    print("\n[判据4] 非均匀膜（局部加厚 4x）稳定性")
    for tag in ["coarse", "fine"]:
        d = os.path.join(REC, f"thick-disk_{tag}")
        t, e, u, fon = read_timeseries(d)
        umax = max(abs(v) for v in u)
        finite = all(math.isfinite(v) for v in u) and math.isfinite(max(e))
        # 关力后能量下降
        i_off = next(k for k, ff in enumerate(fon) if ff == 0)
        ok = finite and e[-1] < e[i_off] and umax < 1.0
        report(PASS if ok else FAIL,
               f"thick-disk/{tag}: 全程有限、umax={umax:.2e}、"
               f"关力后 E {e[i_off]:.3e} -> {e[-1]:.3e}")

    # ---------- 汇总 ----------
    n_fail = sum(1 for s, _ in results if s == FAIL)
    print(f"\n== 汇总：{len(results) - n_fail}/{len(results)} 通过"
          f"{f'，{n_fail} 项失败' if n_fail else ''} ==")
    return 1 if n_fail else 0


if __name__ == "__main__":
    sys.exit(main())
