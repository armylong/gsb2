"""周期梯度累积训练器: 乱序到达、掩码打包、幂等去重、暂停/恢复。

更新周期语义 (与 :mod:`dryer_batch.reference` 严格一致):

* 周期内所有分组都在**同一组周期起始权重**上计算掩码损失梯度并累加,
  权重本身不变;
* ``finish_cycle`` 时用 ``累计梯度 / 监督点总数`` 做一次确定性 SGD;
* 因此同一批有效轴无论切成什么分组、以什么顺序到达, 周期末参数一致
  (浮点求和次序带来的差异远小于 1e-6 门限);
* 全空周期监督点数为 0, 不做更新, 权重原样保留;
* 每个原编号 ``rid`` 在一个周期内只计一次: 重送 (无论是否在暂停恢复后)
  都被 seen 集合拦截; 检查点保存累计梯度、已见编号顺序与分组台账,
  落盘后可在全新训练器实例中恢复继续。
"""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .config import ModelConfig, TrainConfig
from .data import Roller, pack_rollers, chunk_groups, roller_fingerprint
from .model import init_params, batched_gradients, add_grads, sgd_step


@dataclass
class IngestReport:
    received: int = 0
    accepted: int = 0
    duplicate_skipped: int = 0
    id_conflicts: list[int] = field(default_factory=list)
    accepted_rids: list[int] = field(default_factory=list)
    groups: list[dict] = field(default_factory=list)


@dataclass
class CycleResult:
    cycle_id: str
    params_start: dict[str, np.ndarray]
    params: dict[str, np.ndarray]
    grad_sum: dict[str, np.ndarray]
    point_count: int
    accepted_unique: int
    ledger: list[dict]
    updated: bool

    def max_diff_vs(self, other: "CycleResult") -> float:
        from .metrics import max_abs_param_diff
        return max_abs_param_diff(self.params, other.params)


@dataclass
class CycleCheckpoint:
    format_version: int
    model_cfg: dict
    train_cfg: dict
    cycle_id: str
    params: dict[str, np.ndarray]          # 暂停时刻的在线权重 (周期中途 == 周期起始权重)
    params_start: dict[str, np.ndarray]    # 本周期起始权重 (即 "此前权重")
    grad_sum: dict[str, np.ndarray]         # 尚未更新的累计梯度部分
    point_count: int
    seen_order: list[int]                   # 已计入的原编号到达顺序 (进度)
    fingerprints: dict[int, str]
    ledger: list[dict]
    group_seq: int
    dup_skipped: int
    id_conflicts: list[int]
    finished: bool = False

    def save(self, path: str | Path) -> str:
        """存成单个 .npz: 数组走压缩二进制, 元数据走 JSON 字符串。"""
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        meta = {
            "format_version": self.format_version,
            "model_cfg": self.model_cfg,
            "train_cfg": self.train_cfg,
            "cycle_id": self.cycle_id,
            "point_count": self.point_count,
            "seen_order": self.seen_order,
            "fingerprints": {str(k): v for k, v in self.fingerprints.items()},
            "ledger": self.ledger,
            "group_seq": self.group_seq,
            "dup_skipped": self.dup_skipped,
            "id_conflicts": self.id_conflicts,
            "finished": self.finished,
        }
        arrays: dict[str, np.ndarray] = {"meta": np.array(json.dumps(meta, ensure_ascii=False))}
        for name, p in self.params.items():
            arrays[f"param_{name}"] = np.asarray(p, dtype=np.float64)
        for name, g in self.grad_sum.items():
            arrays[f"grad_{name}"] = np.asarray(g, dtype=np.float64)
        np.savez_compressed(path, **arrays)
        return str(path)

    @classmethod
    def load(cls, path: str | Path) -> "CycleCheckpoint":
        with np.load(path, allow_pickle=False) as z:
            meta = json.loads(str(z["meta"]))
            params = {k[len("param_"):]: z[k] for k in z.files if k.startswith("param_")}
            grads = {k[len("grad_"):]: z[k] for k in z.files if k.startswith("grad_")}
        return cls(
            format_version=int(meta["format_version"]),
            model_cfg=meta["model_cfg"],
            train_cfg=meta["train_cfg"],
            cycle_id=meta["cycle_id"],
            params=params,
            params_start={k: v.copy() for k, v in params.items()},
            grad_sum=grads,
            point_count=int(meta["point_count"]),
            seen_order=[int(x) for x in meta["seen_order"]],
            fingerprints={int(k): str(v) for k, v in meta["fingerprints"].items()},
            ledger=list(meta["ledger"]),
            group_seq=int(meta["group_seq"]),
            dup_skipped=int(meta["dup_skipped"]),
            id_conflicts=[int(x) for x in meta["id_conflicts"]],
            finished=bool(meta["finished"]),
        )


