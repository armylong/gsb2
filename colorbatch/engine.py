"""批处理引擎：回执去重诊断、分块执行、单进程/多进程同构归并。

关键不变量：

* :func:`execute_chunk` 是纯函数式计算：同样的段与参数，在任何进程、
  任何批次划分下产出逐字节一致的 :class:`SampleResult`。
* 跨块归并只用 :class:`Reduction` 的可合并统计；归并顺序（含
  ``imap_unordered`` 的完成顺序）只影响舍入位，不影响 1e-5 验收。
* :func:`deduplicate_receipts` 按稳定样本编号聚合回执，重复与冲突
  都出诊断；默认 ``fingerprint`` 策略的规范副本选择与到达顺序无关。
"""

from __future__ import annotations

import math
import multiprocessing as mp
import random
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional, Sequence

from .core import (
    ACCEPT_TOL,
    Calibration,
    FitInfo,
    Reduction,
    SampleResult,
    Segment,
    content_fingerprint,
    evaluate_segment,
    segment_from_record,
)


# ---------------------------------------------------------------------------
# 去重与重复诊断
# ---------------------------------------------------------------------------

@dataclass
class Variant:
    fingerprint: str
    segment: Segment
    count: int = 1
    first_seq: int = 0
    last_seq: int = 0


@dataclass
class DedupReport:
    receipts_total: int = 0
    unique_samples: int = 0
    duplicate_receipts: int = 0          # 每个编号除首条外的全部回执
    exact_duplicate_receipts: int = 0   # 与规范副本指纹相同的重复
    conflicting_receipts: int = 0       # 指纹不同于规范副本的回执数
    conflicting_sample_ids: list[str] = field(default_factory=list)
    rejected: list[dict[str, Any]] = field(default_factory=list)
    events: list[dict[str, Any]] = field(default_factory=list)
    policy: str = "fingerprint"

    def to_dict(self) -> dict[str, Any]:
        return {
            "policy": self.policy,
            "receipts_total": self.receipts_total,
            "unique_samples": self.unique_samples,
            "duplicate_receipts": self.duplicate_receipts,
            "exact_duplicate_receipts": self.exact_duplicate_receipts,
            "conflicting_receipts": self.conflicting_receipts,
            "conflicting_samples": self.conflicting_sample_ids,
            "rejected": self.rejected,
            "events": self.events,
        }


