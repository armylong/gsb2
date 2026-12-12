"""进程并行层（规范连续区间版）。

对齐策略：把一轮的规范组序列切成 P 个**连续**区间，每个进程对自己区间内
的组调用与单进程完全相同的 :func:`contributions_core`（每个组的配对段在
任意切分下内容、顺序、归约方式都相同），回传该区间的逐组
``losses / grads``；协调进程用切片赋值把结果填回规范数组，再走与单进程
相同的 ``losses.sum / grads.sum`` 归约。因此进程数、区间长短（两批间
样本数相差十倍也无所谓）都不改变数值。

数据传递：在 macOS/Linux 上使用 fork 上下文，特征矩阵与全部打包轮次通过
fork 继承（COW 只读），每轮任务只携带 ``(pack_id, 组区间, 当前 w)`` 等
小对象，避免把数十万条索引反复 pickle 过管道；非 fork 平台退化为任务内
携带数组切片的显式路径。

进程池用 ``concurrent.futures.ProcessPoolExecutor``：工作进程中途退出
（崩溃 / 被 kill / 故障注入）时会立即让在途 future 抛
``BrokenProcessPool``，而不是像裸 ``multiprocessing.Pool.map`` 那样在
本机 Python 3.12 上永久等待——这是“中途退出可恢复”能被及时感知的前提。
"""

from __future__ import annotations

import multiprocessing as mp
import os
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass

import numpy as np

from .errors import WorkerFailed
from .model import contributions_core


# 工作进程全局状态（fork 继承 + initializer 注入）
_WORKER_X: np.ndarray | None = None
_WORKER_PACKS: dict[int, object] = {}


def _init_worker(X: np.ndarray, packs: list | None = None) -> None:
    global _WORKER_X, _WORKER_PACKS
    _WORKER_X = X
    _WORKER_PACKS = {id(pack): pack for pack in (packs or [])}


def contiguous_ranges(counts: np.ndarray, workers: int) -> list[tuple[int, int]]:
    """把 G 个规范组切成 ``p=min(workers,G)`` 个非空连续区间 ``[(a,b),...]``。

    沿规范组序贪心：当前段累计比较量达到平均负载就切；若到了“剩余每组必须
    各成一段”的位置则强制切，保证段数恰好为 p（即使前几组很短、末组是
    长组，也不会退化成单段）。长组不可拆分（组是原子单位），因此单段负载
    可能不均，但切分只影响谁算哪些组，不影响数值归约顺序。
    """
    g = int(len(counts))
    if g == 0:
        return []
    p = max(1, min(int(workers), g))
    total = int(counts.sum())
    ideal = total / p
    ranges: list[tuple[int, int]] = []
    start = 0
    acc = 0
    for gi in range(g):
        acc += int(counts[gi])
        cuts_done = len(ranges)
        ranges_needed_after = p - cuts_done - 1
        groups_after = g - 1 - gi
        if cuts_done >= p - 1:
            break
        enough_groups_left = groups_after >= ranges_needed_after
        reached_target = acc >= ideal
        must_cut = ranges_needed_after > 0 and groups_after == ranges_needed_after
        if enough_groups_left and (reached_target or must_cut):
            ranges.append((start, gi + 1))
            start = gi + 1
            acc = 0
    ranges.append((start, g))
    return ranges


def _fault_hit(fault_round, fault_group, round_index, gids) -> bool:
    return (
        fault_group is not None
        and fault_round is not None
        and int(round_index) == int(fault_round)
        and fault_group in gids
    )


def _run_range_shard_shared(task: tuple) -> tuple[list[str], np.ndarray, np.ndarray, int, int]:
    """fork 共享路径：从继承的打包轮次中取区间计算，任务本身很小。"""
    (pack_id, a, b, w, round_index, fault_round, fault_group) = task
    pack = _WORKER_PACKS.get(pack_id)
    assert pack is not None, "worker 未继承打包轮次"
    assert _WORKER_X is not None, "worker 未初始化特征矩阵"
    gids = list(pack.group_ids[a:b])
    if _fault_hit(fault_round, fault_group, round_index, gids):
        os._exit(2)  # 模拟工作进程中途硬退出（与崩溃 / SIGKILL 同路径）

    pair_start = int(pack.offsets[a])
    pair_end = int(pack.offsets[b])
    offsets_local = np.asarray(pack.offsets[a : b + 1] - pair_start, dtype=np.int64)
    losses, grads = contributions_core(
        pack.hi[pair_start:pair_end],
        pack.lo[pair_start:pair_end],
        np.asarray(pack.weights[a:b], dtype=np.float64),
        np.asarray(pack.counts[a:b], dtype=np.int64),
        offsets_local,
        _WORKER_X,
        w,
    )
    return gids, losses, grads, int(a), int(b)


