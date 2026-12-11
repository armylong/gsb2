"""已知真值场景下的检台漏报率校准与 2 个百分点校验。

做法（不是硬编码结论，而是一套可拟合的统计模型）：

1. 校准场景提供每台、每色在**全部片**上的混淆计数
   ``(TP 判退且真色差, FN 判合格但真色差, FP, TN)``，并覆盖高色差比例
   与极低色差比例两种场景。
2. 用 IRLS 拟合可加 logistic 模型 ``logit Se[s,c] = μ + a_s + b_c``
   （检台效应 + 颜色难度效应），作为稀疏格的先验中心。
3. 每个 ``(检台,颜色)`` 格再做 Beta 收缩：
   ``Se̅ = (TP + κ·p_add) / (TP + FN + κ)``，数据多的格几乎不动，
   零事件/极端格也有有限、可解释的估计和区间。
4. 在**独立的**已知真值验证场景上比较预测漏报率与真实漏报率，
   门槛为最大绝对误差 ≤ 0.02（2 个百分点）。
5. ``audit_depth_study`` 比较人工确认缺陷数量不同时区间宽度的变化，
   量化“抽查数量不足”带来的不确定性。
"""

from __future__ import annotations

import json
import math
import random
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Sequence

from .mathutil import beta_posterior_interval, sigmoid

TWO_PP = 0.02


@dataclass
class CalibScenario:
    """一个有完整真值的校准/验证场景。"""

    name: str
    stations: list[str]
    colors: list[str]
    # counts[s][c] = [tp, fn, fp, tn]
    counts: list[list[list[int]]]
    defects_by_color: list[int]
    prevalence: float | None = None
    note: str = ""

    def true_miss_rate(self, s: int, color_weights: Sequence[float] | None = None) -> float | None:
        """该场景下检台 s 在给定颜色缺陷分布权重下的真实漏报率。"""
        if color_weights is None:
            total_def = sum(self.defects_by_color)
            color_weights = [d / total_def if total_def else 0.0 for d in self.defects_by_color]
        num = 0.0
        den = 0.0
        for c, w in enumerate(color_weights):
            tp, fn, _fp, _tn = self.counts[s][c]
            cell_n = tp + fn
            if cell_n == 0:
                continue
            num += w * (fn / cell_n)
            den += w
        return num / den if den > 0 else None


@dataclass
class CalibrationModel:
    stations: list[str]
    colors: list[str]
    se: list[list[float]]          # 收缩后的敏感度 P(判退 | 真色差)
    fpr: list[list[float]]           # 收缩后的误退率 P(判退 | 正常)
    additive_se: list[list[float]]
    prior_kappa: float
    fit_info: dict[str, Any] = field(default_factory=dict)

    def miss_rate(self, s: int, c: int) -> float:
        return 1.0 - self.se[s][c]

    def miss_rate_by_name(self, station: str, color: str) -> float | None:
        try:
            s = self.stations.index(station)
            c = self.colors.index(color)
        except ValueError:
            return None
        return self.miss_rate(s, c)

    def predict_mr(self, station: str, color_weights: dict[str, float] | Sequence[float]) -> float | None:
        """按颜色权重预测该台漏报率；权重会归一化。"""
        if isinstance(color_weights, dict):
            ws = [float(color_weights.get(c, 0.0)) for c in self.colors]
        else:
            ws = list(color_weights)
        total = sum(ws)
        if total <= 0:
            return None
        s = self.stations.index(station)
        return sum(w * self.miss_rate(s, c) for c, w in enumerate(ws)) / total

    def se_interval(self, s: int, c: int, conf: float = 0.95) -> tuple[float, float]:
        """收缩后 Beta 后验区间（用等效计数还原近似参数）。"""
        # se 来自 Beta(TP+κp, FN+κ(1-p)) 的均值；这里用模型保存的等效参数
        a, b = self.fit_info["beta_ab"][s][c]
        return beta_posterior_interval_from_ab(a, b, conf)

    def to_dict(self) -> dict[str, Any]:
        return {
            "format": "ceramic_review-calib/1",
            "stations": self.stations,
            "colors": self.colors,
            "se": self.se,
            "fpr": self.fpr,
            "additive_se": self.additive_se,
            "prior_kappa": self.prior_kappa,
            "fit_info": self.fit_info,
        }

    def save(self, path: str | Path) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(self.to_dict(), f, ensure_ascii=False, indent=2)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "CalibrationModel":
        return cls(
            stations=list(d["stations"]), colors=list(d["colors"]),
            se=[list(map(float, r)) for r in d["se"]],
            fpr=[list(map(float, r)) for r in d.get("fpr", [])],
            additive_se=[list(map(float, r)) for r in d.get("additive_se", [])],
            prior_kappa=float(d.get("prior_kappa", 12.0)),
            fit_info=d.get("fit_info", {}),
        )

    @classmethod
    def load(cls, path: str | Path) -> "CalibrationModel":
        with open(path, "r", encoding="utf-8") as f:
            return cls.from_dict(json.load(f))