def deduplicate_receipts(receipts: Iterable[dict[str, Any]],
                         policy: str = "fingerprint",
                         *,
                         emit_events: bool = True) -> tuple[list[Segment], DedupReport]:
    """把回执流聚合成每编号一条规范段。

    policy:
      * ``fingerprint``（默认）：在同一编号的多个内容变体中，选指纹
        字典序最小者为规范副本（指纹相同再比首次到达序号）。结果与
        回执到达/返回顺序无关，适合乱序批次的严格对齐。
      * ``first``：选最早到达的变体（依赖输入顺序）。
      * ``last``：选最晚到达的变体（依赖输入顺序，模拟“后到的更正”）。
    """
    if policy not in ("fingerprint", "first", "last"):
        raise ValueError(f"未知去重策略: {policy}")

    # groups[sample_id][fingerprint] = Variant
    groups: dict[str, dict[str, Variant]] = {}
    report = DedupReport(policy=policy)

    for seq, rec in enumerate(receipts, start=1):
        report.receipts_total += 1
        if not isinstance(rec, dict):
            report.rejected.append({"arrival_seq": seq,
                                    "reason": "record_not_object"})
            if emit_events:
                report.events.append({"type": "rejected", "arrival_seq": seq,
                                     "reason": "record_not_object"})
            continue
        raw_id = rec.get("sample_id", rec.get("id", rec.get("sid")))
        sid = str(raw_id) if raw_id is not None else "<missing-id>"
        fp = content_fingerprint(rec)
        try:
            seg = segment_from_record(rec)
        except Exception as exc:  # 单条坏记录不拖垮整班，留诊断
            report.rejected.append({"arrival_seq": seq, "sample_id": sid,
                                    "reason": f"{type(exc).__name__}: {exc}"})
            if emit_events:
                report.events.append({"type": "rejected", "arrival_seq": seq,
                                      "sample_id": sid, "fingerprint": fp[:12],
                                      "reason": str(exc)})
            continue

        group = groups.setdefault(sid, {})
        variant = group.get(fp)
        if variant is None:
            group[fp] = Variant(fingerprint=fp, segment=seg,
                                count=1, first_seq=seq, last_seq=seq)
            if emit_events:
                report.events.append({"type": "accepted", "arrival_seq": seq,
                                      "sample_id": sid, "fingerprint": fp[:12]})
        else:
            variant.count += 1
            variant.last_seq = seq
            same_as_chosen = True  # 最终是否为规范副本在选择后再判定
            kind = "duplicate_exact"
            if emit_events:
                report.events.append({"type": kind, "arrival_seq": seq,
                                      "sample_id": sid, "fingerprint": fp[:12],
                                      "repeat_of_variant": variant.count})

    canonical: list[Segment] = []
    for sid, group in groups.items():
        variants = list(group.values())
        if policy == "fingerprint":
            chosen = min(variants, key=lambda v: (v.fingerprint, v.first_seq))
        elif policy == "first":
            chosen = min(variants, key=lambda v: v.first_seq)
        else:
            chosen = max(variants, key=lambda v: v.last_seq)

        total_receipts = sum(v.count for v in variants)
        n_variants = len(variants)
        report.unique_samples += 1
        report.duplicate_receipts += total_receipts - 1
        report.exact_duplicate_receipts += chosen.count - 1
        conflict_count = total_receipts - chosen.count
        report.conflicting_receipts += conflict_count
        if n_variants > 1:
            report.conflicting_sample_ids.append(sid)
            if emit_events:
                report.events.append({
                    "type": "conflicting_duplicate",
                    "sample_id": sid,
                    "variants": [
                        {"fingerprint": v.fingerprint, "receipts": v.count,
                         "first_seq": v.first_seq,
                         "chosen": v is chosen}
                        for v in sorted(variants, key=lambda v: v.first_seq)
                    ],
                    "conflicting_receipts": conflict_count,
                    "policy": policy,
                })
        canonical.append(chosen.segment)

    canonical.sort(key=lambda s: s.sample_id)
    report.conflicting_sample_ids.sort()
    return canonical, report


# ---------------------------------------------------------------------------
# 分块执行与进程池
# ---------------------------------------------------------------------------

@dataclass
class ChunkOutput:
    results: list[SampleResult]
    reduction: Reduction


def execute_chunk(segments: Sequence[Segment], theta: Calibration) -> ChunkOutput:
    """在一个执行单元内顺序计算若干段（worker 进程入口也调它）。"""
    results: list[SampleResult] = []
    reduction = Reduction()
    for seg in segments:
        result, seg_red = evaluate_segment(seg, theta)
        results.append(result)
        reduction.merge(seg_red)
    return ChunkOutput(results=results, reduction=reduction)


def _chunk_worker(task: tuple[list[Segment], float, float]) -> ChunkOutput:
    segments, gain, offset = task
    return execute_chunk(segments, Calibration(gain, offset))


class ChunkExecutor:
    """统一的本地执行器：workers=1 顺序执行；>1 用 spawn 进程池。

    进程池在多个批次间复用（持久化班次循环里只建一次）。
    """

    def __init__(self, workers: int = 1) -> None:
        self.workers = max(1, int(workers))
        self._pool: Optional[mp.pool.Pool] = None

    def __enter__(self) -> "ChunkExecutor":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def _ensure_pool(self) -> mp.pool.Pool:
        if self._pool is None:
            ctx = mp.get_context()  # 本机 macOS 默认 spawn，跨平台行为一致
            self._pool = ctx.Pool(processes=self.workers)
        return self._pool

    def map_chunks(self, chunks: Sequence[Sequence[Segment]],
                   theta: Calibration, *,
                   unordered: bool = False) -> list[ChunkOutput]:
        if not chunks:
            return []
        if self.workers <= 1:
            return [execute_chunk(list(c), theta) for c in chunks]
        pool = self._ensure_pool()
        tasks = [(list(c), theta.gain, theta.offset) for c in chunks]
        if unordered:
            # imap_unordered：返回顺序由完成先后决定，专门覆盖乱序回执场景。
            return list(pool.imap_unordered(_chunk_worker, tasks))
        return list(pool.map(_chunk_worker, tasks))

    def close(self) -> None:
        if self._pool is not None:
            self._pool.close()
            self._pool.join()
            self._pool = None


