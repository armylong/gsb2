"""命令行入口：把「分块 → 台账 → 封存 → 训练 → 预测 → 审计」串成一条线。

典型流程
========
::

    python -m retest_flow.cli init-run --db run/train.db --events run/events.jsonl \
        --schema-version 1 --n-features 16 --n-classes 5 --n-hidden 24
    python -m retest_flow.cli begin-stage --db run/train.db --name s1 \
        --trainable input,hidden --lr 0.05 --batch-size 64
    python -m retest_flow.cli ingest --db run/train.db --chunk data/batch_a.rtfl
    python -m retest_flow.cli ingest --db run/train.db --chunk data/batch_b.labels.jsonl --labels
    python -m retest_flow.cli confirm --db run/train.db
    python -m retest_flow.cli seal --db run/train.db --ckpt run/model.npz
    python -m retest_flow.cli train --db run/train.db --events run/events.jsonl \
        --ckpt run/model.npz --workers 4
    python -m retest_flow.cli close-stage --db run/train.db
    python -m retest_flow.cli predict --ckpt run/model.npz \
        --chunk data/new.rtfl --out run/pred.jsonl
    python -m retest_flow.cli reconcile --db run/train.db --events run/events.jsonl \
        --ckpt run/model.npz
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .checkpoint import load_checkpoint
from .diagnostics import EventLog, reconcile
from .journal import Journal
from .model import ModelSpec
from .schema import BinaryChunkWriter, ChunkHeader, read_label_file
from .stages import StagePolicy
from .trainer import Trainer, predict_stream


def _open_events(path: str | None) -> EventLog:
    if not path:
        raise SystemExit("该命令需要 --events")
    return EventLog(path)


def _current_stage(db: Journal) -> int:
    sid = db.current_stage_id()
    if sid is None:
        raise SystemExit("台账中还没有阶段，先 begin-stage")
    return sid


def cmd_init_run(args) -> None:
    spec = ModelSpec(
        schema_version=args.schema_version,
        n_features=args.n_features,
        n_hidden=args.n_hidden,
        n_classes=args.n_classes,
        init_seed=args.seed,
    )
    with Journal(args.db, model_spec=spec) as db, _open_events(args.events) as ev:
        ev.emit("init_run", model_spec=spec.as_dict())
    print(json.dumps({"ok": True, "db": args.db, "model_spec": spec.as_dict()},
                     ensure_ascii=False))


def cmd_begin_stage(args) -> None:
    trainable = tuple(g.strip() for g in args.trainable.split(",") if g.strip())
    projection = None
    if args.projection:
        projection = tuple(int(x) for x in args.projection.split(","))
    policy = StagePolicy(
        name=args.name,
        schema_version=args.schema_version,
        trainable_groups=trainable,
        lr=args.lr,
        batch_size=args.batch_size,
        feature_projection=projection,
        n_features=args.n_features,
    )
    with Journal(args.db) as db, _open_events(args.events) as ev:
        stage_id, carried = db.begin_stage(policy)
        ev.emit("begin_stage", stage_id=stage_id, policy=json.loads(policy.to_json()),
                carried_unconfirmed=carried)
    print(json.dumps({"ok": True, "stage_id": stage_id,
                      "carried_unconfirmed": carried}, ensure_ascii=False))


def cmd_ingest(args) -> None:
    with Journal(args.db) as db, _open_events(args.events) as ev:
        sid = args.stage if args.stage is not None else _current_stage(db)
        if args.labels:
            stats = db.attach_labels(read_label_file(args.chunk), sid)
            ev.emit("attach_labels", stage_id=sid, **stats)
        else:
            stats = db.ingest_chunk(args.chunk, sid)
            ev.emit("ingest", stage_id=sid, chunk=str(Path(args.chunk)), **stats)
    print(json.dumps({"ok": True, **stats}, ensure_ascii=False))


def cmd_confirm(args) -> None:
    ids = None
    if args.ids_file:
        ids = [line.strip() for line in open(args.ids_file, encoding="utf-8")
               if line.strip()]
    with Journal(args.db) as db, _open_events(args.events) as ev:
        sid = args.stage if args.stage is not None else _current_stage(db)
        n = db.confirm(sid, ids)
        ev.emit("confirm", stage_id=sid, newly_confirmed=n,
                explicit_ids=ids is not None)
    print(json.dumps({"ok": True, "newly_confirmed": n}, ensure_ascii=False))


def cmd_seal(args) -> None:
    with Journal(args.db) as db, _open_events(args.events) as ev:
        sid = args.stage if args.stage is not None else _current_stage(db)
        # 若检查点已存在（上一阶段产物），用其中参数计算冻结快照；
        # 首阶段没有检查点，按 init 确定性初始化生成。
        ck_path = Path(args.ckpt)
        if ck_path.exists():
            params = load_checkpoint(ck_path)["params"]
        else:
            from .model import init_params
            spec = db.model_spec
            params = init_params(spec.n_features, spec.n_hidden,
                                 spec.n_classes, spec.init_seed)
        info = db.seal_stage(sid, params)
        ev.emit("seal", **info)
    print(json.dumps({"ok": True, **info}, ensure_ascii=False))


def cmd_train(args) -> None:
    with Journal(args.db) as db, _open_events(args.events) as ev:
        sid = args.stage if args.stage is not None else _current_stage(db)
        trainer = Trainer(db, args.ckpt, ev, n_workers=args.workers,
                          ckpt_every=args.ckpt_every)
        result = trainer.train_stage(sid)
    print(json.dumps({
        "ok": True, "stage_id": result.stage_id, "steps": result.n_steps,
        "tickets": result.n_tickets, "resumed": result.resumed,
        "no_update": result.no_update,
        "first_losses": result.losses[:3], "last_losses": result.losses[-3:],
    }, ensure_ascii=False))


def cmd_close_stage(args) -> None:
    with Journal(args.db) as db, _open_events(args.events) as ev:
        sid = args.stage if args.stage is not None else _current_stage(db)
        db.close_stage(sid)
        ev.emit("close_stage", stage_id=sid)
    print(json.dumps({"ok": True, "stage_id": sid, "phase": "closed"},
                     ensure_ascii=False))


def cmd_predict(args) -> None:
    projection = None
    if args.projection:
        projection = tuple(int(x) for x in args.projection.split(","))
    n = predict_stream(args.ckpt, args.chunk, args.out, projection=projection,
                       predict_batch=args.predict_batch)
    print(json.dumps({"ok": True, "predictions": n, "out": args.out},
                     ensure_ascii=False))


def cmd_reconcile(args) -> None:
    params = None
    if args.ckpt and Path(args.ckpt).exists():
        params = load_checkpoint(args.ckpt)["params"]
    with Journal(args.db) as db:
        report = reconcile(db, args.events, params)
    print(report.to_json())
    if not report.ok:
        sys.exit(2)


def cmd_gen_synthetic(args) -> None:
    """造数工具：生成确定性合成分块（测试与百万回放用）。"""
    import numpy as np

    rng = np.random.default_rng(args.seed)
    hdr = ChunkHeader(schema_version=args.schema_version,
                      n_features=args.n_features, n_classes=args.n_classes,
                      name=Path(args.out).stem)
    # 真实可学的映射：每个类对应一个随机中心，标签由最近中心 + 噪声决定，
    # 这样训练损失确实会下降，而不是在随机标签上空转。
    centers = rng.normal(size=(args.n_classes, args.n_features))
    written = 0
    with BinaryChunkWriter(args.out, hdr) as w:
        remaining = args.n
        while remaining:
            m = min(args.write_batch, remaining)
            X = rng.normal(size=(m, args.n_features)).astype(np.float32)
            y = rng.integers(0, args.n_classes, size=m)
            X += centers[y].astype(np.float32)
            flip = rng.random(m) < args.label_noise
            if flip.any():
                y[flip] = rng.integers(0, args.n_classes, size=int(flip.sum()))
            if args.unlabeled_ratio > 0:
                no_lab = rng.random(m) < args.unlabeled_ratio
                y = y.astype(object)
                y[no_lab] = None
            for i in range(m):
                w.write(f"T{written:09d}", X[i], None if y[i] is None else int(y[i]))
                written += 1
            remaining -= m
    print(json.dumps({"ok": True, "out": args.out, "written": written},
                     ensure_ascii=False))


def cmd_status(args) -> None:
    with Journal(args.db) as db:
        out = {"model_spec": db.model_spec.as_dict(), "counts": db.counts(),
               "stages": []}
        sid = db.current_stage_id()
        if sid is not None:
            for s in range(1, sid + 1):
                info = db.get_stage(s)
                out["stages"].append({
                    "stage_id": s, "name": info["name"], "phase": info["phase"].value,
                    "confirmed": db.stage_size(s),
                    "consumed": db.last_consumed_seq(s),
                })
    print(json.dumps(out, ensure_ascii=False, indent=2))


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="retest_flow",
                                description="工单复测步骤预测的本地分块训练")
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("init-run", help="初始化台账与模型契约")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", required=True)
    sp.add_argument("--schema-version", type=int, default=1)
    sp.add_argument("--n-features", type=int, required=True)
    sp.add_argument("--n-classes", type=int, required=True)
    sp.add_argument("--n-hidden", type=int, default=32)
    sp.add_argument("--seed", type=int, default=20261212)
    sp.set_defaults(func=cmd_init_run)

    sp = sub.add_parser("begin-stage", help="开启训练阶段")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", required=True)
    sp.add_argument("--name", required=True)
    sp.add_argument("--schema-version", type=int, required=True)
    sp.add_argument("--trainable", required=True, help="逗号分隔，如 input,hidden")
    sp.add_argument("--lr", type=float, required=True)
    sp.add_argument("--batch-size", type=int, required=True)
    sp.add_argument("--projection", default=None, help="换列投影，如 0,2,-1")
    sp.add_argument("--n-features", type=int, default=None,
                    help="换列后的新特征维度（仅支持增列）")
    sp.set_defaults(func=cmd_begin_stage)

    sp = sub.add_parser("ingest", help="导入分块或迟到标签")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", required=True)
    sp.add_argument("--chunk", required=True)
    sp.add_argument("--stage", type=int, default=None)
    sp.add_argument("--labels", action="store_true", help="分块是标签 JSONL")
    sp.set_defaults(func=cmd_ingest)

    sp = sub.add_parser("confirm", help="确认工单（特征+有效标签齐备）")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", required=True)
    sp.add_argument("--stage", type=int, default=None)
    sp.add_argument("--ids-file", default=None)
    sp.set_defaults(func=cmd_confirm)

    sp = sub.add_parser("seal", help="封存阶段并确定归属/冻结快照")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", required=True)
    sp.add_argument("--ckpt", required=True)
    sp.add_argument("--stage", type=int, default=None)
    sp.set_defaults(func=cmd_seal)

    sp = sub.add_parser("train", help="训练（可反复接续）")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", required=True)
    sp.add_argument("--ckpt", required=True)
    sp.add_argument("--stage", type=int, default=None)
    sp.add_argument("--workers", type=int, default=1)
    sp.add_argument("--ckpt-every", type=int, default=1)
    sp.set_defaults(func=cmd_train)

    sp = sub.add_parser("close-stage", help="交接阶段")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", required=True)
    sp.add_argument("--stage", type=int, default=None)
    sp.set_defaults(func=cmd_close_stage)

    sp = sub.add_parser("predict", help="用检查点预测复测步骤")
    sp.add_argument("--ckpt", required=True)
    sp.add_argument("--chunk", required=True, action="append")
    sp.add_argument("--out", required=True)
    sp.add_argument("--projection", default=None)
    sp.add_argument("--predict-batch", type=int, default=4096)
    sp.set_defaults(func=cmd_predict)

    sp = sub.add_parser("reconcile", help="审计训练更新与阶段边界")
    sp.add_argument("--db", required=True)
    sp.add_argument("--events", default=None)
    sp.add_argument("--ckpt", default=None)
    sp.set_defaults(func=cmd_reconcile)

    sp = sub.add_parser("status", help="查看台账与阶段进度")
    sp.add_argument("--db", required=True)
    sp.set_defaults(func=cmd_status)

    sp = sub.add_parser("gen-synthetic", help="生成确定性合成分块")
    sp.add_argument("--out", required=True)
    sp.add_argument("--schema-version", type=int, default=1)
    sp.add_argument("--n-features", type=int, default=16)
    sp.add_argument("--n-classes", type=int, default=5)
    sp.add_argument("--n", type=int, required=True)
    sp.add_argument("--seed", type=int, default=7)
    sp.add_argument("--unlabeled-ratio", type=float, default=0.0)
    sp.add_argument("--label-noise", type=float, default=0.05)
    sp.add_argument("--write-batch", type=int, default=10000)
    sp.set_defaults(func=cmd_gen_synthetic)
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    args.func(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
