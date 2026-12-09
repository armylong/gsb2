"""Shared small helpers for the abstats engine."""

from __future__ import annotations

import json
import math
from typing import Any

_ARM_ALIASES = {
    "control": 0, "c": 0, "ctrl": 0, "control_group": 0, "0": 0, 0: 0,
    False: 0,
    "对照组": 0, "对照": 0, "控制组": 0, "基准组": 0, "a组": 0, "a": 0,
    "treatment": 1, "t": 1, "trt": 1, "exp": 1, "experiment": 1,
    "variant": 1, "test": 1, "1": 1, 1: 1, True: 1,
    "实验组": 1, "实验": 1, "试验组": 1, "试验": 1, "处理组": 1, "b组": 1, "b": 1,
}


def arm_index(arm: Any) -> int:
    """Normalize an arm label to ``0`` (control) or ``1`` (treatment)."""
    if isinstance(arm, str):
        key = arm.strip().lower()
    else:
        key = arm
    if key not in _ARM_ALIASES:
        raise ValueError(f"unknown arm label {arm!r}; expected 'control'/'treatment'")
    return _ARM_ALIASES[key]


def check_alpha(alpha: float) -> float:
    if not 0.0 < alpha < 1.0:
        raise ValueError(f"alpha must lie strictly in (0,1), got {alpha!r}")
    return float(alpha)


def json_safe(obj: Any) -> Any:
    """Recursively convert dataclasses/tuples/non-finite floats to JSON-safe data."""
    if hasattr(obj, "to_dict"):
        return json_safe(obj.to_dict())
    if isinstance(obj, dict):
        return {str(k): json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [json_safe(v) for v in obj]
    if isinstance(obj, float):
        if math.isinf(obj):
            return "Infinity" if obj > 0 else "-Infinity"
        if math.isnan(obj):
            return "NaN"
        return obj
    if isinstance(obj, (int, str, bool)) or obj is None:
        return obj
    return str(obj)


def dumps_json(obj: Any, indent: int | None = 2) -> str:
    return json.dumps(json_safe(obj), ensure_ascii=False, indent=indent,
                      allow_nan=False)
