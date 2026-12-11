"""synth_common.py —— 本地合成样片的公共构造工具（确定性随机）。

所有样片都是本地合成：灰度扫描图 + 失效掩码 + 三元校样（0 不核对/1 深/2 浅）。
深浅取值与各卷 threshold 之间留足裕量，避免噪声造成分类歧义；
真正的“难”来自重复印记、遮挡、贴边和镜像，而不是阈值抖动。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "ref"))

from numpy_ref import evaluate_mark_ref  # noqa: E402

PW = PH = 64
BG_GRAY = 190
DARK_VALUE = 40      # 远低于所有登记分界值（124..128）
LIGHT_VALUE = 215    # 远高于所有登记分界值


def rng_for(*parts: int) -> np.random.Generator:
    """由若干整数拼出稳定的 32 位种子，保证同一份数据可逐字节复现。"""
    seed = 0x9E3779B9
    for p in parts:
        seed ^= (int(p) + 0x9E3779B9 + (seed << 6) + (seed >> 2)) & 0xFFFFFFFF
    return np.random.default_rng(seed & 0xFFFFFFFF)


def make_random_proof(rng: np.random.Generator,
                      check_prob: float = 0.55) -> np.ndarray:
    """随机三元校样：约 check_prob 像素参与核对，深浅各半。"""
    u = rng.random((PH, PW))
    shade = rng.integers(0, 2, size=(PH, PW))  # 0 -> 深(1), 1 -> 浅(2)
    proof = np.zeros((PH, PW), dtype=np.uint8)
    checked = u < check_prob
    proof[checked & (shade == 0)] = 1
    proof[checked & (shade == 1)] = 2
    return proof


def make_band_proof(rng: np.random.Generator) -> np.ndarray:
    """条带结构校样：仅在每 16 列的前 8 列上放随机深浅特征。

    该支撑集 C 满足 C 与 C+8 不相交，因此同一校样的两份副本平移 8 px
    时，各自的戳印像素互不覆盖，两个对齐位置可以形成严格并列。
    """
    proof = np.zeros((PH, PW), dtype=np.uint8)
    cols = []
    for base in range(0, PW, 16):
        cols.extend(range(base, base + 8))
    cols = np.asarray(cols, dtype=np.int64)
    shades = rng.integers(1, 3, size=(PH, cols.size)).astype(np.uint8)
    proof[:, cols] = shades
    return proof


def stamp_mark(img: np.ndarray, proof: np.ndarray, x: int, y: int,
               rng: np.random.Generator | None = None) -> None:
    """把校样中待核对像素盖印到扫描图（只写 0/1/2 位，不动背景）。

    深像素落在 28..57，浅像素落在 205..235；允许越界（贴边场景），
    越界部分自然不写入，由调用方的坐标/掩码语义处理。
    """
    H, W = img.shape
    ph, pw = proof.shape
    py, px = np.nonzero(proof != 0)
    vals = proof[py, px]
    xs = x + px
    ys = y + py
    inb = (xs >= 0) & (xs < W) & (ys >= 0) & (ys < H)
    xs, ys, vals = xs[inb], ys[inb], vals[inb]
    if rng is not None:
        noise_d = rng.integers(-12, 18, size=vals.size)
        noise_l = rng.integers(-12, 18, size=vals.size)
        dark_v = np.clip(DARK_VALUE + noise_d, 20, 70).astype(np.uint8)
        light_v = np.clip(LIGHT_VALUE + noise_l, 195, 245).astype(np.uint8)
        out = np.where(vals == 1, dark_v, light_v).astype(np.uint8)
    else:
        out = np.where(vals == 1, DARK_VALUE, LIGHT_VALUE).astype(np.uint8)
    img[ys, xs] = out


def paint_rect_failure(img: np.ndarray, inv: np.ndarray,
                       x0: int, y0: int, x1: int, y1: int,
                       color: int = 245, rng: np.random.Generator | None = None) -> dict:
    """登记一块矩形失效区域（接缝/漏拍条带），同步写图与失效掩码。

    坐标自动裁剪到图内；返回可写入 manifest 的 failure_records 记录。
    """
    H, W = img.shape
    cx0, cy0 = max(0, int(x0)), max(0, int(y0))
    cx1, cy1 = min(W, int(x1)), min(H, int(y1))
    if cx1 > cx0 and cy1 > cy0:
        inv[cy0:cy1, cx0:cx1] = 1
        if rng is not None:
            patch = rng.integers(max(0, color - 18), min(256, color + 12),
                                 size=(cy1 - cy0, cx1 - cx0), dtype=np.uint8)
            img[cy0:cy1, cx0:cx1] = patch
        else:
            img[cy0:cy1, cx0:cx1] = np.uint8(color)
    return {"type": "rect_failure", "x0": int(x0), "y0": int(y0),
            "x1": int(x1), "y1": int(y1)}


def label_expected(img: np.ndarray, inv: np.ndarray | None, threshold: int,
                   mark_id: int, x: int, y: int, radius: int,
                   proof: np.ndarray) -> dict:
    """用独立 NumPy 参考计算期望结果，序列化为 manifest 里的 expected。"""
    res = evaluate_mark_ref(img, inv, threshold, mark_id, x, y, radius, proof)
    return {
        "status": res.status,
        "total_checked": res.total_checked,
        "valid_candidate_count": res.valid_candidate_count,
        "best": [
            {"dx": c.dx, "dy": c.dy, "valid": c.valid, "matches": c.matches,
             "ratio": (c.matches / c.valid if c.valid else 0.0)}
            for c in res.best
        ],
    }


def write_plate_files(dir_path: Path, plate_index: int,
                     img: np.ndarray, inv: np.ndarray,
                     proofs: list[np.ndarray]) -> dict[str, str]:
    """写一个色版的 image/invalid/proofs 三个原始字节文件，返回相对路径。"""
    dir_path.mkdir(parents=True, exist_ok=True)
    img_path = dir_path / f"plate{plate_index}_image.u8"
    inv_path = dir_path / f"plate{plate_index}_invalid.u8"
    proofs_path = dir_path / f"proofs_plate{plate_index}.u8"
    img.astype(np.uint8).tofile(str(img_path))
    inv.astype(np.uint8).tofile(str(inv_path))
    blob = np.concatenate([p.reshape(-1) for p in proofs]).astype(np.uint8)
    blob.tofile(str(proofs_path))
    return {
        "image": img_path.name,
        "invalid": inv_path.name,
        "proofs": proofs_path.name,
    }


def dump_manifest(path: Path, manifest: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2),
                    encoding="utf-8")


def expected_offset_set(expected: dict) -> list[tuple[int, int]]:
    return [(b["dx"], b["dy"]) for b in expected["best"]]