def chunk_segments(segments: Sequence[Segment], batch_size: int) -> list[list[Segment]]:
    if batch_size is None or batch_size <= 0:
        return [list(segments)]
    return [list(segments[i:i + batch_size])
            for i in range(0, len(segments), batch_size)]


# ---------------------------------------------------------------------------
# 一次完整批处理（内存路径，测试与 100 轮验收使用）
# ---------------------------------------------------------------------------

@dataclass
class BatchOutcome:
    theta0: Calibration
    theta_after: Calibration
    fit: FitInfo
    results_by_id: dict[str, SampleResult]
    reduction: Reduction
    dedup: DedupReport
    chunk_count: int
    workers: int
    order_note: str

    @property
    def results(self) -> list[SampleResult]:
        return [self.results_by_id[sid] for sid in sorted(self.results_by_id)]

    def summary(self) -> dict[str, Any]:
        return build_summary(self)


def build_summary(outcome: BatchOutcome) -> dict[str, Any]:
    red = outcome.reduction
    pooled = red.pooled_metrics()
    counts = {"processed": len(outcome.results_by_id),
              "ok": 0, "all_missing": 0}
    for res in outcome.results_by_id.values():
        if res.status == "ok":
            counts["ok"] += 1
        else:
            counts["all_missing"] += 1
    fit = outcome.fit
    loss_after = None
    if fit.applied and fit.sse_fit is not None and fit.n_points:
        loss_after = {
            "n_points": fit.n_points,
            "sse": fit.sse_fit,
            "rmse": math.sqrt(max(0.0, fit.sse_fit / fit.n_points)),
        }
    return {
        "initial_params": outcome.theta0.to_dict(),
        "updated_params": outcome.theta_after.to_dict(),
        "update": fit.to_dict(),
        "counts": {**counts, **{
            "receipts_total": outcome.dedup.receipts_total,
            "unique_samples": outcome.dedup.unique_samples,
            "duplicate_receipts": outcome.dedup.duplicate_receipts,
            "exact_duplicate_receipts": outcome.dedup.exact_duplicate_receipts,
            "conflicting_receipts": outcome.dedup.conflicting_receipts,
            "conflicting_samples": outcome.dedup.conflicting_sample_ids,
            "rejected": len(outcome.dedup.rejected),
        }},
        "loss_initial": pooled,
        "loss_after_update_fit": loss_after,
        "chunk_count": outcome.chunk_count,
        "workers": outcome.workers,
        "order_note": outcome.order_note,
        "accept_tol": ACCEPT_TOL,
    }


def run_segments(segments: Sequence[Segment],
                 theta: Calibration,
                 *,
                 batch_size: int = 64,
                 workers: int = 1,
                 rng: Optional[random.Random] = None,
                 shuffle_chunk_order: bool = False) -> tuple[dict[str, SampleResult],
                                                             Reduction, int]:
    """对已规范化段执行分块计算与归并，返回 ``(按编号结果, 归并统计, 块数)``。"""
    chunks = chunk_segments(segments, batch_size)
    with ChunkExecutor(workers) as executor:
        if workers <= 1 and rng is not None and shuffle_chunk_order and len(chunks) > 1:
            order = list(range(len(chunks)))
            rng.shuffle(order)
            outputs = [executor.map_chunks([chunks[i]], theta)[0] for i in order]
        else:
            outputs = executor.map_chunks(chunks, theta, unordered=(workers > 1))

    reduction = Reduction()
    by_id: dict[str, SampleResult] = {}
    for out in outputs:
        reduction.merge(out.reduction)
        for res in out.results:
            # 规范编号唯一；若调用方传入重复段，后到不覆盖已确认结果，
            # 但这种情况应在上层 deduplicate 阶段消除。
            by_id.setdefault(res.sample_id, res)
    return by_id, reduction, len(chunks)


