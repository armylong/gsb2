"""统计检验原语 (仅标准库).

包含:
    卡方生存函数 (正则化上不完全伽马函数, Numerical Recipes 级数+连分式)
    卡方拟合优度检验
    双侧符号检验 (正态近似 + 连续性修正)
    分位数
    递归对象内存测量
"""

import math
import sys


def _gammaincc_q(a, x):
    """正则化上不完全伽马函数 Q(a, x) = Γ(a,x)/Γ(a)."""
    if x < 0.0 or a <= 0.0:
        raise ValueError("bad args")
    if x == 0.0:
        return 1.0
    gln = math.lgamma(a)
    if x < a + 1.0:
        # 级数表示求 P(a,x), 再取 1-P
        ap = a
        term = 1.0 / a
        total = term
        for _ in range(2000):
            ap += 1.0
            term *= x / ap
            total += term
            if abs(term) < abs(total) * 1e-15:
                break
        q = 1.0 - total * math.exp(-x + a * math.log(x) - gln)
        return q if q > 0.0 else 0.0
    # 连分式表示直接求 Q(a,x)
    tiny = 1e-300
    b = x + 1.0 - a
    c = 1.0 / tiny
    d = 1.0 / b
    h = d
    for i in range(1, 2000):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        if abs(d) < tiny:
            d = tiny
        c = b + an / c
        if abs(c) < tiny:
            c = tiny
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-15:
            break
    q = h * math.exp(-x + a * math.log(x) - gln)
    return q if q > 0.0 else 0.0


def chi2_sf(x, df):
    """卡方分布生存函数 P(χ²_df >= x)."""
    return _gammaincc_q(df / 2.0, x / 2.0)


def chi2_gof(counts, expected):
    """卡方拟合优度检验, 返回 (统计量, p值, 自由度)."""
    df = len(counts) - 1
    stat = 0.0
    for c, e in zip(counts, expected):
        stat += (c - e) * (c - e) / e
    return stat, chi2_sf(stat, df), df


def sign_test_p(n_pos, n):
    """双侧符号检验 (H0: 中位数差为 0), 正态近似 + 连续性修正."""
    if n <= 0:
        return 1.0
    mean = n / 2.0
    sd = math.sqrt(n / 4.0)
    d = abs(n_pos - mean) - 0.5
    if d < 0.0:
        d = 0.0
    z = d / sd
    return math.erfc(z / math.sqrt(2.0))


def quantile(xs, q):
    """线性插值分位数."""
    if not xs:
        return float("nan")
    xs = sorted(xs)
    if len(xs) == 1:
        return xs[0]
    pos = (len(xs) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(xs) - 1)
    frac = pos - lo
    return xs[lo] * (1.0 - frac) + xs[hi] * frac


def deep_sizeof(obj, _seen=None):
    """递归测量对象及其引用图占用的内存字节数."""
    if _seen is None:
        _seen = set()
    oid = id(obj)
    if oid in _seen:
        return 0
    _seen.add(oid)
    size = sys.getsizeof(obj)
    if isinstance(obj, dict):
        for k, v in obj.items():
            size += deep_sizeof(k, _seen) + deep_sizeof(v, _seen)
    elif isinstance(obj, (list, tuple, set, frozenset)):
        for x in obj:
            size += deep_sizeof(x, _seen)
    elif hasattr(obj, "__dict__"):
        size += deep_sizeof(obj.__dict__, _seen)
    return size


def fmt_bytes(n):
    if n < 1024:
        return "%d B" % n
    if n < 1024 ** 2:
        return "%.1f KiB" % (n / 1024.0)
    return "%.2f MiB" % (n / 1024.0 ** 2)


def fmt_p(p):
    """p 值格式化."""
    if p != p:
        return "nan"
    if p <= 0.0:
        return "<1e-300"
    if p < 1e-4:
        return "%.1e" % p
    return "%.4f" % p
