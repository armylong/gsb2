"""确定性训练引擎：单/多进程同构的小批 SGD，崩溃可精确接续。

确定性约定
==========
* 样本顺序完全由台账 ``confirmed_seq`` 决定（阶段创建序 + 工单 ID 字节序），
  与分块方式、进程数无关；
* 每个小批按连续行切成若干分片，多进程只把分片前向/反向派给子进程，
  驱动按固定分片序合并梯度与损失，单进程走同一个函数的同进程快路径，
  二者数学同构，唯一差别是浮点结合律的末位舍入（远小于 1e-7）；
* 参数与梯度全部 float64，优化器为无动量的朴素 SGD，无随机环节；
* 学习率与批大小取自阶段封存时持久化的策略，接续时命令行无法改动。
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from multiprocessing import get_context
from typing import Callable, Optional

import numpy as np

from . import model as mdl
from .checkpoint import load_checkpoint, save_checkpoint
from .diagnostics import EventLog
from .journal import Journal
from .model import (
    GROUP_PARAMS,
    PARAM_GROUPS,
    all_checksums,
    forward,
    group_checksum,
    init_params,
    sgd_step,
)
from .stages import StagePhase, project_features


# ---------------------------------------------------------------- 分片计算
def shard_compute(params: dict[str, np.ndarray], X: np.ndarray, y: np.ndarray,
                  projection) -> dict:
    """一个分片的前向+反向，返回未除批大小的梯度和与损失和。

    纯函数：同样的输入字节必然产生同样的输出字节，可在子进程中运行。
    """
    X64 = project_features(X, projection)
    probs, a1 = forward(params, X64)
    n = X64.shape[0]
    loss_sum = float(-np.log(probs[np.arange(n), y]).sum())
    grads = mdl.backward(params, X64, y, probs, a1)
    # backward 内部除以了 n，这里还原成求和，交由驱动按总分片统一归一，
    # 保证多片合并与整片计算只有结合律舍入差异。
    grad_sums = {k: g * n for k, g in grads.items()}
    return {"loss_sum": loss_sum, "grad_sums": grad_sums, "n": n}


def _worker_entry(payload):
    """子进程入口（模块级函数，spawn/fork 都安全）。"""
    params, X, y, projection = payload
    return shard_compute(params, X, y, projection)


def _split_rows(n: int, n_workers: int) -> list[tuple[int, int]]:
    base, rem = divmod(n, n_workers)
    spans, start = [], 0
    for w in range(n_workers):
        size = base + (1 if w < rem else 0)
        end = start + size
        if start < end:
            spans.append((start, end))
        start = end
    return spans


def batch_step(params: dict[str, np.ndarray], X: np.ndarray, y: np.ndarray,
               projection, n_workers: int) -> tuple[float, dict[str, np.ndarray]]:
    """一个小批的确定性一步：返回 (平均损失, 批平均梯度)。"""
    n = X.shape[0]
    spans = _split_rows(n, max(1, min(n_workers, n)))
    results: list[dict] = []
    if len(spans) == 1:
        # 同进程快路径：与子进程调用完全相同的纯函数
        results.append(shard_compute(params, X, y, projection))
    else:
        payloads = [(params, X[a:b], y[a:b], projection) for a, b in spans]
        ctx = get_context("spawn" if os.name == "nt" else "fork")
        with ctx.Pool(processes=len(spans)) as pool:
            results = pool.map(_worker_entry, payloads)
    total_loss = 0.0
    acc = {k: np.zeros_like(params[k]) for k in GROUP_PARAMS["input"] + GROUP_PARAMS["hidden"]}
    # 固定分片序累加——这是单/多进程结果一致的关键。
    for res in results:
        total_loss += res["loss_sum"]
        for k in acc:
            acc[k] += res["grad_sums"][k]
    grads = {k: g / n for k, g in acc.items()}
    return total_loss / n, grads


# ---------------------------------------------------------------- 训练器
@dataclass
class TrainResult:
    stage_id: int
    n_steps: int
    n_tickets: int
    losses: list[float]
    resumed: bool
    no_update: bool


class Trainer:
    def __init__(
        self,
        journal: Journal,
        ckpt_path: str,
        events: EventLog,
        n_workers: int = 1,
        ckpt_every: int = 1,
        fault_hook: Optional[Callable[[str, int], None]] = None,
    ):
        self.journal = journal
        self.ckpt_path = ckpt_path
        self.events = events
        self.n_workers = max(1, int(n_workers))
        self.ckpt_every = max(1, int(ckpt_every))
        # 测试用故障注入：在 ("after_checkpoint"|"before_commit"|"after_commit", batch_idx)
        # 时机回调，抛异常即模拟进程崩溃。
        self.fault_hook = fault_hook
        # 已发事件的 update_seq，跨崩溃重跑时保证事件幂等。
        # 以台账 update_log 为准：崩溃可能发生在事件 emit 之前，
        # 接续时由 reconcile 补登台账、由本集合判断哪些事件还需补发。
        self._emitted_update_seqs: set[int] = set()

    def _load_or_init(self, stage_id: int):
        spec = self.journal.model_spec
        stage = self.journal.get_stage(stage_id)
        if stage["phase"] != StagePhase.SEALED:
            raise RuntimeError(f"阶段 {stage_id} 未封存（{stage['phase'].value}），不能训练")
        resumed = False
        import pathlib
        if pathlib.Path(self.ckpt_path).exists():
            ck = load_checkpoint(self.ckpt_path)
            ck_spec = ck["model_spec"]
            ck_stage = ck["meta"]["stage_id"]
            if ck_stage == stage_id:
                # 同阶段：崩溃接续。检查点领先于台账的部分由 reconcile 补登，
                # 保证任何崩溃点都不重放优化步。
                if ck_spec != spec:
                    raise RuntimeError("同阶段检查点 ModelSpec 与台账不一致")
                repair = self.journal.reconcile_checkpoint(ck["meta"])
                self.events.emit("reconcile_resume", **repair)
                params = ck["params"]
                max_seq = self.journal.db.execute(
                    "SELECT COALESCE(MAX(update_seq),0) FROM update_log"
                ).fetchone()[0]
                self.journal._put_meta("next_update_seq", str(int(max_seq) + 1))
                # 事件补发：崩溃可能发生在 emit 之前（无论台账是否已提交），
                # 凡台账已有而事件缺失的 update，按 update_log 原样补发。
                from .diagnostics import read_events
                emitted = {int(e["update_seq"]) for e in read_events(self.events.path)
                           if e.get("kind") == "update"}
                for upd in self.journal.list_updates(stage_id):
                    seq = upd["update_seq"]
                    self._emitted_update_seqs.add(seq)
                    if seq not in emitted:
                        self.events.emit(
                            "update", update_seq=seq, stage_id=upd["stage_id"],
                            first_ticket_seq=upd["first_ticket_seq"],
                            last_ticket_seq=upd["last_ticket_seq"],
                            n_tickets=upd["n_tickets"], mean_loss=upd["mean_loss"],
                            checksums=upd["checksums"], replayed=True,
                        )
                resumed = True
            elif ck_stage < stage_id:
                # 阶段交接：上一阶段必须已训练完并 closed，检查点作为本阶段初值
                prev = self.journal.get_stage(ck_stage)
                if prev["phase"] != StagePhase.CLOSED:
                    raise RuntimeError(
                        f"检查点来自未交接的阶段 {ck_stage}，不能作为阶段 "
                        f"{stage_id} 的初值"
                    )
                # 本阶段是否已有更新，以 update_log 为准；
                # last_consumed_seq 含上阶段结转工单，不能用于此判断。
                stage_updates = self.journal.db.execute(
                    "SELECT COUNT(*) FROM update_log WHERE stage_id=?", (stage_id,)
                ).fetchone()[0]
                if stage_updates > 0:
                    raise RuntimeError(
                        f"阶段 {stage_id} 已有更新但检查点仍指向上一阶段"
                    )
                params = ck["params"]
                if ck_spec != spec:
                    # 换列增维：投影与维度由阶段策略担保
                    if (ck_spec.n_hidden != spec.n_hidden
                            or ck_spec.n_classes != spec.n_classes
                            or ck_spec.init_seed != spec.init_seed):
                        raise RuntimeError("检查点 ModelSpec 与台账不一致")
                    if spec.n_features < ck_spec.n_features:
                        raise RuntimeError("换列只允许增维，检查点维度反而更大")
                    if stage["policy"].feature_projection is None or len(
                        stage["policy"].feature_projection
                    ) != spec.n_features:
                        raise RuntimeError("换列阶段缺少与新维度匹配的投影")
                    params = mdl.expand_input(params, spec.n_features)
            else:
                raise RuntimeError(
                    f"检查点属于未来阶段 {ck_stage}，当前阶段 {stage_id}"
                )
        else:
            stage_updates = self.journal.db.execute(
                "SELECT COUNT(*) FROM update_log WHERE stage_id=?", (stage_id,)
            ).fetchone()[0]
            if stage_updates > 0:
                raise RuntimeError(
                    "台账已有训练更新但检查点缺失，无法保证 exactly-once，拒绝接续"
                )
            params = init_params(
                spec.n_features, spec.n_hidden, spec.n_classes, spec.init_seed
            )
        # 冻结组入口校验：封存快照必须与当前参数逐字节同校验和
        if stage["frozen_checksums"]:
            now = all_checksums(params)
            for group, digest in stage["frozen_checksums"].items():
                if now[group] != digest:
                    raise RuntimeError(
                        f"阶段 {stage_id} 冻结组 {group} 校验和与封存快照不一致"
                    )
        # 阶段交接（检查点来自更早的阶段）或全新阶段：立刻落一个「本阶段零进度」
        # 检查点翻页，确保之后任何崩溃点的检查点 stage_id 都与台账阶段一致。
        entry_row = self.journal.db.execute(
            "SELECT COALESCE(MAX(last_ticket_seq),0) FROM update_log WHERE stage_id=?",
            (stage_id,),
        ).fetchone()[0]
        if (not resumed) and (
            not pathlib.Path(self.ckpt_path).exists()
            or load_checkpoint(self.ckpt_path)["meta"]["stage_id"] != stage_id
        ):
            save_checkpoint(
                self.ckpt_path, params=params, model_spec=self.journal.model_spec,
                stage_id=stage_id,
                last_consumed_seq=int(entry_row),
                next_update_seq=int(self.journal._get_meta("next_update_seq")),
                pending_updates=[], extra={"stage_entry": True},
            )
            self.events.emit("stage_entry_checkpoint", stage_id=stage_id)
        return params, stage, resumed

    def _verify_frozen(self, params, stage):
        if stage["frozen_checksums"]:
            now = all_checksums(params)
            for group, digest in stage["frozen_checksums"].items():
                if now[group] != digest:
                    raise RuntimeError(f"冻结组 {group} 在训练中发生变化")

    def train_stage(self, stage_id: int) -> TrainResult:
        params, stage, resumed = self._load_or_init(stage_id)
        policy = stage["policy"]
        # 本阶段水位以本阶段 update_log 的末条为准。结转工单可能携带上阶段的
        # consumed_seq，MAX(consumed_seq) 不能代表本阶段进度。
        row = self.journal.db.execute(
            "SELECT COALESCE(MAX(last_ticket_seq),0) FROM update_log WHERE stage_id=?",
            (stage_id,),
        ).fetchone()
        after_seq = int(row[0])
        total = self.journal.stage_size(stage_id)
        self.events.emit(
            "train_start", stage_id=stage_id, resumed=resumed,
            after_seq=after_seq, stage_size=total,
            trainable_groups=list(policy.trainable_groups),
            frozen_groups=list(policy.frozen_groups),
            n_workers=self.n_workers, batch_size=policy.batch_size, lr=policy.lr,
        )
        if total == 0:
            # 本阶段没有任何带有效标签的确认工单：零次更新，只留边界事件与检查点
            save_checkpoint(
                self.ckpt_path, params=params, model_spec=self.journal.model_spec,
                stage_id=stage_id, last_consumed_seq=0,
                next_update_seq=int(self.journal._get_meta("next_update_seq")),
                pending_updates=[], extra={"no_update": True},
            )
            self.events.emit("no_update", stage_id=stage_id, reason="no_confirmed_label")
            self.events.emit("train_end", stage_id=stage_id, n_steps=0, n_tickets=0)
            return TrainResult(stage_id, 0, 0, [], resumed, True)

        losses: list[float] = []
        n_steps = 0
        n_tickets = 0
        batch_idx = 0
        for batch in self.journal.iter_confirmed_batches(
            stage_id, policy.batch_size, after_seq
        ):
            batch_idx += 1
            mean_loss, grads = batch_step(
                params, batch["X"], batch["y"],
                policy.feature_projection, self.n_workers,
            )
            sgd_step(params, grads, policy.trainable_groups, policy.lr)
            self._verify_frozen(params, stage)

            update_seq = int(self.journal._get_meta("next_update_seq"))
            self.journal._put_meta("next_update_seq", str(update_seq + 1))
            update_row = {
                "update_seq": update_seq,
                "stage_id": stage_id,
                "first_ticket_seq": batch["first_seq"],
                "last_ticket_seq": batch["last_seq"],
                "n_tickets": len(batch["y"]),
                "mean_loss": mean_loss,
                "lr": policy.lr,
                "checksums": all_checksums(params),
                "event_id": f"u{update_seq}",
            }
            # 崩溃协议第一步：检查点先行（含悬置更新行），原子落盘
            save_checkpoint(
                self.ckpt_path, params=params, model_spec=self.journal.model_spec,
                stage_id=stage_id,
                last_consumed_seq=batch["last_seq"],
                next_update_seq=update_seq + 1,
                pending_updates=[update_row],
            )
            if self.fault_hook is not None:
                self.fault_hook("after_checkpoint", batch_idx)
            # 崩溃协议第二步：台账提交（更新日志 + consumed 标记同事务）
            self.journal.commit_batch(update_row)
            if self.fault_hook is not None:
                self.fault_hook("after_commit", batch_idx)
            # 崩溃重跑会再次走到这里：按 update_seq 幂等，同一更新只记一次事件
            if update_seq not in self._emitted_update_seqs:
                self._emitted_update_seqs.add(update_seq)
                self.events.emit(
                    "update",
                    update_seq=update_seq, stage_id=stage_id,
                    first_ticket_seq=batch["first_seq"],
                    last_ticket_seq=batch["last_seq"],
                    n_tickets=len(batch["y"]), mean_loss=mean_loss,
                    checksums=update_row["checksums"],
                )
            if batch_idx % self.ckpt_every == 0:
                self.events.emit(
                    "checkpoint", stage_id=stage_id, update_seq=update_seq,
                    last_consumed_seq=batch["last_seq"],
                )
            losses.append(mean_loss)
            n_steps += 1
            n_tickets += len(batch["y"])
            after_seq = batch["last_seq"]

        # 收尾检查点：无悬置更新（台账已全部提交）
        save_checkpoint(
            self.ckpt_path, params=params, model_spec=self.journal.model_spec,
            stage_id=stage_id, last_consumed_seq=after_seq,
            next_update_seq=int(self.journal._get_meta("next_update_seq")),
            pending_updates=[],
        )
        self._verify_frozen(params, stage)
        self.events.emit("train_end", stage_id=stage_id, n_steps=n_steps,
                         n_tickets=n_tickets, final_consumed_seq=after_seq)
        return TrainResult(stage_id, n_steps, n_tickets, losses, resumed, False)


def predict_stream(ckpt_path: str, chunk_paths: list[str], out_path: str,
                   projection=None, predict_batch: int = 4096) -> int:
    """用检查点对分块逐批预测复测步骤，输出 JSONL，返回工单数。

    纯函数式推理：同检查点 + 同分块，任何进程数下输出一致。
    """
    import json
    from .schema import open_chunk

    ck = load_checkpoint(ckpt_path)
    params = ck["params"]
    written = 0
    with open(out_path, "w", encoding="utf-8") as out:
        for path in chunk_paths:
            with open_chunk(path) as reader:
                buf_X, buf_ids = [], []

                def flush():
                    nonlocal written, buf_X, buf_ids
                    if not buf_X:
                        return
                    X = np.ascontiguousarray(np.concatenate(buf_X, axis=0))
                    X64 = project_features(X, projection)
                    pred = mdl.predict(params, X64)
                    for tid, p in zip(buf_ids, pred.tolist()):
                        out.write(json.dumps(
                            {"ticket_id": tid, "pred_step": int(p)},
                            ensure_ascii=False) + "\n")
                    written += len(buf_ids)
                    buf_X, buf_ids = [], []

                for rec in reader:
                    buf_X.append(rec.features.reshape(1, -1))
                    buf_ids.append(rec.ticket_id)
                    if len(buf_ids) >= predict_batch:
                        flush()
                flush()
    return written
