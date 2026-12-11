"""流式读入检验记录并逐组聚合发现模式。

内存控制策略 (大样 300 万行 / 200 组, 峰值远低于 128 MiB):
- 逐行流式读取 CSV, 不在内存保存全量记录;
- 每个组在临时目录维护独立分盘, 事件键为碰撞无关的 (压痕编号, 检台位掩码)
  二元组, 分盘内每条记录占 16 字节 (两个 uint64), 攒满一块后块内排序去重落盘;
- 最后对各组的有序块做 k 路堆归并, 归并途中全局去重并汇总发现模式计数。

注意不能把 (dent, bit) 压成单个整数 (dent<<k | bit): 当 bit 占满低位时会与
相邻 dent 的低 bit 值发生编码碰撞。二元组排序无此问题。

参加检台名单完全以分组名册为准: 名册里有而无记录 = 参加了但零发现;
不在名册里的组或检台直接报错, 不默默吞掉。
"""

from __future__ import annotations

import array
import csv
import heapq
import os
import tempfile
from collections.abc import Iterator

from .model import GroupEstimate, estimate_group

CHUNK_EVENTS = 8_000            # 每块最多缓存的原始事件数 (16 字节/条, ~0.13 MiB)
_WRITE_BATCH = 8192
_MAX_STATIONS = 64              # 位掩码用 64 位无符号整数
_MAX_DENT_ID = (1 << 64) - 1


def read_roster(path: str) -> dict[str, tuple[str, ...]]:
    """读分组名册 CSV (表头: group_id,station), 同组多行表示多个参加检台。"""
    roster: dict[str, list[str]] = {}
    with open(path, "r", newline="", encoding="utf-8") as f:
        reader = csv.reader(f)
        header = next(reader, None)
        if header is None or [h.strip() for h in header[:2]] != ["group_id", "station"]:
            raise ValueError("名册 CSV 必须含表头 group_id,station")
        for line_no, row in enumerate(reader, start=2):
            if not row or all(not c.strip() for c in row):
                continue
            if len(row) < 2:
                raise ValueError(f"名册第 {line_no} 行列数不足: {row!r}")
            gid, station = row[0].strip(), row[1].strip()
            if not gid or not station:
                raise ValueError(f"名册第 {line_no} 行存在空字段: {row!r}")
            bucket = roster.setdefault(gid, [])
            if station not in bucket:
                bucket.append(station)
    if not roster:
        raise ValueError("名册为空")
    for gid, sts in roster.items():
        if len(sts) > _MAX_STATIONS:
            raise ValueError(f"组 {gid} 参加检台数 {len(sts)} 超过 {_MAX_STATIONS}")
    return {gid: tuple(sts) for gid, sts in roster.items()}


class _GroupSpool:
    """单组的分盘: 紧凑双 uint64 缓冲, 块内排序去重落盘, 结束后堆归并。"""

    def __init__(self, workdir: str, index: int):
        self._prefix = os.path.join(workdir, f"g{index:06d}")
        # 扁平 uint64 数组: 相邻两个数为一个键 (dent_id, bit)
        self._buf = array.array("Q")
        self._chunks: list[str] = []

    def add(self, dent_id: int, bit: int) -> None:
        self._buf.append(dent_id)
        self._buf.append(bit)
        if len(self._buf) >= 2 * CHUNK_EVENTS:
            self._flush()

    def _flush(self) -> None:
        if not self._buf:
            return
        keys = sorted(
            (self._buf[i], self._buf[i + 1])
            for i in range(0, len(self._buf), 2)
        )  # 临时 list 在本函数结束即释放
        path = f"{self._prefix}.c{len(self._chunks):04d}.bin"
        with open(path, "wb") as f:
            out = array.array("Q")
            prev: tuple[int, int] | None = None
            for key in keys:
                if key != prev:
                    out.extend(key)
                    prev = key
                    if len(out) >= 2 * _WRITE_BATCH:
                        out.tofile(f)
                        out = array.array("Q")
            out.tofile(f)
        self._chunks.append(path)
        self._buf = array.array("Q")

    def _read_chunk(self, path: str) -> Iterator[tuple[int, int]]:
        """逐键读取一个块 (块内有序且已去重)。

        单个块文件上限约 CHUNK_EVENTS×16 字节 (~0.8 MiB), 用 array 一次读入,
        避免分批读取时键被批边界切断。
        """
        with open(path, "rb") as f:
            a = array.array("Q")
            try:
                a.fromfile(f, CHUNK_EVENTS * 2)
            except EOFError:
                pass  # 最后一块不足整块, 已读入的部分仍在 a 中
        for i in range(0, len(a), 2):
            yield a[i], a[i + 1]

    def iter_sorted_unique(self) -> Iterator[tuple[int, int]]:
        """k 路堆归并所有块并在弹出处全局去重, 结束后删除临时文件。"""
        self._flush()
        try:
            if len(self._chunks) == 1:
                yield from self._read_chunk(self._chunks[0])
                return
            streams = {i: self._read_chunk(p) for i, p in enumerate(self._chunks)}
            heap: list[tuple[int, int, int]] = []
            for i, it in streams.items():
                try:
                    dent, bit = next(it)
                    heapq.heappush(heap, (dent, bit, i))
                except StopIteration:
                    pass
            last: tuple[int, int] | None = None
            while heap:
                dent, bit, i = heapq.heappop(heap)
                key = (dent, bit)
                if key != last:
                    yield key
                    last = key
                try:
                    d2, b2 = next(streams[i])
                    heapq.heappush(heap, (d2, b2, i))
                except StopIteration:
                    pass
        finally:
            for p in self._chunks:
                try:
                    os.remove(p)
                except OSError:
                    pass
            self._chunks.clear()


