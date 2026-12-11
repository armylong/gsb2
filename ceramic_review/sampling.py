"""分层抽查方案与逆概率（Horvitz–Thompson）权重。

人工只复核两类样片：

* ``disputed`` 有争议样片（各检台判断不完全一致，通常全量复核，抽样比 ≈ 1）；
* ``ordinary`` 普通样片（所有检台判断一致，只抽极少数，抽样比按颜色记录）。

方案表 ``sampling_plan.csv`` 每行描述一个 ``(颜色, 复核类别)`` 层，记录
总体片数 ``population_n`` 与实际抽取数 ``sampled_n``（或直接给
``inclusion_prob``）。某层 ``sampled_n = 0``（或整色无记录）就是
“从来没有抽到过”，报告必须明确给 ``无数据``，而不是当成 0% 或 100%。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable

from .labels import CLASS_DISPUTED, CLASS_ORDINARY
from .io import (
    read_plan_rows,
    PLAN_POP_KEYS,
    PLAN_SAMP_KEYS,
    PLAN_PI_KEYS,
    META_COLOR,
    CLASS_KEYS,
    STRATUM_KEYS,
    norm_key,
    pick,
)


@dataclass(frozen=True)
class StratumPlan:
    color: str
    review_class: str  # disputed / ordinary
    population_n: int
    sampled_n: int
    inclusion_prob: float | None = None
    stratum_id: str | None = None

    @property
    def pi(self) -> float:
        """该层每片的入样概率；优先用显式记录值，否则 sampled/population。"""
        if self.inclusion_prob is not None:
            return self.inclusion_prob
        if self.population_n <= 0:
            return 0.0
        return min(1.0, self.sampled_n / self.population_n)

    @property
    def weight(self) -> float:
        """逆概率权重；未抽样层返回 inf（不应有审计记录落到该层）。"""
        pi = self.pi
        if pi <= 0.0:
            return float("inf")
        return 1.0 / pi


@dataclass
class SamplingDesign:
    strata: dict[tuple[str, str], StratumPlan] = field(default_factory=dict)
    by_id: dict[str, StratumPlan] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)

    @classmethod
    def from_file(cls, path: str | None, class_vocab=None) -> "SamplingDesign":
        if path is None:
            return cls()
        vocab = class_vocab
        design = cls()
        for row in read_plan_rows(path):
            color = pick(row, META_COLOR)
            class_raw = pick(row, CLASS_KEYS)
            sid = pick(row, STRATUM_KEYS)
            if color is None and sid is None:
                raise ValueError(f"抽查方案行必须含颜色或分层ID: {row}")
            if class_raw is None and sid is None:
                raise ValueError(f"抽查方案行缺少复核类别: {row}")
            review_class = None
            if class_raw is not None and str(class_raw).strip():
                if vocab is not None:
                    review_class = vocab.class_code(class_raw)
                else:
                    from .labels import LabelVocab
                    review_class = LabelVocab.default().class_code(class_raw)
            pop_raw = pick(row, PLAN_POP_KEYS)
            samp_raw = pick(row, PLAN_SAMP_KEYS)
            pi_raw = pick(row, PLAN_PI_KEYS)

            def _int(v, default=0) -> int:
                if v is None or str(v).strip() == "":
                    return default
                return int(float(str(v).replace(",", "").strip()))

            def _float(v) -> float | None:
                if v is None or str(v).strip() == "":
                    return None
                s = str(v).strip().replace("%", "")
                value = float(s.replace(",", ""))
                if "%" in str(v):
                    value /= 100.0
                return value

            pop_n = _int(pop_raw)
            samp_n = _int(samp_raw)
            pi = _float(pi_raw)
            if pi is not None and pi > 1.0:  # 百分数写法
                pi = pi / 100.0 if pi > 1.0 else pi
            sid_s = str(sid).strip() if sid is not None and str(sid).strip() else None
            color_s = str(color).strip() if color is not None else ""
            plan = StratumPlan(
                color=color_s,
                review_class=review_class or CLASS_ORDINARY,
                population_n=pop_n,
                sampled_n=samp_n,
                inclusion_prob=pi,
                stratum_id=sid_s,
            )
            if color_s and review_class:
                key = (color_s, review_class)
                if key in design.strata and design.strata[key] != plan:
                    design.warnings.append(f"抽查方案中 {key} 出现多行，保留最后一行")
                design.strata[key] = plan
            if sid_s:
                design.by_id[sid_s] = plan
        return design

    def weight_for(self, color: str, review_class: str, stratum_id: str | None = None) -> tuple[float, StratumPlan | None, str]:
        """返回 (权重, 方案层, 权重来源)。

        来源：``plan``（按颜色+类别命中）、``stratum_id``、``unweighted``（方案缺失，
        只能按等权处理并给出警告）。
        """
        if stratum_id and stratum_id in self.by_id:
            plan = self.by_id[stratum_id]
            return plan.weight, plan, "stratum_id"
        plan = self.strata.get((color, review_class))
        if plan is not None:
            return plan.weight, plan, "plan"
        return 1.0, None, "unweighted"

    def colors(self) -> list[str]:
        seen: list[str] = []
        for (c, _cl) in self.strata:
            if c and c not in seen:
                seen.append(c)
        return seen

    def coverage(self, color: str) -> list[StratumPlan]:
        return [p for (c, _cl), p in self.strata.items() if c == color]

    def is_never_sampled_color(self, color: str, audited_classes: Iterable[str]) -> bool:
        """该颜色是否在方案里所有层抽样数都是 0，且实际没有任何人工记录。"""
        plans = self.coverage(color)
        if not plans:
            return True
        return all(p.sampled_n <= 0 for p in plans) and not any(
            cl in {CLASS_DISPUTED, CLASS_ORDINARY} for cl in audited_classes
        )
