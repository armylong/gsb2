"""可复现的演示数据与已知真值校准场景生成器。

真实环境没有随仓库提供数据，而任务又要求可核对的数字结论，因此这里内置一个
与题目故事同构的“陶瓷色差世界”，所有随机数都有固定种子：

* 原始生产构成 ``composition.csv``：颜色多为易判的白/青，真色差稀有；
* 挑过的一批（judgments 分片）：颜色结构向难判颜色富集、色差比例更高；
* 二十台检台中，``检台01`` 与 ``检台07`` 是原先几乎全一致的两台；
  挑批里 ``检台07`` 对 ``霁蓝`` 有明显盲区（漏报率高），分歧集中在该色；
* ``茶叶末`` 是各台共同难判的颜色（缺陷一旦“大家都没看出来”就整片一致
  判合格），高一致率来自多数合格分布，靠极少数普通样片抽查暴露；
* ``酱釉`` 在本批全部一致合格、抽查方案中普通层抽取数为 0，对应
  “有的颜色从来没有抽到过”。

生成器只写流式分片，不囤积全量片，供百万片内存基准使用。
"""

from __future__ import annotations

import csv
import json
import random
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Sequence

from .calibrate import CalibScenario
from .labels import LabelVocab

COLORS = ["甜白", "月白", "天青", "茶叶末", "酱釉", "乌金", "豇豆红", "霁蓝"]

# 原始生产批次的颜色构成（题目所说“原始批次构成”）
COMPOSITION_Q = {
    "甜白": 0.28, "月白": 0.24, "天青": 0.18, "茶叶末": 0.10,
    "酱釉": 0.07, "乌金": 0.05, "豇豆红": 0.04, "霁蓝": 0.04,
}
# 生产分布下各色的真实色差比例（整体约 0.5% 量级）
PROD_RHO = {
    "甜白": 0.002, "月白": 0.003, "天青": 0.004, "茶叶末": 0.012,
    "酱釉": 0.002, "乌金": 0.006, "豇豆红": 0.020, "霁蓝": 0.030,
}
# 挑过的一批：颜色富集到难判色，色差比例整体抬到约 5%
PICK_MIX = {
    "甜白": 0.12, "月白": 0.12, "天青": 0.14, "茶叶末": 0.12,
    "酱釉": 0.05, "乌金": 0.07, "豇豆红": 0.16, "霁蓝": 0.22,
}
PICK_RHO = {
    "甜白": 0.006, "月白": 0.008, "天青": 0.012, "茶叶末": 0.050,
    "酱釉": 0.000, "乌金": 0.020, "豇豆红": 0.100, "霁蓝": 0.120,
}

FOCUS_A = "检台01"
FOCUS_B = "检台07"
BLIND_STATION = "检台07"
BLIND_COLOR = "霁蓝"
BLIND_COLOR_2 = "豇豆红"
COMMON_MODE_COLOR = "茶叶末"
NEVER_SAMPLED_COLOR = "酱釉"

# 普通（一致）样片在各颜色的入样比例；酱釉为 0 => 从未抽到
ORDINARY_FRAC = {
    "甜白": 0.02, "月白": 0.02, "天青": 0.03, "茶叶末": 0.20,
    "酱釉": 0.0, "乌金": 0.03, "豇豆红": 0.05, "霁蓝": 0.02,
}
REVIEWER = "人工复核员"


