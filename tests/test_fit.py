"""拟合正确性与可识别性诊断。"""
import math
from pathlib import Path

import pytest

from tensile_review import Observation, fit, load_csv

DATA = Path(__file__).resolve().parent.parent / "data"


def test_exact_only_recovers_analytic_mle():
    """全精确样本：MLE 有解析解（均值、有偏方差），须精确复现。"""
    records = load_csv(DATA / "exact_only.csv")
    obs = [r.obs for r in records]
    res = fit(obs)
    xs = [o.value for o in obs]
    n = len(xs)
    mean = sum(xs) / n
    var = sum((x - mean) ** 2 for x in xs) / n
    assert res.converged
    assert res.identifiable == {"mu": True, "sigma": True}
    assert res.mu == pytest.approx(mean, rel=1e-6)
    assert res.sigma == pytest.approx(math.sqrt(var), rel=1e-6)


def test_mostly_right_censored_identifiable_and_unbiased():
    """73% 卡上限：参数仍可识别，且 mu 估计不被删失拖低。"""
    records = load_csv(DATA / "mostly_right_censored.csv")
    obs = [r.obs for r in records]
    res = fit(obs)
    assert res.identifiable == {"mu": True, "sigma": True}
    exact_vals = [o.value for o in obs if o.kind == "exact"]
    naive_mean = sum(exact_vals) / len(exact_vals)
    # 朴素均值只看未删失部分，系统性偏低；删失感知估计应明显高于它
    assert res.mu > naive_mean
    # 真值 mu=12500, sigma=400；30 条样本下给出宽松但合理的范围
    assert 12300.0 < res.mu < 12800.0
    assert 100.0 < res.sigma < 800.0


def test_two_instruments_same_material_comparable():
    """同一材料、两种精度：合并与分批估计的中心应相容。"""
    records = load_csv(DATA / "two_instruments.csv")
    pooled = fit([r.obs for r in records])
    assert pooled.identifiable == {"mu": True, "sigma": True}
    assert 7800.0 < pooled.mu < 8200.0
    assert 100.0 < pooled.sigma < 350.0

    fits = {}
    for batch in ("P", "C"):
        fits[batch] = fit([r.obs for r in records if r.batch == batch])
    assert all(f.identifiable["mu"] and f.identifiable["sigma"] for f in fits.values())
    # 粗表（200 N 分辨率）与精密表（1 N）的中心估计应相容
    assert abs(fits["P"].mu - fits["C"].mu) < 300.0
    # 粗表不应因为分辨率粗而报出"几乎没有波动"
    assert fits["C"].sigma > 50.0


def test_all_missing_unidentifiable():
    res = fit([Observation.missing()] * 5)
    assert res.identifiable == {"mu": False, "sigma": False}
    assert res.mu is None and res.sigma is None
    assert res.reasons


def test_single_exact_sigma_unidentifiable():
    res = fit([Observation.exact(1000.0)])
    assert res.identifiable["mu"] is True
    assert res.identifiable["sigma"] is False
    assert res.reasons


def test_all_right_censored_same_limit_unidentifiable():
    """全部在同一上限处超量程：似然只依赖 (U−mu)/sigma，两者不可分别识别。"""
    res = fit([Observation.above(12000.0)] * 10)
    assert res.identifiable == {"mu": False, "sigma": False}
    assert res.reasons


def test_all_left_censored_same_limit_unidentifiable():
    res = fit([Observation.below(12000.0)] * 10)
    assert res.identifiable == {"mu": False, "sigma": False}


def test_exact_plus_censored_identifiable():
    obs = [Observation.exact(v) for v in (990.0, 1010.0, 1005.0, 995.0)]
    obs += [Observation.above(1050.0)] * 3
    res = fit(obs)
    assert res.identifiable == {"mu": True, "sigma": True}
