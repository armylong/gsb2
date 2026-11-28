"""成对正反 PNG 的载入与逐卡校验。

匹配规则：去掉文件名里的正反后缀（如 _front / _back、_正 / _反）后，
剩余主干相同即视为同一张卡。卡号按主干自然排序后从 1 开始编号；
缺面的卡照样占位并保留原编号，空位置不会挪动后续卡的背面。
"""

from __future__ import annotations

import os
import re
from pathlib import Path

from PIL import Image

from .model import CardRecord, Issue, PageSpec
from .units import mm_to_px

DEFAULT_FRONT_SUFFIXES = ("_front", "_f", "_正", "正面", "-front")
DEFAULT_BACK_SUFFIXES = ("_back", "_b", "_反", "背面", "-back")
IMAGE_EXTS = {".png"}


def _natural_key(text: str) -> list:
    return [int(t) if t.isdigit() else t.lower()
            for t in re.split(r"(\d+)", text)]


def strip_side_suffix(stem: str,
                      front_suffixes=DEFAULT_FRONT_SUFFIXES,
                      back_suffixes=DEFAULT_BACK_SUFFIXES) -> tuple[str, str | None]:
    """返回 (主干, 面)；面为 'front' / 'back' / None。"""
    for suf in front_suffixes:
        if stem.endswith(suf):
            return stem[: -len(suf)], "front"
    for suf in back_suffixes:
        if stem.endswith(suf):
            return stem[: -len(suf)], "back"
    return stem, None


def scan_folder(folder: str | os.PathLike,
                front_suffixes=DEFAULT_FRONT_SUFFIXES,
                back_suffixes=DEFAULT_BACK_SUFFIXES
                ) -> tuple[dict[str, str], dict[str, str]]:
    """扫描目录，返回 {主干: 正面路径}、{主干: 背面路径}。"""
    fronts: dict[str, str] = {}
    backs: dict[str, str] = {}
    for p in sorted(Path(folder).iterdir()):
        if p.suffix.lower() not in IMAGE_EXTS:
            continue
        stem, side = strip_side_suffix(p.stem, front_suffixes, back_suffixes)
        if side == "front":
            fronts[stem] = str(p)
        elif side == "back":
            backs[stem] = str(p)
    return fronts, backs


def _image_size(path: str) -> tuple[int, int]:
    with Image.open(path) as im:
        return im.size  # type: ignore[return-value]


def build_records(fronts: dict[str, str],
                  backs: dict[str, str]) -> list[CardRecord]:
    """按主干合并正反路径，自然排序编号，缺面也保留卡号。"""
    stems = sorted(set(fronts) | set(backs), key=_natural_key)
    records: list[CardRecord] = []
    for idx, stem in enumerate(stems, start=1):
        fp = fronts.get(stem)
        bp = backs.get(stem)
        rec = CardRecord(card_id=idx, front_path=fp, back_path=bp)
        if fp:
            rec.front_size = _image_size(fp)
        if bp:
            rec.back_size = _image_size(bp)
        records.append(rec)
    return records


def load_folder(folder: str | os.PathLike) -> list[CardRecord]:
    fronts, backs = scan_folder(folder)
    return build_records(fronts, backs)


def validate_record(record: CardRecord, spec: PageSpec) -> list[Issue]:
    """按当前页面规格检查一张卡，返回问题列表（空列表表示合格）。"""
    issues: list[Issue] = []
    if record.missing_front:
        issues.append(Issue.MISSING_FRONT)
    if record.missing_back:
        issues.append(Issue.MISSING_BACK)

    expected = (mm_to_px(spec.artwork_w, spec.dpi),
                mm_to_px(spec.artwork_h, spec.dpi))
    trim_px = (mm_to_px(spec.trim_w, spec.dpi),
               mm_to_px(spec.trim_h, spec.dpi))

    for side, size in (("front", record.front_size),
                       ("back", record.back_size)):
        if size is None:
            continue
        if size == expected:
            continue
        covers_trim = size[0] >= trim_px[0] and size[1] >= trim_px[1]
        within_expected = size[0] <= expected[0] and size[1] <= expected[1]
        if covers_trim and within_expected:
            # 能盖住成品框但没铺满出血框 -> 出血不够
            issues.append(Issue.BLEED_INSUFFICIENT)
        else:
            issues.append(Issue.SIZE_MISMATCH)
    # 同一问题正反都犯时去重，界面上按卡显示一次即可
    return list(dict.fromkeys(issues))


def validate_all(records: list[CardRecord], spec: PageSpec) -> None:
    """就地更新每张卡的 issues。"""
    for rec in records:
        rec.issues = validate_record(rec, spec)