@dataclass
class WorldProfile:
    stations: list[str]
    colors: list[str]
    seed: int
    base_se: list[float] = field(default_factory=list)
    base_fpr: list[float] = field(default_factory=list)
    color_se_shift: dict[str, float] = field(default_factory=dict)
    blind_se: dict[str, float] = field(default_factory=lambda: {BLIND_COLOR: 0.22, BLIND_COLOR_2: 0.55})
    common_mode_catch: dict[str, float] = field(default_factory=lambda: {COMMON_MODE_COLOR: 0.50})

    @classmethod
    def make(cls, n_stations: int = 20, seed: int = 20261212) -> "WorldProfile":
        rng = random.Random(seed)
        stations = [f"检台{i + 1:02d}" for i in range(n_stations)]
        base_se = [min(0.992, max(0.90, 0.965 + rng.uniform(-0.025, 0.02))) for _ in stations]
        base_fpr = [0.0008 + rng.random() * 0.0022 for _ in stations]
        # 两台“原先意见几乎全一致”的主角都保持高水准；盲区是颜色特异性的
        if FOCUS_A in stations:
            base_se[stations.index(FOCUS_A)] = 0.975
            base_fpr[stations.index(FOCUS_A)] = 0.0012
        if BLIND_STATION in stations:
            bi = stations.index(BLIND_STATION)
            base_se[bi] = 0.96
            base_fpr[bi] = 0.0015
        color_shift = {c: rng.uniform(-0.015, 0.015) for c in COLORS}
        color_shift[BLIND_COLOR] = 0.0
        return cls(stations=stations, colors=list(COLORS), seed=seed,
                   base_se=base_se, base_fpr=base_fpr, color_se_shift=color_shift)

    def cell_se(self, s: int, c: int) -> float:
        color = self.colors[c]
        st = self.stations[s]
        if st == BLIND_STATION and color in self.blind_se:
            return self.blind_se[color]
        if color in self.common_mode_catch:
            # 共同难判色由 sample_decisions 的共享潜变量实现，这里给边际参考
            p_common = self.common_mode_catch[color]
            return p_common * 0.99 + (1 - p_common) * 0.02
        return min(0.999, max(0.05, self.base_se[s] + self.color_se_shift.get(color, 0.0)))

    def cell_fpr(self, s: int, c: int) -> float:
        color = self.colors[c]
        if color == NEVER_SAMPLED_COLOR:
            return 0.0  # 该色在本批完全不产生误退，保证始终一致
        return min(0.05, self.base_fpr[s] + (0.0006 if color in (BLIND_COLOR, BLIND_COLOR_2) else 0.0))


def sample_color(rng: random.Random, mix: dict[str, float], colors: Sequence[str]) -> str:
    r = rng.random()
    acc = 0.0
    for c in colors:
        acc += mix.get(c, 0.0)
        if r <= acc:
            return c
    return colors[-1]


def sample_decisions(rng: random.Random, profile: WorldProfile, c: int, truth: int) -> list[int]:
    """生成一片上全部检台的 0/1 判断（保留同片配对）。"""
    color = profile.colors[c]
    S = len(profile.stations)
    codes = [0] * S
    if truth == 1:
        if color in profile.common_mode_catch:
            # 共享的“这一片大家能不能看出来”：失败时各台几乎都漏，
            # 成功时各台几乎都退回 -> 跨台高度相关的共同漏报
            caught = rng.random() < profile.common_mode_catch[color]
            for s in range(S):
                p = 0.99 if caught else 0.02
                codes[s] = 1 if rng.random() < p else 0
        else:
            for s in range(S):
                codes[s] = 1 if rng.random() < profile.cell_se(s, c) else 0
    else:
        for s in range(S):
            codes[s] = 1 if rng.random() < profile.cell_fpr(s, c) else 0
    return codes


def _truth_for(rng: random.Random, rho: dict[str, float], color: str) -> int:
    return 1 if rng.random() < rho.get(color, 0.0) else 0


def simulate_counts(
    profile: WorldProfile,
    seed: int,
    n_pieces: int,
    prevalence: float,
    mix: dict[str, float] | None = None,
    name: str = "scenario",
) -> CalibScenario:
    """只累积混淆计数（不写盘、不保留片），用于校准拟合与校验。"""
    rho = {c: prevalence for c in profile.colors}
    return simulate_color_rho_counts(profile, seed, n_pieces, mix or {c: 1.0 / len(profile.colors) for c in profile.colors},
                                     rho, name)


def simulate_color_rho_counts(
    profile: WorldProfile,
    seed: int,
    n_pieces: int,
    mix: dict[str, float],
    rho: dict[str, float],
    name: str = "scenario",
) -> CalibScenario:
    """按颜色混合与各色色差比例模拟，只累积混淆计数（不写盘、不保留片）。"""
    rng = random.Random(seed)
    colors = profile.colors
    K, S = len(colors), len(profile.stations)
    counts = [[[0, 0, 0, 0] for _ in range(K)] for _ in range(S)]
    defects_by_color = [0] * K
    for _ in range(n_pieces):
        color = sample_color(rng, mix, colors)
        c = colors.index(color)
        truth = _truth_for(rng, rho, color)
        defects_by_color[c] += truth
        codes = sample_decisions(rng, profile, c, truth)
        for s in range(S):
            d = codes[s]
            cell = counts[s][c]
            if truth == 1:
                cell[0 if d == 1 else 1] += 1  # tp / fn
            else:
                cell[2 if d == 1 else 3] += 1  # fp / tn
    return CalibScenario(
        name=name, stations=list(profile.stations), colors=list(colors),
        counts=counts, defects_by_color=defects_by_color, prevalence=None,
    )


