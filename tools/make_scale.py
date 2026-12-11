#!/usr/bin/env python3
"""make_scale.py —— 生成题目要求的 4 卷规模样片。

规模（严格对齐要求）：
  4 卷 × 每卷 3 色版 × 每版 8192×1024 灰度；
  每版 600 个 64×64 色标（570 个网格色标 + 30 个四边贴边色标），
  全数据集 4×3×600 = 7200 个色标，搜索范围横纵各 ±8（17×17=289 候选）。

场景保留（manifest 的 tag/expected 与 reports 可统计）：
  clean       干净有效匹配（真实偏移在 ±5 内）；
  duplicate   条带校样两份平移 8px 副本 -> 严格并列 ambiguous；
  occluded    接缝/漏拍矩形遮掉约 10/64 -> unique 但 V<T（遮挡可见统计保留）；
  lost        大失效区盖住约 48/64 -> 所有候选不过 3/4 门槛 -> no_valid；
  edge_*      左/右/上/下贴边截断 -> unique，最佳偏移即被切方向的负/正偏移。
另外每版在不接触任何色标搜索窗的页边留白带里放若干整高接缝/整宽漏拍条记录。
R4 按“从相反一边读入”生成：先造正向场景并标注 paper 期望，再把图像、失效掩码、
校样、预计坐标整体镜像落盘，manifest orientation=rtl，expected 仍为纸面方向。

每个色标的 expected 由 ref/numpy_ref.py 独立暴力参考算出并写入 manifest，
tools/run_benchmark.py 会用 C++ 结果与它逐个比对。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from synth_common import (  # noqa: E402
    BG_GRAY, PW, PH, dump_manifest, expected_offset_set, label_expected,
    make_band_proof, make_random_proof, paint_rect_failure, rng_for,
    stamp_mark, write_plate_files,
)

DATA = Path(__file__).resolve().parents[1] / "data" / "scale"

W, H = 8192, 1024
PLATES_PER_ROLL = 3
MARKS_PER_PLATE = 600
GRID_COLS, GRID_ROWS = 95, 6          # 570 网格 + 30 贴边 = 600
GX0, GX_PITCH = 96, 80                # 网格 x：96 + 80c（read 包络落在 80 宽 cell 内）
GY0, GY_PITCH = 112, 128              # 网格 y：112 + 128r
RADIUS = 8
ROLL_IDS = ["R1", "R2", "R3", "R4"]
THRESHOLDS = [128, 124, 132, 128]
MIRRORED_ROLLS = {"R4"}

# 30 个贴边标记的布局（与网格搜索包络在轴向不重叠，避免跨标记戳印干扰）
LEFT_YS = [40 + 120 * k for k in range(8)]          # 8 个左边
RIGHT_YS = list(LEFT_YS)                             # 8 个右边
TOP_XS = [120 + 110 * k for k in range(7)]          # 7 个上边
BOTTOM_XS = list(TOP_XS)                             # 7 个下边


def add_margin_bands(img, inv, seed):
    """页边留白区里的整高接缝与整宽漏拍条（不与任何色标候选窗相交）。"""
    rng = rng_for(seed)
    records = []
    # 右侧留白 x∈[8096,8192)：两条整高竖接缝
    records.append(paint_rect_failure(img, inv, 8096, 0, 8102, H,
                                       color=252, rng=rng))
    records.append(paint_rect_failure(img, inv, 8112, 0, 8117, H,
                                       color=235, rng=rng))
    # 顶部/底部 y 空隙：两条整宽横向漏拍条
    records.append(paint_rect_failure(img, inv, 0, 84, W, 92,
                                       color=10, rng=rng))
    records.append(paint_rect_failure(img, inv, 0, 932, W, 940,
                                       color=18, rng=rng))
    return records


def build_grid_marks(img, inv, threshold, roll_i, plate_i):
    """570 个网格色标，按确定性概率分配场景。返回 specs 与 proofs（同序）。"""
    cat = rng_for(90000 + roll_i * 1000 + plate_i * 100)
    specs, proofs = [], []
    mid = 0
    for s in range(GRID_COLS * GRID_ROWS):
        c, r = s % GRID_COLS, s // GRID_COLS
        gx = GX0 + c * GX_PITCH
        gy = GY0 + r * GY_PITCH
        u = cat.random()
        seed = 100000 + roll_i * 100000 + plate_i * 10000 + s

        if u < 0.72:
            tag = "clean"
            p = make_random_proof(rng_for(seed), check_prob=0.55)
            tr = rng_for(seed + 1)
            tx = int(tr.integers(-5, 6))
            ty = int(tr.integers(-5, 6))
            stamp_mark(img, p, gx + tx, gy + ty, rng_for(seed + 2))
            x, y = gx, gy
            exp = label_expected(img, inv, threshold, mid + 1, x, y, RADIUS, p)
            assert exp["status"] == "unique" and expected_offset_set(exp) == [(tx, ty)], \
                (tag, mid, exp, (tx, ty))
            injection = {"true_offset": [tx, ty]}

        elif u < 0.85:
            tag = "duplicate"
            p = make_band_proof(rng_for(seed))
            a = int(cat.integers(-8, 1))   # 副本偏移 (a,0) 与 (a+8,0)
            stamp_mark(img, p, gx + a, gy, rng_for(seed + 1))
            stamp_mark(img, p, gx + a + 8, gy, rng_for(seed + 2))
            x, y = gx, gy
            exp = label_expected(img, inv, threshold, mid + 1, x, y, RADIUS, p)
            want = sorted([(a, 0), (a + 8, 0)])
            got = sorted(expected_offset_set(exp))
            assert exp["status"] == "ambiguous" and got == want, (tag, mid, got, want)
            injection = {"copies": [[a, 0], [a + 8, 0]], "split": 8}

        elif u < 0.93:
            tag = "occluded"
            p = make_random_proof(rng_for(seed), check_prob=0.55)
            tr = rng_for(seed + 1)
            tx = int(tr.integers(-3, 4))
            ty = int(tr.integers(-3, 4))
            stamp_mark(img, p, gx + tx, gy + ty, rng_for(seed + 2))
            vertical = cat.random() < 0.5
            w = 10
            k = int(cat.integers(38, 52))   # 遮校样列/行 [k, k+w)
            if vertical:
                x0 = gx + tx + k
                rec = paint_rect_failure(img, inv, x0 - 1, gy + ty - 2,
                                         x0 + w + 1, gy + ty + PH + 2,
                                         color=int(cat.integers(220, 256)),
                                         rng=rng_for(seed + 3))
                kind = "seam_vertical"
            else:
                y0 = gy + ty + k
                rec = paint_rect_failure(img, inv, gx + tx - 2, y0 - 1,
                                         gx + tx + PW + 2, y0 + w + 1,
                                         color=int(cat.integers(0, 40)),
                                         rng=rng_for(seed + 3))
                kind = "missed_strip_horizontal"
            x, y = gx, gy
            exp = label_expected(img, inv, threshold, mid + 1, x, y, RADIUS, p)
            assert exp["status"] == "unique" and expected_offset_set(exp) == [(tx, ty)], \
                (tag, mid, exp, (tx, ty))
            assert exp["best"][0]["valid"] < exp["total_checked"], (tag, mid, exp)
            injection = {"true_offset": [tx, ty], "failure": rec, "kind": kind}

        else:
            tag = "lost"
            p = make_random_proof(rng_for(seed), check_prob=0.55)
            tr = rng_for(seed + 1)
            tx = int(tr.integers(-5, 6))
            ty = int(tr.integers(-5, 6))
            stamp_mark(img, p, gx + tx, gy + ty, rng_for(seed + 2))
            # 大失效区盖住校样约 48 列（[8,56)），任何 ±8 候选的可见比例都 < 3/4。
            rec = paint_rect_failure(img, inv,
                                     gx + tx + 8, gy + ty - 4,
                                     gx + tx + 56, gy + ty + PH + 4,
                                     color=0, rng=rng_for(seed + 3))
            x, y = gx, gy
            exp = label_expected(img, inv, threshold, mid + 1, x, y, RADIUS, p)
            assert exp["status"] == "no_valid", (tag, mid, exp)
            injection = {"failure": rec, "kind": "heavy_occlusion"}

        mid += 1
        specs.append({
            "mark_id": mid, "x": int(x), "y": int(y), "radius": RADIUS,
            "tag": tag, "injection": injection, "expected": exp,
        })
        proofs.append(p)
    return specs, proofs


def add_border_marks(img, inv, threshold, roll_i, plate_i):
    """30 个贴边截断色标，返回 specs/proofs（mark_id 从 571 开始由调用方编号）。"""
    specs, proofs = [], []
    cases = []
    for k, y in enumerate(LEFT_YS):
        cases.append(("edge_left", 0, y, -int(rng_for(roll_i * 10 + plate_i * 3 + k)
                                                 .integers(2, 8)), 0))
    for k, y in enumerate(RIGHT_YS):
        cases.append(("edge_right", W - PW, y,
                      int(rng_for(roll_i * 10 + plate_i * 3 + 100 + k).integers(2, 8)), 0))
    for k, x in enumerate(TOP_XS):
        cases.append(("edge_top", x, 0,
                      int(rng_for(roll_i * 10 + plate_i * 3 + 200 + k).integers(-2, 3)),
                      -int(rng_for(roll_i * 10 + plate_i * 3 + 200 + k).integers(2, 8))))
    for k, x in enumerate(BOTTOM_XS):
        cases.append(("edge_bottom", x, H - PH,
                      int(rng_for(roll_i * 10 + plate_i * 3 + 300 + k).integers(-2, 3)),
                      int(rng_for(roll_i * 10 + plate_i * 3 + 300 + k).integers(2, 8))))

    for j, (tag, x, y, tx, ty) in enumerate(cases):
        seed = 200000 + roll_i * 100000 + plate_i * 10000 + j
        p = make_random_proof(rng_for(seed), check_prob=0.6)
        stamp_mark(img, p, x + tx, y + ty, rng_for(seed + 1))
        exp = label_expected(img, inv, threshold, 0, x, y, RADIUS, p)
        want = (tx, ty)
        assert exp["status"] == "unique" and expected_offset_set(exp) == [want], \
            (tag, exp["status"], expected_offset_set(exp), want)
        assert exp["best"][0]["valid"] < exp["total_checked"], (tag, exp)
        specs.append({
            "mark_id": 0,  # 由调用方填真实编号
            "x": int(x), "y": int(y), "radius": RADIUS,
            "tag": tag,
            "injection": {"true_offset": [tx, ty], "clipped_side": tag.replace("edge_", "")},
            "expected": exp,
        })
        proofs.append(p)
    return specs, proofs


def build_roll(roll_i: int) -> dict:
    roll_id = ROLL_IDS[roll_i]
    threshold = THRESHOLDS[roll_i]
    roll_dir = DATA / roll_id
    roll_dir.mkdir(parents=True, exist_ok=True)
    plate_specs = []

    for plate_i in range(PLATES_PER_ROLL):
        t_start = time.perf_counter()
        rng_bg = rng_for(300000 + roll_i * 100 + plate_i)
        img = np.full((H, W), BG_GRAY, dtype=np.uint8)
        img += rng_bg.integers(-3, 4, size=(H, W)).astype(np.int16).clip(0, 255).astype(np.uint8)
        inv = np.zeros((H, W), dtype=np.uint8)
        margin_records = add_margin_bands(img, inv, 400000 + roll_i * 100 + plate_i)

        grid_specs, grid_proofs = build_grid_marks(img, inv, threshold, roll_i, plate_i)
        border_specs, border_proofs = add_border_marks(img, inv, threshold, roll_i, plate_i)

        all_specs = grid_specs + border_specs
        all_proofs = grid_proofs + border_proofs
        assert len(all_specs) == MARKS_PER_PLATE
        for idx, sp in enumerate(all_specs, start=1):
            sp["mark_id"] = idx  # 每版内 1..600

        orientation = "rtl" if roll_id in MIRRORED_ROLLS else "ltr"
        write_img, write_inv, write_proofs = img, inv, all_proofs
        write_specs = all_specs
        if orientation == "rtl":
            # 反向读入：所有数据跟着镜像；expected 保留纸面方向（paper）。
            write_img = np.ascontiguousarray(img[:, ::-1])
            write_inv = np.ascontiguousarray(inv[:, ::-1])
            write_proofs = [np.ascontiguousarray(p[:, ::-1]) for p in all_proofs]
            write_specs = []
            for sp in all_specs:
                sp_m = dict(sp)
                ph, pw = all_proofs[sp["mark_id"] - 1].shape
                sp_m["x"] = W - sp["x"] - pw
                sp_m["y"] = sp["y"]
                sp_m["orientation_note"] = "stored in mirrored read orientation; expected is paper orientation"
                write_specs.append(sp_m)

        files = write_plate_files(roll_dir, plate_i, write_img, write_inv, write_proofs)
        # 清单路径相对 manifest 根（data/scale/），带上卷目录前缀。
        prefixed = {k: f"{roll_id}/{v}" for k, v in files.items()}
        plate_specs.append({
            "plate": plate_i, **prefixed,
            "failure_records": margin_records,
            "marks": write_specs,
        })
        print(f"  {roll_id} plate {plate_i}: 600 marks labeled+written "
              f"({time.perf_counter() - t_start:.1f}s)", flush=True)

    return {
        "roll_id": roll_id, "threshold": threshold,
        "width": W, "height": H, "orientation": orientation,
        "plates": plate_specs,
    }


def main() -> int:
    t0 = time.perf_counter()
    DATA.mkdir(parents=True, exist_ok=True)
    rolls = []
    for roll_i in range(len(ROLL_IDS)):
        print(f"building {ROLL_IDS[roll_i]} (threshold={THRESHOLDS[roll_i]}) ...", flush=True)
        rolls.append(build_roll(roll_i))

    manifest = {
        "dataset": "scale_registration",
        "generated_by": "tools/make_scale.py",
        "spec": {
            "rolls": 4, "plates_per_roll": PLATES_PER_ROLL,
            "plate_width": W, "plate_height": H,
            "proof_width": PW, "proof_height": PH,
            "marks_per_plate": MARKS_PER_PLATE,
            "total_marks": len(ROLL_IDS) * PLATES_PER_ROLL * MARKS_PER_PLATE,
            "search_radius_x": RADIUS, "search_radius_y": RADIUS,
            "coordinate_convention": "expected (x,y) = proof top-left; candidate at (x+dx,y+dy)",
            "dark_rule": "scan gray < roll threshold => dark",
            "valid_rule": "4*V >= 3*T; missed/seam/out-of-image pixels are excluded, never light",
            "tie_rule": "max M/V by exact rational; all ties kept; >=2 ties => ambiguous; "
                        "no eligible candidate => no_valid",
        },
        "rolls": rolls,
    }
    dump_manifest(DATA / "manifest.json", manifest)

    # 覆盖统计（按 manifest 里的独立期望）
    tags: dict[str, int] = {}
    statuses: dict[str, int] = {}
    reduced_visible = 0
    ambiguous = 0
    no_valid = 0
    for roll in rolls:
        for plate in roll["plates"]:
            for m in plate["marks"]:
                tags[m["tag"]] = tags.get(m["tag"], 0) + 1
                st = m["expected"]["status"]
                statuses[st] = statuses.get(st, 0) + 1
                if st == "ambiguous":
                    ambiguous += 1
                if st == "no_valid":
                    no_valid += 1
                if m["expected"]["best"] and m["expected"]["best"][0]["valid"] < m["expected"]["total_checked"]:
                    reduced_visible += 1
    print("\nscale dataset complete")
    print(f"  total marks: {manifest['spec']['total_marks']}")
    print(f"  tags: {tags}")
    print(f"  expected statuses: {statuses}")
    print(f"  marks with reduced visible pixel counts: {reduced_visible}")
    print(f"  ambiguous (duplicate ties): {ambiguous}; no_valid: {no_valid}")
    print(f"  elapsed generation+labeling: {time.perf_counter() - t0:.1f}s")
    print(f"  manifest: {DATA / 'manifest.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
