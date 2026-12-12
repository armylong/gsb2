"""核对用的数值比较与确定性指纹工具。"""

from __future__ import annotations

import hashlib
import json
from typing import Any

import numpy as np


def max_abs_param_diff(a: dict[str, np.ndarray], b: dict[str, np.ndarray]) -> float:
    keys = set(a) | set(b)
    worst = 0.0
    for k in keys:
        if k not in a or k not in b:
            return float("inf")
        d = np.max(np.abs(a[k] - b[k]))
        worst = max(worst, float(d))
    return worst


def max_abs_grad_diff(a: dict[str, np.ndarray], b: dict[str, np.ndarray]) -> float:
    return max_abs_param_diff(a, b)


def max_abs_map_diff(a: dict[int, float], b: dict[int, float]) -> float:
    if set(a) != set(b):
        raise KeyError(f"输出编号集合不一致: 仅A有 {sorted(set(a) - set(b))[:5]}; "
                       f"仅B有 {sorted(set(b) - set(a))[:5]}")
    return max(abs(float(a[k]) - float(b[k])) for k in a) if a else 0.0


def params_sha256(params: dict[str, np.ndarray]) -> str:
    h = hashlib.sha256()
    for k in sorted(params):
        arr = np.ascontiguousarray(params[k], dtype=np.float64)
        h.update(k.encode())
        h.update(str(arr.shape).encode())
        h.update(arr.tobytes())
    return h.hexdigest()


def floats_sha256(values: dict[int, float] | np.ndarray) -> str:
    h = hashlib.sha256()
    if isinstance(values, dict):
        for k in sorted(values):
            h.update(str(int(k)).encode())
            h.update(repr(float(values[k])).encode())
    else:
        arr = np.ascontiguousarray(values, dtype=np.float64)
        h.update(arr.shape.__repr__().encode())
        h.update(arr.tobytes())
    return h.hexdigest()


def jsonable(obj: Any) -> Any:
    """把 numpy 标量/数组/ dataclass 友好地转成 JSON 可序列化结构。"""
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating,)):
        return float(obj)
    if isinstance(obj, np.ndarray):
        return obj.tolist()
    if isinstance(obj, dict):
        return {str(k): jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [jsonable(v) for v in obj]
    if isinstance(obj, (set, frozenset)):
        return sorted(int(v) for v in obj)
    return obj


def dump_json(path: str, payload: Any) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(jsonable(payload), f, ensure_ascii=False, indent=2, sort_keys=False)
        f.write("\n")
