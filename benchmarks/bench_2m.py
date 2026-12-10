#!/usr/bin/env python3
"""200 万条规模的载荷生成器 + 高精度对照（Decimal）oracle。

* ``write_bench_csv`` 生成题述场景：16 个工位、基准从 1e-6 到 1e6 跨 12
  个数量级；两读数的“基准相对偏差”是高相关（rho≈0.92）的小信号；
  带缺测、重复 (工位,时间)、不同权重。
* ``write_extreme_long_csv`` 生成极端权重长流：绝大多数行权重 1，
  某一行权重 1e12（并在固定行号 / 记录号可定位）。
* ``decimal_reference`` 用 60 位 Decimal 独立流式计算关键统计量，
  作为百万分之一精度要求的对照。

可单独运行：
    python3 benchmarks/bench_2m.py gen      tmp/acceptance/bench_2m.csv
    python3 benchmarks/bench_2m.py extreme  tmp/acceptance/extreme_long.csv
    python3 benchmarks/bench_2m.py ref      tmp/acceptance/bench_2m.csv
"""

from __future__ import annotations

import argparse
import csv
import math
import random
from decimal import Decimal, getcontext
from pathlib import Path
from typing import Any, Dict, Optional

HEADER = ["station", "time", "baseline", "x", "y", "weight", "id"]
MISSING = {"", "na", "n/a", "nan", "null", "none", "--", "."}

getcontext().prec = 60
D = Decimal


def _iso_time(seq: int) -> str:
    total = seq % 86400
    return f"2026-12-11T{total // 3600:02d}:{(total % 3600) // 60:02d}:{total % 60:02d}"


