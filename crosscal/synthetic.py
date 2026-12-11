"""合成已知真值读数。

make_readings  : 按显式测段生成读数，返回值里带完整真值参数，可逐条核对。
random_crossover : 随机交叉设计（换位、缺轮、单边窗口、高度不均衡计数）。
"""

from __future__ import annotations

import numpy as np


def make_readings(cells, params, *, noise=True, seed=0):
    """按 cells 描述的测段生成读数。

    Parameters
    ----------
    cells : 每条为一个 dict：
        meter, position, window, time 为必需键；
        sigma 可选（默认 params["default_sigma"]）；
        repeats 可选：在 time, time+dt, ... 上生成多条（dt 默认 1.0）。
    params : dict，键为
        alpha（共同偏移，默认 0）、
        meter_bias {表: b_m}、position_effect {位置: c_p}、
        drift_rate {表: d_m}（默认 0）、window_mean {窗口: g_w}（默认 0）、
        t0（漂移时间原点，默认取所有时刻最小值）、
        default_sigma（默认 0.01）。
    noise : True 加高斯噪声；False 输出无噪声真值，便于精确核对。

    Returns
    -------
    dict：meter/position/window/time/value/sigma 六个数组 + truth 参数字典。
    """
    rng = np.random.default_rng(seed)
    meter_bias = dict(params.get("meter_bias", {}))
    pos_eff = dict(params.get("position_effect", {}))
    drift = dict(params.get("drift_rate", {}))
    win_mean = dict(params.get("window_mean", {}))
    alpha = float(params.get("alpha", 0.0))
    default_sigma = float(params.get("default_sigma", 0.01))

    raw = []
    for cell in cells:
        rep = int(cell.get("repeats", 1))
        dt = float(cell.get("dt", 1.0))
        t0c = float(cell["time"])
        sig = float(cell.get("sigma", default_sigma))
        for k in range(rep):
            raw.append((cell["meter"], cell["position"], cell["window"],
                        t0c + k * dt, sig))

    meters = np.array([r[0] for r in raw])
    positions = np.array([r[1] for r in raw])
    windows = np.array([r[2] for r in raw])
    times = np.array([r[3] for r in raw], dtype=np.float64)
    sigmas = np.array([r[4] for r in raw], dtype=np.float64)
    t0 = float(params.get("t0", times.min()))

    values = np.empty_like(times)
    for i, (m, p, w) in enumerate(zip(meters, positions, windows)):
        values[i] = (alpha + meter_bias.get(m, 0.0)
                     + pos_eff.get(p, 0.0)
                     + drift.get(m, 0.0) * (times[i] - t0)
                     + win_mean.get(w, 0.0))
    if noise:
        values = values + rng.normal(0.0, sigmas)

    truth = {"alpha": alpha, "meter_bias": meter_bias,
             "position_effect": pos_eff, "drift_rate": drift,
             "window_mean": win_mean, "t0": t0}
    return {"meter": meters, "position": positions, "window": windows,
            "time": times, "value": values, "sigma": sigmas, "truth": truth}


def random_crossover(n_meters=3, positions=("上层", "下层"), n_windows=8,
                     *, seed=1, base_sigma=0.01, missing_p=0.15,
                     one_sided_p=0.2, swap_p=0.5, max_repeats=6,
                     params=None):
    """生成随机交叉测段。

    - 每轮（窗口）各表以概率 missing_p 缺测；
    - 整窗以概率 one_sided_p 只有一边位置有数据；
    - 表的位置在相邻窗口间以概率 swap_p 换位；
    - 每格重复次数从 1..max_repeats 随机，制造高度不均衡。
    """
    rng = np.random.default_rng(seed)
    meter_names = [f"M{i}" for i in range(n_meters)]
    positions = list(positions)
    # 初始摆放：轮转分配
    placement = {m: positions[i % len(positions)]
                 for i, m in enumerate(meter_names)}
    cells = []
    for w_idx in range(n_windows):
        w = f"W{w_idx}"
        if w_idx > 0 and rng.random() < swap_p:
            placement = {m: positions[(positions.index(p) + 1) % len(positions)]
                         for m, p in placement.items()}
        one_side = rng.random() < one_sided_p
        side = positions[rng.integers(len(positions))]
        for m in meter_names:
            if rng.random() < missing_p:
                continue
            p = placement[m]
            if one_side and p != side:
                continue
            rep = int(rng.integers(1, max_repeats + 1))
            cells.append({"meter": m, "position": p, "window": w,
                          "time": w_idx * 10.0, "repeats": rep, "dt": 0.5,
                          "sigma": base_sigma})
    if params is None:
        params = {
            "alpha": 20.0,
            "meter_bias": {m: float(rng.normal(0, 0.05)) for m in meter_names},
            "position_effect": {p: float(rng.normal(0, 0.03)) for p in positions},
            "drift_rate": {m: float(rng.normal(0, 0.002)) for m in meter_names},
            "window_mean": {f"W{i}": float(rng.normal(0, 0.2))
                            for i in range(n_windows)},
            "default_sigma": base_sigma,
        }
    data = make_readings(cells, params, noise=True, seed=seed + 777)
    data["cells"] = cells
    return data
