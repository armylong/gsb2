"""参考路径: 逐工位、严格按原始作品编号顺序计算每段工序概率。

这是正确性基准。它假设输入已经按 (工位, seq_no) 排好序, 一段接一段地
推进, 完整演示语义:

* 填充位置(FILL): 不产生概率, 也不改变信念;
* 停机(STOP): 历史链断开, 下一个真实小段从先验重新开始;
* 工序确认点: 本段后验被钉成独热标签, 作为后续小段的历史;
* 缺关键历史: 链的第一个真实小段若不是从起点来的(例如中途接入且前面
  既无历史也无确认点), 显式打上 MISSING_HISTORY, 用先验临时计算。

批量路径必须在任意乱序/重叠/暂停输入下复现这里的结果。
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence

import numpy as np

from .model import ProcessModel
from .records import Flag, Kind, SegmentRecord, SegmentResult, one_hot


class ReferenceEngine:
    """一次只服务一个工位的顺序参考实现。"""

    def __init__(self, model: ProcessModel):
        self.model = model
        self.K = model.K
        self._belief: np.ndarray | None = None
        # 三态: None=从未开工(首段正常启动, 不算缺历史);
        # False=历史丢失(停机后/中途接入, 下一段标 MISSING_HISTORY);
        # True=链连续中。
        self._chain_state: bool | None = None

    def reset(self) -> None:
        """模拟一次真正停机 / 工位释放: 丢弃全部历史。"""
        self._belief = None
        self._chain_state = False  # 与"从未开工"区分: 这是历史丢失

    def step(self, rec: SegmentRecord) -> SegmentResult | None:
        """处理一个小段, 返回该段结果(填充位置返回 None)。"""
        m = self.model
        if rec.kind == Kind.FILL:
            return None

        if rec.kind == Kind.STOP:
            # 停机边界: 记录边界但不产出概率, 链断开
            self._belief = None
            self._chain_state = False
            return SegmentResult(
                station=rec.station,
                seq_no=rec.seq_no,
                probs=np.empty(0, dtype=np.float64),
                flags=Flag.FILL | Flag.STOP_BOUNDARY,
                generation=rec.generation,
            )

        # 真实小段
        # 仅当"历史丢失"(停机后重启)才显式标记; 从未开工的首段用先验正常启动
        missing = self._chain_state is False
        if self._chain_state is None or self._chain_state is False:
            self._belief = m.initial_belief()
        self._chain_state = True

        emit = rec.emission if rec.emission is not None else m.emission(rec.features)
        emit = np.asarray(emit, dtype=np.float64)

        if rec.confirm is not None:
            # 确认点: 硬标签覆盖本段后验
            probs = one_hot(rec.confirm, self.K)
            flags = Flag.CONFIRMED
        else:
            probs = m.filter_step(self._belief, emit)
            flags = Flag.NONE

        if missing:
            flags |= Flag.MISSING_HISTORY

        self._belief = probs
        return SegmentResult(
            station=rec.station,
            seq_no=rec.seq_no,
            probs=probs,
            flags=flags,
            generation=rec.generation,
        )

    def run(
        self, records: Iterable[SegmentRecord]
    ) -> list[SegmentResult]:
        """顺序处理一个工位的若干小段。"""
        out: list[SegmentResult] = []
        for rec in records:
            res = self.step(rec)
            if res is not None:
                out.append(res)
        return out


def run_reference(
    model: ProcessModel,
    records_by_station: dict[object, Sequence[SegmentRecord]],
) -> dict[object, list[SegmentResult]]:
    """对多个工位各自独立地跑参考路径。

    每个工位的记录须按 seq_no 升序(调用方负责排序)。返回
    ``{工位: [结果, ...]}``, 结果按 seq_no 排列。
    """
    out: dict[object, list[SegmentResult]] = {}
    for station, recs in records_by_station.items():
        engine = ReferenceEngine(model)
        ordered = sorted(recs, key=lambda r: r.seq_no)
        out[station] = [r for r in engine.run(ordered) if r is not None]
    return out
