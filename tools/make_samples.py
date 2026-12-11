#!/usr/bin/env python3
"""make_samples.py —— 生成题目要求的四组可独立核对小样。

输出到 samples/：
  ghost_side_by_side/  重影并列：同一校样两份平移 8px 的副本都在 ±8 范围内，
                       两个位置严格并列 -> ambiguous，全部最佳候选写入 manifest；
  edge_clip/           贴边截断：左/上/右三边印记被图边切掉，越界像素不计有效；
  seam_occlusion/      接缝/漏拍遮掉一部分：局部失效带 + 一个全遮无有效位置；
  flip_roll/           翻卷：canonical/ 与 mirrored/ 是同一卷的两种读入方向，
                       图像、失效、校样、坐标全部镜像，可逐候选比对。

每组 manifest 都带由独立 NumPy 参考算出的 expected；tools/verify_samples.py
会再跑一遍 NumPy 参考并与 C++ 结果逐字段比对。
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from synth_common import (  # noqa: E402
    BG_GRAY, PW, PH, dump_manifest, expected_offset_set, label_expected,
    make_band_proof, make_random_proof, paint_rect_failure, rng_for,
    stamp_mark, write_plate_files,
)

SAMPLES = Path(__file__).resolve().parents[1] / "samples"


def _new_canvas(W: int, H: int, seed: int, bg: int = BG_GRAY):
    rng = rng_for(seed)
    img = np.full((H, W), bg, dtype=np.uint8)
    # 轻微背景纹理（仍远浅于所有分界值），让合成图更像扫描件。
    img += rng.integers(-3, 4, size=(H, W), dtype=np.int16).clip(0, 255).astype(np.uint8)
    inv = np.zeros((H, W), dtype=np.uint8)
    return img, inv, rng


def _mark_spec(mid, x, y, radius, proof, img, inv, threshold, tag,
               note="", expected_override=None):
    exp = expected_override or label_expected(img, inv, threshold, mid,
                                              x, y, radius, proof)
    spec = {
        "mark_id": mid, "x": int(x), "y": int(y), "radius": int(radius),
        "tag": tag, "note": note, "expected": exp,
    }
    return spec, exp


def case_ghost() -> None:
    """重影并列 + 一个干净对照色标。"""
    name = "ghost_side_by_side"
    d = SAMPLES / name
    W, H, thr = 320, 160, 128
    img, inv, rng = _new_canvas(W, H, 101)

    # 色标 1：条带校样，两份副本相差 8px，预计位置取 A（偏移 0 与 +8 都在 ±8 内）。
    p_ghost = make_band_proof(rng_for(201))
    E_x, E_y, R = 96, 48, 8
    stamp_mark(img, p_ghost, E_x, E_y, rng_for(202))
    stamp_mark(img, p_ghost, E_x + 8, E_y, rng_for(203))
    m1, e1 = _mark_spec(1, E_x, E_y, R, p_ghost, img, inv, thr,
                        "ghost_duplicate",
                        "两份相同条带印记平移 8px 并列；期望两个最佳位置 (0,0)/(8,0)")
    assert e1["status"] == "ambiguous", e1
    assert expected_offset_set(e1) == [(0, 0), (8, 0)], expected_offset_set(e1)

    # 色标 2：普通随机校样，真实偏移 (2,-3)，无重复。
    p_clean = make_random_proof(rng_for(204), check_prob=0.6)
    cx, cy = 210, 48
    tx, ty = 2, -3
    stamp_mark(img, p_clean, cx + tx, cy + ty, rng_for(205))
    m2, e2 = _mark_spec(2, cx, cy, R, p_clean, img, inv, thr,
                        "clean_control", "无重复的干净对照，期望唯一 (2,-3)")
    assert e2["status"] == "unique" and expected_offset_set(e2) == [(2, -3)], e2

    files = write_plate_files(d, 0, img, inv, [p_ghost, p_clean])
    manifest = {
        "dataset": "sample", "case": name,
        "title": "重影并列：搜索范围内两个同样好的重复印记",
        "proof_w": PW, "proof_h": PH,
        "rolls": [{
            "roll_id": "S-GHOST", "threshold": thr,
            "width": W, "height": H, "orientation": "ltr",
            "failure_records": [],
            "plates": [{"plate": 0, **files, "marks": [m1, m2]}],
        }],
    }
    dump_manifest(d / "manifest.json", manifest)
    print(f"[ok] {name}: ghost best={expected_offset_set(e1)}, control={expected_offset_set(e2)}")


def case_edge() -> None:
    """贴边截断：左、上、右三边各一个被图边切掉的印记。"""
    name = "edge_clip"
    d = SAMPLES / name
    W, H, thr = 256, 160, 128
    img, inv, _ = _new_canvas(W, H, 301)
    marks = []

    # 左边缘：预计 x=0，真实左上角 x=-6（左 6 列在图外）。
    p_l = make_random_proof(rng_for(311), 0.6)
    stamp_mark(img, p_l, -6, 30, rng_for(312))
    m, e = _mark_spec(1, 0, 30, 8, p_l, img, inv, thr,
                      "edge_left_clip", "左边 6 列超出图边，越界像素不计有效")
    assert e["status"] == "unique" and expected_offset_set(e) == [(-6, 0)], e
    assert e["best"][0]["valid"] < e["total_checked"]
    marks.append(m)

    # 上边缘：预计 y=0，真实 y=-5。
    p_t = make_random_proof(rng_for(321), 0.6)
    stamp_mark(img, p_t, 60, -5, rng_for(322))
    m, e = _mark_spec(2, 60, 0, 8, p_t, img, inv, thr,
                      "edge_top_clip", "上边 5 行超出图边")
    assert e["status"] == "unique" and expected_offset_set(e) == [(0, -5)], e
    assert e["best"][0]["valid"] < e["total_checked"]
    marks.append(m)

    # 右边缘：预计 x=W-64=192，真实偏移 +6 -> 右 5 列超出（198+64=262>256）。
    p_r = make_random_proof(rng_for(331), 0.6)
    stamp_mark(img, p_r, W - 64 + 6, 80, rng_for(332))
    m, e = _mark_spec(3, W - 64, 80, 8, p_r, img, inv, thr,
                      "edge_right_clip", "右边 5 列超出图边")
    assert e["status"] == "unique" and expected_offset_set(e) == [(6, 0)], e
    assert e["best"][0]["valid"] < e["total_checked"]
    marks.append(m)

    files = write_plate_files(d, 0, img, inv, [p_l, p_t, p_r])
    manifest = {
        "dataset": "sample", "case": name,
        "title": "贴边截断：图边外像素既不核对也不当浅色",
        "proof_w": PW, "proof_h": PH,
        "rolls": [{
            "roll_id": "S-EDGE", "threshold": thr,
            "width": W, "height": H, "orientation": "ltr",
            "failure_records": [],
            "plates": [{"plate": 0, **files, "marks": marks}],
        }],
    }
    dump_manifest(d / "manifest.json", manifest)
    print(f"[ok] {name}: offsets={[expected_offset_set(m['expected']) for m in marks]}")


def case_seam() -> None:
    """接缝遮一部分 / 漏拍条带遮一部分 / 整块失效导致无有效位置。"""
    name = "seam_occlusion"
    d = SAMPLES / name
    W, H, thr = 320, 220, 128
    img, inv, rng = _new_canvas(W, H, 401)
    records = []
    marks = []

    # 色标 1：干净印记 + 竖向接缝带遮住校样最右约 12 列。
    p1 = make_random_proof(rng_for(411), 0.6)
    x1, y1 = 60, 30
    stamp_mark(img, p1, x1, y1, rng_for(412))
    sx = x1 + 52
    records.append(paint_rect_failure(img, inv, sx, y1 - 2, sx + 12, y1 + PH + 2,
                                      color=250, rng=rng_for(413)))
    m1, e1 = _mark_spec(1, x1, y1, 8, p1, img, inv, thr,
                        "seam_partial", "竖向接缝遮掉约 12/64 列，剩余像素全对上")
    assert e1["status"] == "unique" and expected_offset_set(e1) == [(0, 0)], e1
    assert e1["best"][0]["valid"] < e1["total_checked"]
    assert e1["best"][0]["matches"] == e1["best"][0]["valid"]
    marks.append(m1)

    # 色标 2：横向漏拍条带遮住校样约 12 行（局部矩形条带）。
    p2 = make_random_proof(rng_for(421), 0.6)
    x2, y2 = 180, 30
    stamp_mark(img, p2, x2, y2, rng_for(422))
    sy = y2 + 40
    records.append(paint_rect_failure(img, inv, x2 - 6, sy, x2 + PW + 6, sy + 12,
                                      color=12, rng=rng_for(423)))
    m2, e2 = _mark_spec(2, x2, y2, 8, p2, img, inv, thr,
                        "missed_strip_partial", "横向漏拍条带遮掉约 12/64 行")
    assert e2["status"] == "unique" and expected_offset_set(e2) == [(0, 0)], e2
    assert e2["best"][0]["valid"] < e2["total_checked"]
    assert e2["best"][0]["matches"] == e2["best"][0]["valid"]
    marks.append(m2)

    # 色标 3：整个候选窗口被接缝/失效区盖住 -> 没有有效位置（单独报告）。
    p3 = make_random_proof(rng_for(431), 0.6)
    x3, y3 = 60, 150
    stamp_mark(img, p3, x3, y3, rng_for(432))
    records.append(paint_rect_failure(img, inv, x3 - 12, y3 - 8,
                                     x3 + PW + 12, y3 + PH + 8,
                                     color=0, rng=rng_for(433)))
    m3, e3 = _mark_spec(3, x3, y3, 2, p3, img, inv, thr,
                        "fully_occluded", "整窗失效，任何候选有效像素都不足 3/4")
    assert e3["status"] == "no_valid", e3
    assert e3["best"] == []
    marks.append(m3)

    files = write_plate_files(d, 0, img, inv, [p1, p2, p3])
    manifest = {
        "dataset": "sample", "case": name,
        "title": "接缝与漏拍遮罩：失效像素不算浅色；全遮时单独报无有效位置",
        "proof_w": PW, "proof_h": PH,
        "rolls": [{
            "roll_id": "S-SEAM", "threshold": thr,
            "width": W, "height": H, "orientation": "ltr",
            "failure_records": records,
            "plates": [{"plate": 0, **files, "marks": marks}],
        }],
    }
    dump_manifest(d / "manifest.json", manifest)
    print(f"[ok] {name}: partial V<T marks + no_valid mark id=3")


def case_flip() -> None:
    """同一卷的正向 / 反向读入两份数据，全部候选必须镜像对应。"""
    name = "flip_roll"
    base = SAMPLES / name
    W, H, thr = 360, 220, 128
    img, inv, _ = _new_canvas(W, H, 501)
    canon_proofs = []
    canon_marks = []  # (spec dict inputs: mid,x,y,radius,proof,tag,note)

    # f1 干净，带真实偏移 (3,-2)
    p1 = make_random_proof(rng_for(511), 0.6)
    x1, y1, r1 = 70, 40, 8
    stamp_mark(img, p1, x1 + 3, y1 - 2, rng_for(512))
    canon_proofs.append(p1)
    canon_marks.append((1, x1, y1, r1, p1, "flip_clean", "镜像后偏移应变为 (-3,+2)"))

    # f2 重影并列（两个候选）
    p2 = make_band_proof(rng_for(521))
    x2, y2, r2 = 170, 70, 8
    stamp_mark(img, p2, x2, y2, rng_for(522))
    stamp_mark(img, p2, x2 + 8, y2, rng_for(523))
    canon_proofs.append(p2)
    canon_marks.append((2, x2, y2, r2, p2, "flip_ghost",
                        "镜像后并列对应为 (0,0)/(-8,0)"))

    # f3 接缝局部遮挡
    p3 = make_random_proof(rng_for(531), 0.6)
    x3, y3, r3 = 70, 150, 8
    stamp_mark(img, p3, x3, y3, rng_for(532))
    paint_rect_failure(img, inv, x3 + 46, y3 - 2, x3 + 58, y3 + PH + 2,
                       color=248, rng=rng_for(533))
    canon_proofs.append(p3)
    canon_marks.append((3, x3, y3, r3, p3, "flip_seam", "镜像后统计不变、偏移取反"))

    # ---- 正向清单 ----
    cdir = base / "canonical"
    c_specs = []
    for mid, x, y, r, p, tag, note in canon_marks:
        spec, exp = _mark_spec(mid, x, y, r, p, img, inv, thr, tag, note)
        c_specs.append(spec)
    c_files = write_plate_files(cdir, 0, img, inv, canon_proofs)
    c_manifest = {
        "dataset": "sample", "case": f"{name}/canonical",
        "title": "翻卷核对：纸面正向读入",
        "proof_w": PW, "proof_h": PH,
        "rolls": [{
            "roll_id": "S-FLIP", "threshold": thr,
            "width": W, "height": H, "orientation": "ltr",
            "failure_records": [],
            "plates": [{"plate": 0, **c_files, "marks": c_specs}],
        }],
    }
    dump_manifest(cdir / "manifest.json", c_manifest)

    # ---- 反向读入：图像/失效水平镜像；校样水平镜像；预计 x' = W - x - 64 ----
    m_img = np.ascontiguousarray(img[:, ::-1])
    m_inv = np.ascontiguousarray(inv[:, ::-1])
    m_proofs = [np.ascontiguousarray(p[:, ::-1]) for p in canon_proofs]
    m_specs = []
    for (mid, x, y, r, p, tag, note), mp in zip(canon_marks, m_proofs):
        mx = W - x - PW
        # 期望按“反向读入坐标系”用独立参考重算（verify 脚本还会做镜像映射比对）。
        spec, exp = _mark_spec(mid, mx, y, r, mp, m_img, m_inv, thr,
                               tag + "_rtl", note + "（反向读入坐标）")
        m_specs.append(spec)
    mdir = base / "mirrored"
    m_files = write_plate_files(mdir, 0, m_img, m_inv, m_proofs)
    m_manifest = {
        "dataset": "sample", "case": f"{name}/mirrored",
        "title": "翻卷核对：从相反一边读入（全部数据已镜像）",
        "proof_w": PW, "proof_h": PH,
        "rolls": [{
            "roll_id": "S-FLIP", "threshold": thr,
            "width": W, "height": H, "orientation": "rtl",
            "failure_records": [],
            "plates": [{"plate": 0, **m_files, "marks": m_specs}],
        }],
    }
    dump_manifest(mdir / "manifest.json", m_manifest)

    print("[ok] flip_roll: canonical + mirrored manifests written")
    for spec in c_specs:
        print(f"     canonical mark {spec['mark_id']}: "
              f"{spec['expected']['status']} {expected_offset_set(spec['expected'])}")
    for spec in m_specs:
        print(f"     mirrored  mark {spec['mark_id']}: "
              f"{spec['expected']['status']} {expected_offset_set(spec['expected'])}")


def main() -> int:
    SAMPLES.mkdir(parents=True, exist_ok=True)
    case_ghost()
    case_edge()
    case_seam()
    case_flip()

    index = {
        "dataset": "samples",
        "description": "套准核对小样：重影并列/贴边截断/接缝遮挡/翻卷",
        "cases": [
            {"dir": "ghost_side_by_side", "manifest": "ghost_side_by_side/manifest.json",
             "scenario": "重影并列，两个并列最佳候选"},
            {"dir": "edge_clip", "manifest": "edge_clip/manifest.json",
             "scenario": "左/上/右贴边截断，越界像素不算有效"},
            {"dir": "seam_occlusion", "manifest": "seam_occlusion/manifest.json",
             "scenario": "接缝/漏拍局部遮挡 + 整遮无有效位置"},
            {"dir": "flip_roll/canonical", "manifest": "flip_roll/canonical/manifest.json",
             "scenario": "翻卷正向读入"},
            {"dir": "flip_roll/mirrored", "manifest": "flip_roll/mirrored/manifest.json",
             "scenario": "翻卷反向读入，候选镜像后与正向完全对应"},
        ],
        "verify": "python3 tools/verify_samples.py",
    }
    dump_manifest(SAMPLES / "index.json", index)
    print(f"\n全部小样已写入 {SAMPLES}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
