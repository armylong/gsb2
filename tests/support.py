"""测试共享工具：临时目录、确定性合成数据、完整流程封装。"""

import atexit
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# 所有测试产物放在同一个根目录下，进程退出时统一清理，避免百万回放
# 反复运行在系统临时目录留下上千个数据库把磁盘占满。
_RUN_ROOT = tempfile.mkdtemp(prefix="rtfl_runs_")
atexit.register(shutil.rmtree, _RUN_ROOT, ignore_errors=True)

from retest_flow.checkpoint import load_checkpoint  # noqa: E402
from retest_flow.diagnostics import EventLog  # noqa: E402
from retest_flow.journal import Journal  # noqa: E402
from retest_flow.model import ModelSpec, group_checksum, init_params  # noqa: E402
from retest_flow.schema import BinaryChunkWriter, ChunkHeader  # noqa: E402
from retest_flow.stages import StagePolicy  # noqa: E402
from retest_flow.trainer import Trainer  # noqa: E402

K, C, H, SEED = 8, 4, 12, 20261212


def make_spec(sv: int = 1, k: int = K) -> ModelSpec:
    return ModelSpec(schema_version=sv, n_features=k, n_hidden=H,
                     n_classes=C, init_seed=SEED)


def make_policy(name="s1", sv=1, trainable=("input", "hidden"),
                lr=0.05, batch_size=16, projection=None, n_features=None) -> StagePolicy:
    return StagePolicy(name=name, schema_version=sv,
                       trainable_groups=tuple(trainable), lr=lr,
                       batch_size=batch_size, feature_projection=projection,
                       n_features=n_features)


def synth_tickets(n: int, k: int = K, c: int = C, seed: int = 7,
                  unlabeled_idx=()):
    """生成确定性的工单数据；标签与特征存在真实映射，训练损失会下降。"""
    rng = np.random.default_rng(seed)
    centers = rng.normal(size=(c, k))
    y = rng.integers(0, c, size=n)
    X = rng.normal(size=(n, k)).astype(np.float32) + centers[y].astype(np.float32)
    ids = [f"T{i:06d}" for i in range(n)]
    labels = [None if i in set(unlabeled_idx) else int(y[i]) for i in range(n)]
    return list(zip(ids, list(X), labels))


def write_chunk(path, tickets, sv=1, k=K, c=C, name="chunk"):
    hdr = ChunkHeader(schema_version=sv, n_features=k, n_classes=c, name=name)
    with BinaryChunkWriter(path, hdr) as w:
        for tid, x, lab in tickets:
            w.write(tid, x, lab)


def split_tickets(tickets, sizes):
    """按给定每块大小切分（最后一块吃余数）。"""
    out, start = [], 0
    for s in sizes:
        out.append(tickets[start:start + s])
        start += s
    if start < len(tickets):
        out.append(tickets[start:])
    return [g for g in out if g]


class RunDir:
    _counter = 0

    def __init__(self):
        RunDir._counter += 1
        self.tmp = tempfile.mkdtemp(prefix=f"run{RunDir._counter}_", dir=_RUN_ROOT)
        self.db_path = os.path.join(self.tmp, "train.db")
        self.ckpt = os.path.join(self.tmp, "model.npz")
        self.events = os.path.join(self.tmp, "events.jsonl")

    def new_journal(self, spec=None):
        # 台账已存在时重开不得再传 ModelSpec
        if os.path.exists(self.db_path):
            return Journal(self.db_path)
        return Journal(self.db_path, model_spec=spec or make_spec())

    def open_events(self):
        return EventLog(self.events)

    def load_params(self):
        return load_checkpoint(self.ckpt)["params"]

    def initial_params(self, spec=None):
        spec = spec or make_spec()
        return init_params(spec.n_features, spec.n_hidden, spec.n_classes,
                           spec.init_seed)


def full_pipeline(rd: RunDir, chunks, policy=None, n_workers=1,
                  fault_hook=None, stage_id=None, ckpt_every=1):
    """ingest+confirm+seal+train 的一体化封装，返回 TrainResult。"""
    policy = policy or make_policy()
    with rd.new_journal() as db, rd.open_events() as ev:
        if stage_id is None:
            stage_id, _ = db.begin_stage(policy)
        for chunk in chunks:
            db.ingest_chunk(chunk, stage_id)
        db.confirm(stage_id)
        params0 = init_params(db.model_spec.n_features, db.model_spec.n_hidden,
                              db.model_spec.n_classes, db.model_spec.init_seed)
        db.seal_stage(stage_id, params0)
        trainer = Trainer(db, rd.ckpt, ev, n_workers=n_workers,
                          ckpt_every=ckpt_every, fault_hook=fault_hook)
        result = trainer.train_stage(stage_id)
    return result


def max_abs_param_diff(p1: dict, p2: dict) -> float:
    return float(max(np.max(np.abs(p1[k] - p2[k])) for k in p1))


def read_jsonl(path):
    with open(path, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]
