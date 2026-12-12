"""流式收集器：边读边做单位/偏移修正、同一试片重复测量合并、按(厂商,等级)分组。

内存口径：不保存原始记录，只保存每条**合并后试片记录**的三个紧凑数组
（array('d') 值 / array('d') 权重 / array('b') 删失标记）加上去重索引。
一百万条记录的数组占用约 21 MiB，满足峰值额外内存 ≤128 MiB 的要求。

同一试片重复测量的合并口径（dedup key = 厂商+批次+等级+试片编号）：
  1. 任一记录为击穿（censored=False）：取所有击穿值中的**最小值**为击穿值，
     合并后为事件记录；
  2. 全部为到上限停机：取停机值中的**最大值**（信息最多的下界），
     合并后仍为删失记录；
  3. 权重取各记录权重的**最大值**（最可靠的一次测量）。
无试片编号（specimen 为空）的记录每条视为独立试片，不参与合并。
该合并是幂等的：分次导出再合并、重复导入同一份文件，结果不变。
"""

from __future__ import annotations

from array import array
from typing import Dict, Iterator, List, Tuple

from .records import Record

GroupKey = Tuple[str, str]  # (vendor, level)


class GroupData:
    """一个 (厂商, 等级) 组内合并后的试片记录（紧凑数组，按 slot 对齐）。"""

    __slots__ = ("slots", "values", "weights", "censored")

    def __init__(self) -> None:
        self.slots: array = array("i")  # 全局 slot 下标
        self.values: array = array("d")
        self.weights: array = array("d")
        self.censored: array = array("b")

    def finalize(self, g_values: array, g_weights: array, g_censored: array) -> None:
        """从全局数组中抽出本组数据（收集完成后调用一次）。"""
        idx = self.slots
        self.values = array("d", (g_values[i] for i in idx))
        self.weights = array("d", (g_weights[i] for i in idx))
        self.censored = array("b", (g_censored[i] for i in idx))
        self.slots = array("i")  # 释放

    @property
    def n(self) -> int:
        return len(self.values)


class Collector:
    """流式收集 + 重复测量合并。"""

    def __init__(self) -> None:
        self._group_ids: Dict[GroupKey, int] = {}
        self.groups: List[GroupData] = []
        self.group_keys: List[GroupKey] = []
        # 批次/试片编号驻留为整数，去重键用整数三元组，
        # 避免每条唯一键各持有一份字符串（百万条时内存的关键）
        self._batch_ids: Dict[str, int] = {}
        self._spec_ids: Dict[str, int] = {}
        # 去重：(gid, batch_id, specimen_id) -> 全局 slot
        self._dedup: Dict[Tuple[int, int, int], int] = {}
        # 全局紧凑数组（仅合并后的试片记录占槽位）
        self._values: array = array("d")
        self._weights: array = array("d")
        self._censored: array = array("b")
        self.n_raw: int = 0  # 读入的原始记录数

    def add(self, rec: Record) -> None:
        self.n_raw += 1
        gkey = (rec.vendor, rec.level)
        gid = self._group_ids.get(gkey)
        if gid is None:
            gid = len(self.groups)
            self._group_ids[gkey] = gid
            self.groups.append(GroupData())
            self.group_keys.append(gkey)

        if rec.specimen:
            bid = self._batch_ids.get(rec.batch)
            if bid is None:
                bid = len(self._batch_ids)
                self._batch_ids[rec.batch] = bid
            sid = self._spec_ids.get(rec.specimen)
            if sid is None:
                sid = len(self._spec_ids)
                self._spec_ids[rec.specimen] = sid
            dkey = (gid, bid, sid)
            slot = self._dedup.get(dkey)
            if slot is not None:
                self._merge_into(slot, rec)
                return
            slot = len(self._values)
            self._dedup[dkey] = slot
        else:
            slot = len(self._values)

        self._values.append(rec.value)
        self._weights.append(rec.weight)
        self._censored.append(1 if rec.censored else 0)
        self.groups[gid].slots.append(slot)

    def _merge_into(self, slot: int, rec: Record) -> None:
        old_c = self._censored[slot]
        old_v = self._values[slot]
        if rec.censored and old_c:
            new_v, new_c = (old_v if old_v >= rec.value else rec.value), 1
        elif not rec.censored and not old_c:
            new_v, new_c = (old_v if old_v <= rec.value else rec.value), 0
        else:
            # 一事件一删失：以击穿记录为准（先击穿的后测停机不构成新信息）
            new_v, new_c = (rec.value, 0) if not rec.censored else (old_v, 0)
        self._values[slot] = new_v
        self._censored[slot] = new_c
        if rec.weight > self._weights[slot]:
            self._weights[slot] = rec.weight

    def add_all(self, records: Iterator[Record]) -> None:
        for rec in records:
            self.add(rec)

    def finalize(self) -> Dict[GroupKey, GroupData]:
        """整理出每个 (厂商, 等级) 组的紧凑数据，并释放去重索引。"""
        out: Dict[GroupKey, GroupData] = {}
        for gid, g in enumerate(self.groups):
            g.finalize(self._values, self._weights, self._censored)
            out[self.group_keys[gid]] = g
        # 释放全局结构，只保留每组数组
        self._dedup.clear()
        self._batch_ids.clear()
        self._spec_ids.clear()
        self._values = array("d")
        self._weights = array("d")
        self._censored = array("b")
        self.groups = []
        self._group_ids.clear()
        return out