def make_calibration_scenarios(
    profile: WorldProfile,
    seed: int = 700,
    train_high_n: int = 90_000,
    train_low_n: int = 240_000,
    val_n: int = 120_000,
) -> tuple[list[CalibScenario], list[CalibScenario]]:
    """高/低色差比例训练场景 + 独立种子的验证场景。"""
    uniform = {c: 1.0 / len(profile.colors) for c in profile.colors}
    train = [
        simulate_counts(profile, seed + 1, train_high_n, 0.22, uniform, "校准训练-高色差比例22%"),
        simulate_counts(profile, seed + 2, train_low_n, 0.005, uniform, "校准训练-低色差比例0.5%"),
    ]
    val = [
        simulate_counts(profile, seed + 3, val_n, 0.02, uniform, "校准验证-低比例2%新种子"),
        simulate_counts(profile, seed + 4, val_n, 0.12, uniform, "校准验证-高比例12%新种子"),
    ]
    return train, val


def _write_composition(path: Path, q: dict[str, float], total: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["color", "count", "batch"])
        # 按比例取整，保证总数约等于 total
        raw = {c: q[c] * total for c in q}
        counts = {c: int(v) for c, v in raw.items()}
        left = total - sum(counts.values())
        for c in sorted(q, key=lambda x: raw[x] - int(raw[x]), reverse=True)[:max(left, 0)]:
            counts[c] += 1
        for c in profile_order(q):
            w.writerow([c, counts[c], "原始批次"])


def profile_order(q: dict[str, float]) -> list[str]:
    return [c for c in COLORS if c in q] + [c for c in q if c not in COLORS]