def audit_records(
    records_path: str,
    roster: dict[str, tuple[str, ...]],
    workdir: str | None = None,
) -> tuple[list[GroupEstimate], dict[str, int]]:
    """流式读入发现记录并逐组估计, 返回 (按组号排序的结果列表, 读入统计)。

    records CSV 表头: group_id,station,dent_id
    同一 (组, 台, 压痕编号) 重复出现只计一次 (补报), 重复行数计入统计。
    """
    group_index = {gid: i for i, gid in enumerate(sorted(roster))}
    station_bits = {
        gid: {st: 1 << j for j, st in enumerate(sts)}
        for gid, sts in roster.items()
    }

    stats = {"rows": 0, "duplicate_rows": 0, "groups_with_records": 0}
    tmp = tempfile.mkdtemp(prefix="panel_audit_", dir=workdir)
    spools = [_GroupSpool(tmp, i) for i in range(len(roster))]
    seen_groups: set[int] = set()
    try:
        with open(records_path, "r", newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            header = next(reader, None)
            if header is None or [h.strip() for h in header[:3]] != [
                "group_id",
                "station",
                "dent_id",
            ]:
                raise ValueError("记录 CSV 必须含表头 group_id,station,dent_id")
            for line_no, row in enumerate(reader, start=2):
                if not row or all(not c.strip() for c in row):
                    continue
                if len(row) < 3:
                    raise ValueError(f"记录第 {line_no} 行列数不足: {row!r}")
                gid, station, dent_raw = (c.strip() for c in row[:3])
                if gid not in roster:
                    raise ValueError(
                        f"记录第 {line_no} 行的组 {gid!r} 不在名册中"
                    )
                bit = station_bits[gid].get(station)
                if bit is None:
                    raise ValueError(
                        f"记录第 {line_no} 行: 检台 {station!r} 未参加组 {gid!r}"
                    )
                try:
                    dent_id = int(dent_raw)
                except ValueError as exc:
                    raise ValueError(
                        f"记录第 {line_no} 行压痕编号不是整数: {dent_raw!r}"
                    ) from exc
                if dent_id < 0 or dent_id > _MAX_DENT_ID:
                    raise ValueError(
                        f"记录第 {line_no} 行压痕编号越界: {dent_id}"
                    )
                spools[group_index[gid]].add(dent_id, bit)
                stats["rows"] += 1
                seen_groups.add(group_index[gid])

        stats["groups_with_records"] = len(seen_groups)
        results: list[GroupEstimate] = []
        unique_total = 0
        for gid in sorted(roster):
            idx = group_index[gid]
            patterns: dict[int, int] = {}
            current_dent = -1
            current_mask = 0
            for dent_id, bit in spools[idx].iter_sorted_unique():
                if dent_id != current_dent:
                    if current_mask:  # 结算上一处压痕的合并发现模式
                        patterns[current_mask] = patterns.get(current_mask, 0) + 1
                    current_dent = dent_id
                    current_mask = 0
                current_mask |= bit
                unique_total += 1  # 去重后的 (压痕, 检台) 事件数
            if current_mask:
                patterns[current_mask] = patterns.get(current_mask, 0) + 1
            results.append(estimate_group(gid, roster[gid], patterns))
        stats["duplicate_rows"] = stats["rows"] - unique_total
        return results, stats
    finally:
        for sp in spools:
            for p in list(sp._chunks):  # 兜底清理
                try:
                    os.remove(p)
                except OSError:
                    pass
        try:
            os.rmdir(tmp)
        except OSError:
            pass
