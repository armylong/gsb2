"""观测记录的 CSV 读写。

列: batch, kind, value, lower, upper
- exact:    value
- interval: lower, upper
- left:     upper
- right:    lower
- missing:  （全部为空）
"""
from __future__ import annotations

import csv

from .observations import Observation
from .report import Record

_FIELDS = ("batch", "kind", "value", "lower", "upper")


def _num(cell: str):
    cell = cell.strip()
    return float(cell) if cell else None


def load_csv(path) -> list[Record]:
    records = []
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            kind = row["kind"].strip()
            value, lower, upper = _num(row["value"]), _num(row["lower"]), _num(row["upper"])
            if kind == "exact":
                obs = Observation.exact(value)
            elif kind == "interval":
                obs = Observation.interval(lower, upper)
            elif kind == "left":
                obs = Observation.below(upper)
            elif kind == "right":
                obs = Observation.above(lower)
            elif kind == "missing":
                obs = Observation.missing()
            else:
                raise ValueError(f"未知观测类型: {kind!r}")
            records.append(Record(batch=row["batch"].strip(), obs=obs))
    return records


def write_csv(path, records) -> None:
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(_FIELDS)
        for r in records:
            o = r.obs
            w.writerow([
                r.batch, o.kind,
                "" if o.value is None else repr(o.value),
                "" if o.lower in (-float("inf"), float("inf")) else repr(o.lower),
                "" if o.upper in (-float("inf"), float("inf")) else repr(o.upper),
            ])