def _write_rows(path: Path, rows_iter, total: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = []
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(",".join(HEADER) + "\n")
        for line in rows_iter:
            buf.append(line)
            if len(buf) >= 8192:
                fh.write("\n".join(buf) + "\n")
                buf.clear()
        if buf:
            fh.write("\n".join(buf) + "\n")


def write_bench_csv(path: str | Path, n: int = 2_000_000, seed: int = 50170) -> Dict[str, Any]:
    """生成多工位、多数量级基准、高相关相对偏差的 2M 载荷。"""
    path = Path(path)
    rng = random.Random(seed)
    n_station = 16
    bases = [10.0 ** (-6 + 12.0 * s / (n_station - 1)) for s in range(n_station)]
    rho = 0.92
    k_noise = math.sqrt(1.0 - rho * rho)
    sigma = 1e-3

    def rows():
        for i in range(n):
            s = i % n_station
            b = bases[s]
            seq = i // n_station
            ts = _iso_time(seq % 20000)  # 每个工位约 6 次重复同一时间键
            miss_x = (i % 173 == 0)
            miss_y = (i % 197 == 0)
            miss_b = (i % 251 == 0)
            if i % 11 == 0:
                w = rng.randint(2, 50)
            elif i % 1009 == 0:
                w = rng.randint(100, 5000)
            else:
                w = 1
            c = rng.gauss(0.0, 1.0)
            nx = rng.gauss(0.0, 1.0)
            ny = rng.gauss(0.0, 1.0)
            u = sigma * (rho * c + k_noise * nx)
            v = sigma * (rho * c + k_noise * ny)
            x = b * (1.0 + u)
            y = b * (1.0 + v)
            b_s = "" if miss_b else repr(b)
            x_s = "" if miss_x else repr(x)
            y_s = "" if miss_y else repr(y)
            yield f"W{s:02d},{ts},{b_s},{x_s},{y_s},{w},B{i:07d}"

    _write_rows(path, rows(), n)
    return {"path": str(path), "rows": n, "stations": n_station,
            "baseline_min": bases[0], "baseline_max": bases[-1]}


def write_extreme_long_csv(path: str | Path, n: int = 300_000,
                           heavy_index: Optional[int] = None,
                           heavy_weight: float = 1e12, seed: int = 70170) -> Dict[str, Any]:
    """极端权重长流：一条 1e12 权重的样本 + 大量权重 1 的相关样本。"""
    path = Path(path)
    if heavy_index is None:
        heavy_index = n // 2
    rng = random.Random(seed)
    rho = 0.95
    k_noise = math.sqrt(1.0 - rho * rho)
    sigma = 2e-3

    def rows():
        for i in range(n):
            if i == heavy_index:
                # 主导样本：基准 1.0，相对偏差很小但权重极端
                yield ("X-HEAVY,2026-12-11T09:30:00,1.0,1.001,1.002,"
                       f"{heavy_weight:.0f},BIG-ONE-LONG")
                continue
            station = "X-HEAVY" if i % 5 else "Y-SCALE"
            b = 1.0 if station == "X-HEAVY" else 1000.0
            ts = _iso_time((i // 3) % 86400)
            w = 1 if i % 13 else rng.randint(2, 20)
            c = rng.gauss(0.0, 1.0)
            nx = rng.gauss(0.0, 1.0)
            ny = rng.gauss(0.0, 1.0)
            u = sigma * (rho * c + k_noise * nx)
            v = sigma * (rho * c + k_noise * ny)
            x = b * (1.0 + u)
            y = b * (1.0 + v)
            yield f"{station},{ts},{repr(b)},{repr(x)},{repr(y)},{w},E{i:07d}"

    _write_rows(path, rows(), n)
    return {"path": str(path), "rows": n, "heavy_index": heavy_index,
            "heavy_weight": heavy_weight}


# ------------------------------------------------------------------ oracle
class _Mom:
    __slots__ = ("w", "sx", "sy", "sxx", "syy", "sxy", "n")

    def __init__(self) -> None:
        self.w = D(0)
        self.sx = D(0)
        self.sy = D(0)
        self.sxx = D(0)
        self.syy = D(0)
        self.sxy = D(0)
        self.n = 0

    def add(self, x: Decimal, y: Decimal, w: Decimal) -> None:
        self.w += w
        self.sx += w * x
        self.sy += w * y
        self.sxx += w * x * x
        self.syy += w * y * y
        self.sxy += w * x * y
        self.n += 1

    def r(self) -> Optional[Decimal]:
        if self.n < 2 or self.w == 0:
            return None
        vx = self.w * self.sxx - self.sx * self.sx
        vy = self.w * self.syy - self.sy * self.sy
        cov = self.w * self.sxy - self.sx * self.sy
        if vx <= 0 or vy <= 0:
            return None
        return cov / (vx * vy).sqrt()


def _dec(token: str) -> Optional[Decimal]:
    if token is None:
        return None
    s = token.strip()
    if s == "" or s.lower() in MISSING:
        return None
    try:
        d = D(s)
    except Exception:
        return None
    if not d.is_finite():
        return None
    return d


def decimal_reference(path: str | Path) -> Dict[str, Any]:
    """对生成格式的 CSV 做独立高精度流式核对，返回 Decimal 统计量。"""
    path = Path(path)
    raw = _Mom()      # 原始 x,y（全部有效成对记录）
    dev = _Mom()      # x-b, y-b（基准可用）
    rel = _Mom()      # (x-b)/b, (y-b)/b（基准可用且非零）
    rel_x = _Mom()    # 只取 u 一元：复用 sx/sxx
    rel_y = _Mom()
    sum_abs_u = D(0)
    sum_abs_v = D(0)
    w2 = D(0)
    wmax = D(0)
    wmax_line: Optional[int] = None
    counts = {"data_rows": 0, "paired_complete": 0, "valid_records": 0,
              "relative_records": 0, "missing_x": 0, "missing_y": 0,
              "missing_base": 0}

    with open(path, "r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for line_no, row in enumerate(reader, start=2):  # 含表头，数据从第 2 行
            counts["data_rows"] += 1
            x = _dec(row.get("x", ""))
            y = _dec(row.get("y", ""))
            b = _dec(row.get("baseline", ""))
            w = _dec(row.get("weight", ""))
            if w is None:
                w = D(1)
            if x is None:
                counts["missing_x"] += 1
            if y is None:
                counts["missing_y"] += 1
            if b is None:
                counts["missing_base"] += 1
            if x is None or y is None:
                continue
            counts["paired_complete"] += 1
            if w < 0:
                continue
            counts["valid_records"] += 1
            raw.add(x, y, w)
            w2 += w * w
            if w > wmax:
                wmax = w
                wmax_line = line_no
            if b is None or b == 0:
                continue
            counts["relative_records"] += 1
            ex = x - b
            ey = y - b
            dev.add(ex, ey, w)
            u = ex / b
            v = ey / b
            rel.add(u, v, w)
            rel_x.add(u, u, w)   # 借二元矩的一元部分
            rel_y.add(v, v, w)
            sum_abs_u += w * abs(u)
            sum_abs_v += w * abs(v)

    W = rel.w
    return {
        "counts": counts,
        "r_raw": raw.r(),
        "r_abs_dev": dev.r(),
        "r_relative": rel.r(),
        "rel_x_bias": (rel.sx / W) if W else None,
        "rel_x_rmse": (rel.sxx / W).sqrt() if W else None,
        "rel_x_mae": (sum_abs_u / W) if W else None,
        "rel_y_bias": (rel_y.sx / W) if W else None,
        "rel_y_rmse": (rel_y.sxx / W).sqrt() if W else None,
        "rel_y_mae": (sum_abs_v / W) if W else None,
        "weight_sum": raw.w,
        "ess": (raw.w * raw.w / w2) if w2 > 0 else None,
        "max_weight_share": (wmax / raw.w) if raw.w > 0 else None,
        "max_weight_line": wmax_line,
    }


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="bench payload generator + Decimal oracle")
    sub = ap.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("gen"); g.add_argument("path"); g.add_argument("--rows", type=int, default=2_000_000)
    e = sub.add_parser("extreme"); e.add_argument("path"); e.add_argument("--rows", type=int, default=300_000)
    r = sub.add_parser("ref"); r.add_argument("path")
    args = ap.parse_args(argv)
    if args.cmd == "gen":
        print(write_bench_csv(args.path, args.rows))
    elif args.cmd == "extreme":
        print(write_extreme_long_csv(args.path, args.rows))
    elif args.cmd == "ref":
        ref = decimal_reference(args.path)
        print(json_dumps_decimal(ref))
    return 0


def json_dumps_decimal(obj: Any) -> str:
    import json

    def default(o: Any) -> Any:
        if isinstance(o, Decimal):
            return format(o, "30g")
        raise TypeError(type(o))

    return json.dumps(obj, ensure_ascii=False, indent=2, default=default)


if __name__ == "__main__":
    raise SystemExit(main())
