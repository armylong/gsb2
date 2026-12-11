"""不变性：单位换算（N ↔ kN）、记录打乱、分批方式改变，
折回原单位后参数与可识别性结论保持一致。
"""
import math
import random
from pathlib import Path

import pytest

from tensile_review import Observation, Record, fit, load_csv, material_report

DATA = Path(__file__).resolve().parent.parent / "data"
ALL_CSV = ["exact_only.csv", "mostly_right_censored.csv", "two_instruments.csv"]


def _scale_obs(o: Observation, factor: float) -> Observation:
    if o.kind == "exact":
        return Observation.exact(o.value * factor)
    if o.kind == "interval":
        return Observation.interval(o.lower * factor, o.upper * factor)
    if o.kind == "left":
        return Observation.below(o.upper * factor)
    if o.kind == "right":
        return Observation.above(o.lower * factor)
    return Observation.missing()


@pytest.mark.parametrize("name", ALL_CSV)
def test_unit_conversion_invariance(name):
    obs_N = [r.obs for r in load_csv(DATA / name)]
    obs_kN = [_scale_obs(o, 1e-3) for o in obs_N]

    res_N = fit(obs_N)
    res_kN = fit(obs_kN)

    # 折回原单位（N）后参数一致
    assert res_kN.mu * 1000.0 == pytest.approx(res_N.mu, rel=1e-6)
    assert res_kN.sigma * 1000.0 == pytest.approx(res_N.sigma, rel=1e-6)
    # 可识别性结论一致
    assert res_kN.identifiable == res_N.identifiable
    # 对数似然差恰为精确观测的 Jacobian：kN 下密度放大 1000 倍
    n_exact = res_N.counts["exact"]
    assert res_kN.loglik - res_N.loglik == pytest.approx(
        n_exact * math.log(1000.0), rel=1e-9, abs=1e-6
    )


@pytest.mark.parametrize("name", ALL_CSV)
def test_shuffle_invariance(name):
    obs = [r.obs for r in load_csv(DATA / name)]
    rng = random.Random(7)
    shuffled = obs[:]
    rng.shuffle(shuffled)
    res_a, res_b = fit(obs), fit(shuffled)
    assert res_a.mu == pytest.approx(res_b.mu, rel=1e-9)
    assert res_a.sigma == pytest.approx(res_b.sigma, rel=1e-9)
    assert res_a.loglik == pytest.approx(res_b.loglik, abs=1e-9)
    assert res_a.identifiable == res_b.identifiable


def test_regrouping_invariance():
    """换一种分批合并方式：合并估计不变，可识别性结论不变。"""
    records = load_csv(DATA / "two_instruments.csv")

    # 原始分批（P / C）
    rep_orig = material_report(records)

    # 按奇偶重新分批
    rec_parity = [
        Record(batch=f"g{i % 2}", obs=r.obs) for i, r in enumerate(records)
    ]
    rep_parity = material_report(rec_parity)

    # 全部并入一批
    rec_merged = [Record(batch="all", obs=r.obs) for r in records]
    rep_merged = material_report(rec_merged)

    p0, p1, p2 = rep_orig["pooled"], rep_parity["pooled"], rep_merged["pooled"]
    assert p0["mu"] == pytest.approx(p1["mu"], rel=1e-9)
    assert p0["mu"] == pytest.approx(p2["mu"], rel=1e-9)
    assert p0["sigma"] == pytest.approx(p1["sigma"], rel=1e-9)
    assert p0["sigma"] == pytest.approx(p2["sigma"], rel=1e-9)
    assert p0["identifiable"] == p1["identifiable"] == p2["identifiable"]


def test_report_distinguishes_missing_and_reports_batches():
    """报告须区分无观测与有界观测，并给出各批实际观测信息。"""
    records = load_csv(DATA / "two_instruments.csv")
    rep = material_report(records)
    assert rep["pooled"]["counts"]["missing"] == 2
    assert rep["pooled"]["n_informative"] == rep["pooled"]["n_records"] - 2
    c = rep["batches"]["C"]
    assert c["counts"]["missing"] == 2
    assert c["counts"]["interval"] == 20
    assert c["interval_widths"] == [200.0]
    p = rep["batches"]["P"]
    assert p["interval_widths"] == [1.0]
