"""regcheck.model —— 色标、候选位置与核对报告的数据模型。"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np

# 与 cpp/regcheck.h 的 rc_status 一一对应
STATUS_UNIQUE = "unique"          # 唯一最佳位置
STATUS_AMBIGUOUS = "ambiguous"    # 两个或更多位置并列最佳，无法唯一定位
STATUS_NO_VALID = "no_valid"      # 没有任何通过 3/4 有效像素门槛的位置

STATUS_CODE = {
    0: STATUS_UNIQUE,
    1: STATUS_AMBIGUOUS,
    2: STATUS_NO_VALID,
}

STATUS_CN = {
    STATUS_UNIQUE: "唯一定位",
    STATUS_AMBIGUOUS: "无法唯一定位（并列最佳）",
    STATUS_NO_VALID: "无有效位置",
}


@dataclass
class Mark:
    """一个待核对色标。

    proof 为 uint8 二维数组，取值 0=不核对 / 1=要求深 / 2=要求浅。
    坐标 (x, y) 是校样窗口左上角在当前读入方向图像中的位置。
    """

    mark_id: int
    x: int
    y: int
    radius: int
    proof: np.ndarray
    plate: int = 0
    roll_id: str = ""
    tag: str | None = None          # 生成数据时的场景标签（clean/duplicate/...）
    expected: dict[str, Any] | None = None  # 清单里自带的独立期望（用于校验）


@dataclass(frozen=True)
class Candidate:
    """一个并列最佳候选位置的统计。"""

    dx: int
    dy: int
    valid: int          # V：实际核对到的有效像素数
    matches: int        # M：深浅对上的像素数
    total_checked: int  # T：校样待核对像素总数
    ratio: float        # M / V

    @property
    def offset(self) -> tuple[int, int]:
        return (self.dx, self.dy)

    def as_dict(self) -> dict[str, Any]:
        return {
            "dx": self.dx,
            "dy": self.dy,
            "valid": self.valid,
            "matches": self.matches,
            "total_checked": self.total_checked,
            "ratio": self.ratio,
        }


@dataclass
class MarkReport:
    """一个色标的核对结果（报告里保留卷号/色版/色标号，供下一班重查）。"""

    roll_id: str
    plate: int
    mark_id: int
    status: str
    candidates: list[Candidate] = field(default_factory=list)
    valid_candidate_count: int = 0
    tag: str | None = None

    @property
    def best_offsets(self) -> list[tuple[int, int]]:
        return [c.offset for c in self.candidates]

    @property
    def is_problem(self) -> bool:
        return self.status != STATUS_UNIQUE

    def to_record(self) -> dict[str, Any]:
        return {
            "roll_id": self.roll_id,
            "plate": self.plate,
            "mark_id": self.mark_id,
            "status": self.status,
            "status_cn": STATUS_CN[self.status],
            "tag": self.tag,
            "valid_candidate_count": self.valid_candidate_count,
            "candidates": [c.as_dict() for c in self.candidates],
        }


def report_from_native(roll_id: str, plate: int, m: Mark, native: dict) -> MarkReport:
    cands = [Candidate(**c) for c in native["best"]]
    return MarkReport(
        roll_id=roll_id or m.roll_id,
        plate=plate,
        mark_id=int(native["mark_id"]),
        status=STATUS_CODE.get(native["status"], f"unknown({native['status']})"),
        candidates=cands,
        valid_candidate_count=native["valid_candidate_count"],
        tag=m.tag,
    )
