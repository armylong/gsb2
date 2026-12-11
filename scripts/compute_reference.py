"""用 mpmath（50 位精度）独立计算各数据集在真值参数下的对数似然，
写入 data/reference_values.json，作为实现的低精度对照基准。

这是与 tensile_review.likelihood 完全独立的第二条实现路径，
用于核验：同一组规定样本的似然偏差须低于 1e-5。
"""
import json
from pathlib import Path

from mpmath import erfc, log, mp, mpf, pi, sqrt

from tensile_review import load_csv

DATA = Path(__file__).resolve().parent.parent / "data"
mp.dps = 50


def mp_logcdf(z):
    # 用 erfc 而非 erf，避免远尾处 erf 饱和丢失信息
    return log(mpf(1) / 2 * erfc(-z / sqrt(2)))


def mp_loglik(records, mu, sigma):
    mu, sigma = mpf(mu), mpf(sigma)
    total = mpf(0)
    for r in records:
        o = r.obs
        if o.kind == "missing":
            continue
        if o.kind == "exact":
            z = (mpf(o.value) - mu) / sigma
            total += -z * z / 2 - log(sqrt(2 * pi)) - log(sigma)
        else:
            lo = mpf(o.lower) if o.lower != float("-inf") else None
            hi = mpf(o.upper) if o.upper != float("inf") else None
            zlo = (lo - mu) / sigma if lo is not None else None
            zhi = (hi - mu) / sigma if hi is not None else None
            p_lo = mpf(0) if zlo is None else mpf(1) / 2 * erfc(-zlo / sqrt(2))
            p_hi = mpf(1) if zhi is None else mpf(1) / 2 * erfc(-zhi / sqrt(2))
            total += log(p_hi - p_lo)
    return total


def main():
    true_params = json.loads((DATA / "true_parameters.json").read_text())
    reference = {}
    for name, params in true_params.items():
        records = load_csv(DATA / name)
        ll = mp_loglik(records, params["mu"], params["sigma"])
        reference[name] = {
            "mu": params["mu"],
            "sigma": params["sigma"],
            "loglik": mp.nstr(ll, 30),
        }
        print(f"{name}: loglik = {mp.nstr(ll, 30)}")
    (DATA / "reference_values.json").write_text(
        json.dumps(reference, indent=2) + "\n", encoding="utf-8"
    )
    print("written data/reference_values.json")


if __name__ == "__main__":
    main()