def run_pipeline(receipts: Iterable[dict[str, Any]],
                 initial: Calibration | tuple[float, float] = (1.0, 0.0),
                 *,
                 batch_size: int = 64,
                 workers: int = 1,
                 rng: Optional[random.Random] = None,
                 duplicate_policy: str = "fingerprint",
                 shuffle_segments: bool = True,
                 return_order_shuffle: bool = True) -> BatchOutcome:
    """完整内存批处理：回执去重 -> （可选乱序）分块 -> 执行 -> 一次更新。

    这是验收脚本与测试使用的主入口；持久化班次走 :mod:`colorbatch.store`，
    但二者共用同一套 :func:`execute_chunk` / :class:`Reduction`。
    """
    if isinstance(initial, Calibration):
        theta0 = initial
    else:
        theta0 = Calibration(float(initial[0]), float(initial[1]))

    canonical, dedup = deduplicate_receipts(receipts, policy=duplicate_policy)

    segments = list(canonical)
    if rng is not None and shuffle_segments and len(segments) > 1:
        rng.shuffle(segments)

    by_id, reduction, n_chunks = run_segments(
        segments, theta0, batch_size=batch_size, workers=workers,
        rng=rng, shuffle_chunk_order=return_order_shuffle,
    )

    fit = reduction.moments.fit(theta0)
    theta_after = (Calibration(fit.gain, fit.offset)
                    if fit.applied and fit.gain is not None and fit.offset is not None
                    else theta0)

    order_note = (f"policy={duplicate_policy};batch_size={batch_size};"
                  f"workers={workers};shuffle={rng is not None}")
    return BatchOutcome(
        theta0=theta0, theta_after=theta_after, fit=fit,
        results_by_id=by_id, reduction=reduction, dedup=dedup,
        chunk_count=n_chunks, workers=workers, order_note=order_note,
    )


def merge_outcomes(outcomes: Sequence[BatchOutcome],
                   theta0: Optional[Calibration] = None) -> BatchOutcome:
    """把多个分片/多个本地进程各自跑完的 :class:`BatchOutcome` 汇总。

    适用场景：把同一批样本按编号或文件拆给几个独立进程/机器分别
    ``run_pipeline``，再把结果收回来。归并只合并可加统计与按编号结果，
    因此汇总后的逐项结果与单进程一次跑完全一致，参数只差舍入位。

    要求各分片使用同一初始参数（默认取第一个 outcome 的 theta0）；
    分片之间样本编号应互不重叠（重叠回执应先经去重）。
    """
    if not outcomes:
        raise ValueError("merge_outcomes 至少需要一个分片结果")
    base = outcomes[0]
    theta = theta0 or base.theta0
    reduction = Reduction()
    by_id: dict[str, SampleResult] = {}
    merged_dedup = DedupReport(policy="shard-merge")
    chunk_total = 0
    for out in outcomes:
        if abs(out.theta0.gain - theta.gain) > 0.0 or abs(
                out.theta0.offset - theta.offset) > 0.0:
            raise ValueError("各分片的初始校准参数不一致，不能合并同一更新")
        reduction.merge(out.reduction)
        chunk_total += out.chunk_count
        for sid, res in out.results_by_id.items():
            if sid in by_id:
                # 分片重叠：保留先到结果并在诊断里留痕，绝不重复计数统计。
                merged_dedup.rejected.append(
                    {"sample_id": sid, "reason": "overlapping_shard_id_ignored"})
                continue
            by_id[sid] = res
        d = out.dedup
        merged_dedup.receipts_total += d.receipts_total
        merged_dedup.unique_samples += d.unique_samples
        merged_dedup.duplicate_receipts += d.duplicate_receipts
        merged_dedup.exact_duplicate_receipts += d.exact_duplicate_receipts
        merged_dedup.conflicting_receipts += d.conflicting_receipts
        merged_dedup.conflicting_sample_ids.extend(d.conflicting_sample_ids)
        merged_dedup.rejected.extend(d.rejected)
        merged_dedup.events.extend(d.events)
    merged_dedup.conflicting_sample_ids.sort()

    fit = reduction.moments.fit(theta)
    theta_after = (Calibration(fit.gain, fit.offset)
                    if fit.applied and fit.gain is not None and fit.offset is not None
                    else theta)
    return BatchOutcome(
        theta0=theta, theta_after=theta_after, fit=fit,
        results_by_id=by_id, reduction=reduction, dedup=merged_dedup,
        chunk_count=chunk_total, workers=sum(o.workers for o in outcomes),
        order_note=f"merged {len(outcomes)} shards",
    )


def _shard_worker(task: tuple[list[dict[str, Any]], tuple[float, float], int]
                  ) -> BatchOutcome:
    """进程池分片入口：在独立进程内对一个分片跑完整流水线。"""
    records, initial_pair, batch_size = task
    return run_pipeline(records, Calibration(*initial_pair),
                        batch_size=batch_size, workers=1)
