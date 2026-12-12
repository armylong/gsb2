"""确定性地生成本地班报记录与真值文件。

仓库初始不带业务数据，而题目要求“按配方和班次读本地记录”、三套温度
情形“交付里有真值能单独核对”、以及 200 万 / 128 配方的规模与精度
验收，因此本模块提供可复现的数据生成器：

- 四套小型真值场景（三套对应题目点名的情形，另加一套负相关）；
- 一套 200 万行 / 128 配方的规模基准，配方按真值类别分组：
  正独立信号 64 组、负独立信号 32 组、温度全解释且偏相关严格为 0
  31 组（含 1 组“极大整数原点 + 仅 3 个温级”的极端精度配方）、
  以及 1 组同属极端数值条件但带非零独立信号的配方。

所有数值列都写成整数刻度；随机过程用固定种子的 ``random.Random``，
重复生成逐字节一致（除时间戳外——时间戳由行序号确定性推导）。
"""

from __future__ import annotations

import csv
import json
import random
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Callable, Optional

from .dataset import DEFAULT_CHANNEL_META

HEADER = ["id", "recipe", "shift", "report", "ts",
          "humidity", "temperature", "reading_a", "reading_b"]

SHIFT_NAMES = ["早班", "夜班"]

# 极端数值条件使用的超大原点（> 2^53，float64 在该量级相邻整数已不可区分）。
BIG_T_ORIGIN = 10_000_000_000_000_000
BIG_A_ORIGIN = 12_000_000_000_000_000
BIG_B_ORIGIN = 13_000_000_000_000_000
EXTREME_NONZERO_A_ORIGIN = 10_500_000_000_000_000
EXTREME_NONZERO_B_ORIGIN = 11_500_000_000_000_000


@dataclass
class RecipeSpec:
    recipe_id: str
    index: int
    cls: str               # positive | negative | zero | extreme_zero | extreme_nonzero
    n_rows: int
    name: str = ""
    target_a: int = 0
    origins: dict[str, int] = None  # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.name == "":
            self.name = f"配方{self.recipe_id}"
        if self.origins is None:
            self.origins = {}


def _ts(seq: int) -> str:
    # 由全局行序号确定性推导的紧凑时间戳（2026-01-01 06:00 起，每行 7 秒）。
    total = 6 * 3600 + seq * 7
    day = total // 86400
    secs = total % 86400
    hh = secs // 3600
    mm = (secs % 3600) // 60
    ss = secs % 60
    month = 1 + day // 30
    dom = 1 + day % 30
    return f"2026{month:02d}{dom:02d}{hh:02d}{mm:02d}{ss:02d}"


