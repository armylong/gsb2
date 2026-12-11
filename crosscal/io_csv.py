"""流式 CSV 读取，适配百万级读数与受限内存。

三次磁盘扫描（顺序读，无索引要求）：
  1. 建分类表（表/位置/窗口取值集合）、时间原点、权重尺度；
  2. pass1：分块聚合每个窗口的 a/h/x 与核心原始矩；
  3. pass2：用全局窗口均值中心化，累加并校验核心法方程与残差。

不依赖 pandas：逐行 bytes 解析，只保留聚合结果，读数本身不驻留内存。
"""

from __future__ import annotations

import numpy as np

from .engine import _Builder, _components


_DEFAULT_COLUMNS = {
    "meter": "meter",
    "position": "position",
    "window": "window",
    "time": "time",
    "value": "value",
    "sigma": "sigma",
    "weight": "weight",
}


def _parse_header(line: str, columns: dict[str, str]) -> dict[str, int]:
    header = [h.strip() for h in line.rstrip("\r\n").split(",")]
    idx = {}
    for key, col in columns.items():
        if key in ("sigma", "weight"):
            continue
        if col not in header:
            raise ValueError(f"CSV 缺少必需列 {col!r}，实际表头：{header}")
        idx[key] = header.index(col)
    if columns["sigma"] in header:
        idx["sigma"] = header.index(columns["sigma"])
        idx["weight"] = -1
    elif columns["weight"] in header:
        idx["weight"] = header.index(columns["weight"])
        idx["sigma"] = -1
    else:
        raise ValueError("CSV 必须包含 sigma（精度）或 weight（权重）列")
    return idx


def _iter_rows(path):
    """生成 (meter, position, window, time, value, sigma|weight, is_sigma)。"""
    with open(path, "rb") as fh:
        header = fh.readline().decode("utf-8")
        if not header:
            raise ValueError("空 CSV")
        idx = _parse_header(header, dict(_DEFAULT_COLUMNS))
        for raw in fh:
            if not raw.strip():
                continue
            parts = raw.rstrip(b"\r\n").split(b",")
            try:
                m = parts[idx["meter"]].decode("utf-8")
                p = parts[idx["position"]].decode("utf-8")
                wname = parts[idx["window"]].decode("utf-8")
                t = float(parts[idx["time"]])
                y = float(parts[idx["value"]])
                if idx["sigma"] >= 0:
                    s = float(parts[idx["sigma"]])
                    yield m, p, wname, t, y, s, True
                else:
                    wv = float(parts[idx["weight"]])
                    yield m, p, wname, t, y, wv, False
            except (IndexError, ValueError) as exc:
                raise ValueError(f"无法解析行：{raw!r}") from exc


def solve_csv(path, rcond=None, fit_drift=True,
              chunk_bytes: int = 16 * 1024 * 1024):
    """流式拟合 CSV 文件。

    表头列名默认 meter,position,window,time,value,sigma（或 weight）。
    fit_drift=False 时不建漂移列，适用于单时刻测段或只做静态校准。
    """
    meter_set: dict = {}
    pos_set: dict = {}
    win_set: dict = {}
    t_min = np.inf
    max_w = 0.0
    triples: set = set()
    any_row = False

    # ---- 扫描 1：分类表 + 时间原点 + 权重尺度 ----
    for m, p, wname, t, y, prec, is_sigma in _iter_rows(path):
        any_row = True
        meter_set.setdefault(m, len(meter_set))
        pos_set.setdefault(p, len(pos_set))
        win_set.setdefault(wname, len(win_set))
        triples.add((m, p, wname))
        if t < t_min:
            t_min = t
        wv = 1.0 / (prec * prec) if is_sigma else prec
        if not np.isfinite(wv) or wv <= 0:
            raise ValueError(f"权重非法（{prec=}）")
        if wv > max_w:
            max_w = wv
    if not any_row:
        raise ValueError("CSV 中没有数据行")

    meter_names = list(meter_set)
    pos_names = list(pos_set)
    win_names = list(win_set)
    meter_lookup = {m: i for i, m in enumerate(meter_names)}
    pos_lookup = {p: i for i, p in enumerate(pos_names)}
    win_lookup = {w: i for i, w in enumerate(win_names)}
    triples_list = list(triples)
    comps = _components(
        [t[0] for t in triples_list], [t[1] for t in triples_list],
        [t[2] for t in triples_list], meter_names, pos_names)

    builder = _Builder(meter_names, pos_names, win_names,
                       float(t_min), float(max_w), fit_drift=fit_drift)
    chunk = max(4096, int(chunk_bytes / max(1, builder.K0 * 8)))

    def new_buffers():
        return (np.empty(chunk, dtype=np.int64),   # mi
                np.empty(chunk, dtype=np.int64),   # pi
                np.empty(chunk, dtype=np.int64),   # wi
                np.empty(chunk, dtype=np.float64), # t
                np.empty(chunk, dtype=np.float64), # y
                np.empty(chunk, dtype=np.float64)) # w

    def feed(pass_name):
        mi, pi, wi, tt, yy, ww = new_buffers()
        k = 0
        for m, p, wname, t, y, prec, is_sigma in _iter_rows(path):
            mi[k] = meter_lookup[m]
            pi[k] = pos_lookup[p]
            wi[k] = win_lookup[wname]
            tt[k] = t
            yy[k] = y
            ww[k] = 1.0 / (prec * prec) if is_sigma else prec
            k += 1
            if k == chunk:
                (builder.add_pass1 if pass_name == 1 else builder.add_pass2)(
                    mi, pi, wi, tt[:k], yy[:k], ww[:k])
                k = 0
        if k:
            (builder.add_pass1 if pass_name == 1 else builder.add_pass2)(
                mi[:k], pi[:k], wi[:k], tt[:k], yy[:k], ww[:k])

    # ---- 扫描 2 / 3 ----
    feed(1)
    builder.freeze()
    feed(2)
    return builder.finalize(rcond, comps)
