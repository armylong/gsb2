"""相关与偏相关的精确计算、高精度表示和方向判定。

偏相关公式（控制单个协变量 ``t``）全部建立在整数中心化交叉量上::

    r(u,v|t) = (Cuv·Ctt − Cut·Cvt)
               / sqrt((Cuu·Ctt − Cut²) · (Cvv·Ctt − Cvt²))

其中 ``C(a,b)`` 见 :meth:`MomentAccumulator.centered_cross`。

- 分子为 0 时结果严格为 0（不经过浮点），对应“剔除温度后没有任何
  共同信号”的真值零情形；
- ``Ctt == 0``（温度完全相同）时退化为普通 Pearson 相关，并明确
  标记 ``constant_control``，而不是报错或算出 NaN；
- 任一残差平方为 0（某通道被温度完全线性解释）时返回 ``undefined``，
  报告为“现有数据无法判断方向”。

输出同时给出 float（便于常规消费）和 80 位 Decimal 字符串（便于与
独立高精度参考逐位核对）。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, asdict
from decimal import Decimal, getcontext
from fractions import Fraction
from typing import Optional

from .moments import MomentAccumulator

getcontext().prec = 80

#: Fisher z 变换 95% 双侧分位数。
Z_95 = 1.959963984540054
#: 判定“精确零 / 数值零”的容差（仅用于标注，不参与精确计算）。
ZERO_EPS = Decimal("1e-12")


@dataclass
class CorrelationResult:
    """一个相关 / 偏相关结论的完整结果。"""

    x: str
    y: str
    control: Optional[str]
    n: int
    #: 普通（未剔除）Pearson 相关，float。
    r_raw: Optional[float]
    r_raw_hp: Optional[str]
    #: 剔除控制变量后的相关；不可定义时为 None。
    r: Optional[float]
    r_hp: Optional[str]
    #: 精确分子（整数），为 0 即严格零相关。
    numerator: Optional[int]
    #: 状态: ok / constant_control_raw / undefined_residual / undefined_control
    status: str
    #: 判定: positive / negative / undecidable
    verdict: str
    #: 判定依据的人话说明。
    reason: str
    ci95: Optional[tuple[float, float]] = None
    ci95_hp: Optional[tuple[str, str]] = None

    def to_dict(self) -> dict:
        d = asdict(self)
        return d


def _decimal_sqrt_ratio(num: int, den: int) -> Decimal:
    """计算 ``num / sqrt(den)`` 的 80 位 Decimal（num 可负，den>0）。"""
    if num == 0:
        return Decimal(0)
    root = Decimal(den).sqrt()
    return Decimal(num) / root


def _fraction_to_decimal(fr: Fraction, prec: int = 60) -> Decimal:
    ctx = getcontext()
    old = ctx.prec
    ctx.prec = prec
    try:
        return Decimal(fr.numerator) / Decimal(fr.denominator)
    finally:
        ctx.prec = old


def _pearson_parts(acc: MomentAccumulator, u: str, v: str):
    cuv = acc.centered_cross(u, v)
    cuu = acc.centered_cross(u, u)
    cvv = acc.centered_cross(v, v)
    return cuv, cuu, cvv


def fisher_ci(r: float, n: int) -> tuple[float, float]:
    """Fisher z 近似 95% 置信区间。"""
    r = max(-0.999999999999, min(0.999999999999, r))
    z = math.atanh(r)
    se = 1.0 / math.sqrt(max(n - 3, 1))
    return math.tanh(z - Z_95 * se), math.tanh(z + Z_95 * se)


def classify(r: Optional[float], status: str, n: int, numerator: Optional[int]) -> tuple[str, str, Optional[tuple[float, float]]]:
    """按置信区间是否跨越 0 给出 正 / 负 / 无法判断。"""
    if status in ("undefined_residual", "undefined_control") or r is None:
        return (
            "undecidable",
            "存在通道在剔除温度后没有剩余波动（或控制变量无方差且通道恒定），"
            "相关系数不可定义，现有数据无法判断方向。",
            None,
        )
    if numerator == 0 or abs(r) <= 1e-15:
        return (
            "undecidable",
            "剔除共同温度影响后协方差严格为 0：温度之外没有共同信号，"
            "既不能判正也不能判负（真值为零）。",
            fisher_ci(r if r != 0 else 0.0, n),
        )
    lo, hi = fisher_ci(r, n)
    if lo > 0:
        return "positive", f"Fisher 95% 置信区间 [{lo:.4g}, {hi:.4g}] 完全在 0 之上，判为正相关。", (lo, hi)
    if hi < 0:
        return "negative", f"Fisher 95% 置信区间 [{lo:.4g}, {hi:.4g}] 完全在 0 之下，判为负相关。", (lo, hi)
    return "undecidable", f"Fisher 95% 置信区间 [{lo:.4g}, {hi:.4g}] 跨越 0，现有样本不足以判定方向。", (lo, hi)


def pearson(acc: MomentAccumulator, u: str, v: str) -> CorrelationResult:
    """普通 Pearson 相关（整数精确矩 + 高精度开方）。"""
    n = acc.n
    cuv, cuu, cvv = _pearson_parts(acc, u, v)
    if cuu <= 0 or cvv <= 0:
        return CorrelationResult(
            x=u, y=v, control=None, n=n,
            r_raw=None, r_raw_hp=None, r=None, r_hp=None, numerator=cuv,
            status="undefined_residual", verdict="undecidable",
            reason="至少一个通道自身没有波动，Pearson 相关不可定义。",
        )
    den = cuu * cvv
    if cuv == 0:
        r_hp = Decimal(0)
        r = 0.0
        num = 0
    else:
        r_hp = _decimal_sqrt_ratio(cuv, den)
        r = float(r_hp)
        num = cuv
    verdict, reason, ci = classify(r, "ok", n, num)
    ci_hp = None
    if ci is not None:
        ci_hp = (format(Decimal(repr(ci[0])), "g"), format(Decimal(repr(ci[1])), "g"))
    return CorrelationResult(
        x=u, y=v, control=None, n=n,
        r_raw=r, r_raw_hp=format(r_hp, "f") if r_hp == 0 else format(r_hp, ".60g"),
        r=r, r_hp=format(r_hp, ".60g"), numerator=num,
        status="ok", verdict=verdict, reason=reason,
        ci95=ci, ci95_hp=ci_hp,
    )


def partial_from_crosses(
    n: int,
    x: str,
    y: str,
    control: Optional[str],
    ctt: int,
    cxy: int,
    cxt: int,
    cyt: int,
    cxx: int,
    cyy: int,
    raw: Optional[CorrelationResult] = None,
) -> CorrelationResult:
    """从一组精确中心化交叉量构造偏相关结论（供“组内合并”复用）。

    传入的 ``C`` 量可以来自单个累加器，也可以是多个配方各自中心化后
    的 ``C`` 之和（即控制配方固定效应的组内合并估计）。
    """
    if raw is None:
        # 没有附带原始相关时，用同一组交叉量补一个普通相关字段。
        raw = CorrelationResult(
            x=x, y=y, control=None, n=n,
            r_raw=None, r_raw_hp=None, r=None, r_hp=None, numerator=cxy,
            status="ok", verdict="undecidable", reason="",
        )

    # ---- 控制变量零方差（如温度完全相同）：退化为普通相关 -------------
    if control is not None and ctt == 0:
        if cxx <= 0 or cyy <= 0:
            verdict, reason, ci = classify(None, "undefined_control", n, cxy)
            return CorrelationResult(
                x=x, y=y, control=control, n=n,
                r_raw=raw.r_raw, r_raw_hp=raw.r_raw_hp,
                r=None, r_hp=None, numerator=cxy,
                status="undefined_control", verdict=verdict, reason=reason,
            )
        if cxy == 0:
            r = 0.0
            r_hp = "0"
            num = 0
            verdict, reason, ci = classify(0.0, "constant_control_raw", n, 0)
            reason = (
                f"控制变量 {control} 没有可解释的波动（中心化平方和为 0），"
                "剔除操作退化为普通相关。" + reason
            )
        else:
            r_dec = _decimal_sqrt_ratio(cxy, cxx * cyy)
            r = float(r_dec)
            r_hp = format(r_dec, ".60g")
            num = cxy
            verdict, reason, ci = classify(r, "constant_control_raw", n, num)
            reason = (
                f"控制变量 {control} 在该组中取值完全相同，温度没有可解释的波动，"
                "偏相关等于普通相关。" + reason
            )
        ci_hp = _ci_hp(ci)
        return CorrelationResult(
            x=x, y=y, control=control, n=n,
            r_raw=raw.r_raw, r_raw_hp=raw.r_raw_hp,
            r=r, r_hp=r_hp, numerator=num, status="constant_control_raw",
            verdict=verdict, reason=reason, ci95=ci, ci95_hp=ci_hp,
        )

    # ---- 标准偏相关行列式 ---------------------------------------------
    if control is None:
        if cxx <= 0 or cyy <= 0:
            return CorrelationResult(
                x=x, y=y, control=None, n=n,
                r_raw=raw.r_raw, r_raw_hp=raw.r_raw_hp,
                r=None, r_hp=None, numerator=cxy,
                status="undefined_residual", verdict="undecidable",
                reason="通道自身无波动，相关不可定义。",
            )
        num = cxy
        den = cxx * cyy
    else:
        num = cxy * ctt - cxt * cyt
        dx = cxx * ctt - cxt * cxt
        dy = cyy * ctt - cyt * cyt
        if dx <= 0 or dy <= 0:
            verdict, reason, ci = classify(None, "undefined_residual", n, num)
            return CorrelationResult(
                x=x, y=y, control=control, n=n,
                r_raw=raw.r_raw, r_raw_hp=raw.r_raw_hp,
                r=None, r_hp=None, numerator=num,
                status="undefined_residual", verdict=verdict, reason=reason,
            )
        den = dx * dy

    if num == 0:
        r = 0.0
        r_hp = "0"
    else:
        r_dec = _decimal_sqrt_ratio(num, den)
        r = float(r_dec)
        r_hp = format(r_dec, ".60g")

    verdict, reason, ci = classify(r, "ok", n, num)
    ci_hp = _ci_hp(ci)
    return CorrelationResult(
        x=x, y=y, control=control, n=n,
        r_raw=raw.r_raw, r_raw_hp=raw.r_raw_hp,
        r=r, r_hp=r_hp, numerator=num, status="ok",
        verdict=verdict, reason=reason, ci95=ci, ci95_hp=ci_hp,
    )


def _ci_hp(ci: Optional[tuple[float, float]]) -> Optional[tuple[str, str]]:
    if ci is None:
        return None
    return (format(Decimal(repr(ci[0])), "g"), format(Decimal(repr(ci[1])), "g"))


def partial_correlation(
    acc: MomentAccumulator,
    x: str,
    y: str,
    control: str = "temperature",
) -> CorrelationResult:
    """计算 ``r(x,y|control)``，并附带未剔除的普通相关 ``r_raw``。"""
    raw = pearson(acc, x, y)
    if control is None:
        return partial_from_crosses(
            acc.n, x, y, None,
            ctt=0, cxy=acc.centered_cross(x, y), cxt=0, cyt=0,
            cxx=acc.centered_cross(x, x), cyy=acc.centered_cross(y, y),
            raw=raw,
        )
    return partial_from_crosses(
        acc.n, x, y, control,
        ctt=acc.centered_cross(control, control),
        cxy=acc.centered_cross(x, y),
        cxt=acc.centered_cross(x, control),
        cyt=acc.centered_cross(y, control),
        cxx=acc.centered_cross(x, x),
        cyy=acc.centered_cross(y, y),
        raw=raw,
    )
