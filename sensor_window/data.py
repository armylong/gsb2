"""确定性的百万级混合传感器事件集生成器。

数据中刻意包含任务要求覆盖的全部复杂形态:
* 24 个分组 (8 设备 × 3 指标), 每个指标有不同的基线 / 振幅 / 噪声尺度 / 阈值;
* 时间戳微幅乱序: 合并后对 ts 做毫秒级扰动并交换少量相邻事件;
* 窗口空洞: 全局停机区间 + 每组随机离线区间(采样时剔除);
* 突发极值尖峰: 孤立极端值 + 成段连续越限 run(用于触发连续告警)。

固定随机种子, 纯标准库, 两次进程生成的逻辑数据完全一致(基准子进程可比性)。
"""

from __future__ import annotations

import random
from array import array
from typing import Dict, List, Sequence, Tuple

from .spec import Event

__all__ = [
    "METRICS",
    "MODEL",
    "DEFAULT_WINDOW_SEC",
    "DEFAULT_QUANTILES",
    "DEFAULT_CONSECUTIVE",
    "N_GROUPS",
    "generate_records",
    "build_dataset",
    "build_columnar",
    "default_limits",
]

METRICS: Tuple[str, ...] = ("temperature", "vibration", "pressure")

# 各指标的物理模型参数与告警阈值(正常工况不会越限, 越限只来自注入的突发段)。
MODEL: Dict[str, dict] = {
    "temperature": {
        "base": 24.0, "amp": 3.2, "period": 300.0, "phase": 0.7, "sigma": 0.35,
        "low": 18.0, "high": 30.0, "spike": 12.0,
    },
    "vibration": {
        "base": 0.42, "amp": 0.12, "period": 120.0, "phase": 2.1, "sigma": 0.05,
        "low": 0.10, "high": 0.75, "spike": 0.9,
    },
    "pressure": {
        "base": 1.013, "amp": 0.020, "period": 600.0, "phase": 4.0, "sigma": 0.004,
        "low": 0.970, "high": 1.060, "spike": 0.12,
    },
}

N_DEVICES = 8
N_GROUPS = N_DEVICES * len(METRICS)
SPAN_SEC = 600.0
DEFAULT_WINDOW_SEC = 60.0
DEFAULT_QUANTILES: Tuple[float, ...] = (0.5, 0.9, 0.95, 0.99)
DEFAULT_CONSECUTIVE = 3
GLOBAL_HOLES: Tuple[Tuple[float, float], ...] = ((300.0, 308.0),)


def key_table() -> Tuple[Tuple[str, ...], ...]:
    """gid -> 分组键。gid = device*len(METRICS) + metric_index。"""
    table: List[Tuple[str, ...]] = []
    for d in range(N_DEVICES):
        for m in METRICS:
            table.append((f"dev-{d:02d}", m))
    return tuple(table)


def default_limits(table: Sequence[Tuple[str, ...]] | None = None) -> Dict[Tuple[str, ...], Tuple[float, float]]:
    """与数据集模型配套的每分组阈值覆盖。"""
    table = table if table is not None else key_table()
    limits: Dict[Tuple[str, ...], Tuple[float, float]] = {}
    for k in table:
        m = MODEL[k[1]]
        limits[k] = (m["low"], m["high"])
    return limits


def _in_holes(t: float, holes: Sequence[Tuple[float, float]]) -> bool:
    for a, b in holes:
        if a <= t <= b:
            return True
    return False


