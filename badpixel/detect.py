"""多帧坏点检测。

思路
----
第一遍 (流式, 不落整段视频到内存):
    对每帧灰度图做中值局部背景, diff = 像素 - 背景。
    累计时间维 sum / sumsq, 以及每像素「偏亮/偏暗成立」的帧数、短暂异常位图。

第二遍:
    时间维均值/方差 + 均值图的空间背景 -> 持续异常掩膜;
    8 连通域按面积分流: 小簇 = 坏点候选, 大簇 = 长期停住的物体 (不擦);
    短暂异常像素再按帧做连通域 + 并查集, 还原成移动高光事件 (不擦);
    候选点逐帧回放, 得到支持帧与「不明显时段」。

所有阈值都在 DetectParams 里, UI 可调。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Optional

import cv2
import numpy as np

from .model import PixelDefect
from .video import VideoMeta, VideoReader, probe

ProgressCb = Optional[Callable[[float, str], None]]
CancelCb = Optional[Callable[[], bool]]


@dataclass
class DetectParams:
    sample_step: int = 1            # 抽帧步长, 长视频可加大
    contrast_delta: float = 25.0    # 与局部背景差多少算异常 (灰度级)
    support_ratio_min: float = 0.6  # 持续异常帧占比下限
    max_component_area: int = 4     # 连通域不超过这么多像素才算坏点簇
    transient_delta: float = 35.0   # 短暂闪烁判定阈值
    transient_frame_cap: int = 8    # 移动高光: 单像素异常帧数上限 (占比再卡一道)
    blur_ksize: int = 5             # 局部背景中值核
    merge_gap_frames: int = 2       # 高光事件允许的帧间间隔
    min_event_weight: int = 3       # 高光事件最小体量 (面积*帧)


def _median_bg(gray: np.ndarray, ksize: int) -> np.ndarray:
    return cv2.medianBlur(gray, ksize)


def _runs_from_mask(flags: list[bool], indices: list[int]) -> list[list[int]]:
    """把逐帧 True/False 压成 False 段 (证据不明显时段) 的 [起帧, 止帧] 列表。"""
    segments: list[list[int]] = []
    start: Optional[int] = None
    for i, ok in enumerate(flags):
        if not ok and start is None:
            start = i
        elif ok and start is not None:
            segments.append([indices[start], indices[i - 1]])
            start = None
    if start is not None:
        segments.append([indices[start], indices[-1]])
    return segments


class _UnionFind:
    def __init__(self, n: int):
        self.parent = list(range(n))

    def find(self, x: int) -> int:
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra


def analyze_video(
    path: str,
    params: Optional[DetectParams] = None,
    progress_cb: ProgressCb = None,
    cancel_cb: CancelCb = None,
) -> tuple[list[PixelDefect], list[dict], list[dict], VideoMeta, list[int]]:
    """返回 (候选坏点, 固定物体, 移动高光, 视频元数据, 实际抽样帧号表)。"""
    params = params or DetectParams()
    meta = probe(path)
    h, w = meta.height, meta.width
    step = max(1, params.sample_step)
    k = params.blur_ksize | 1  # 保证奇数

    # ---------------- 第一遍: 流式时间维统计 ----------------
    acc_sum = np.zeros((h, w), np.float64)
    acc_ssq = np.zeros((h, w), np.float64)
    hot_count = np.zeros((h, w), np.int32)
    dark_count = np.zeros((h, w), np.int32)
    transient_count = np.zeros((h, w), np.int32)
    sampled_indices: list[int] = []

    n_total = max(1, meta.frame_count)
    with VideoReader(path) as reader:
        idx = 0
        sampled = 0
        while True:
            frame = reader.read()
            if frame is None:
                break
            if idx % step == 0:
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                bg = _median_bg(gray, k)
                diff = gray.astype(np.int16) - bg.astype(np.int16)
                gf = gray.astype(np.float64)
                acc_sum += gf
                acc_ssq += gf * gf
                hot_count += (diff >= params.contrast_delta).astype(np.int32)
                dark_count += (diff <= -params.contrast_delta).astype(np.int32)
                transient_count += (np.abs(diff) >= params.transient_delta).astype(np.int32)
                sampled_indices.append(idx)
                sampled += 1
                if progress_cb:
                    progress_cb(0.45 * idx / n_total, f"第一遍统计 {idx + 1}/{n_total}")
            idx += 1
            if cancel_cb and cancel_cb():
                raise RuntimeError("用户取消检测")

    n = len(sampled_indices)
    if n == 0:
        return [], [], [], meta, []
    mean = (acc_sum / n).astype(np.float32)
    variance = acc_ssq / n - mean.astype(np.float64) ** 2
    std = np.sqrt(np.maximum(variance, 0)).astype(np.float32)
    bg_mean = cv2.medianBlur(mean, k)
    mean_delta = mean - bg_mean.astype(np.float32)

    hot_ratio = hot_count / n
    dark_ratio = dark_count / n
    hot_persist = hot_ratio >= params.support_ratio_min
    dark_persist = dark_ratio >= params.support_ratio_min
    persistent = hot_persist | dark_persist

    # ---------------- 第二遍 A: 连通域分流 ----------------
    persist_u8 = persistent.astype(np.uint8)
    nlabels, labels, stats, centroids = cv2.connectedComponentsWithStats(persist_u8, connectivity=8)
    candidate_coords: list[tuple[int, int]] = []
    objects: list[dict] = []
    for lab in range(1, nlabels):
        area = int(stats[lab, cv2.CC_STAT_AREA])
        ys, xs = np.where(labels == lab)
        coords = list(zip(xs.tolist(), ys.tolist()))
        x0, y0 = int(stats[lab, cv2.CC_STAT_LEFT]), int(stats[lab, cv2.CC_STAT_TOP])
        bw, bh = int(stats[lab, cv2.CC_STAT_WIDTH]), int(stats[lab, cv2.CC_STAT_HEIGHT])
        entry = {
            "kind": "mixed",
            "area": area,
            "bbox": [x0, y0, bw, bh],
            "centroid": [round(float(centroids[lab][0]), 1), round(float(centroids[lab][1]), 1)],
            "support_ratio": 0.0,
        }
        if area <= params.max_component_area:
            candidate_coords.extend(coords)
        else:
            hr = float(hot_count[ys, xs].mean() / n)
            dr = float(dark_count[ys, xs].mean() / n)
            entry["kind"] = "hot" if hr >= dr else "dark"
            entry["support_ratio"] = round(max(hr, dr), 3)
            objects.append(entry)

    # 短暂异常且不持续 -> 移动高光候选像素 (persistent 已覆盖坏点与固定物体)
    transient_ratio = transient_count / n
    flash_pixels = (
        (transient_count > 0)
        & (transient_count <= params.transient_frame_cap)
        & (transient_ratio < params.support_ratio_min)
        & ~persistent
    )

    # ---------------- 第二遍 B: 逐帧回放, 候选支持段 + 高光事件 ----------------
    flags: dict[tuple[int, int], list[bool]] = {c: [] for c in candidate_coords}
    # 高光: 每帧的连通域记录 (帧序, 质心, bbox, 面积, 最大差)
    frame_components: list[list[tuple[int, np.ndarray, tuple, int, float]]] = []
    merge_dist = max(6.0, w / 40.0)

    with VideoReader(path) as reader:
        si = 0
        idx = 0
        while si < n:
            frame = reader.read()
            if frame is None:
                break
            if idx == sampled_indices[si]:
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                bg = _median_bg(gray, k)
                diff = gray.astype(np.int16) - bg.astype(np.int16)
                for c in candidate_coords:
                    x, y = c
                    d = int(diff[y, x])
                    flags[c].append(d >= params.contrast_delta if d >= 0 else d <= -params.contrast_delta)

                active = (np.abs(diff) >= params.transient_delta) & flash_pixels
                ncomp, clab, cstat, ccen = cv2.connectedComponentsWithStats(
                    active.astype(np.uint8), connectivity=8
                )
                comps = []
                for lab in range(1, ncomp):
                    area = int(cstat[lab, cv2.CC_STAT_AREA])
                    bx = (int(cstat[lab, cv2.CC_STAT_LEFT]), int(cstat[lab, cv2.CC_STAT_TOP]),
                          int(cstat[lab, cv2.CC_STAT_WIDTH]), int(cstat[lab, cv2.CC_STAT_HEIGHT]))
                    comps.append((si, ccen[lab].copy(), bx, area,
                                  float(np.abs(diff[clab == lab]).max())))
                if comps:
                    frame_components.append(comps)
                si += 1
                if progress_cb:
                    progress_cb(0.45 + 0.5 * si / n, f"第二遍回放 {si}/{n}")
            idx += 1
            if cancel_cb and cancel_cb():
                raise RuntimeError("用户取消检测")

    # 候选 -> PixelDefect
    defects: list[PixelDefect] = []
    for c in candidate_coords:
        x, y = c
        fl = flags[c]
        support = int(sum(fl))
        hot_r = float(hot_count[y, x] / n)
        dark_r = float(dark_count[y, x] / n)
        kind = "hot" if hot_r >= dark_r else "dark"
        defects.append(PixelDefect(
            x=x, y=y, kind=kind, status="candidate",
            support=support, total_frames=n,
            mean_delta=round(float(mean_delta[y, x]), 2),
            score=round(float(abs(mean_delta[y, x])) * support / n, 2),
            inactive_segments=_runs_from_mask(fl, sampled_indices),
            note=f"std={float(std[y, x]):.1f}",
        ))
    defects.sort(key=lambda d: (-d.score, d.y, d.x))

    # 高光事件: 跨帧并查集, 邻近帧质心靠近则合并
    highlights = _merge_highlight_events(
        frame_components, sampled_indices, merge_dist, params
    )
    return defects, objects, highlights, meta, sampled_indices


def _merge_highlight_events(
    frame_components: list[list[tuple]],
    sampled_indices: list[int],
    merge_dist: float,
    params: DetectParams,
) -> list[dict]:
    flat: list[tuple] = []
    for comps in frame_components:
        flat.extend(comps)
    if not flat:
        return []
    uf = _UnionFind(len(flat))
    # 按帧分桶, 只与前 gap 帧比较
    by_frame: dict[int, list[int]] = {}
    for i, (si, cen, box, area, mx) in enumerate(flat):
        by_frame.setdefault(si, []).append(i)
    for i, (si, cen, box, area, mx) in enumerate(flat):
        for gap in range(1, params.merge_gap_frames + 1):
            for j in by_frame.get(si - gap, []):
                dist = float(np.linalg.norm(cen - flat[j][1]))
                if dist <= merge_dist:
                    uf.union(i, j)

    groups: dict[int, list[int]] = {}
    for i in range(len(flat)):
        groups.setdefault(uf.find(i), []).append(i)

    events: list[dict] = []
    for root, members in groups.items():
        comps = [flat[m] for m in members]
        frame_ids = sorted({sampled_indices[c[0]] for c in comps})
        weight = sum(c[3] for c in comps)
        if weight < params.min_event_weight:
            continue
        xs0 = [c[2][0] for c in comps]
        ys0 = [c[2][1] for c in comps]
        xs1 = [c[2][0] + c[2][2] for c in comps]
        ys1 = [c[2][1] + c[2][3] for c in comps]
        cen = np.mean(np.stack([c[1] for c in comps]), axis=0)
        events.append({
            "frame_start": frame_ids[0],
            "frame_end": frame_ids[-1],
            "frame_count": len(frame_ids),
            "bbox": [min(xs0), min(ys0), max(xs1) - min(xs0), max(ys1) - min(ys0)],
            "centroid": [round(float(cen[0]), 1), round(float(cen[1]), 1)],
            "max_delta": round(max(c[4] for c in comps), 1),
            "weight": int(weight),
        })
    events.sort(key=lambda e: (e["frame_start"], e["frame_end"]))
    return events
