"""旧报告方法：每个窗口先把读数归零（减窗口均值），再按表平均。

它隐含两个假设：
  1. 每个窗口内各位置出现次数相同 —— 否则位置效应会按摆放比例泄漏进表残差；
  2. 表漂移可忽略 —— 否则跨晚漂移全部并入"表偏移"。

本模块保留该方法仅用于对照，并显式返回其对位置差的隐含估计，方便和
engine 的加权最小二乘结果并排比较。
"""

from __future__ import annotations

from collections import defaultdict

import numpy as np


def nightly_zeroing(meters, positions, windows, values,
                    sigma=None, weights=None):
    """复现"每晚归零再平均"。

    Returns
    -------
    dict：
      window_mean        : 每窗口的（加权）均值
      meter_zeroed_mean  : 每台表归零残差的均值（旧法的"表偏移"）
      position_zeroed_mean: 每个位置归零残差的均值（旧法的"位置差"原料）
      note               : 方法局限说明
    """
    meters = np.asarray(meters)
    positions = np.asarray(positions)
    windows = np.asarray(windows)
    values = np.asarray(values, dtype=float)
    if weights is not None:
        w = np.asarray(weights, dtype=float)
    elif sigma is not None:
        w = 1.0 / np.asarray(sigma, dtype=float) ** 2
    else:
        w = np.ones_like(values)

    win_names = sorted(set(windows.tolist()))
    win_mean = {}
    for wn in win_names:
        sel = windows == wn
        win_mean[wn] = float(np.sum(w[sel] * values[sel]) / np.sum(w[sel]))

    zeroed = np.array([values[i] - win_mean[windows[i]]
                       for i in range(len(values))])

    meter_names = sorted(set(meters.tolist()))
    pos_names = sorted(set(positions.tolist()))
    meter_zeroed = {}
    for m in meter_names:
        sel = meters == m
        meter_zeroed[m] = float(np.sum(w[sel] * zeroed[sel])
                                / np.sum(w[sel]))
    pos_zeroed = {}
    for p in pos_names:
        sel = positions == p
        pos_zeroed[p] = float(np.sum(w[sel] * zeroed[sel])
                              / np.sum(w[sel]))

    # 不平衡度：每个窗口各位置的读数占比
    balance = {}
    for wn in win_names:
        sel = windows == wn
        total = sel.sum()
        balance[wn] = {p: float((positions[sel] == p).sum() / total)
                       for p in pos_names}

    return {
        "window_mean": win_mean,
        "meter_zeroed_mean": meter_zeroed,
        "position_zeroed_mean": pos_zeroed,
        "position_balance": balance,
        "note": ("窗口内位置占比不均时，位置效应按占比泄漏进表残差；"
                 "漂移未建模，全部并入表偏移；无标准误与可估性信息。"),
    }