def generate_records(
    n: int = 1_000_000,
    seed: int = 20261210,
) -> Tuple[List[Tuple[float, int, float]], Tuple[Tuple[str, ...], ...],
           Dict[Tuple[str, ...], Tuple[float, float]]]:
    """生成到达顺序的记录列表 ``[(ts, gid, value), ...]``(长度恰为 n)。"""
    table = key_table()
    limits = default_limits(table)
    g = N_GROUPS
    base_count, rem = divmod(n, g)

    streams: List[List[Tuple[float, float]]] = []
    for gid in range(g):
        device = gid // len(METRICS)
        metric = METRICS[gid % len(METRICS)]
        m = MODEL[metric]
        rng = random.Random(seed * 7919 + gid * 104729 + 17)
        count = base_count + (1 if gid < rem else 0)

        # 每组的离线空洞: 1~2 个随机区间(外加全局停机区间)。
        holes = list(GLOBAL_HOLES)
        for _ in range(rng.randint(1, 2)):
            h0 = rng.uniform(40.0, SPAN_SEC - 60.0)
            holes.append((h0, h0 + rng.uniform(4.0, 18.0)))

        device_offset = rng.uniform(-0.6, 0.6) * m["amp"]
        ts_list: List[float] = []
        while len(ts_list) < count:
            t = rng.uniform(0.0, SPAN_SEC)
            if _in_holes(t, holes):
                continue
            ts_list.append(t)
        ts_list.sort()

        values: List[float] = []
        for t in ts_list:
            seasonal = m["amp"] * math_sin(2.0 * 3.141592653589793 * t / m["period"] + m["phase"])
            noise = rng.gauss(0.0, m["sigma"])
            values.append(m["base"] + device_offset + seasonal + noise)

        # 孤立突发极值尖峰(约 0.4%, 多数不成段, 用于压测分位数/排序与尖峰鲁棒性)。
        for j in range(count):
            if rng.random() < 0.004:
                sign = 1.0 if rng.random() < 0.7 else -1.0
                values[j] += sign * m["spike"] * rng.uniform(1.0, 6.0)

        # 成段连续越限 run: 每组建 24~40 段, 每段长度 3~7, 保证 K=3 时产生告警。
        n_episodes = rng.randint(24, 40)
        used: List[Tuple[int, int]] = []
        for _ in range(n_episodes):
            length = rng.randint(3, 7)
            for _try in range(20):
                p = rng.randrange(0, max(1, count - length - 1))
                if all(p + length <= a or p >= b for a, b in used):
                    used.append((p, p + length))
                    break
            else:
                continue
            high_side = rng.random() < 0.82
            for k in range(length):
                j = p + k
                if high_side:
                    values[j] = m["high"] + abs(rng.gauss(0.0, m["sigma"] * 5.0)) + 0.01
                else:
                    values[j] = m["low"] - abs(rng.gauss(0.0, m["sigma"] * 5.0)) - 0.01

        streams.append(list(zip(ts_list, values)))

    # 按时间归并 24 条组流(组内时间戳有序)。
    merged: List[Tuple[float, int, float]] = []
    for gid, stream in enumerate(streams):
        merged.extend((t, gid, v) for t, v in stream)
    merged.sort(key=lambda r: r[0])

    # 微幅时间戳乱序: 毫秒级扰动(相对 60s 窗口约 1e-4 量级)。
    rng = random.Random(seed ^ 0x5EED)
    for i, (t, gid, v) in enumerate(merged):
        merged[i] = (t + rng.uniform(-0.003, 0.003), gid, v)

    # 少量相邻事件交换, 模拟到达顺序与事件时间的轻微错位。
    for _ in range(n // 500):
        i = rng.randrange(0, n - 1)
        merged[i], merged[i + 1] = merged[i + 1], merged[i]

    return merged, table, limits


def math_sin(x: float) -> float:
    import math
    return math.sin(x)


def build_dataset(n: int = 1_000_000, seed: int = 20261210) -> List[Event]:
    """生成行式事件列表(供两套引擎做同输入差分与行式基准)。"""
    records, table, _limits = generate_records(n, seed)
    return [Event(ts, table[gid], value) for ts, gid, value in records]


def build_columnar(
    n: int = 1_000_000, seed: int = 20261210
) -> Tuple[array, array, array, Tuple[Tuple[str, ...], ...], Dict[Tuple[str, ...], Tuple[float, float]]]:
    """生成列式紧凑数据 ``(ts: array('d'), gids: array('i'), values: array('d'),
    key_table, limits)``, 与 :func:`build_dataset` 同一逻辑记录。"""
    records, table, limits = generate_records(n, seed)
    ts = array("d", (r[0] for r in records))
    gids = array("i", (r[1] for r in records))
    values = array("d", (r[2] for r in records))
    return ts, gids, values, table, limits


def iter_record_chunks(
    n: int = 1_000_000,
    seed: int = 20261210,
    chunk_size: int = 20_000,
):
    """分块流式记录生成器 ``yield [(ts, gid, value), ...]``。

    与 :func:`generate_records` 同样的分组模型与尖峰/微乱序形态, 但不构造
    百万级中间列表, 每块只占 ``chunk_size`` 条, 专供内存探针 / 长稳回放:
    调用方逐块送入引擎后即可释放块, 峰值内存只反映引擎窗口状态。
    """
    import math as _math

    rng = random.Random(seed ^ 0xA5A5)
    table = key_table()
    for start in range(0, n, chunk_size):
        chunk: List[Tuple[float, int, float]] = []
        end = min(start + chunk_size, n)
        for i in range(start, end):
            gid = rng.randrange(N_GROUPS)
            metric = METRICS[gid % len(METRICS)]
            m = MODEL[metric]
            t = i * (SPAN_SEC / n) + rng.uniform(-0.003, 0.003)
            seasonal = m["amp"] * _math.sin(
                2.0 * 3.141592653589793 * t / m["period"] + m["phase"])
            v = m["base"] + seasonal + rng.gauss(0.0, m["sigma"])
            if rng.random() < 0.004:
                v += rng.choice((-1.0, 1.0)) * m["spike"] * rng.uniform(1.0, 6.0)
            chunk.append((t, gid, v))
        yield chunk
