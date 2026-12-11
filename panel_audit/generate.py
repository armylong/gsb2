"""合成检验记录生成器 (小样与可复现大样)。

小样: 压痕总数已知, 按各组给定的发现机会 p_j 用最大余数法把 N 精确分配到
全部 2^k 个发现组合 (含零发现的空模式, 该组合不产生记录), 因此 N̂ 的相对误差
应极小; 另注入约 10% 的补报重复行并打乱顺序, 验证去重与顺序无关性。

大样: 200 个组、约 300 万行记录, 记录按组交错到达并含补报; 全程流式写盘,
生成阶段自身内存也保持在很低水平, 可由固定种子完整复现。
"""

from __future__ import annotations

import csv
import os
import random
from dataclasses import dataclass

# ---------------- 小样: 真值与发现机会 ----------------

@dataclass(frozen=True)
class SmallSpec:
    group_id: str
    total: int
    probs: tuple[float, ...]
    stations: tuple[str, ...]
    force_disjoint: bool = False  # 强制无任何跨台重合 (用于下限场景)


SMALL_SPECS: tuple[SmallSpec, ...] = (
    # 三台, 发现机会相差很大 (0.95 / 0.35 / 0.10)
    SmallSpec("G_wide3", 12000, (0.95, 0.35, 0.10), ("A1", "A2", "A3")),
    # 四台, 机会中等且各不相同
    SmallSpec("G_four", 9000, (0.80, 0.60, 0.45, 0.25), ("B1", "B2", "B3", "B4")),
    # 两台, 低发现机会, 靠大 N 仍有充足重合
    SmallSpec("G_two_low", 20000, (0.20, 0.15), ("C1", "C2")),
    # 两台, 刚好可识别 (M_t 在 k=2 时为饱和模型)
    SmallSpec("G_two_sat", 15000, (0.55, 0.45), ("D1", "D2")),
    # 仅一台参加: 无有限上界, 只能给下限
    SmallSpec("G_single", 3000, (0.40,), ("E1",)),
    # 三台参加但彼此发现完全不相交: 无跨台重合, 只能给下限
    SmallSpec(
        "G_no_overlap",
        6000,
        (0.02, 0.02, 0.02),
        ("F1", "F2", "F3"),
        force_disjoint=True,
    ),
    # 三台, 其中一台参加了但零发现 (p=0): 仍可由另外两台估计
    SmallSpec("G_silent", 10000, (0.70, 0.50, 0.0), ("H1", "H2", "H3")),
    # 两台参加但整组零记录: 硬下限 0
    SmallSpec("G_empty", 4000, (0.0, 0.0), ("I1", "I2")),
    # 两台, 极弱重合 (期望仅几处), 检验弱信息下的区间
    SmallSpec("G_weak", 20000, (0.01, 0.01), ("J1", "J2")),
)


def _pattern_probabilities(probs: tuple[float, ...]) -> dict[int, float]:
    k = len(probs)
    out: dict[int, float] = {}
    for mask in range(1 << k):
        q = 1.0
        for j, p in enumerate(probs):
            q *= p if mask & (1 << j) else (1.0 - p)
        out[mask] = q
    return out


def exact_pattern_counts(total: int, probs: tuple[float, ...]) -> dict[int, int]:
    """最大余数法把 total 个压痕精确分配到 2^k 个发现模式。

    分配结果与 total 完全相等, 各模式计数与其期望值之差均小于 1。
    """
    weights = _pattern_probabilities(probs)
    raw = {mask: total * q for mask, q in weights.items()}
    floors = {mask: int(v) for mask, v in raw.items()}
    remainder = total - sum(floors.values())
    order = sorted(weights, key=lambda m: raw[m] - floors[m], reverse=True)
    for mask in order[:remainder]:
        floors[mask] += 1
    assert sum(floors.values()) == total
    return floors


