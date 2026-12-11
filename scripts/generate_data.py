"""生成三组可独立核验的复核数据（固定种子，确定性输出）。

data/exact_only.csv           全部为精确读数
data/mostly_right_censored.csv 大部分在上限处只报超量程
data/two_instruments.csv      同一材料、两种精度仪器分批测量

同时把生成所用的真值参数写入 data/true_parameters.json，
供高精度参照（scripts/compute_reference.py）与测试使用。
"""
import json
from pathlib import Path

import numpy as np

from tensile_review import Observation, Record, write_csv

DATA = Path(__file__).resolve().parent.parent / "data"
SEED = 20261211

TRUE_PARAMS = {
    "exact_only.csv": {"mu": 12400.0, "sigma": 350.0},
    "mostly_right_censored.csv": {"mu": 12500.0, "sigma": 400.0},
    "two_instruments.csv": {"mu": 8000.0, "sigma": 200.0},
}


def gen_exact_only(rng):
    mu, sigma = 12400.0, 350.0
    x = rng.normal(mu, sigma, 24)
    return [Record("A", Observation.exact(round(v, 1))) for v in x]


def gen_mostly_right_censored(rng):
    # 量程 [11500, 12300] N：低于下限只记"低于下限"，超上限只报"超量程"
    mu, sigma, lo, hi = 12500.0, 400.0, 11500.0, 12300.0
    x = rng.normal(mu, sigma, 30)
    records = []
    for v in x:
        if v > hi:
            obs = Observation.above(hi)
        elif v < lo:
            obs = Observation.below(lo)
        else:
            obs = Observation.exact(round(v, 1))
        records.append(Record("B", obs))
    return records


def gen_two_instruments(rng):
    # 同一材料：精密表（分辨 1 N）与粗表（分辨 200 N）各测一批
    mu, sigma = 8000.0, 200.0
    records = []
    for v in rng.normal(mu, sigma, 20):
        records.append(Record("P", Observation.rounded(round(v / 1.0) * 1.0, 1.0)))
    for v in rng.normal(mu, sigma, 20):
        records.append(Record("C", Observation.rounded(round(v / 200.0) * 200.0, 200.0)))
    # 两条无观测记录：须与有界观测区分
    records.append(Record("C", Observation.missing()))
    records.append(Record("C", Observation.missing()))
    return records


def main():
    DATA.mkdir(exist_ok=True)
    rng = np.random.default_rng(SEED)
    datasets = {
        "exact_only.csv": gen_exact_only(rng),
        "mostly_right_censored.csv": gen_mostly_right_censored(rng),
        "two_instruments.csv": gen_two_instruments(rng),
    }
    for name, records in datasets.items():
        write_csv(DATA / name, records)
        print(f"written data/{name}: {len(records)} records")
    (DATA / "true_parameters.json").write_text(
        json.dumps(TRUE_PARAMS, indent=2) + "\n", encoding="utf-8"
    )
    print("written data/true_parameters.json")


if __name__ == "__main__":
    main()
