"""高斯光点局部拟合与一颗/两颗模型比较。

模型：若干个圆高斯 + 平面背景
    f(x, y) = b0 + bx*x + by*y + Σ amp_i * exp(-((x-cx_i)²+(y-cy_i)²)/(2σ_i²))

设计要点：
- 只在用户框定的 ROI 内、且未被排除的像素上做非线性最小二乘；
- 中心允许落在像素之间，也允许略微落到图像外（贴边光点），但搜索边界
  保证信息不足时中心不会跑到远离画幅的位置；
- 一颗/两颗模型同时保留读数，是否采信两颗由 F 检验、残差改善量、BIC、
  自助重采样稳定性与可分辨性共同决定，而不是只看谁的分数高一点。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.optimize import least_squares
from scipy.stats import f as f_dist

from .models import FitResult, FitSettings, RegionResult, Roi, SpotReading

# --- 判定阈值（集中存放，便于测试与调整） ---------------------------------

MIN_SIGMA = 0.35                 # px，宽度下限
CENTER_EDGE_MARGIN = 1.0         # 中心最多允许落到图像外 1px
BOOT_CENTER_STD_PX = 0.6         # 中心自助标准差超过该值视为不稳
BOOT_CENTER_STD_SIGMA = 0.5      # 或超过自身 σ 的一半
COLLAPSE_SEP_FACTOR = 0.75       # 中心间距 < 0.75*σ 视为未分辨/合并
COLLAPSE_FRACTION_LIMIT = 1 / 3  # 重采样中合并比例上限
BOOT_SUCCESS_MIN = 0.5           # 自助重拟合成功率下限
COND_LIMIT = 1e8                 # 雅可比条件数上限
F_PVALUE_LIMIT = 0.05            # F 检验显著性
IMPROVEMENT_LIMIT = 0.10         # 两颗模型相对残差改善至少 10%
BIC_EVIDENCE = 2.0               # BIC2 至少比 BIC1 小 2 才算支持
AMP_NOISE_RATIO = 2.0            # 两颗都要求幅度 > 2 倍噪声


@dataclass
class _Problem:
    x: np.ndarray
    y: np.ndarray
    data: np.ndarray
    used: np.ndarray
    n_spots: int
    bounds: tuple[np.ndarray, np.ndarray]
    scale0: np.ndarray
    p: int

    def unpack(self, theta: np.ndarray):
        spots = [theta[4 * i : 4 * i + 4] for i in range(self.n_spots)]
        b0, bx, by = theta[-3:]
        return spots, b0, bx, by


def _model_values(theta: np.ndarray, x: np.ndarray, y: np.ndarray, n_spots: int) -> np.ndarray:
    out = np.zeros_like(x)
    for i in range(n_spots):
        amp, cx, cy, sigma = theta[4 * i : 4 * i + 4]
        out = out + amp * np.exp(-0.5 * ((x - cx) ** 2 + (y - cy) ** 2) / sigma**2)
    out = out + theta[-3] + theta[-2] * x + theta[-1] * y
    return out


def _residuals(theta: np.ndarray, prob: _Problem) -> np.ndarray:
    vals = _model_values(theta, prob.x, prob.y, prob.n_spots)
    return (prob.data - vals)[prob.used]


def _saturation_mask(
    image: np.ndarray, level: float | None
) -> tuple[np.ndarray, float | None]:
    """返回饱和像素掩码与实际采用的饱和电平。

    level 已由调用方结合原始图像 dtype 解析好；这里 image 可能已是 float。
    """
    if level is None:
        return np.zeros(image.shape, dtype=bool), None
    return image >= level - 0.5, float(level)


def _resolve_saturation_level(image: np.ndarray, settings: FitSettings) -> float | None:
    """显式电平优先；未指定时按原始图像整数位深的满量程自动判定。"""
    if settings.saturation_level is not None:
        return float(settings.saturation_level)
    if np.issubdtype(image.dtype, np.integer):
        return float(np.iinfo(image.dtype).max)
    return None


def _build_problem(
    image: np.ndarray, roi: Roi, n_spots: int, settings: FitSettings
) -> tuple[_Problem | None, str | None, int]:
    h, w = image.shape
    roi = roi.clipped(h, w)
    if not roi.is_valid():
        return None, "空分析区", 0

    sub = image[roi.y0 : roi.y1, roi.x0 : roi.x1].astype(float, copy=True)
    xx, yy = np.meshgrid(
        roi.x0 + np.arange(roi.width), roi.y0 + np.arange(roi.height)
    )
    x = xx.ravel()
    y = yy.ravel()
    data = sub.ravel()

    level = _resolve_saturation_level(image, settings)
    sat_mask, level = _saturation_mask(sub, level)
    nan_mask = ~np.isfinite(data)
    excluded = nan_mask
    n_saturated = int(sat_mask.sum())
    if settings.ignore_saturated and level is not None:
        excluded = excluded | sat_mask.ravel()

    used = ~excluded
    n_used = int(used.sum())
    p = 4 * n_spots + 3
    if n_used < p + 2:
        return None, "insufficient_data", n_saturated

    # --- 搜索边界：中心不许跑远 ------------------------------------------
    roi_w, roi_h = roi.width, roi.height
    cx_lo = max(roi.x0 - 0.5 * roi_w, -CENTER_EDGE_MARGIN)
    cx_hi = min(roi.x1 + 0.5 * roi_w, w + CENTER_EDGE_MARGIN)
    cy_lo = max(roi.y0 - 0.5 * roi_h, -CENTER_EDGE_MARGIN)
    cy_hi = min(roi.y1 + 0.5 * roi_h, h + CENTER_EDGE_MARGIN)
    sigma_hi = max(roi_w, roi_h) * 1.2

    used_data = data[used]
    amp_hi = max(4.0 * float(np.ptp(used_data)) + 1.0, 4.0)
    if level is not None:
        amp_hi = max(amp_hi, 3.0 * level)

    lo, hi = [], []
    for _ in range(n_spots):
        lo += [0.0, cx_lo, cy_lo, MIN_SIGMA]
        hi += [amp_hi, cx_hi, cy_hi, sigma_hi]
    lo += [-np.inf, -np.inf, -np.inf]
    hi += [np.inf, np.inf, np.inf]

    prob = _Problem(
        x=x,
        y=y,
        data=data,
        used=used,
        n_spots=n_spots,
        bounds=(np.array(lo), np.array(hi)),
        scale0=np.array(
            [max(amp_hi * 0.1, 1.0), 1.0, 1.0, 1.0] * n_spots
            + [max(abs(used_data.mean()), 1.0), 1.0, 1.0]
        ),
        p=p,
    )
    return prob, None, n_saturated


def _initial_guesses(prob: _Problem, n_spots: int) -> list[np.ndarray]:
    data, x, y, used = prob.data, prob.x, prob.y, prob.used
    ud, ux, uy = data[used], x[used], y[used]
    b0 = float(np.percentile(ud, 10))
    weights = np.maximum(ud - b0, 0.0)
    total = weights.sum()
    if total <= 0:
        cx0 = float(ux.mean())
        cy0 = float(uy.mean())
        sigma0 = max(1.0, 0.3 * min(np.ptp(ux), np.ptp(uy)))
        amp0 = max(float(ud.max() - b0), 1.0)
    else:
        cx0 = float(np.sum(weights * ux) / total)
        cy0 = float(np.sum(weights * uy) / total)
        var = float(np.sum(weights * ((ux - cx0) ** 2 + (uy - cy0) ** 2)) / total)
        sigma0 = float(np.clip(math.sqrt(max(var, 0.0)) or 1.0, MIN_SIGMA, prob.bounds[1][3]))
        amp0 = max(float(ud.max() - b0), 1.0)

    bg = [b0, 0.0, 0.0]
    if n_spots == 1:
        peak_i = int(np.argmax(ud))
        return [
            np.array([amp0, cx0, cy0, sigma0, *bg]),
            np.array([amp0, float(ux[peak_i]), float(uy[peak_i]), sigma0, *bg]),
        ]

    # 两颗：三个互补的初值
    d = max(0.75 * sigma0, 1.0)
    starts = [
        np.array(
            [amp0 * 0.6, cx0 - d, cy0, sigma0, amp0 * 0.6, cx0 + d, cy0, sigma0, *bg]
        ),
        np.array(
            [amp0 * 0.6, cx0, cy0 - d, sigma0, amp0 * 0.6, cx0, cy0 + d, sigma0, *bg]
        ),
    ]
    # 两个相距足够远的最亮像素
    order = np.argsort(ud)[::-1]
    first = order[0]
    second = None
    for idx in order[1:]:
        if math.hypot(ux[idx] - ux[first], uy[idx] - uy[first]) >= d:
            second = idx
            break
    if second is not None:
        starts.append(
            np.array(
                [
                    amp0 * 0.6, ux[first], uy[first], sigma0,
                    amp0 * 0.6, ux[second], uy[second], sigma0,
                    *bg,
                ]
            )
        )
    return starts


def _run_least_squares(prob: _Problem, theta0: np.ndarray):
    return least_squares(
        _residuals,
        theta0,
        args=(prob,),
        bounds=prob.bounds,
        method="trf",
        x_scale=prob.scale0,
        max_nfev=2000,
    )


def _fit_once(prob: _Problem) -> tuple[np.ndarray, float, np.ndarray]:
    best = None
    for theta0 in _initial_guesses(prob, prob.n_spots):
        try:
            res = _run_least_squares(prob, theta0)
        except ValueError:
            continue
        if not np.all(np.isfinite(res.x)):
            continue
        rss = float(np.sum(res.fun**2))
        if best is None or rss < best[1]:
            best = (res.x, rss, res.jac)
    if best is None:
        raise RuntimeError("所有初值的拟合都失败了")
    return best


def _param_std(jac: np.ndarray, rss: float, n_used: int, p: int) -> np.ndarray:
    dof = max(n_used - p, 1)
    s2 = rss / dof
    try:
        cov = np.linalg.pinv(jac.T @ jac) * s2
        diag = np.clip(np.diag(cov), 0.0, None)
        return np.sqrt(diag)
    except np.linalg.LinAlgError:
        return np.full(p, np.nan)


def _bootstrap(
    prob: _Problem, theta: np.ndarray, settings: FitSettings
) -> tuple[list[dict], float, float]:
    """参数化残差自助法：在模型上加同方差噪声重新拟合。"""
    rng = np.random.default_rng(settings.bootstrap_seed)
    full_model = _model_values(theta, prob.x, prob.y, prob.n_spots)
    s_hat = math.sqrt(max(np.sum(_residuals(theta, prob) ** 2), 0.0) / max(prob.used.sum() - prob.p, 1))

    records: list[dict] = []
    n_collapse = 0
    n_attempt = max(settings.n_bootstrap, 1)
    original_centers = [
        (float(theta[4 * i + 1]), float(theta[4 * i + 2])) for i in range(prob.n_spots)
    ]
    for _ in range(n_attempt):
        sim = full_model + rng.normal(0.0, s_hat, size=full_model.shape)
        saved = prob.data
        prob.data = sim
        try:
            res = _run_least_squares(prob, theta)
            ok = np.all(np.isfinite(res.x))
        except ValueError:
            ok = False
        finally:
            prob.data = saved
        if not ok:
            continue
        t = res.x
        order = list(range(prob.n_spots))
        if prob.n_spots == 2:
            # 按距原中心最近做标签匹配，消除标签互换
            d00 = math.hypot(t[1] - original_centers[0][0], t[2] - original_centers[0][1])
            d01 = math.hypot(t[1] - original_centers[1][0], t[2] - original_centers[1][1])
            if d01 < d00:
                order = [1, 0]
            c1 = t[4 * order[0] + 1 : 4 * order[0] + 3]
            c2 = t[4 * order[1] + 1 : 4 * order[1] + 3]
            sig_min = min(t[4 * order[0] + 3], t[4 * order[1] + 3])
            if np.linalg.norm(c1 - c2) < COLLAPSE_SEP_FACTOR * sig_min:
                n_collapse += 1
        spots = []
        for k, idx in enumerate(order):
            amp, cx, cy, sig = t[4 * idx : 4 * idx + 4]
            spots.append(dict(amplitude=amp, cx=cx, cy=cy, sigma=sig))
        records.append(spots)

    n_ok = len(records)
    collapse_fraction = n_collapse / n_ok if n_ok else 1.0
    success_rate = n_ok / n_attempt
    return records, collapse_fraction, success_rate


def _spot_readings(
    theta: np.ndarray, se: np.ndarray, boot: list[dict], h: int, w: int, prob: _Problem
) -> list[SpotReading]:
    readings = []
    boot_center_std = []
    boot_amp_std = []
    boot_sigma_std = []
    for i in range(prob.n_spots):
        amp, cx, cy, sigma = theta[4 * i : 4 * i + 4]
        if boot:
            amps = np.array([b[i]["amplitude"] for b in boot])
            cxs = np.array([b[i]["cx"] for b in boot])
            cys = np.array([b[i]["cy"] for b in boot])
            sigs = np.array([b[i]["sigma"] for b in boot])
            bcx, bcy = float(cxs.std(ddof=1)), float(cys.std(ddof=1))
            ba, bs = float(amps.std(ddof=1)), float(sigs.std(ddof=1))
        else:
            bcx = bcy = ba = bs = float("nan")
        boot_center_std.append(math.hypot(bcx, bcy) if math.isfinite(bcx) else float("nan"))
        boot_amp_std.append(ba)
        boot_sigma_std.append(bs)

        lo, hi = prob.bounds
        readings.append(
            SpotReading(
                amplitude=float(amp),
                cx=float(cx),
                cy=float(cy),
                sigma=float(sigma),
                amplitude_se=float(se[4 * i]),
                cx_se=float(se[4 * i + 1]),
                cy_se=float(se[4 * i + 2]),
                sigma_se=float(se[4 * i + 3]),
                center_outside_image=bool(cx < 0 or cy < 0 or cx > w or cy > h),
                width_at_bound=bool(abs(sigma - hi[4 * i + 3]) < 1e-6),
                amplitude_at_bound=bool(abs(amp - hi[4 * i]) < 1e-6 * max(1.0, hi[4 * i])),
            )
        )
    return readings, boot_center_std, boot_amp_std, boot_sigma_std


def fit_model(
    image: np.ndarray, roi: Roi, n_spots: int, settings: FitSettings
) -> FitResult:
    """对单个 ROI 拟合 n_spots 颗光点，返回完整结果（含数组与标记）。"""
    h, w = image.shape
    prob, build_error, n_saturated = _build_problem(image, roi, n_spots, settings)
    if prob is None:
        return FitResult(
            success=False,
            n_spots=n_spots,
            n_pixels=roi.width * roi.height if roi.is_valid() else 0,
            n_saturated=n_saturated,
            flags=[build_error or "fit_failed"],
            error="可用像素不足，无法估计这么多光点",
        )

    flags: list[str] = []
    try:
        theta, rss, jac = _fit_once(prob)
    except RuntimeError as exc:
        return FitResult(
            success=False,
            n_spots=n_spots,
            n_pixels=roi.width * roi.height,
            n_used=int(prob.used.sum()),
            n_saturated=n_saturated,
            flags=["fit_failed"],
            error=str(exc),
        )

    n_used = int(prob.used.sum())
    se = _param_std(jac, rss, n_used, prob.p)
    cond = float(np.linalg.cond(jac))
    if not math.isfinite(cond) or cond > COND_LIMIT:
        flags.append("ill_conditioned")

    boot, collapse_fraction, boot_rate = _bootstrap(prob, theta, settings)
    if boot_rate < BOOT_SUCCESS_MIN:
        flags.append("bootstrap_low_success")

    readings, bc_std, ba_std, bs_std = _spot_readings(theta, se, boot, h, w, prob)

    lo, hi = prob.bounds
    for i, rd in enumerate(readings):
        tol_x = 1e-3 * max(1.0, hi[4 * i + 1] - lo[4 * i + 1])
        tol_y = 1e-3 * max(1.0, hi[4 * i + 2] - lo[4 * i + 2])
        if abs(rd.cx - lo[4 * i + 1]) < tol_x or abs(rd.cx - hi[4 * i + 1]) < tol_x:
            flags.append("center_at_bound")
        if abs(rd.cy - lo[4 * i + 2]) < tol_y or abs(rd.cy - hi[4 * i + 2]) < tol_y:
            flags.append("center_at_bound")
        if rd.center_outside_image:
            flags.append("center_outside_image")
        if rd.width_at_bound:
            flags.append("sigma_at_bound")
        if rd.amplitude_at_bound:
            flags.append("amplitude_at_bound")
        if boot and math.isfinite(bc_std[i]):
            if bc_std[i] > BOOT_CENTER_STD_PX or bc_std[i] > BOOT_CENTER_STD_SIGMA * rd.sigma:
                flags.append("bootstrap_unstable")

    if collapse_fraction > COLLAPSE_FRACTION_LIMIT:
        flags.append("collapse")
    if n_saturated:
        flags.append("saturated_ignored" if settings.ignore_saturated else "saturated_included")

    full_model = _model_values(theta, prob.x, prob.y, n_spots).reshape(roi.height, roi.width)
    sub = image[roi.y0 : roi.y1, roi.x0 : roi.x1].astype(float, copy=True)
    residual = sub - full_model
    ud = prob.data[prob.used]
    ss_tot = float(np.sum((ud - ud.mean()) ** 2))
    r2 = 1.0 - rss / ss_tot if ss_tot > 0 else float("nan")
    rmse = math.sqrt(rss / max(n_used - prob.p, 1))
    bic = n_used * math.log(rss / n_used) + prob.p * math.log(n_used) if rss > 0 else float("nan")

    return FitResult(
        success=True,
        n_spots=n_spots,
        n_pixels=roi.width * roi.height,
        n_used=n_used,
        n_saturated=n_saturated,
        background=(float(theta[-3]), float(theta[-2]), float(theta[-1])),
        spots=readings,
        rss=rss,
        rmse=rmse,
        r_squared=float(r2),
        bic=bic,
        condition_number=cond,
        collapse_fraction=collapse_fraction,
        bootstrap_center_std=bc_std,
        bootstrap_amplitude_std=ba_std,
        bootstrap_sigma_std=bs_std,
        flags=sorted(set(flags)),
        model_image=full_model,
        residual=residual,
        used_mask=prob.used.reshape(roi.height, roi.width),
    )


def _two_spot_unstable(two: FitResult, rmse_noise: float) -> list[str]:
    """收集两颗模型自身的不稳定原因。"""
    reasons: list[str] = []
    if any(f in two.flags for f in ("center_at_bound", "ill_conditioned", "fit_failed")):
        reasons.append("two_fit_unstable")
    if "collapse" in two.flags:
        reasons.append("bootstrap_collapse")
    if "bootstrap_unstable" in two.flags:
        reasons.append("bootstrap_center_drift")
    if "bootstrap_low_success" in two.flags:
        reasons.append("bootstrap_low_success")
    if "amplitude_at_bound" in two.flags:
        reasons.append("amplitude_at_bound")
    if "sigma_at_bound" in two.flags:
        reasons.append("sigma_at_bound")
    for rd in two.spots:
        if rd.amplitude < AMP_NOISE_RATIO * rmse_noise:
            reasons.append("low_amplitude")
            break
    s = two.spots
    if len(s) == 2:
        sep = math.hypot(s[0].cx - s[1].cx, s[0].cy - s[1].cy)
        if sep < COLLAPSE_SEP_FACTOR * min(s[0].sigma, s[1].sigma):
            reasons.append("unresolved")
    return reasons


def analyze_region(image: np.ndarray, roi: Roi, settings: FitSettings) -> RegionResult:
    """同一 ROI 上同时拟合一颗与两颗，给出谨慎的结论与原因。"""
    one = fit_model(image, roi, 1, settings)
    two = fit_model(image, roi, 2, settings)
    result = RegionResult(roi=roi, one=one, two=two, settings=settings)
    reasons: list[str] = []

    if not one.success and not two.success:
        result.recommendation = "failed"
        result.reasons = ["both_failed"]
        return result
    if not two.success:
        result.recommendation = "one_spot"
        result.reasons = ["two_fit_failed"]
        return result
    if not one.success:
        # 一颗都拟合不出来而两颗能成功，通常意味着数据极差，仍标不确定
        result.recommendation = "ambiguous"
        result.reasons = ["one_fit_failed"]
        return result

    n_used = two.n_used
    df2 = n_used - 11  # 两颗模型参数数 = 4*2+3
    df_extra = 4  # 多一颗 = amp/cx/cy/sigma 四个参数
    if one.rss > 0 and two.rss > 0 and df2 > 0:
        f_stat = ((one.rss - two.rss) / df_extra) / (two.rss / df2)
        f_stat = max(f_stat, 0.0)
        result.f_statistic = f_stat
        result.f_pvalue = float(f_dist.sf(f_stat, df_extra, df2))
    result.relative_improvement = (
        (one.rss - two.rss) / one.rss if one.rss > 0 else float("nan")
    )

    noise = max(two.rmse, 1e-9)
    unstable = _two_spot_unstable(two, noise)

    f_ok = math.isfinite(result.f_pvalue) and result.f_pvalue < F_PVALUE_LIMIT
    imp_ok = (
        math.isfinite(result.relative_improvement)
        and result.relative_improvement >= IMPROVEMENT_LIMIT
    )
    bic_ok = math.isfinite(two.bic) and math.isfinite(one.bic) and (one.bic - two.bic) >= BIC_EVIDENCE

    if not f_ok:
        reasons.append("f_not_significant")
    if not imp_ok:
        reasons.append("improvement_small")
    if not bic_ok:
        reasons.append("bic_not_support")
    reasons.extend(unstable)

    if f_ok and imp_ok and bic_ok and not unstable:
        result.recommendation = "two_spot"
        result.reasons = ["two_spot_evidence_sufficient"]
    elif f_ok and not unstable and imp_ok:
        # 统计证据与稳定性都够，仅 BIC 犹豫：仍判两颗但说明
        result.recommendation = "two_spot"
        result.reasons = ["bic_weak_but_otherwise_supported"]
    else:
        # 证据冲突或不足：保留两颗读数，但不按分数高一点就下结论
        hard_reject = (
            "low_amplitude" in unstable
            or "unresolved" in unstable
            or "bootstrap_collapse" in unstable
        )
        if hard_reject:
            # 两颗中有假分量/无法分辨：单颗解释更可信
            result.recommendation = "one_spot"
        elif f_ok or imp_ok:
            # 有一定两颗证据但稳定性/BIC 不足：证据冲突，标不确定
            result.recommendation = "ambiguous"
        else:
            result.recommendation = "one_spot"
        result.reasons = sorted(set(reasons))
    return result


def spot_separation(result: RegionResult) -> float:
    """两颗模型的中心间距（px），不足两颗时返回 NaN。"""
    if result.two and result.two.success and len(result.two.spots) == 2:
        a, b = result.two.spots
        return math.hypot(a.cx - b.cx, a.cy - b.cy)
    return float("nan")