def _invalid_row(seq: int, rid: str, bid: str, shift: str) -> list[str]:
    """生成一条合法 CSV 结构但业务字段非法的记录（槽位替换）。"""
    kind = (seq // 613) % 5
    base_id = f"X{seq:08d}"
    ts = _ts(seq)
    if kind == 0:  # 湿度为空
        return [base_id, rid, shift, bid, ts, "", "25123", "500123", "501200"]
    if kind == 1:  # 温度写成小数（非整数刻度）
        return [base_id, rid, shift, bid, ts, "4521", "25.500", "500123", "501200"]
    if kind == 2:  # 未知配方
        return [base_id, "R999", shift, bid, ts, "4521", "25123", "500123", "501200"]
    if kind == 3:  # 秤读数非整数
        return [base_id, rid, shift, bid, ts, "4521", "25123", "NA", "501200"]
    # kind == 4: 缺最后一列
    return [base_id, rid, shift, bid, ts, "4521", "25123", "500123"]


# ------------------------------------------------------------------ 行模型
# 每个模型返回 (h, t, a, b) 四个整数刻度。rng 为该数据集唯一确定性流。

def _model_const_temp(g: RecipeSpec, rng: random.Random, seq: int) -> tuple[int, int, int, int]:
    t = 25000  # 全数据集温度完全相同（25.000°C @0.001tick）
    s = rng.randint(-300, 300)
    e_a = rng.randint(-180, 180)
    e_b = rng.randint(-180, 180)
    e_h = rng.randint(-120, 120)
    h = 4200 + (g.index % 5) * 137 + s + e_h
    a = g.target_a + s + e_a
    b = g.target_a + 120 + 2 * s + e_b
    return h, t, a, b


def _orthogonal_block(g: RecipeSpec, p: int, rng: random.Random,
                     giant: bool = False) -> tuple[int, int, int, int]:
    """4 行正交块模型。

    位置 p∈{0,1,2,3}，对比向量 u=[1,-1,-1,1]、v=[1,-3,3,-1]，
    满足 Σu=Σv=Σp·u=Σp·v=Σu·v=0；重复块后偏相关分子严格为 0。
    """
    u = (1, -1, -1, 1)[p]
    v = (1, -3, 3, -1)[p]
    if giant:
        t = BIG_T_ORIGIN + p
        a = BIG_A_ORIGIN + 2_000_000 * p + 200_000 * u
        b = BIG_B_ORIGIN + 2_400_000 * p + 240_000 * v
        # H 残差取 5*Bv*u + Au*v（系数满足与 D=B-A 残差正交）。
        h = 4500 + 40 * p + 5 * 240_000 * u + 200_000 * v
    else:
        t_origin = 25000 + g.index * 7
        t = t_origin + p
        h0 = 4200 + (g.index % 5) * 137
        a0 = g.target_a
        b0 = g.target_a + 120 + g.index * 11
        au, bv = 40, 40
        h = h0 + 40 * p + (5 * bv) * u + au * v
        a = a0 + 600 * p + au * u
        b = b0 + 600 * p + 0 * p + 1200 * p + bv * v  # T 负载合计 1800*p
    return h, t, a, b


def _model_independent(g: RecipeSpec, rng: random.Random, seq: int,
                       direction: str = "positive", extreme: bool = False) -> tuple[int, int, int, int]:
    """温度主导 + 独立共享信号模型。

    ``direction="positive"`` 时独立信号在 A/B 残差上的负载同号
    （A:+1, B:+2）；``"negative"`` 时 B 的负载取反（A:+1, B:−2），
    于是剔除温度后两读数呈负相关；此时落料偏差 B−A 的信号负载为 −3，
    而湿度对信号负载为 +1，湿度-偏差关系同样为负。
    """
    sb = 2 if direction == "positive" else -2
    if extreme:
        level = seq % 3  # 温区只有 0/1/2 三个刻度（跨度 2 格）
        s = rng.randint(-200_000, 200_000)
        e_a = rng.randint(-140_000, 140_000)
        e_b = rng.randint(-140_000, 140_000)
        e_h = rng.randint(-140_000, 140_000)
        t = EXTREME_NONZERO_A_ORIGIN - 500_000 + level  # 原点任意，跨度 2
        a = EXTREME_NONZERO_A_ORIGIN + 300_000 * level + s + e_a
        b = EXTREME_NONZERO_B_ORIGIN + 420_000 * level + sb * s + e_b
        h = 4500 + 50 * level + s + e_h
        return h, t, a, b

    t_dev = rng.randint(-4000, 4000)
    s = rng.randint(-350, 350)
    e_a = rng.randint(-350, 350)
    e_b = rng.randint(-350, 350)
    e_h = rng.randint(-250, 250)
    t0 = 24000 + (g.index % 7) * 250
    h0 = 4200 + (g.index % 5) * 137
    t = t0 + t_dev
    # 湿度对温度有小的同向负载（量化后仍近似线性）。
    h = h0 + (t_dev // 25) + s + e_h
    a = g.target_a + 3 * t_dev + s + e_a
    b = g.target_a + 120 + g.index * 11 + 4 * t_dev + sb * s + e_b
    return h, t, a, b


# ------------------------------------------------------------------ 数据集
def _channel_meta_for(dataset_name: str, giant: bool = False) -> dict[str, Any]:
    channels = json.loads(json.dumps(DEFAULT_CHANNEL_META))
    if giant:
        channels["temperature"]["tick"] = "0.001"
        channels["reading_a"]["tick"] = "0.001"
        channels["reading_b"]["tick"] = "0.001"
    return channels


def _write_dataset(
    root: Path,
    name: str,
    seed: int,
    recipes: list[RecipeSpec],
    num_reports: int,
    mode: str,
    inject_invalid: bool,
    date: str = "20260101",
) -> dict[str, Any]:
    root.mkdir(parents=True, exist_ok=True)
    reports_dir = root / "reports"
    reports_dir.mkdir(exist_ok=True)
    truth_dir = root / "truth"
    truth_dir.mkdir(exist_ok=True)

    rng = random.Random(seed)
    total_rows = sum(g.n_rows for g in recipes)
    # 均匀挑选非法槽位（仅在非严格零模型配方中注入，避免破坏正交块）。
    invalid_slots: set[int] = set()
    if inject_invalid:
        eligible = [g for g in recipes if g.cls not in ("zero", "extreme_zero")]
        n_bad = max(8, total_rows // 833)
        step = max(1, total_rows // n_bad)
        cur = 7
        while len(invalid_slots) < n_bad and cur < total_rows:
            invalid_slots.add(cur)
            cur += step
    invalid_written = 0

    # 配方表（含配方级原点覆盖）。
    recipes_json = []
    for g in recipes:
        item: dict[str, Any] = {
            "recipe_id": g.recipe_id,
            "name": g.name,
            "target_reading_a_ticks": g.target_a,
            "class": g.cls,
        }
        origins: dict[str, int] = {}
        if g.cls == "extreme_zero":
            origins = {"temperature": BIG_T_ORIGIN,
                       "reading_a": BIG_A_ORIGIN,
                       "reading_b": BIG_B_ORIGIN}
        elif g.cls == "extreme_nonzero":
            origins = {"temperature": EXTREME_NONZERO_A_ORIGIN - 500_000,
                       "reading_a": EXTREME_NONZERO_A_ORIGIN,
                       "reading_b": EXTREME_NONZERO_B_ORIGIN}
        if origins:
            item["origins"] = origins
        recipes_json.append(item)
    with open(root / "recipes.json", "w", encoding="utf-8") as fh:
        json.dump({"recipes": recipes_json}, fh, ensure_ascii=False, indent=2)

    manifest = {
        "name": name,
        "description": "粉末配料本地班报（确定性合成，整数刻度）；真相见 truth/design.json",
        "version": 1,
        "channels": _channel_meta_for(name),
        "recipes_file": "recipes.json",
    }
    with open(root / "dataset.json", "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)

    # 行序号全局递增，按 report -> recipe -> 行 的固定顺序生成（流式写盘）。
    seq = 0
    report_files: list[str] = []
    for r in range(num_reports):
        shift = SHIFT_NAMES[r % 2]
        bid = f"BR-{date}-{r + 1:02d}"
        fname = f"report_{r + 1:02d}_{shift}.csv"
        report_files.append(f"reports/{fname}")
        fpath = reports_dir / fname
        with open(fpath, "w", encoding="utf-8", newline="") as fh:
            writer = csv.writer(fh)
            writer.writerow(HEADER)
            for g in recipes:
                # 每个配方在每份班报中的行数：普通模型尽量均分；正交块
                # 模型必须按整块（4 行）分配，否则截断的块会破坏精确零正交。
                if g.cls in ("zero", "extreme_zero"):
                    n_blocks = g.n_rows // 4
                    block_base, block_rem = divmod(n_blocks, num_reports)
                    cell_n = 4 * (block_base + (1 if r < block_rem else 0))
                else:
                    base, rem = divmod(g.n_rows, num_reports)
                    cell_n = base + (1 if r < rem else 0)
                if g.cls in ("zero", "extreme_zero"):
                    assert cell_n % 4 == 0, (g.recipe_id, r, cell_n)
                    for j in range(cell_n):
                        p = j % 4
                        if seq in invalid_slots:  # 理论上不会发生
                            pass
                        h, t, a, b = _orthogonal_block(g, p, rng, giant=(g.cls == "extreme_zero"))
                        row = [f"TR{seq:08d}", g.recipe_id, shift, bid, _ts(seq),
                               h, t, a, b]
                        writer.writerow(row)
                        seq += 1
                else:
                    direction = "negative" if g.cls == "negative" else "positive"
                    extreme = g.cls == "extreme_nonzero"
                    for j in range(cell_n):
                        if seq in invalid_slots:
                            writer.writerow(_invalid_row(seq, g.recipe_id, bid, shift))
                            invalid_written += 1
                        elif mode in ("const_temp", "case_const_temp"):
                            h, t, a, b = _model_const_temp(g, rng, seq)
                            writer.writerow([f"TR{seq:08d}", g.recipe_id, shift, bid, _ts(seq),
                                             h, t, a, b])
                        else:
                            h, t, a, b = _model_independent(
                                g, rng, seq, direction=direction, extreme=extreme)
                            writer.writerow([f"TR{seq:08d}", g.recipe_id, shift, bid, _ts(seq),
                                             h, t, a, b])
                        seq += 1

    design = {
        "dataset": name,
        "seed": seed,
        "mode": mode,
        "num_reports": num_reports,
        "total_rows_planned": total_rows,
        "rows_written": seq,
        "invalid_rows_injected": invalid_written,
        "report_files": report_files,
        "note": (
            "所有数值列为整数刻度。expected_verdict 是生成结构给出的方向真值；"
            "各指标在本文件记录上的高精度经验真值由 "
            "tools/highprec_reference.py 独立计算到 truth/reference.json。"
        ),
        "recipes": [
            {
                "recipe_id": g.recipe_id,
                "class": g.cls,
                "n_rows": g.n_rows,
                "expected_verdict": _expected_verdicts(g.cls),
                "generative_model": _model_description(g.cls),
            }
            for g in recipes
        ],
    }
    with open(truth_dir / "design.json", "w", encoding="utf-8") as fh:
        json.dump(design, fh, ensure_ascii=False, indent=2)
    return design


def _expected_verdicts(cls: str) -> dict[str, str]:
    if cls in ("positive", "extreme_nonzero"):
        return {
            "scale_pair_after_temperature": "positive",
            "humidity_drop_after_temperature": "positive",
        }
    if cls == "negative":
        return {
            "scale_pair_after_temperature": "negative",
            "humidity_drop_after_temperature": "negative",
        }
    if cls in ("zero", "extreme_zero"):
        return {
            "scale_pair_after_temperature": "undecidable",
            "humidity_drop_after_temperature": "undecidable",
        }
    return {}


def _model_description(cls: str) -> str:
    return {
        "positive": "T 强负载主导两秤；独立共享信号 S 以 +1/+2 负载进入 A/B，剔除 T 后两读数正相关约 0.6，湿度-偏差约 +0.5。",
        "negative": "同正模型但 B 的独立信号负载取反（A:+S, B:-2S, 湿度:+S），剔除 T 后两读数为负相关，湿度-落料偏差(B-A)亦为负。",
        "zero": "4 行正交对比块 u/v 构造：A 残差∝u、B 残差∝v，C 行列式分子严格为 0；原始相关因共同温度负载而很强。",
        "extreme_zero": "同正交块，T/A/B 带 >2^53 的巨大原点且温区仅 4 格；精确零偏相关必须在整数矩下保持。",
        "extreme_nonzero": "巨大原点（>2^53）+ 仅 3 个温级 + 大振幅独立信号，非零偏相关仍需达到百万分之一精度。",
        "const_temp": "温度所有记录严格相同（Ctt=0），温度剔除退化为普通相关；共享信号使两读数与湿度-偏差均为正。",
    }.get(cls, cls)


# ------------------------------------------------------------------ 预设
def build_scenario_recipes(kind: str) -> tuple[list[RecipeSpec], int, bool, int]:
    """返回 (recipes, num_reports, inject_invalid, seed)。"""
    if kind == "case_const_temp":
        recipes = [
            RecipeSpec("R001", 0, "const_temp", 1800, target_a=500_000),
            RecipeSpec("R002", 1, "const_temp", 1800, target_a=520_000),
            RecipeSpec("R003", 2, "const_temp", 1800, target_a=480_000),
            RecipeSpec("R004", 3, "const_temp", 1800, target_a=560_000),
        ]
        return recipes, 2, True, 7133301
    if kind == "case_temp_explains_all":
        # 每配方 500 块 × 4 = 2000 行，分到 2 份班报（每份每配方 1000 行）。
        recipes = [
            RecipeSpec(f"R{ i+1:03d}", i, "zero", 2000, target_a=500_000 + i * 137)
            for i in range(4)
        ]
        return recipes, 2, False, 7133302
    if kind == "case_temp_most_independent":
        recipes = [
            RecipeSpec("R001", 0, "positive", 2400, target_a=500_000),
            RecipeSpec("R002", 1, "positive", 2400, target_a=520_000),
            RecipeSpec("R003", 2, "positive", 2400, target_a=480_000),
            RecipeSpec("R004", 3, "positive", 2400, target_a=560_000),
        ]
        return recipes, 2, True, 7133303
    if kind == "case_negative_signal":
        recipes = [
            RecipeSpec("R001", 0, "negative", 2400, target_a=500_000),
            RecipeSpec("R002", 1, "negative", 2400, target_a=520_000),
            RecipeSpec("R003", 2, "negative", 2400, target_a=480_000),
        ]
        return recipes, 2, True, 7133304
    raise ValueError(f"未知场景: {kind}")


SCENARIO_KINDS = (
    "case_const_temp",
    "case_temp_explains_all",
    "case_temp_most_independent",
    "case_negative_signal",
)


def generate_scenarios(out_root: str | Path) -> list[Path]:
    out_root = Path(out_root)
    written = []
    for kind in SCENARIO_KINDS:
        recipes, reports, inject_bad, seed = build_scenario_recipes(kind)
        design = _write_dataset(
            out_root / kind, name=kind, seed=seed, recipes=recipes,
            num_reports=reports, mode=kind, inject_invalid=inject_bad,
        )
        written.append(out_root / kind)
        print(f"[generate] {kind}: {design['rows_written']} 行, "
              f"{design['invalid_rows_injected']} 非法, {reports} 份班报 -> {out_root / kind}")
    return written


def build_benchmark_recipes(rows: int = 2_000_000, n_recipes: int = 128) -> list[RecipeSpec]:
    assert n_recipes == 128, "本基准按 128 组配方的固定类别布局构造"
    recipes: list[RecipeSpec] = []
    # 64 正 + 32 负 = 96 组，每组 15625。
    for i in range(64):
        recipes.append(RecipeSpec(f"R{i:03d}", i, "positive", 15625,
                                  target_a=400_000 + (i % 40) * 10_000))
    for i in range(64, 96):
        recipes.append(RecipeSpec(f"R{i:03d}", i, "negative", 15625,
                                  target_a=420_000 + (i % 40) * 9_000))
    # 31 个严格零（R096..R126），每组 15624（4 的倍数 = 3906 块）；
    # 其中 R126 为极端原点 + 短温区。
    for i in range(96, 127):
        cls = "extreme_zero" if i == 126 else "zero"
        recipes.append(RecipeSpec(f"R{i:03d}", i, cls, 15624,
                                  target_a=460_000 + (i % 30) * 8_000))
    # R127：极端数值条件下的非零独立信号，15656 行补齐 2,000,000。
    recipes.append(RecipeSpec("R127", 127, "extreme_nonzero", 15656, target_a=0))
    assert sum(g.n_rows for g in recipes) == rows, sum(g.n_rows for g in recipes)
    return recipes


def generate_benchmark(out_dir: str | Path, rows: int = 2_000_000,
                       n_recipes: int = 128, num_reports: int = 16,
                       seed: int = 7133399) -> Path:
    out_dir = Path(out_dir)
    recipes = build_benchmark_recipes(rows, n_recipes)
    design = _write_dataset(
        out_dir, name="benchmark_2m_128recipes", seed=seed, recipes=recipes,
        num_reports=num_reports, mode="benchmark", inject_invalid=True,
        date="20260101",
    )
    print(f"[generate] benchmark: {design['rows_written']} 行, "
          f"{design['invalid_rows_injected']} 非法, {len(recipes)} 配方, "
          f"{num_reports} 份班报 -> {out_dir}")
    return out_dir


def generate_all(data_root: str | Path) -> None:
    data_root = Path(data_root)
    generate_scenarios(data_root / "scenarios")
    generate_benchmark(data_root / "benchmark_2m")
