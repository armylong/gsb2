"""合成业务数据生成器：供本机自检、演示与性能基准使用。

真实使用时，用户把照片特征提取结果落成 ``features.npz``、把标注整理成
``rounds/*.jsonl`` 即可，不需要本模块。这里生成的数据刻意包含：

* 长组（几十上百对）与短组（1~2 对）混分；
* 组权重不一（含 0 权重组、高权重缺标组）；
* 完全没有有效比较的空轮；
* 只含极少量比较的“小批”与大量比较的“大批”（样本量相差远超十倍）；
* 有特征但没有任何标注的照片。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

from .canonical import (
    Comparison,
    GroupData,
    PhotoTable,
    RoundData,
)


def _stable_w_true(dim: int, rng: np.random.Generator) -> np.ndarray:
    w = rng.normal(0.0, 1.0, size=dim)
    return w / np.linalg.norm(w)


def _orient(higher_idx: int, lower_idx: int, latent: np.ndarray,
            rng: np.random.Generator, noise: float = 0.6) -> tuple[int, int]:
    """按潜在严重度加噪声决定标注方向（返回 (更严重行号, 较轻行号)）。"""
    h_score = latent[higher_idx] + rng.normal(0.0, noise)
    l_score = latent[lower_idx] + rng.normal(0.0, noise)
    if h_score >= l_score:
        return higher_idx, lower_idx
    return lower_idx, higher_idx


class DatasetWriter:
    """把内存中的特征 / 组 / 轮次写成规范磁盘布局。"""

    def __init__(self, out_dir: str | Path):
        self.out = Path(out_dir)
        (self.out / "rounds").mkdir(parents=True, exist_ok=True)

    def write_features(self, ids: list[str], X: np.ndarray) -> None:
        np.savez(self.out / "features.npz",
                 photo_id=np.asarray(ids), X=np.asarray(X, dtype=np.float64))

    def write_groups(self, weights: dict[str, float]) -> None:
        lines = [
            json.dumps({"group_id": gid, "weight": float(w)}, ensure_ascii=False)
            for gid, w in sorted(weights.items())
        ]
        (self.out / "groups.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")

    def write_round(self, filename: str, rows: list[dict[str, Any]]) -> Path:
        path = self.out / "rounds" / filename
        with path.open("w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
        return path


# ---------------------------------------------------------------------------
# 小型刁钻数据集（对齐 / 空轮 / 恢复 / 重排测试共用）
# ---------------------------------------------------------------------------


def build_small_dataset(out_dir: str | Path, seed: int = 20260711) -> Path:
    rng = np.random.default_rng(seed)
    dim = 8
    X = rng.normal(0.0, 1.0, size=(96, dim))
    w_true = _stable_w_true(dim, rng)
    latent = X @ w_true
    ids = [f"p{i:03d}" for i in range(X.shape[0])]

    # (group_id, weight, size)  —— 顺序分配连续照片行；每组第一张是对照。
    group_plan = [
        ("g_long", 1.0, 26),    # 1 对照 + 25 成员（长组）
        ("g_med", 2.0, 8),      # 中等组，高权重
        ("g_short_a", 1.0, 2),  # 极短组（仅 1 对）
        ("g_short_b", 0.5, 3),  # 短组
        ("g_zero_w", 0.0, 6),   # 零权重组（关系仍完整保留）
        ("g_nolabel", 3.0, 4),  # 高权重但全程缺标
    ]
    weights = {gid: w for gid, w, _ in group_plan}
    ranges: dict[str, tuple[int, int]] = {}
    cursor = 0
    for gid, _, size in group_plan:
        ranges[gid] = (cursor, cursor + size)
        cursor += size
    # 其余照片是“有特征、无标注、不属于任何组”的散照片。

    writer = DatasetWriter(out_dir)
    writer.write_features(ids, X)
    writer.write_groups(weights)

    def pair_rows(round_tag: str, gid: str, member_indices: list[int],
                  extra_pairs: list[tuple[int, int]] | None = None) -> list[dict]:
        lo0, hi0 = ranges[gid]
        control = lo0
        rows: list[dict] = []
        k = 0

        def add(i: int, j: int) -> None:
            nonlocal k
            h, l = _orient(i, j, latent, rng)
            rows.append({
                "cmp_id": f"c-{round_tag}-{gid}-{k:04d}",
                "group_id": gid,
                "higher": ids[h],
                "lower": ids[l],
            })
            k += 1

        for m in member_indices:
            add(control, m)
        for i, j in (extra_pairs or []):
            add(i, j)
        return rows

    def members(gid: str) -> list[int]:
        lo, hi = ranges[gid]
        return list(range(lo + 1, hi))

    def random_within(gid: str, count: int) -> list[tuple[int, int]]:
        lo, hi = ranges[gid]
        out: list[tuple[int, int]] = []
        for _ in range(count):
            i = int(rng.integers(lo, hi))
            j = int(rng.integers(lo, hi))
            if i != j:
                out.append((i, j))
        return out

    # r0：所有有标组的“成员 vs 对照”+ 长组额外 12 对
    r0: list[dict] = []
    for gid, _, _ in group_plan:
        if gid == "g_nolabel":
            continue
        r0 += pair_rows("00_r0", gid, members(gid),
                        random_within(gid, 12) if gid == "g_long" else None)
    writer.write_round("00_r0_full.jsonl", r0)

    # r1：空轮（空文件 = 本轮没有任何有效比较）
    writer.write_round("01_r1_empty.jsonl", [])

    # r2：极小批：只有两个短组的各 1~2 对（与 r3 相差约两个数量级）
    r2 = pair_rows("02_r2", "g_short_a", members("g_short_a"))
    r2 += pair_rows("02_r2", "g_short_b", members("g_short_b"))
    writer.write_round("02_r2_tiny.jsonl", r2)

    # r3：大批：全部对照关系 + 长/中组大量组内额外成对比较
    r3: list[dict] = []
    for gid, _, _ in group_plan:
        if gid == "g_nolabel":
            continue
        extra = random_within(gid, 80 if gid == "g_long" else 24 if gid == "g_med" else 0)
        r3 += pair_rows("03_r3", gid, members(gid), extra)
    writer.write_round("03_r3_big.jsonl", r3)

    # r4：完整一轮（对照 + 长组 20 对额外）
    r4: list[dict] = []
    for gid, _, _ in group_plan:
        if gid == "g_nolabel":
            continue
        r4 += pair_rows("04_r4", gid, members(gid),
                        random_within(gid, 20) if gid == "g_long" else None)
    writer.write_round("04_r4_full.jsonl", r4)

    # r5：混合收尾：长组部分成员 + 短组 + 零权重组
    r5 = pair_rows("05_r5", "g_long", members("g_long")[:10], random_within("g_long", 15))
    r5 += pair_rows("05_r5", "g_short_a", members("g_short_a"))
    r5 += pair_rows("05_r5", "g_zero_w", members("g_zero_w"))
    writer.write_round("05_r5_mixed.jsonl", r5)

    return Path(out_dir)


# ---------------------------------------------------------------------------
# 10 万照片规模的性能数据集（内存结构，供 bench 直接使用）
# ---------------------------------------------------------------------------


def plan_bench_group_sizes(n_group_photos: int, rng: np.random.Generator) -> list[int]:
    sizes: list[int] = []
    remaining = n_group_photos
    archetypes = (
        ("long", 30, 90, 0.18),
        ("med", 6, 20, 0.42),
        ("short", 2, 5, 0.40),
    )
    while remaining > 0:
        r = rng.random()
        acc = 0.0
        lo, hi = 2, 5
        for name, a, b, p in archetypes:
            acc += p
            if r <= acc:
                lo, hi = a, b
                break
        size = int(rng.integers(lo, hi + 1))
        if size >= remaining:
            size = remaining
        if size == 1:  # 每组至少有对照 + 一个成员
            if sizes:
                sizes[-1] += 1
                remaining -= 1
            else:
                size = min(2, remaining)
        sizes.append(size)
        remaining -= size
    return sizes


def build_bench_photos(
    n_photos: int = 100_000,
    dim: int = 32,
    seed: int = 71127,
    extra_factor: float = 3.0,
) -> tuple[PhotoTable, dict[str, float], list[RoundData]]:
    """构造 10 万张特征、不等长组、每轮全量组内比较的内存数据集。

    每个组除“成员 vs 对照”外，再按 ``extra_factor`` 追加组内随机成对标注
    （上限为组内全部配对数），模拟真实复盘时密集的成对比较；照片规模始终
    是 ``n_photos``。返回规范 PhotoTable、组权重、以及一个规范 RoundData
    （bench 稳态计时时重复使用同一轮计算负载）。
    """
    rng = np.random.default_rng(seed)
    X = rng.normal(0.0, 1.0, size=(n_photos, dim))
    ids = [f"photo_{i:06d}" for i in range(n_photos)]
    row_of = {pid: i for i, pid in enumerate(ids)}
    photos = PhotoTable(ids=ids, X=np.ascontiguousarray(X), row_of=row_of)

    n_unlabeled = 200  # 少量有特征无组的散照片
    group_photo_count = n_photos - n_unlabeled
    sizes = plan_bench_group_sizes(group_photo_count, rng)
    weight_choices = np.array([0.5, 1.0, 1.0, 1.0, 1.5, 2.0])

    groups: list[GroupData] = []
    weights: dict[str, float] = {}
    cursor = 0
    for gi, size in enumerate(sizes):
        gid = f"g{gi:05d}"
        w = float(weight_choices[int(rng.integers(0, len(weight_choices)))])
        weights[gid] = w
        base = cursor
        control = base
        group_comps: list[Comparison] = []
        seq = 0

        def add_pair(i_idx: int, j_idx: int) -> None:
            nonlocal seq
            # 确定性方向（性能基准关注吞吐与对齐，不关注标签质量）。
            if (gi + seq) % 2 == 0:
                h_idx, l_idx = i_idx, j_idx
            else:
                h_idx, l_idx = j_idx, i_idx
            group_comps.append(Comparison(
                cmp_id=f"c-bench-{gi:05d}-{seq:05d}",
                group_id=gid,
                higher=ids[h_idx], lower=ids[l_idx],
            ))
            seq += 1

        # 每个成员 vs 本组对照（组“自己的对照样本”）
        for m in range(base + 1, base + size):
            add_pair(control, m)

        # 追加组内密集成对标注（长组更多），让稳态计算量足以摊薄进程开销
        if extra_factor > 0 and size >= 3:
            max_extra = (size - 1) * (size - 2) // 2
            n_extra = min(int((size - 1) * extra_factor), max_extra)
            for _ in range(n_extra):
                i_idx = int(rng.integers(base, base + size))
                j_idx = int(rng.integers(base, base + size))
                if i_idx != j_idx:
                    add_pair(i_idx, j_idx)

        groups.append(GroupData(group_id=gid, weight=w,
                                comparisons=sorted(group_comps, key=lambda c: c.cmp_id)))
        cursor += size

    round_data = RoundData(round_id="bench_round", index=0,
                           groups=sorted(groups, key=lambda g: g.group_id))
    return photos, weights, [round_data]


def write_bench_dataset(out_dir: str | Path, n_photos: int = 100_000,
                        dim: int = 32, n_rounds: int = 1, seed: int = 71127,
                        extra_factor: float = 0.0) -> Path:
    """把 10 万规模数据集写成磁盘布局（供真实 train 命令压测）。

    文件版默认只含“成员 vs 对照”比较（``extra_factor=0``），避免磁盘过大；
    内存 bench 命令默认使用更密集的组内标注。
    """
    photos, weights, rounds = build_bench_photos(
        n_photos, dim, seed, extra_factor=extra_factor
    )
    writer = DatasetWriter(out_dir)
    writer.write_features(photos.ids, photos.X)
    writer.write_groups(weights)
    for r in range(n_rounds):
        rows = []
        for g in rounds[0].groups:
            for c in g.comparisons:
                rows.append({
                    "cmp_id": f"c-r{r:02d}-{c.cmp_id[len('c-bench-'):]}",
                    "group_id": c.group_id,
                    "higher": c.higher,
                    "lower": c.lower,
                })
        writer.write_round(f"{r:02d}_bench.jsonl", rows)
    return Path(out_dir)


def prepared_bench_round(n_photos: int = 100_000, dim: int = 32, seed: int = 71127,
                        extra_factor: float = 3.0):
    """供 bench 命令使用：返回 (PhotoTable, PackedRound)。"""
    from .canonical import pack_round

    photos, _, rounds = build_bench_photos(
        n_photos, dim, seed, extra_factor=extra_factor
    )
    return photos, pack_round(rounds[0], photos)