def beta_posterior_interval_from_ab(a: float, b: float, conf: float = 0.95) -> tuple[float, float]:
    from .mathutil import beta_ppf
    tail = (1 - conf) / 2
    return beta_ppf(tail, a, b), beta_ppf(1 - tail, a, b)


def _solve_linear(A: list[list[float]], b: list[float]) -> list[float]:
    """高斯消元（部分主元）解稠密小线性方程组。"""
    n = len(A)
    M = [A[i][:] + [b[i]] for i in range(n)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(M[r][col]))
        if abs(M[pivot][col]) < 1e-14:
            # 奇异时加微小岭项由调用方保证；此处兜底
            M[pivot][col] += 1e-10
        M[col], M[pivot] = M[pivot], M[col]
        pv = M[col][col]
        for r in range(col + 1, n):
            factor = M[r][col] / pv
            if factor == 0:
                continue
            for k in range(col, n + 1):
                M[r][k] -= factor * M[col][k]
    x = [0.0] * n
    for i in range(n - 1, -1, -1):
        rhs = M[i][n] - sum(M[i][k] * x[k] for k in range(i + 1, n))
        x[i] = rhs / M[i][i]
    return x


def _fit_additive_logit(
    stations: Sequence[str], colors: Sequence[str],
    observations: list[tuple[int, int]],  # (success, total) per (s,c)
    iters: int = 30,
) -> list[list[float]]:
    """拟合 eta[s,c] = mu + a_s + b_c（参考组约束），返回概率矩阵。"""
    S, K = len(stations), len(colors)
    d = 1 + (S - 1) + (K - 1)
    cells = [(s, c) for s in range(S) for c in range(K)]
    # 初始：收缩的经验 logit
    eta = [[0.0] * K for _ in range(S)]
    for idx, (s, c) in enumerate(cells):
        y, n = observations[idx]
        p = (y + 0.5) / (n + 1.0)
        eta[s][c] = math.log(p / (1 - p))

    def design(s: int, c: int) -> list[float]:
        x = [1.0] + [1.0 if s == k + 1 else 0.0 for k in range(S - 1)]
        x += [1.0 if c == k + 1 else 0.0 for k in range(K - 1)]
        return x

    beta = [0.0] * d
    for _ in range(iters):
        XtWX = [[0.0] * d for _ in range(d)]
        XtWz = [0.0] * d
        for idx, (s, c) in enumerate(cells):
            y, n = observations[idx]
            if n <= 0:
                continue
            e = eta[s][c]
            p = sigmoid(e)
            w = n * p * (1 - p)
            if w < 1e-9:
                w = 1e-9
            z = e + (y - n * p) / w
            x = design(s, c)
            for a in range(d):
                xa = x[a]
                if xa == 0:
                    continue
                XtWz[a] += xa * w * z
                row = XtWX[a]
                for b in range(d):
                    if x[b] != 0:
                        row[b] += xa * x[b] * w
        for a in range(d):
            XtWX[a][a] += 1e-8  # 岭稳定
        beta = _solve_linear(XtWX, XtWz)
        new_eta = [[0.0] * K for _ in range(S)]
        for s, c in cells:
            x = design(s, c)
            new_eta[s][c] = sum(x[k] * beta[k] for k in range(d))
        if max(abs(new_eta[s][c] - eta[s][c]) for s, c in cells) < 1e-8:
            eta = new_eta
            break
        eta = new_eta
    return [[sigmoid(eta[s][c]) for c in range(K)] for s in range(S)]


