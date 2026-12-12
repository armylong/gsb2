"""训练引擎：一轮业务样本 -> 一次有效参数更新；顺序执行多轮并支持恢复。

数值对齐的落点在 :func:`run_round_once`：无论 workers=1 还是 2~4，每个组的
逐组损失/梯度都由同一个分段核计算；并行结果按规范组位置填回后，与单进程
使用同一份规范数组做归约（``losses.sum`` / ``grads.sum``）和同一个更新
公式，因此不同进程数下每次有效更新逐位一致。
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Any

import numpy as np

from . import ENGINE_KIND, __version__
from .canonical import (
    Dataset,
    PackedRound,
    hash_float_array,
    load_dataset,
    pack_all,
)
from .errors import RunStateError, WorkerFailed
from .model import LinearRankModel, packed_group_contributions
from .parallel import FaultSpec, GroupPool, contiguous_ranges
from .records import RunStore, utc_now_iso


@dataclass
class TrainOptions:
    data_dir: str
    run_dir: str
    workers: int = 1
    seed: int = 20261212
    init_scale: float = 0.05
    lr: float = 0.2
    l2: float = 0.0
    init_file: str | None = None
    auto_register_groups: bool = False
    max_rounds: int | None = None
    resume: bool = False
    fault_round: int | None = None
    fault_group: str | None = None
    crash_after_committed: int | None = None
    quiet: bool = False


@dataclass
class RoundOutcome:
    round_index: int
    round_id: str
    empty: bool
    loss: float
    grad_norm: float
    update_norm: float
    n_pairs: int
    n_groups: int
    params_before: str
    params_after: str
    losses: np.ndarray | None = None   # 规范组序的逐组损失 [G]
    grads: np.ndarray | None = None   # 规范组序的逐组梯度 [G,d]


def build_model_from_config(ds: Dataset, config: dict[str, Any]) -> LinearRankModel:
    dim = ds.photos.dim
    init_file = config.get("init_file")
    if init_file:
        model = LinearRankModel.load(init_file)
        if model.dim != dim:
            raise RunStateError(f"初始权重维度 {model.dim} 与特征维度 {dim} 不一致")
        return model
    return LinearRankModel.seeded(
        dim,
        seed=int(config.get("seed", 20261212)),
        init_scale=float(config.get("init_scale", 0.05)),
    )


def canonical_group_arrays(
    pack: PackedRound,
    X: np.ndarray,
    w: np.ndarray,
    workers: int,
    pool: GroupPool | None,
    round_index: int,
    fault: FaultSpec | None,
) -> tuple[np.ndarray, np.ndarray]:
    """返回规范组序的 ``(losses[G], grads[G,d])``——单进程/并行共用组装点。"""
    g = pack.n_groups
    d = w.shape[0]
    if workers <= 1 or pool is None:
        return packed_group_contributions(pack, X, w)

    ranges = contiguous_ranges(pack.counts, workers)
    shard_outputs = pool.compute_ranges(pack, ranges, w, round_index, fault)

    losses = np.zeros(g, dtype=np.float64)
    grads = np.zeros((g, d), dtype=np.float64)
    covered = 0
    for gids, shard_losses, shard_grads, a, b in shard_outputs:
        k = b - a
        if list(gids) != list(pack.group_ids[a:b]):
            raise WorkerFailed(f"第 {round_index} 轮区间 [{a},{b}) 返回的组 ID 顺序不对应")
        if shard_losses.shape != (k,) or shard_grads.shape != (k, d):
            raise WorkerFailed(f"第 {round_index} 轮区间 [{a},{b}) 返回数组形状异常")
        losses[a:b] = shard_losses
        grads[a:b, :] = shard_grads
        covered += k
    if covered != g:
        raise WorkerFailed(f"第 {round_index} 轮组贡献覆盖不全: {covered}/{g}")
    return losses, grads


def run_round_once(
    pack: PackedRound,
    model: LinearRankModel,
    X: np.ndarray,
    workers: int,
    pool: GroupPool | None,
    round_index: int,
    fault: FaultSpec | None,
    lr: float,
    l2: float,
) -> RoundOutcome:
    """计算一轮并就地执行一次参数更新（空轮不改参数）。"""
    losses, grads = canonical_group_arrays(
        pack, X, model.w, workers, pool, round_index, fault
    )
    n_pairs = int(pack.counts.sum())
    params_before = model.params_hash()

    if n_pairs == 0 or pack.n_groups == 0:
        return RoundOutcome(
            round_index=round_index,
            round_id=pack.round_id,
            empty=True,
            loss=0.0,
            grad_norm=0.0,
            update_norm=0.0,
            n_pairs=0,
            n_groups=0,
            params_before=params_before,
            params_after=params_before,
            losses=losses,
            grads=grads,
        )

    # 规范组序上的归约：单进程与并行拿到的是逐组相同、顺序相同的数组。
    loss_total = float(losses.sum(dtype=np.float64))
    grad = grads.sum(axis=0, dtype=np.float64)
    grad_norm = float(np.sqrt(float(np.sum(grad * grad, dtype=np.float64))))

    w_before = model.w
    grad_eff = grad + float(l2) * w_before
    delta = -float(lr) * grad_eff
    model.w = np.asarray(w_before + delta, dtype=np.float64)
    update_norm = float(np.sqrt(float(np.sum(delta * delta, dtype=np.float64))))
    params_after = model.params_hash()

    return RoundOutcome(
        round_index=round_index,
        round_id=pack.round_id,
        empty=False,
        loss=loss_total,
        grad_norm=grad_norm,
        update_norm=update_norm,
        n_pairs=n_pairs,
        n_groups=pack.n_groups,
        params_before=params_before,
        params_after=params_after,
        losses=losses,
        grads=grads,
    )


class Trainer:
    def __init__(self, options: TrainOptions):
        self.opts = options
        self.store = RunStore(options.run_dir)
        self.ds = load_dataset(options.data_dir, allow_unknown_group=options.auto_register_groups)
        self.packed = pack_all(self.ds)
        if options.max_rounds is not None:
            self.packed = self.packed[: max(0, int(options.max_rounds))]
        self.config_hash: str | None = None
        self.resume_config: dict[str, Any] | None = None

    def _config_payload(self) -> dict[str, Any]:
        o = self.opts
        return {
            "sev_rank_version": __version__,
            "engine": ENGINE_KIND,
            "model_kind": LinearRankModel.kind,
            "data_dir": str(self.ds.data_dir),
            "dataset_hash": self.ds.dataset_hash,
            "features_hash": self.ds.features_hash,
            "annotations_hash": self.ds.annotations_hash,
            "n_photos": len(self.ds.photos),
            "dim": self.ds.photos.dim,
            "n_rounds": len(self.packed),
            "workers": int(o.workers),
            "seed": int(o.seed),
            "init_scale": float(o.init_scale),
            "lr": float(o.lr),
            "l2": float(o.l2),
            "init_file": o.init_file,
            "auto_register_groups": bool(o.auto_register_groups),
            "python": os.sys.version.split()[0],
            "numpy": np.__version__,
        }

    def _build_record(self, i: int, pack: PackedRound, out: RoundOutcome,
                      elapsed: float) -> dict[str, Any]:
        round_hash = None
        if i < len(self.ds.rounds):
            from .canonical import round_canonical_hash

            round_hash = round_canonical_hash(self.ds.rounds[i])
        return {
            "run_id": self.store.run_id,
            "round_index": i,
            "round_id": pack.round_id,
            "round_hash": round_hash,
            "status": "empty" if out.empty else "updated",
            "workers": int(self.opts.workers),
            "engine": ENGINE_KIND,
            "config_hash": self.config_hash,
            "params_before_sha256": out.params_before,
            "params_after_sha256": out.params_after,
            "loss": None if out.empty else out.loss,
            "grad_norm": out.grad_norm,
            "update_norm": out.update_norm,
            "n_groups": out.n_groups,
            "n_valid_pairs": out.n_pairs,
            "group_details": [
                {
                    "group_id": pack.group_ids[g],
                    "weight": float(pack.weights[g]),
                    "n_pairs": int(pack.counts[g]),
                    "loss": float(out.losses[g]),
                    "grad_sha256": hash_float_array(out.grads[g]),
                }
                for g in range(pack.n_groups)
            ],
            "elapsed_sec": elapsed,
            "ts": utc_now_iso(),
        }

    def run(self) -> dict[str, Any]:
        o = self.opts
        store = self.store
        total = len(self.packed)

        if o.resume:
            old_config = store.read_config()
            self.resume_config = old_config
            # 数据内容的规范哈希必须一致：允许文件内行序变化，不允许样本内容变化。
            if old_config.get("dataset_hash") != self.ds.dataset_hash:
                raise RunStateError(
                    "恢复时数据的规范哈希与运行配置不一致（样本内容已变化？）。\n"
                    f"  记录于配置: {old_config.get('dataset_hash')}\n"
                    f"  当前数据  : {self.ds.dataset_hash}\n"
                    "注意：仅改变文件内比较行/组块顺序不会改变规范哈希，可安全重放。"
                )
            store.run_id = old_config.get("run_id", store.run_id)
            model = build_model_from_config(self.ds, old_config)
            cursor, loaded_model, warnings = store.resume_cursor_and_model()
            for w in warnings:
                print(f"[resume] 警告: {w}", flush=True)
            if loaded_model is not None:
                model = loaded_model
            self.config_hash = old_config.get("config_hash")
            if cursor > total:
                raise RunStateError(
                    f"记录中有 {cursor} 轮，但当前数据只有 {total} 轮，无法恢复"
                )
            lr = float(old_config.get("lr", o.lr))
            l2 = float(old_config.get("l2", o.l2))
            print(f"[resume] run_id={store.run_id} 从第 {cursor} 轮之后继续"
                  f"（已提交 {cursor}/{total} 轮，不重复有效更新）", flush=True)
        else:
            if store.records_path.is_file() and store.read_records():
                raise RunStateError(
                    f"{store.dir} 已存在更新记录；如要继续请使用 --resume"
                )
            config = store.write_config(self._config_payload())
            self.config_hash = config["config_hash"]
            model = build_model_from_config(self.ds, config)
            cursor = 0
            lr, l2 = float(o.lr), float(o.l2)
            store.write_status(
                "running", pid=os.getpid(), workers=int(o.workers),
                total_rounds=total, committed_rounds=0,
            )
            print(f"[train] 数据 {self.ds.data_dir}：{len(self.ds.photos)} 张照片、"
                  f"{len(self.ds.group_weights)} 个组、{total} 轮；workers={o.workers}；"
                  f"lr={lr} l2={l2} seed={o.seed}", flush=True)

        if cursor >= total:
            ids = self.ds.photos.ids
            scores = model.scores(self.ds.photos.X)
            store.write_scores(ids, scores)
            store.write_status("completed", committed_rounds=total,
                               params_sha256=model.params_hash(), resumed=True)
            print(f"[resume] 该运行已完成（{total} 轮），未重复任何更新；分数已核对写出。",
                  flush=True)
            return {"run_dir": str(store.dir), "completed": True, "rounds": total}

        fault = None
        if o.fault_round is not None or o.fault_group is not None:
            fault = FaultSpec(round_index=o.fault_round, group_id=o.fault_group)

        pool = GroupPool(o.workers, self.ds.photos.X, packs=self.packed) if o.workers > 1 else None
        committed = cursor
        try:
            for i in range(cursor, total):
                pack = self.packed[i]
                t0 = time.perf_counter()
                try:
                    out = run_round_once(
                        pack, model, self.ds.photos.X, o.workers, pool, i, fault,
                        lr=lr, l2=l2,
                    )
                except WorkerFailed:
                    store.write_status(
                        "interrupted", pid=os.getpid(), workers=int(o.workers),
                        committed_rounds=committed, total_rounds=total,
                        at_round=i, reason="worker_exited",
                    )
                    raise
                elapsed = time.perf_counter() - t0

                record = self._build_record(i, pack, out, elapsed)
                saved = store.append_record(record)
                store.save_checkpoint(model, i + 1, saved, self.config_hash or "")
                store.write_status(
                    "running", pid=os.getpid(), workers=int(o.workers),
                    committed_rounds=i + 1, total_rounds=total, last_round_id=pack.round_id,
                )
                committed = i + 1

                if not o.quiet:
                    if out.empty:
                        print(f"[round {i:>3}/{total}] {pack.round_id}: 无有效比较，跳过更新"
                              f"（参数不变）", flush=True)
                    else:
                        print(
                            f"[round {i:>3}/{total}] {pack.round_id}: loss={out.loss:.12f} "
                            f"grad_norm={out.grad_norm:.12e} update_norm={out.update_norm:.12e} "
                            f"pairs={out.n_pairs} groups={out.n_groups} "
                            f"({elapsed * 1000:.2f}ms, workers={o.workers})",
                            flush=True,
                        )

                if (o.crash_after_committed is not None
                        and committed - cursor >= int(o.crash_after_committed)
                        and not o.resume):
                    print(f"[fault] 已提交 {o.crash_after_committed} 轮，模拟协调进程硬退出 (137)",
                          flush=True)
                    raise SystemExit(137)
        finally:
            if pool is not None:
                pool.shutdown()

        scores = model.scores(self.ds.photos.X)
        store.write_scores(self.ds.photos.ids, scores)
        store.write_status(
            "completed", pid=os.getpid(), workers=int(o.workers),
            committed_rounds=total, total_rounds=total,
            params_sha256=model.params_hash(),
        )
        print(f"[done] 训练完成：{total} 轮流程；分数 -> {store.scores_path}", flush=True)
        print(f"[done] 记录与恢复点 -> {store.records_path} / {store.checkpoint_meta_path}",
              flush=True)
        return {
            "run_dir": str(store.dir),
            "completed": True,
            "rounds": total,
            "n_photos": len(self.ds.photos),
            "params_hash": model.params_hash(),
            "scores_path": str(store.scores_path),
        }