def write_judgment_shards(
    out_dir: Path,
    profile: WorldProfile,
    n_pieces: int,
    shards: int,
    mix: dict[str, float],
    rho: dict[str, float],
    seed: int,
    id_prefix: str,
    vocab: LabelVocab | None = None,
) -> list[Path]:
    """写宽表分片（一片一行、每台一列），返回文件列表。逐片流式写，不囤积。"""
    vocab = vocab or LabelVocab.default()
    jdir = out_dir / "judgments"
    jdir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    per = (n_pieces + shards - 1) // shards
    pid_counter = 0
    for sh in range(shards):
        start = sh * per
        n_here = min(per, n_pieces - start)
        if n_here <= 0:
            continue
        path = jdir / f"batch_{sh + 1:03d}.csv"
        paths.append(path)
        rng = random.Random(seed + sh)
        with open(path, "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            header = ["piece_id", "batch_id", "color"] + profile.stations
            w.writerow(header)
            batch_id = f"B{sh + 1:02d}"
            for _ in range(n_here):
                pid_counter += 1
                pid = f"{id_prefix}-{pid_counter:07d}"
                color = sample_color(rng, mix, profile.colors)
                c = profile.colors.index(color)
                truth = _truth_for(rng, rho, color)
                codes = sample_decisions(rng, profile, c, truth)
                w.writerow([pid, batch_id, color] + codes)
    return paths


def write_demo_bundle(
    outdir: str | Path,
    n_pieces: int = 20_000,
    n_stations: int = 20,
    shards: int = 4,
    seed: int = 20261212,
    include_baseline: bool = True,
    write_ground_truth: bool = True,
    profile: WorldProfile | None = None,
) -> dict[str, Any]:
    """生成完整复核输入包（判片分片 + 构成 + 人工复核 + 抽查方案 + 真值对照）。"""
    out = Path(outdir)
    out.mkdir(parents=True, exist_ok=True)
    profile = profile or WorldProfile.make(n_stations=n_stations, seed=seed)
    vocab = LabelVocab.default()

    _write_composition(out / "composition.csv", COMPOSITION_Q, max(n_pieces, 100_000))

    # 人工复核与抽查方案需要在生成时按设计抽样；用带选择的流式写出
    jdir = out / "judgments"
    jdir.mkdir(parents=True, exist_ok=True)
    manual_path = out / "manual_review.csv"
    truth_path = out / "ground_truth.csv"
    plan_path = out / "sampling_plan.csv"

    plan_counts: dict[tuple[str, str], list[int]] = {}  # (color,class) -> [pop, sampled]
    manual_f = open(manual_path, "w", encoding="utf-8", newline="")
    truth_f = open(truth_path, "w", encoding="utf-8", newline="") if write_ground_truth else None
    mw = csv.writer(manual_f)
    mw.writerow(["piece_id", "color", "manual_truth", "review_class", "reviewer"])
    if truth_f:
        tw = csv.writer(truth_f)
        tw.writerow(["piece_id", "color", "truth"])

    per = (n_pieces + shards - 1) // shards
    pid_counter = 0
    judgment_files: list[Path] = []
    try:
        for sh in range(shards):
            n_here = min(per, n_pieces - sh * per)
            if n_here <= 0:
                continue
            jpath = jdir / f"batch_{sh + 1:03d}.csv"
            judgment_files.append(jpath)
            rng = random.Random(seed + sh * 101)
            with open(jpath, "w", encoding="utf-8", newline="") as jf:
                jw = csv.writer(jf)
                jw.writerow(["piece_id", "batch_id", "color"] + profile.stations)
                batch_id = f"B{sh + 1:02d}"
                for _ in range(n_here):
                    pid_counter += 1
                    pid = f"P{pid_counter:07d}"
                    color = sample_color(rng, PICK_MIX, profile.colors)
                    c = profile.colors.index(color)
                    truth = _truth_for(rng, PICK_RHO, color)
                    codes = sample_decisions(rng, profile, c, truth)
                    jw.writerow([pid, batch_id, color] + codes)
                    if truth_f:
                        tw.writerow([pid, color, truth])
                    n_rej = sum(codes)
                    is_disputed = 0 < n_rej < len(profile.stations)
                    rclass = "disputed" if is_disputed else "ordinary"
                    key = (color, rclass)
                    pc = plan_counts.setdefault(key, [0, 0])
                    pc[0] += 1
                    # 抽查设计：争议全检；普通按颜色记录比例做 Bernoulli 入样
                    frac = 1.0 if is_disputed else ORDINARY_FRAC.get(color, 0.01)
                    selected = True if is_disputed else (rng.random() < frac)
                    if selected:
                        pc[1] += 1
                        mw.writerow([pid, color, vocab.truth_word(truth),
                                     "争议" if is_disputed else "普通", REVIEWER])
    finally:
        manual_f.close()
        if truth_f:
            truth_f.close()

    # 抽查方案：补齐所有颜色 × 两类（即使总体为 0）
    with open(plan_path, "w", encoding="utf-8", newline="") as f:
        pw = csv.writer(f)
        pw.writerow(["color", "review_class", "population_n", "sampled_n", "inclusion_prob"])
        for color in profile.colors:
            for rclass_cn, rclass_en, pi_default in (
                ("争议", "disputed", 1.0), ("普通", "ordinary", ORDINARY_FRAC.get(color, 0.01))
            ):
                pop, samp = plan_counts.get((color, rclass_en), [0, 0])
                pi = 1.0 if rclass_en == "disputed" else ORDINARY_FRAC.get(color, 0.01)
                pw.writerow([color, rclass_cn, pop, samp, f"{pi:.4f}"])

    baseline_files: list[Path] = []
    if include_baseline:
        bdir = out / "baseline"
        baseline_files = write_judgment_shards(
            bdir, profile, n_pieces=max(20_000, n_pieces // 5 if n_pieces >= 100_000 else n_pieces),
            shards=max(2, shards // 2), mix=COMPOSITION_Q, rho=PROD_RHO,
            seed=seed + 999, id_prefix="OLD",
        )

    meta = {
        "outdir": str(out), "n_pieces": n_pieces, "n_stations": len(profile.stations),
        "shards": shards, "seed": seed, "judgment_files": [str(p) for p in judgment_files],
        "baseline_files": [str(p) for p in baseline_files],
        "manual": str(manual_path), "composition": str(out / "composition.csv"),
        "plan": str(plan_path), "ground_truth": str(truth_path) if write_ground_truth else None,
        "profile": {
            "stations": profile.stations, "colors": profile.colors, "seed": profile.seed,
            "base_se": profile.base_se, "base_fpr": profile.base_fpr,
        },
    }
    with open(out / "bundle_meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    return meta


def write_scale_bundle(
    outdir: str | Path,
    n_pieces: int = 1_000_000,
    n_stations: int = 20,
    shards: int = 20,
    seed: int = 71145,
) -> dict[str, Any]:
    """百万片内存基准包（含争议全复核 + 普通抽样 + 方案）。"""
    return write_demo_bundle(
        outdir, n_pieces=n_pieces, n_stations=n_stations, shards=shards,
        seed=seed, include_baseline=False, write_ground_truth=False,
    )
