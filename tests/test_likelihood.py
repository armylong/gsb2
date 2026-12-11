"""似然正确性：与 mpmath 高精度独立实现对照（偏差 < 1e-5），
以及大量小概率观测下浮点连乘下溢而对数空间仍可比较。
"""
import json
import math
from pathlib import Path

import pytest
from mpmath import erfc, log, mp, mpf, pi, sqrt

from tensile_review import Observation, load_csv, log_cdf_diff, log_standard_pdf, total_loglik

DATA = Path(__file__).resolve().parent.parent / "data"
mp.dps = 50


def mp_cdf_diff(a, b):
    # 用 erfc 并在对应尾端计算，避免 erf/erfc 饱和（±1 或 2）丢失远尾信息
    a, b = mpf(a), mpf(b)
    if a >= 0:
        return mpf(1) / 2 * (erfc(a / sqrt(2)) - erfc(b / sqrt(2)))
    return mpf(1) / 2 * (erfc(-b / sqrt(2)) - erfc(-a / sqrt(2)))


@pytest.mark.parametrize("a,b", [
    (-3.0, -1.0), (-1.0, 1.0), (0.5, 2.5),     # 常规
    (-40.0, -39.0), (-50.0, -49.5),            # 远下尾
    (8.0, 9.0), (35.0, 36.0),                  # 远上尾（对称性路径）
    (-1e-6, 1e-6),                             # 极窄区间
    (-math.inf, -8.0), (8.0, math.inf),        # 单侧删失
    (-math.inf, math.inf),                     # 全区间
])
def test_log_cdf_diff_matches_mpmath(a, b):
    got = log_cdf_diff(a, b)
    ref = log(mp_cdf_diff(a, b))
    assert got == pytest.approx(float(ref), rel=1e-12, abs=1e-300)


def test_log_standard_pdf_far_tail():
    z = 38.0  # φ(38) ≈ 1.1e-314，接近下溢；对数仍精确
    got = log_standard_pdf(z)
    ref = -mpf(z) ** 2 / 2 - log(sqrt(2 * pi))
    assert got == pytest.approx(float(ref), rel=1e-14)


def test_dataset_loglik_matches_reference():
    """三组规定样本的似然与高精度对照偏差 < 1e-5（对数空间绝对偏差）。"""
    reference = json.loads((DATA / "reference_values.json").read_text())
    for name, ref in reference.items():
        records = load_csv(DATA / name)
        ll = total_loglik([r.obs for r in records], ref["mu"], ref["sigma"])
        assert ll == pytest.approx(float(ref["loglik"]), abs=1e-5), name


def test_underflow_still_comparable():
    """60 条 8.5σ 处的精确观测：概率连乘在 float64 下为 0，
    对数似然仍有限、与 mpmath 一致，且能区分两个候选参数。"""
    mu, sigma = 1000.0, 10.0
    obs = [Observation.exact(mu + 8.5 * sigma)] * 60

    # 直接连乘确实下溢
    prod = 1.0
    for _ in obs:
        prod *= math.exp(log_standard_pdf(8.5) - math.log(sigma))
    assert prod == 0.0

    ll = total_loglik(obs, mu, sigma)
    assert math.isfinite(ll)

    ref = 60 * (-mpf("8.5") ** 2 / 2 - log(sqrt(2 * pi)) - log(mpf(10)))
    assert ll == pytest.approx(float(ref), abs=1e-5)

    # 两个候选参数的对数似然差仍可有效比较（比值约 e^±几十，本身已下溢）
    ll_better = total_loglik(obs, mu, sigma)
    ll_worse = total_loglik(obs, mu - 2 * sigma, sigma)
    assert ll_better > ll_worse
    assert math.isfinite(ll_better - ll_worse)
