"""独立的逐条参考实现（oracle）。

这里刻意不复用 ``core.py`` 的矩合并/补偿求和/适配逻辑，而是用最直白的
教科书写法：逐条记录、逐位置循环、普通累加、原始五和公式做 OLS。
验收脚本把批量引擎在各种切分/乱序/进程下的结果与本模块对比，
两者数值差异必须远小于 1e-5。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Optional


@dataclass
class ReferenceResult:
    initial: tuple[float, float]
    updated: tuple[float, float]
    update_applied: bool
    update_reason: str
    per_id: dict[str, dict[str, Any]] = field(default_factory=dict)
    pooled: dict[str, Any] = field(default_factory=dict)
    fit: dict[str, Any] = field(default_factory=dict)


def _valid_positions(rec: dict[str, Any]) -> list[int]:
    """与 core 同口径但独立重写的有效位置判定。"""
    sid = str(rec.get("sample_id", rec.get("id", rec.get("sid"))))
    xs = rec.get("readings", rec.get("x", rec.get("values")))
    ys = rec.get("references", rec.get("refs", rec.get("y", rec.get("target"))))
    if isinstance(xs, (int, float)) and not isinstance(xs, bool):
        xs = [xs]
    if isinstance(ys, (int, float)) and not isinstance(ys, bool):
        ys = [ys] * len(xs)
    xs = list(xs)
    ys = list(ys)
    n = len(xs)

    missing = [False] * n
    mf = rec.get("missing", rec.get("missing_flags"))
    if isinstance(mf, (list, tuple)):
        for j, v in enumerate(mf):
            missing[j] = bool(v)
    elif mf is not None:
        for j in range(n):
            missing[j] = bool(mf)
    for j in rec.get("missing_indices", []) or []:
        missing[int(j)] = True

    mask = rec.get("mask", rec.get("valid_mask", rec.get("valid")))
    valid_mask = [True] * n
    if isinstance(mask, (list, tuple)):
        for j, v in enumerate(mask):
            valid_mask[j] = bool(v)
    elif mask is not None:
        for j in range(n):
            valid_mask[j] = bool(mask)

    positions: list[int] = []
    for j in range(n):
        x, y = xs[j], ys[j]
        x_ok = isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(float(x))
        y_ok = isinstance(y, (int, float)) and not isinstance(y, bool) and math.isfinite(float(y))
        if not missing[j] and valid_mask[j] and x_ok and y_ok:
            positions.append(j)
    return positions


def reference_batch(records: list[dict[str, Any]],
                    initial_gain: float,
                    initial_offset: float) -> ReferenceResult:
    """对一组**规范唯一**的原始记录做逐条参考计算。

    每条记录独立用初始参数出结果；更新用全部有效点的原始五和 OLS。
    记录顺序不影响最终参数（加法交换律下仅差舍入）。
    """
    a0 = float(initial_gain)
    b0 = float(initial_offset)

    per_id: dict[str, dict[str, Any]] = {}

    # 全局原始充分统计量（朴素累加）。
    n_pts = 0
    sx = sy = sxx = sxy = 0.0
    g_se = g_sae = g_sse = 0.0
    g_max = 0.0

    for rec in records:
        sid = str(rec.get("sample_id", rec.get("id", rec.get("sid"))))
        xs = rec.get("readings", rec.get("x", rec.get("values")))
        ys = rec.get("references", rec.get("refs", rec.get("y", rec.get("target"))))
        if isinstance(xs, (int, float)) and not isinstance(xs, bool):
            xs = [xs]
        if isinstance(ys, (int, float)) and not isinstance(ys, bool):
            ys = [ys] * len(xs)
        xs = list(xs)
        ys = list(ys)
        length = len(xs)
        positions = _valid_positions(rec)
        vset = set(positions)

        calibrated: list[Optional[float]] = [None] * length
        se = sae = sse = 0.0
        mx = 0.0
        for j in positions:
            x = float(xs[j])
            y = float(ys[j])
            c = a0 * x + b0
            calibrated[j] = c
            e = c - y
            se += e
            sae += abs(e)
            sse += e * e
            if abs(e) > mx:
                mx = abs(e)
            n_pts += 1
            sx += x
            sy += y
            sxx += x * x
            sxy += x * y
            g_se += e
            g_sae += abs(e)
            g_sse += e * e
            if abs(e) > g_max:
                g_max = abs(e)

        k = len(positions)
        if k == 0:
            metrics = {"n": 0, "bias": None, "mae": None,
                       "rmse": None, "max_abs": None}
            status = "no_valid_measurements"
        else:
            metrics = {
                "n": k,
                "bias": se / k,
                "mae": sae / k,
                "rmse": math.sqrt(sse / k),
                "max_abs": mx,
            }
            status = "ok"

        per_id[sid] = {
            "sample_id": sid,
            "length": length,
            "valid_count": k,
            "missing_count": length - k,
            "status": status,
            "calibration": {"gain": a0, "offset": b0},
            "metrics": metrics,
            "calibrated": calibrated,
            "_valid_set": sorted(vset),
        }

    # 原始五和闭式 OLS：a = (n*Sxy - Sx*Sy) / (n*Sxx - Sx^2)
    applied = False
    reason = "no_valid_points"
    a1, b1 = a0, b0
    fit: dict[str, Any] = {"n_points": n_pts}
    den = n_pts * sxx - sx * sx if n_pts else 0.0
    if n_pts > 0:
        scale = max(1.0, abs(sx / n_pts))
        var_raw = (sxx / n_pts) - (sx / n_pts) ** 2
        if den <= 0.0 or var_raw <= 1e-18 * scale * scale:
            reason = "constant_reading_keep_initial"
            fit.update({"gain": a0, "offset": b0, "denominator": den})
        else:
            a1 = (n_pts * sxy - sx * sy) / den
            b1 = (sy - a1 * sx) / n_pts
            applied = True
            reason = "least_squares"
            fit.update({"gain": a1, "offset": b1, "denominator": den})

    pooled = {
        "n_points": n_pts,
        "bias": (g_se / n_pts) if n_pts else None,
        "mae": (g_sae / n_pts) if n_pts else None,
        "rmse": math.sqrt(g_sse / n_pts) if n_pts else None,
        "max_abs": g_max if n_pts else None,
        "sse": g_sse,
    }

    return ReferenceResult(
        initial=(a0, b0),
        updated=(a1, b1),
        update_applied=applied,
        update_reason=reason,
        per_id=per_id,
        pooled=pooled,
        fit=fit,
    )