def _pool_counts(scenarios: Sequence[CalibScenario], stations: Sequence[str] | None, colors: Sequence[str] | None):
    if stations is None:
        stations = list(scenarios[0].stations)
        for sc in scenarios[1:]:
            for st in sc.stations:
                if st not in stations:
                    stations.append(st)
    if colors is None:
        colors = list(scenarios[0].colors)
        for sc in scenarios[1:]:
            for c in sc.colors:
                if c not in colors:
                    colors.append(c)
    sidx = {s: i for i, s in enumerate(stations)}
    cidx = {c: i for i, c in enumerate(colors)}
    S, K = len(stations), len(colors)
    pool = [[[0, 0, 0, 0] for _ in range(K)] for _ in range(S)]
    for sc in scenarios:
        sm = {s: i for i, s in enumerate(sc.stations)}
        cm = {c: i for i, c in enumerate(sc.colors)}
        for s_name, si in sm.items():
            if s_name not in sidx:
                continue
            for c_name, ci in cm.items():
                if c_name not in cidx:
                    continue
                dst = pool[sidx[s_name]][cidx[c_name]]
                src = sc.counts[si][ci]
                for k in range(4):
                    dst[k] += int(src[k])
    return stations, colors, pool


def fit_calibration(
    scenarios: Sequence[CalibScenario],
    stations: Sequence[str] | None = None,
    colors: Sequence[str] | None = None,
    prior_kappa: float = 12.0,
) -> CalibrationModel:
    """在已知真值场景上拟合检台×颜色的漏报概率模型。"""
    if not scenarios:
        raise ValueError("拟合校准模型至少需要一个已知真值场景")
    stations, colors, pool = _pool_counts(scenarios, stations, colors)
    S, K = len(stations), len(colors)

    se_obs = [(pool[s][c][0], pool[s][c][0] + pool[s][c][1]) for s in range(S) for c in range(K)]
    fpr_obs = [(pool[s][c][2], pool[s][c][2] + pool[s][c][3]) for s in range(S) for c in range(K)]
    additive_se = _fit_additive_logit(stations, colors, se_obs)
    additive_fpr = _fit_additive_logit(stations, colors, fpr_obs)

    se = [[0.0] * K for _ in range(S)]
    fpr = [[0.0] * K for _ in range(S)]
    beta_ab = [[(0.0, 0.0) for _ in range(K)] for _ in range(S)]
    for s in range(S):
        for c in range(K):
            tp, fn, fp, tn = pool[s][c]
            p_add = additive_se[s][c]
            a = tp + prior_kappa * p_add
            b = fn + prior_kappa * (1.0 - p_add)
            se[s][c] = a / (a + b)
            beta_ab[s][c] = (a, b)
            p_fadd = additive_fpr[s][c]
            af = fp + prior_kappa * p_fadd
            bf = tn + prior_kappa * (1.0 - p_fadd)
            fpr[s][c] = af / (af + bf)

    total_defects = sum(pool[s][c][0] + pool[s][c][1] for s in range(S) for c in range(K)) // max(S, 1)
    return CalibrationModel(
        stations=stations, colors=colors, se=se, fpr=fpr,
        additive_se=additive_se, prior_kappa=prior_kappa,
        fit_info={
            "beta_ab": beta_ab,
            "pooled_counts": pool,
            "scenarios": [sc.name for sc in scenarios],
            "pooled_true_defect_pieces_per_station": total_defects,
            "gate_two_pp": TWO_PP,
        },
    )


@dataclass
class ValidationCase:
    scenario: str
    station: str
    true_mr: float
    pred_mr: float
    abs_error: float


