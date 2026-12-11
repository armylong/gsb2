"""复现旧报告场景：单边窗口让"每晚归零"把位置温差算到表头上。

场景设定（全部无噪声，真值已知）：
  - 两台表 A、B，两层展柜 上层/下层，三个夜晚 W0/W1/W2
  - 真实表偏移 b_A=+0.10, b_B=+0.05（B 比 A 低 0.05）
  - 真实位置温差 c_下 − c_上 = +0.02
  - W2 晚 B 表缺轮，只有 A 在上层（单边窗口）

旧方法（每晚归零再平均）在 W2 被单边窗口带偏；全局加权最小二乘把
窗口均值、表偏移、位置效应分开，恢复真值。

运行：python examples/demo_legacy_vs_wls.py
"""

import sys
import pathlib

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from crosscal import make_readings, solve_arrays, nightly_zeroing


def main():
    cells = [
        {"meter": "A", "position": "上层", "window": "W0", "time": 0.0},
        {"meter": "B", "position": "下层", "window": "W0", "time": 0.0},
        {"meter": "A", "position": "下层", "window": "W1", "time": 10.0},
        {"meter": "B", "position": "上层", "window": "W1", "time": 10.0},
        # W2：B 缺轮，只有 A 在上层 —— 旧法的污染源
        {"meter": "A", "position": "上层", "window": "W2", "time": 20.0},
    ]
    params = {
        "alpha": 20.0,
        "meter_bias": {"A": 0.10, "B": 0.05},
        "position_effect": {"上层": 0.0, "下层": 0.02},
        "window_mean": {"W0": 0.0, "W1": 0.30, "W2": 0.05},
    }
    data = make_readings(cells, params, noise=False)

    print("=" * 64)
    print("读数（无噪声，真值已知）")
    print("=" * 64)
    for m, p, w, y in zip(data["meter"], data["position"],
                          data["window"], data["value"]):
        print(f"  {w}  表{m}  {p}  y={y:.4f}")

    # ---- 全局加权最小二乘（本包方法）----
    res = solve_arrays(data["meter"], data["position"], data["window"],
                       data["time"], data["value"], sigma=data["sigma"],
                       fit_drift=False)
    wls_pos = {c.name: c.estimate for c in res.position_diffs()}
    wls_meter = {c.name: c.estimate for c in res.meter_offsets()}

    # ---- 旧法：每晚归零再平均 ----
    old = nightly_zeroing(data["meter"], data["position"], data["window"],
                          data["value"], sigma=data["sigma"])
    legacy_meter = (old["meter_zeroed_mean"]["B"]
                    - old["meter_zeroed_mean"]["A"])
    legacy_pos = (old["position_zeroed_mean"]["下层"]
                  - old["position_zeroed_mean"]["上层"])

    print()
    print("=" * 64)
    print("结果对比")
    print("=" * 64)
    print(f"{'量':<28}{'真值':>12}{'全局WLS':>12}{'每晚归零':>12}")
    print("-" * 64)
    print(f"{'表偏移 B−A':<28}{-0.05:>12.4f}"
          f"{wls_meter['表偏移 B − A']:>12.4f}{legacy_meter:>12.4f}")
    print(f"{'位置温差 下层−上层':<26}{0.02:>12.4f}"
          # WLS 内部对比方向为 上层−下层，取负号还原
          f"{-wls_pos['位置差 上层 − 下层']:>12.4f}{legacy_pos:>12.4f}")

    print()
    print("解读：")
    print(f"  每晚归零把表偏移估成 {legacy_meter:+.4f}（真值 -0.0500），")
    print(f"  把位置温差估成 {legacy_pos:+.4f}（真值 +0.0200）。")
    print("  单边窗口 W2 的位置效应被错误摊到了表 A 的残差上，")
    print("  若据此判 A 是'坏表'，正是旧报告的错误来源。")
    print("  全局 WLS 显式建模窗口均值，两类效应互不污染，恢复真值。")


if __name__ == "__main__":
    main()