def generate_small(out_dir: str, seed: int = 20261212) -> dict[str, SmallSpec]:
    """生成小样名册与记录, 返回各组真值规格 (供测试核对)。"""
    os.makedirs(out_dir, exist_ok=True)
    rng = random.Random(seed)
    roster_path = os.path.join(out_dir, "roster.csv")
    records_path = os.path.join(out_dir, "records.csv")
    rows: list[tuple[str, str, int]] = []

    with open(roster_path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["group_id", "station"])
        for spec in SMALL_SPECS:
            for st in spec.stations:
                w.writerow([spec.group_id, st])

    with open(records_path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["group_id", "station", "dent_id"])
        for spec in SMALL_SPECS:
            # 先按精确配数得到每一处压痕的发现模式 (同一处压痕只有一个编号,
            # 模式中每个置位检台各产生一行 -> 天然形成跨台重合)
            counts = exact_pattern_counts(spec.total, spec.probs)
            if spec.force_disjoint:
                # 把所有多台模式的计数并入单台模式, 保证零跨台重合
                k = len(spec.probs)
                single = {1 << j: counts.get(1 << j, 0) for j in range(k)}
                for mask, n in list(counts.items()):
                    if mask & (mask - 1):  # 多于一个置位
                        bits = [j for j in range(k) if mask & (1 << j)]
                        share = n // len(bits)
                        for j in bits:
                            single[1 << j] += share
                        single[1 << bits[0]] += n - share * len(bits)
                        counts[mask] = 0
                counts.update(single)
                assert sum(counts.values()) == spec.total
            patterns_flat: list[int] = []
            for mask, n in counts.items():
                patterns_flat.extend([mask] * n)
            rng.shuffle(patterns_flat)
            for dent_id, mask in enumerate(patterns_flat):
                for j, st in enumerate(spec.stations):
                    if mask & (1 << j):  # mask == 0 时任何台都不产生记录
                        rows.append((spec.group_id, st, dent_id))
            # 注入补报: 随机挑已有行重复写入 (同台同编号, 必须被去重)
            observed = [r for r in rows if r[0] == spec.group_id]
            if observed:
                for r in rng.sample(observed, k=max(1, len(observed) // 10)):
                    rows.append(r)

        rng.shuffle(rows)  # 打乱顺序 + 各组交错
        w.writerows(rows)

    return {spec.group_id: spec for spec in SMALL_SPECS}


# ---------------- 大样: 200 组、约 300 万行 ----------------

def generate_large(
    out_dir: str,
    seed: int = 20261212,
    n_groups: int = 200,
    target_rows: int = 3_000_000,
) -> dict:
    """流式生成大样, 返回真值摘要 (每组 N 与 p) 与生成参数。"""
    os.makedirs(out_dir, exist_ok=True)
    rng = random.Random(seed)
    group_ids = [f"GRP{g:04d}" for g in range(n_groups)]

    # 每组检台 8~12 台, 发现机会 0.05~0.90 不等
    stations_by_group: dict[str, tuple[str, ...]] = {}
    probs_by_group: dict[str, tuple[float, ...]] = {}
    expected_unique = 0.0
    for gid in group_ids:
        k = rng.randint(8, 12)
        stations_by_group[gid] = tuple(f"S{g:02d}" for g in range(k))
        probs = tuple(rng.uniform(0.05, 0.90) for _ in range(k))
        probs_by_group[gid] = probs
        expected_unique += sum(probs)
    # 反推每组压痕数: 总行数 ≈ 唯一事件 ×(1+平均补报率 0.10),
    # 故唯一事件目标 = target_rows / 1.10, 再除以各组期望事件率之和
    base_n = round(target_rows / 1.10 / expected_unique)
    n_by_group = {
        gid: max(500, int(base_n * rng.uniform(0.7, 1.3))) for gid in group_ids
    }

    roster_path = os.path.join(out_dir, "roster.csv")
    records_path = os.path.join(out_dir, "records.csv")
    with open(roster_path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["group_id", "station"])
        for gid in group_ids:
            for st in stations_by_group[gid]:
                w.writerow([gid, st])

    roster_path = os.path.join(out_dir, "roster.csv")
    records_path = os.path.join(out_dir, "records.csv")
    with open(roster_path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["group_id", "station"])
        for gid in group_ids:
            for st in stations_by_group[gid]:
                w.writerow([gid, st])

    # 第一遍: 生成每组的唯一事件并落盘到组级 spool, 同时按 8%~12% 挑补报行
    # (补报只写进独立的补报 spool, 不会重复计入唯一事件)
    spool_dir = os.path.join(out_dir, ".gen_spool")
    os.makedirs(spool_dir, exist_ok=True)
    uniq_paths: dict[str, str] = {}
    dup_paths: dict[str, str] = {}
    unique_total = 0
    dup_total = 0
    try:
        for gid in group_ids:
            probs = probs_by_group[gid]
            stations = stations_by_group[gid]
            dup_rate = rng.uniform(0.08, 0.12)
            up = os.path.join(spool_dir, f"{gid}.uniq.csv")
            dp = os.path.join(spool_dir, f"{gid}.dup.csv")
            uniq_paths[gid], dup_paths[gid] = up, dp
            with open(up, "w", newline="", encoding="utf-8") as uf, open(
                dp, "w", newline="", encoding="utf-8"
            ) as df:
                for dent_id in range(n_by_group[gid]):
                    for j, st in enumerate(stations):
                        if rng.random() < probs[j]:
                            line = f"{gid},{st},{dent_id}\r\n"
                            uf.write(line)
                            unique_total += 1
                            if rng.random() < dup_rate:
                                df.write(line)
                                dup_total += 1

        # 第二遍: 交错读出。主记录从各组 spool 轮转小批量读取并打乱,
        # 每读完若干批随机插入几条该组的补报, 使补报与正常记录交错到达。
        written = dup_written = 0
        with open(records_path, "w", newline="", encoding="utf-8") as rec_f:
            w = csv.writer(rec_f)
            w.writerow(["group_id", "station", "dent_id"])
            uniq_fs = {gid: open(p, "r", newline="", encoding="utf-8")
                       for gid, p in uniq_paths.items()}
            dup_fs = {gid: open(p, "r", newline="", encoding="utf-8")
                      for gid, p in dup_paths.items()}
            try:
                active = set(group_ids)
                while active:
                    gid = rng.choice(tuple(active))
                    batch = []
                    for _ in range(rng.randint(1, 64)):
                        line = uniq_fs[gid].readline()
                        if not line:
                            active.discard(gid)
                            break
                        batch.append(next(csv.reader([line.strip()])))
                    if batch:
                        rng.shuffle(batch)
                        w.writerows(batch)
                        written += len(batch)
                    # 交错插入 0~3 条该组补报
                    for _ in range(rng.randint(0, 3)):
                        line = dup_fs[gid].readline()
                        if line:
                            rec_f.write(line)
                            dup_written += 1
                # 残余补报按乱序组顺序收尾
                rest = list(group_ids)
                rng.shuffle(rest)
                for gid in rest:
                    for line in dup_fs[gid]:
                        rec_f.write(line)
                        dup_written += 1
            finally:
                for fh in uniq_fs.values():
                    fh.close()
                for fh in dup_fs.values():
                    fh.close()
    finally:
        for p in (*uniq_paths.values(), *dup_paths.values()):
            try:
                os.remove(p)
            except OSError:
                pass
        try:
            os.rmdir(spool_dir)
        except OSError:
            pass

    assert written == unique_total and dup_written == dup_total
    return {
        "seed": seed,
        "n_groups": n_groups,
        "target_rows": target_rows,
        "rows_written": written + dup_written,
        "unique_rows_written": written,
        "truth": {
            gid: {
                "N": n_by_group[gid],
                "p": probs_by_group[gid],
                "stations": list(stations_by_group[gid]),
            }
            for gid in group_ids
        },
    }