def _run_range_shard_explicit(task: tuple) -> tuple[list[str], np.ndarray, np.ndarray]:
    """非 fork 回退路径：任务内携带区间数组。"""
    (gids, hi, lo, weights, counts, offsets_local, w,
     round_index, fault_round, fault_group) = task
    assert _WORKER_X is not None, "worker 未初始化特征矩阵"
    if _fault_hit(fault_round, fault_group, round_index, gids):
        os._exit(2)
    losses, grads = contributions_core(
        hi, lo, weights, counts, offsets_local, _WORKER_X, w
    )
    return list(gids), losses, grads


@dataclass
class FaultSpec:
    round_index: int | None = None
    group_id: str | None = None


class GroupPool:
    """复用的进程池；稳态训练只创建一次，跨轮复用。"""

    def __init__(self, workers: int, X: np.ndarray, packs: list | None = None):
        self.workers = max(1, int(workers))
        self._executor: ProcessPoolExecutor | None = None
        self._shared = False
        if self.workers > 1:
            methods = mp.get_all_start_methods()
            use_fork = "fork" in methods
            ctx = mp.get_context("fork") if use_fork else mp.get_context()
            # fork 下把打包轮次交给 initializer，子进程通过 COW 继承；
            # 这样每轮任务只需传递 pack_id 与区间。
            self._shared = use_fork and packs is not None
            init_packs = packs if self._shared else None
            self._executor = ProcessPoolExecutor(
                max_workers=self.workers,
                mp_context=ctx,
                initializer=_init_worker,
                initargs=(X, init_packs),
            )

    def compute_ranges(
        self,
        pack,
        ranges: list[tuple[int, int]],
        w: np.ndarray,
        round_index: int,
        fault: FaultSpec | None = None,
    ) -> list[tuple[list[str], np.ndarray, np.ndarray, int, int]]:
        """并行计算各连续区间，返回与 ranges 同序的
        ``(gids, losses, grads, g_start, g_end)``。"""
        assert self._executor is not None
        fault_round = fault.round_index if fault is not None else None
        fault_group = fault.group_id if fault is not None else None
        w_arr = np.asarray(w, dtype=np.float64)

        if self._shared:
            tasks = [
                (id(pack), int(a), int(b), w_arr, int(round_index),
                 fault_round, fault_group)
                for a, b in ranges
            ]
            try:
                return list(self._executor.map(_run_range_shard_shared, tasks))
            except Exception as exc:
                self.terminate()
                raise WorkerFailed(
                    f"并行工作进程在第 {round_index} 轮计算组贡献时退出: "
                    f"{type(exc).__name__}: {exc}"
                ) from exc

        # 回退路径：显式携带切片数组
        tasks = []
        for a, b in ranges:
            pair_start = int(pack.offsets[a])
            pair_end = int(pack.offsets[b])
            offsets_local = np.asarray(
                pack.offsets[a : b + 1] - pair_start, dtype=np.int64
            )
            tasks.append((
                list(pack.group_ids[a:b]),
                pack.hi[pair_start:pair_end],
                pack.lo[pair_start:pair_end],
                np.asarray(pack.weights[a:b], dtype=np.float64),
                np.asarray(pack.counts[a:b], dtype=np.int64),
                offsets_local,
                w_arr,
                int(round_index),
                fault_round,
                fault_group,
            ))
        try:
            raw = list(self._executor.map(_run_range_shard_explicit, tasks))
        except Exception as exc:
            self.terminate()
            raise WorkerFailed(
                f"并行工作进程在第 {round_index} 轮计算组贡献时退出: "
                f"{type(exc).__name__}: {exc}"
            ) from exc
        return [
            (gids, losses, grads, a, b)
            for (gids, losses, grads), (a, b) in zip(raw, ranges)
        ]

    def shutdown(self) -> None:
        if self._executor is not None:
            self._executor.shutdown(wait=True)
            self._executor = None

    def terminate(self) -> None:
        if self._executor is not None:
            self._executor.shutdown(wait=False, cancel_futures=True)
            self._executor = None

    def __enter__(self) -> "GroupPool":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        if exc_type is None:
            self.shutdown()
        else:
            self.terminate()
