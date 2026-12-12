"""轴记录数据结构、确定性模拟数据生成与掩码变长打包。

一条 :class:`Roller` 是一根轴在烘干线上的一小串观测:

* ``rid``: 轴的原始编号 (全轮唯一, 乱序到达也靠它核对与去重);
* ``temp / speed``: 长度 ``L`` 的归一化观测值; 缺测位置对应通道存 0;
* ``temp_ok / speed_ok``: 每通道是否真的测到 (部分缺测);
* ``target / sup``: 每个时间位置的调节量监督值与监督位。
  只有 ``sup=True`` 的点进入损失; 有特征但无监督的点仍作为序列上下文。
* ``L == 0`` 表示空段 (一根轴一个有效位置都没有)。
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

import numpy as np

from .config import NORM


@dataclass(frozen=True)
class Roller:
    rid: int
    temp: np.ndarray          # (L,) float64 归一化温度, 缺测通道为 0
    speed: np.ndarray         # (L,) float64 归一化速度, 缺测通道为 0
    temp_ok: np.ndarray       # (L,) bool
    speed_ok: np.ndarray      # (L,) bool
    target: np.ndarray        # (L,) float64, 仅 sup 位置有效
    sup: np.ndarray           # (L,) bool

    @property
    def length(self) -> int:
        return int(self.temp.shape[0])

    def arrays(self) -> tuple[np.ndarray, ...]:
        return (self.temp, self.speed, self.temp_ok, self.speed_ok, self.target, self.sup)


def roller_fingerprint(roller: Roller) -> str:
    """对一根轴的全部内容做确定性指纹, 用于重送时发现同号不同内容。"""
    h = hashlib.sha256()
    h.update(f"rid={roller.rid}\n".encode())
    for a in roller.arrays():
        h.update(np.ascontiguousarray(a).dtype.str.encode())
        h.update(str(a.shape).encode())
        h.update(np.ascontiguousarray(a).tobytes())
    return h.hexdigest()


@dataclass
class PackedBatch:
    """一个分组打包后的稠密张量与掩码 (时间维保持 (B, T))。"""

    rids: np.ndarray          # (B,) int64
    lengths: np.ndarray       # (B,) int64
    x: np.ndarray             # (B, T, 4) float64
    pos_mask: np.ndarray      # (B, T) bool, 真实时间位置
    sup_mask: np.ndarray      # (B, T) bool, 有监督的真实位置
    y: np.ndarray             # (B, T) float64
    pad_value: float

    @property
    def batch_size(self) -> int:
        return int(self.rids.shape[0])

    @property
    def max_len(self) -> int:
        return int(self.x.shape[1])

    @property
    def point_count(self) -> int:
        return int(self.sup_mask.sum())

    @property
    def valid_roller_count(self) -> int:
        return int(np.count_nonzero(self.lengths > 0))

    def buffer_nbytes(self) -> int:
        return int(sum(a.nbytes for a in (self.rids, self.lengths, self.x, self.pos_mask, self.sup_mask, self.y)))


def _as_bool(a: np.ndarray, n: int) -> np.ndarray:
    a = np.asarray(a, dtype=bool)
    if a.shape != (n,):
        raise ValueError(f"mask shape {a.shape} 与长度 {n} 不一致")
    return a


def pack_rollers(rollers: list[Roller], pad_value: float = 0.0) -> PackedBatch:
    """把若干长短不一的轴拼成一个带掩码的批。

    关键口径: padding 槽位的值通道填 ``pad_value`` (调用方可以填任意数,
    包括历史上那种 "空位置填了数" 的做法), 但 ``pos_mask=False``;
    模型在 padding 步直接 carry 状态、不更新, 因此占位值永远不参与计算。
    """
    if len(rollers) == 0:
        raise ValueError("pack_rollers 需要至少一根轴; 全空输入请用空 Cycle 语义或显式空批")

    rids = np.asarray([r.rid for r in rollers], dtype=np.int64)
    lengths = np.asarray([r.length for r in rollers], dtype=np.int64)
    t_max = int(lengths.max()) if lengths.size else 0
    b = len(rollers)

    x = np.full((b, t_max, 4), fill_value=pad_value, dtype=np.float64)
    pos_mask = np.zeros((b, t_max), dtype=bool)
    sup_mask = np.zeros((b, t_max), dtype=bool)
    y = np.zeros((b, t_max), dtype=np.float64)

    for i, r in enumerate(rollers):
        L = r.length
        if L == 0:
            continue
        temp = np.asarray(r.temp, dtype=np.float64)
        speed = np.asarray(r.speed, dtype=np.float64)
        tok = _as_bool(r.temp_ok, L)
        sok = _as_bool(r.speed_ok, L)
        sup = _as_bool(r.sup, L)
        target = np.asarray(r.target, dtype=np.float64)
        if target.shape != (L,):
            raise ValueError(f"rid={r.rid} target 长度 {target.shape} != {L}")
        # 缺测通道按归一化均值 0 填补; 实测位单独成通道。
        x[i, :L, 0] = np.where(tok, temp, 0.0)
        x[i, :L, 1] = np.where(sok, speed, 0.0)
        x[i, :L, 2] = tok.astype(np.float64)
        x[i, :L, 3] = sok.astype(np.float64)
        pos_mask[i, :L] = True
        sup_mask[i, :L] = sup
        y[i, :L] = np.where(sup, target, 0.0)

    return PackedBatch(
        rids=rids,
        lengths=lengths,
        x=x,
        pos_mask=pos_mask,
        sup_mask=sup_mask,
        y=y,
        pad_value=float(pad_value),
    )


def chunk_groups(
    rollers: list[Roller],
    chunk_rollers: int = 64,
    dense_slot_cap: int = 65536,
) -> list[list[Roller]]:
    """贪心分块: 同时限制每块轴数与稠密槽位 ``B*Tmax``。

    空段长度为 0, 不会抬高 Tmax。分块只影响打包与求和次序,
    不影响周期累积结果 (见 trainer / selftest 的分组不变性核对)。
    """
    groups: list[list[Roller]] = []
    cur: list[Roller] = []
    cur_tmax = 0

    def flush() -> None:
        nonlocal cur, cur_tmax
        if cur:
            groups.append(cur)
            cur = []
            cur_tmax = 0

    for r in rollers:
        L = r.length
        new_tmax = max(cur_tmax, L)
        if cur and (
            len(cur) >= chunk_rollers
            or (len(cur) + 1) * new_tmax > dense_slot_cap
        ):
            flush()
            new_tmax = L
        cur.append(r)
        cur_tmax = new_tmax
    flush()
    return groups


# ---------------------------------------------------------------------------
# 确定性模拟数据
# ---------------------------------------------------------------------------

def _teacher_adjustment(tn: np.ndarray, vn: np.ndarray) -> np.ndarray:
    """模拟现场的真实调节量生成函数 (只用于造标签, 不参与模型)。

    用最近几个位置的温/速与末端值构造一个确定的非线性调节指令,
    量纲控制在大约 [-3, 3]。
    """
    L = tn.shape[0]
    out = np.zeros(L, dtype=np.float64)
    for t in range(L):
        lo = max(0, t - 3)
        mt = float(np.mean(tn[lo : t + 1]))
        mv = float(np.mean(vn[lo : t + 1]))
        out[t] = (
            0.90 * tn[t]
            - 0.60 * vn[t]
            + 0.35 * mt
            - 0.25 * mv
            + 0.50 * np.tanh(tn[t] - vn[t])
            + 0.15 * np.sin(1.7 * t + 0.3)
        )
    return out


def make_roller(rng: np.random.Generator, rid: int, length: int, *, miss_prob: float = 0.08,
                interior_sup_prob: float = 0.30, force_terminal_sup: bool = True) -> Roller:
    """用给定随机源造一根轴; ``length=0`` 产出空段。"""
    if length <= 0:
        empty = np.zeros(0, dtype=np.float64)
        empty_b = np.zeros(0, dtype=bool)
        return Roller(rid=rid, temp=empty, speed=empty, temp_ok=empty_b,
                      speed_ok=empty_b, target=empty, sup=empty_b)

    t = np.arange(length, dtype=np.float64)
    phase_t = rng.uniform(0.0, 2.0 * np.pi)
    phase_v = rng.uniform(0.0, 2.0 * np.pi)
    # 归一化前的物理量: 温度 ~60..110 C, 速度 ~22..58 m/min。
    temp_raw = (
        NORM["temp_mean"]
        + 0.40 * NORM["temp_scale"] * np.sin(0.35 * t + phase_t)
        + 0.12 * NORM["temp_scale"] * np.cumsum(rng.normal(0.0, 0.05, size=length))
        + rng.normal(0.0, 0.06 * NORM["temp_scale"], size=length)
    )
    speed_raw = (
        NORM["speed_mean"]
        + 0.55 * NORM["speed_scale"] * np.sin(0.27 * t + phase_v)
        + 0.10 * NORM["speed_scale"] * np.cumsum(rng.normal(0.0, 0.06, size=length))
        + rng.normal(0.0, 0.05 * NORM["speed_scale"], size=length)
    )
    temp_n = (temp_raw - NORM["temp_mean"]) / NORM["temp_scale"]
    speed_n = (speed_raw - NORM["speed_mean"]) / NORM["speed_scale"]

    temp_ok = rng.random(length) > miss_prob
    speed_ok = rng.random(length) > miss_prob

    # 标签基于 "真实" 观测生成, 缺测不影响现场实际调节量。
    target_all = _teacher_adjustment(temp_n, speed_n)
    target_all += rng.normal(0.0, 0.02, size=length)

    sup = rng.random(length) < interior_sup_prob
    if force_terminal_sup:
        sup[-1] = True  # 每根非空轴末端一定有 "下一个调节量" 监督
    return Roller(
        rid=int(rid),
        temp=temp_n.astype(np.float64),
        speed=speed_n.astype(np.float64),
        temp_ok=temp_ok,
        speed_ok=speed_ok,
        target=target_all.astype(np.float64),
        sup=sup,
    )


def generate_small_dataset(seed: int = 20261212) -> list[Roller]:
    """核对用小语料: 长短不均 + 缺测 + 无监督点 + 空段 + 固定原编号。

    编号故意不连续且乱序构造, 输出必须按原编号核对。
    """
    rng = np.random.default_rng(seed)
    # (rid, length) 显式覆盖: 空段、单点、512 长轴也放进小语料的扩展版由测试自建。
    spec = [
        (71337001, 0),
        (71337002, 1),
        (71337003, 3),
        (71337004, 7),
        (71337005, 12),
        (71337006, 5),
        (71337007, 0),
        (71337008, 9),
        (71337009, 2),
        (71337010, 16),
        (71337011, 4),
        (71337012, 8),
        (71337013, 1),
        (71337014, 11),
        (71337015, 6),
        (71337016, 0),
        (71337017, 14),
        (71337018, 2),
        (71337019, 10),
        (71337020, 13),
        (71337021, 512),
        (71337022, 512),
        (71337023, 33),
        (71337024, 64),
    ]
    rollers = [make_roller(rng, rid, L) for rid, L in spec]
    # 乱序到达: 用独立置换打乱列表顺序 (rid 仍是原编号)。
    order = rng.permutation(len(rollers))
    return [rollers[i] for i in order]


def generate_round_dataset(
    n: int = 50_000,
    seed: int = 71337,
    *,
    empty_count: int = 400,
    long_count: int = 1_600,
    medium_count: int = 8_000,
) -> list[Roller]:
    """5 万根轴的一轮模拟数据。

    长度混合: 约 4 万根 1..16 的短轴、8 千根 17..128 中轴、
    1600 根 129..512 长轴 (含若干恰好 512)、400 根空段;
    每根都有部分通道缺测与无监督位置。返回列表本身按确定性到达顺序排列。
    """
    rng = np.random.default_rng(seed)
    short_count = n - empty_count - long_count - medium_count
    if short_count < 0:
        raise ValueError("各桶数量之和超过 n")

    lengths: list[int] = []
    kinds: list[str] = []
    for _ in range(empty_count):
        lengths.append(0); kinds.append("empty")
    for i in range(long_count):
        if i < 12:
            L = 512  # 强制若干根恰好顶到上限
        else:
            L = int(rng.integers(129, 513))
        lengths.append(L); kinds.append("long")
    for _ in range(medium_count):
        lengths.append(int(rng.integers(17, 129))); kinds.append("medium")
    for _ in range(short_count):
        if _ == 0:
            lengths.append(1)  # 强制最短有效位置
        else:
            lengths.append(int(rng.integers(1, 17)))
        kinds.append("short")

    # 原始编号: 一组与到达顺序无关的稳定编号 (带固定偏移, 看起来像现场轴号)。
    rid_perm = rng.permutation(n)
    rid_base = 71_337_000
    rids = [int(rid_base + 1 + rid_perm[i]) for i in range(n)]

    # 到达顺序再做一次独立确定性打乱。
    arrival = rng.permutation(n)
    rollers: list[Roller] = []
    for idx in arrival:
        rollers.append(make_roller(rng, rids[idx], lengths[idx]))
    return rollers


def length_histogram(rollers: list[Roller]) -> dict:
    hist = {"empty": 0, "len_1_16": 0, "len_17_128": 0, "len_129_512": 0, "exact_512": 0,
            "max_len": 0, "total_positions": 0, "total_supervised": 0}
    for r in rollers:
        L = r.length
        hist["max_len"] = max(hist["max_len"], L)
        hist["total_positions"] += L
        hist["total_supervised"] += int(r.sup.sum())
        if L == 0:
            hist["empty"] += 1
        elif L <= 16:
            hist["len_1_16"] += 1
        elif L <= 128:
            hist["len_17_128"] += 1
        else:
            hist["len_129_512"] += 1
        if L == 512:
            hist["exact_512"] += 1
    return hist