def validate_model(
    model: CalibrationModel,
    scenarios: Sequence[CalibScenario],
) -> dict[str, Any]:
    """在独立已知真值场景上校验预测漏报率，返回逐台误差与 2pp 门槛结论。"""
    cases: list[ValidationCase] = []
    for sc in scenarios:
        sc_sidx = {s: i for i, s in enumerate(sc.stations)}
        sc_cidx = {c: i for i, c in enumerate(sc.colors)}
        total_def = sum(sc.defects_by_color)
        # 权重按模型颜色顺序对齐到该场景的缺陷颜色分布
        ws: list[float] = []
        true_w: list[float] = []
        for c_name in model.colors:
            if c_name in sc_cidx and total_def > 0:
                ci = sc_cidx[c_name]
                w = sc.defects_by_color[ci] / total_def
            else:
                w = 0.0
            ws.append(w)
            true_w.append(w)
        wsum = sum(ws)
        if wsum <= 0:
            continue
        ws_norm = [x / wsum for x in ws]
        for s_name in sc.stations:
            if s_name not in model.stations or s_name not in sc_sidx:
                continue
            s = model.stations.index(s_name)
            sc_s = sc_sidx[s_name]
            # 真实漏报率：按同一套颜色权重（缺失颜色权重为 0）
            true_num = 0.0
            true_den = 0.0
            for c_name, w in zip(model.colors, true_w):
                if w <= 0 or c_name not in sc_cidx:
                    continue
                c = sc_cidx[c_name]
                tp, fn, _fp, _tn = sc.counts[sc_s][c]
                cell_n = tp + fn
                if cell_n == 0:
                    continue
                true_num += w * (fn / cell_n)
                true_den += w
            true_mr = true_num / true_den if true_den > 0 else None
            pred_mr = model.predict_mr(s_name, ws_norm)
            if true_mr is None or pred_mr is None:
                continue
            cases.append(ValidationCase(
                scenario=sc.name, station=s_name,
                true_mr=true_mr, pred_mr=pred_mr,
                abs_error=abs(pred_mr - true_mr),
            ))
    errors = [c.abs_error for c in cases]
    return {
        "n_cases": len(cases),
        "max_abs_error": max(errors) if errors else None,
        "mae": sum(errors) / len(errors) if errors else None,
        "gate_two_pp_pass": bool(errors and max(errors) <= TWO_PP + 1e-12),
        "gate_threshold_pp": 2.0,
        "cases": [c.__dict__ for c in cases],
    }


def audit_depth_study(
    true_mr: float,
    depths: Sequence[int] = (10, 25, 50, 100, 200, 500),
    reps: int = 200,
    seed: int = 4242,
    conf: float = 0.95,
) -> list[dict[str, Any]]:
    """比较人工确认缺陷数量不同时，漏报率估计的不确定性。

    每次按真实漏报率模拟 ``m`` 个已确认缺陷中被该台放过的片数，
    用 Jeffreys Beta 区间量宽度；同时给解析期望区间，便于报告对照。
    """
    rng = random.Random(seed)
    rows: list[dict[str, Any]] = []
    for m in depths:
        widths = []
        lows = []
        highs = []
        cover = 0
        for _ in range(reps):
            k = sum(1 for _ in range(m) if rng.random() < true_mr)
            lo, hi = beta_posterior_interval(k, m, prior=0.5, conf=conf)
            widths.append(hi - lo)
            lows.append(lo)
            highs.append(hi)
            if lo <= true_mr <= hi:
                cover += 1
        # 期望计数下的解析区间
        k_exp = int(round(true_mr * m))
        e_lo, e_hi = beta_posterior_interval(k_exp, m, prior=0.5, conf=conf)
        rows.append({
            "reviewed_confirmed_defects": m,
            "true_miss_rate": true_mr,
            "expected_misses": true_mr * m,
            "median_ci_width": sorted(widths)[len(widths) // 2],
            "median_ci_low": sorted(lows)[len(lows) // 2],
            "median_ci_high": sorted(highs)[len(highs) // 2],
            "expected_count_ci_low": e_lo,
            "expected_count_ci_high": e_hi,
            "coverage": cover / reps,
        })
    return rows