class CycleTrainer:
    """有状态的单周期累积训练器; 一个实例对应一个可暂停/恢复的更新周期。"""

    CHECKPOINT_VERSION = 1

    def __init__(
        self,
        model_config: ModelConfig | None = None,
        train_config: TrainConfig | None = None,
        params: dict[str, np.ndarray] | None = None,
    ):
        self.model_cfg = model_config or ModelConfig()
        self.train_cfg = train_config or TrainConfig()
        self.begin_cycle(cycle_id=self.train_cfg.cycle_id, params=params)

    # -- 周期生命周期 -------------------------------------------------------

    def begin_cycle(
        self,
        cycle_id: str | None = None,
        params: dict[str, np.ndarray] | None = None,
    ) -> None:
        if params is None:
            params = init_params(self.model_cfg)
        self.cycle_id = cycle_id or f"cycle-{self.model_cfg.seed}"
        self.params = {k: v.copy() for k, v in params.items()}
        self.params_start = {k: v.copy() for k, v in params.items()}
        self.grad = {k: np.zeros_like(v) for k, v in self.params.items()}
        self.point_count = 0
        self.seen: set[int] = set()
        self.seen_order: list[int] = []
        self.fingerprints: dict[int, str] = {}
        self.ledger: list[dict] = []
        self.group_seq = 0
        self.dup_skipped = 0
        self.id_conflicts: list[int] = []
        self.finished = False
        self.last_result: CycleResult | None = None

    # -- 摄入与去重 ---------------------------------------------------------

    def _dedupe(self, rollers: list[Roller]) -> tuple[list[Roller], list[int]]:
        """按原编号去重; 周期内 (含恢复后) 同一 rid 只接受第一次。"""
        fresh: list[Roller] = []
        dup_rids: list[int] = []
        local_seen: set[int] = set()
        for r in rollers:
            fp = roller_fingerprint(r)
            if r.rid in self.seen:
                dup_rids.append(r.rid)
                self.dup_skipped += 1
                old_fp = self.fingerprints.get(r.rid)
                if old_fp is not None and old_fp != fp and r.rid not in self.id_conflicts:
                    # 同号不同内容: 仍按 "第一次为准" 跳过, 但留痕供核对。
                    self.id_conflicts.append(r.rid)
                continue
            if r.rid in local_seen:
                dup_rids.append(r.rid)
                self.dup_skipped += 1
                continue
            local_seen.add(r.rid)
            self.fingerprints[r.rid] = fp
            fresh.append(r)
        return fresh, dup_rids

    def _accumulate_group(self, group: list[Roller], source: str, tag: str | None) -> dict:
        batch = pack_rollers(group, pad_value=self.train_cfg.pad_value)
        grad = batched_gradients(self.params, batch)
        add_grads(self.grad, grad)
        self.point_count += batch.point_count

        self.group_seq += 1
        entry = {
            "group_seq": self.group_seq,
            "source": source,
            "tag": tag,
            "rids": [int(x) for x in batch.rids],
            "lengths": [int(x) for x in batch.lengths],
            "tmax": int(batch.max_len),
            "batch_rollers": batch.batch_size,
            "valid_rollers": batch.valid_roller_count,
            "supervised_points": batch.point_count,
            "pad_value": float(batch.pad_value),
            "packed_buffer_bytes": batch.buffer_nbytes(),
        }
        self.ledger.append(entry)
        for rid in batch.rids.tolist():
            rid = int(rid)
            self.seen.add(rid)
            self.seen_order.append(rid)
        return entry

    def add_group(self, rollers: list[Roller], tag: str | None = None) -> IngestReport:
        """把调用方给定的一组轴作为**一个打包分组**累积 (分组口径显式可控)。"""
        report = IngestReport(received=len(rollers))
        fresh, dup_rids = self._dedupe(rollers)
        report.duplicate_skipped = len(dup_rids)
        report.id_conflicts = list(self.id_conflicts)
        if fresh:
            entry = self._accumulate_group(fresh, source="add_group", tag=tag)
            report.groups.append(entry)
            report.accepted_rids.extend(entry["rids"])
        report.accepted = len(report.accepted_rids)
        return report

    def add_rollers(self, rollers: list[Roller]) -> IngestReport:
        """乱序到达的一批轴: 去重后按有界预算自动分块累积。"""
        report = IngestReport(received=len(rollers))
        fresh, dup_rids = self._dedupe(rollers)
        report.duplicate_skipped = len(dup_rids)
        report.id_conflicts = list(self.id_conflicts)
        for group in chunk_groups(
            fresh, self.train_cfg.chunk_rollers, self.train_cfg.dense_slot_cap
        ):
            entry = self._accumulate_group(group, source="add_rollers", tag=None)
            report.groups.append(entry)
            report.accepted_rids.extend(entry["rids"])
        report.accepted = len(report.accepted_rids)
        return report

    # -- 周期结束 / 检查点 --------------------------------------------------

    def finish_cycle(self, lr: float | None = None) -> CycleResult:
        if self.finished:
            raise RuntimeError("该周期已经 finish; 请 begin_cycle 开启下一周期")
        lr = self.train_cfg.lr if lr is None else float(lr)
        updated = self.point_count > 0
        params_end = (
            sgd_step(self.params, self.grad, self.point_count, lr)
            if updated
            else {k: v.copy() for k, v in self.params.items()}
        )
        result = CycleResult(
            cycle_id=self.cycle_id,
            params_start={k: v.copy() for k, v in self.params_start.items()},
            params=params_end,
            grad_sum={k: v.copy() for k, v in self.grad.items()},
            point_count=self.point_count,
            accepted_unique=len(self.seen),
            ledger=copy.deepcopy(self.ledger),
            updated=updated,
        )
        self.params = params_end
        self.finished = True
        self.last_result = result
        return result

    def snapshot(self) -> CycleCheckpoint:
        return CycleCheckpoint(
            format_version=self.CHECKPOINT_VERSION,
            model_cfg=self.model_cfg.as_dict(),
            train_cfg=self.train_cfg.as_dict(),
            cycle_id=self.cycle_id,
            params={k: v.copy() for k, v in self.params.items()},
            params_start={k: v.copy() for k, v in self.params_start.items()},
            grad_sum={k: v.copy() for k, v in self.grad.items()},
            point_count=self.point_count,
            seen_order=list(self.seen_order),
            fingerprints=dict(self.fingerprints),
            ledger=copy.deepcopy(self.ledger),
            group_seq=self.group_seq,
            dup_skipped=self.dup_skipped,
            id_conflicts=list(self.id_conflicts),
            finished=self.finished,
        )

    def save_checkpoint(self, path: str | Path) -> str:
        return self.snapshot().save(path)

    @classmethod
    def from_checkpoint(cls, ckpt: CycleCheckpoint) -> "CycleTrainer":
        model_cfg = ModelConfig(**ckpt.model_cfg)
        train_cfg = TrainConfig(**ckpt.train_cfg)
        trainer = cls(model_config=model_cfg, train_config=train_cfg, params=ckpt.params)
        # 恢复暂停点的全部累计状态 (构造时已按 ckpt.params 作为周期起始)。
        trainer.cycle_id = ckpt.cycle_id
        trainer.params = {k: v.copy() for k, v in ckpt.params.items()}
        trainer.params_start = {k: v.copy() for k, v in ckpt.params_start.items()}
        trainer.grad = {k: v.copy() for k, v in ckpt.grad_sum.items()}
        trainer.point_count = ckpt.point_count
        trainer.seen_order = list(ckpt.seen_order)
        trainer.seen = set(ckpt.seen_order)
        trainer.fingerprints = dict(ckpt.fingerprints)
        trainer.ledger = copy.deepcopy(ckpt.ledger)
        trainer.group_seq = ckpt.group_seq
        trainer.dup_skipped = ckpt.dup_skipped
        trainer.id_conflicts = list(ckpt.id_conflicts)
        trainer.finished = ckpt.finished
        return trainer

    @classmethod
    def load_checkpoint(cls, path: str | Path) -> "CycleTrainer":
        return cls.from_checkpoint(CycleCheckpoint.load(path))

    # -- 便捷核对信息 -------------------------------------------------------

    @property
    def accepted_count(self) -> int:
        return len(self.seen)

    def ledger_rids(self) -> list[int]:
        out: list[int] = []
        for e in self.ledger:
            out.extend(e["rids"])
        return out
