"""``python -m sev_rank`` 命令行接口。

子命令：
  make-data     生成演示/基准数据
  check-data    校验并汇总数据集
  train         训练（支持 --workers 1..4、--resume、故障演练钩子）
  reconcile     核对运行记录链 / checkpoint / 重放
  bench         10 万特征规模稳态吞吐基准
  selftest      内置快速自检（梯度正确性 + 对齐 + 空轮）
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from . import __version__
from .errors import SevRankError
from .records import reconcile_run
from .engine import TrainOptions, Trainer
from .canonical import load_dataset
from .synthesize import build_small_dataset, write_bench_dataset
from .bench import run_benchmark, format_bench_report


def _add_train_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--data", default=None,
                   help="数据目录（features.npz + groups.jsonl + rounds/）；"
                        "--resume 时可省略，沿用 config.json 记录的路径")
    p.add_argument("--run-dir", required=True, help="运行产物目录（记录 / checkpoint / 分数）")
    p.add_argument("--workers", type=int, default=1, choices=[1, 2, 3, 4],
                   help="并行进程数（1=单进程参照；2~4 与单进程逐更新对齐）")
    p.add_argument("--seed", type=int, default=20260711, help="模型初始权重随机种子")
    p.add_argument("--init-scale", type=float, default=0.05, help="种子初始化的权重尺度")
    p.add_argument("--lr", type=float, default=0.2, help="学习率（每轮一次全量更新）")
    p.add_argument("--l2", type=float, default=0.0, help="L2 权重衰减系数")
    p.add_argument("--init-file", default=None, help="可选：初始权重 model.npz（与 --seed 二选一）")
    p.add_argument("--auto-register-groups", action="store_true",
                   help="比较中出现但 groups.jsonl 未定义的组按权重 1 自动注册")
    p.add_argument("--max-rounds", type=int, default=None, help="只跑前 N 轮（调试用）")
    p.add_argument("--resume", action="store_true", help="从 --run-dir 的记录/checkpoint 恢复")
    p.add_argument("--fault-round", type=int, default=None,
                   help="演练：在指定轮次（0 基）触发工作进程硬退出")
    p.add_argument("--fault-group", default=None,
                   help="演练：仅当分片计算到该 group_id 时让工作进程退出")
    p.add_argument("--crash-after-committed", type=int, default=None,
                   help="演练：提交 N 轮记录后让协调进程以 137 退出")
    p.add_argument("--quiet", action="store_true", help="减少逐轮输出")


def _cmd_make_data(args: argparse.Namespace) -> int:
    out = Path(args.out)
    if args.kind == "small":
        path = build_small_dataset(out, seed=args.seed)
        print(f"已生成小型演示数据集 -> {path}")
    elif args.kind == "bench":
        path = write_bench_dataset(out, n_photos=args.photos, dim=args.dim,
                                    n_rounds=args.rounds, seed=args.seed)
        print(f"已生成 {args.photos} 张特征的基准数据集（{args.dim} 维, {args.rounds} 轮）-> {path}")
    else:  # pragma: no cover
        raise SevRankError(f"未知数据种类 {args.kind}")
    return 0


def _cmd_check_data(args: argparse.Namespace) -> int:
    ds = load_dataset(args.data, allow_unknown_group=args.auto_register_groups)
    total_pairs = 0
    print(f"数据目录: {ds.data_dir}")
    print(f"照片: {len(ds.photos)} 张，特征维度 d={ds.photos.dim}，"
          f"X sha256={ds.features_hash[:16]}…")
    print(f"组: {len(ds.group_weights)} 个；规范数据哈希: {ds.dataset_hash}")
    for rd in ds.rounds:
        pairs = sum(len(g.comparisons) for g in rd.groups)
        total_pairs += pairs
        tagged = "空轮（无有效比较）" if pairs == 0 else f"{pairs} 对比较 / {len(rd.groups)} 组"
        print(f"  round[{rd.index}] {rd.round_id}: {tagged}")
    print(f"合计 {len(ds.rounds)} 轮、{total_pairs} 条比较；校验通过。")
    return 0


def _resolve_resume_options(args: argparse.Namespace) -> TrainOptions:
    """恢复时以 config.json 的超参/数据路径为准，CLI 只允许覆盖 workers。"""
    from .records import RunStore

    store = RunStore(args.run_dir)
    config = store.read_config()
    data_dir = args.data or config["data_dir"]
    workers = args.workers if args._workers_explicit else int(config.get("workers", 1))
    return TrainOptions(
        data_dir=data_dir,
        run_dir=args.run_dir,
        workers=workers,
        seed=int(config.get("seed", 20260711)),
        init_scale=float(config.get("init_scale", 0.05)),
        lr=float(config.get("lr", 0.2)),
        l2=float(config.get("l2", 0.0)),
        init_file=config.get("init_file"),
        auto_register_groups=bool(config.get("auto_register_groups", False)),
        max_rounds=None,
        resume=True,
        fault_round=args.fault_round,
        fault_group=args.fault_group,
        crash_after_committed=args.crash_after_committed,
        quiet=args.quiet,
    )


def _cmd_train(args: argparse.Namespace) -> int:
    if args.resume:
        opts = _resolve_resume_options(args)
    else:
        if not args.data:
            raise SevRankError("首次训练必须提供 --data 数据目录（恢复时才可以省略）")
        opts = TrainOptions(
            data_dir=args.data,
            run_dir=args.run_dir,
            workers=args.workers,
            seed=args.seed,
            init_scale=args.init_scale,
            lr=args.lr,
            l2=args.l2,
            init_file=args.init_file,
            auto_register_groups=args.auto_register_groups,
            max_rounds=args.max_rounds,
            resume=False,
            fault_round=args.fault_round,
            fault_group=args.fault_group,
            crash_after_committed=args.crash_after_committed,
            quiet=args.quiet,
        )
    trainer = Trainer(opts)
    result = trainer.run()
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(result, ensure_ascii=False, indent=2),
                                       encoding="utf-8")
    return 0


def _cmd_reconcile(args: argparse.Namespace) -> int:
    report = reconcile_run(args.run_dir, recompute=args.recompute, tol=args.tol)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["ok"] else 4


def _cmd_bench(args: argparse.Namespace) -> int:
    result = run_benchmark(
        photos_n=args.photos,
        dim=args.dim,
        timed_rounds=args.rounds,
        warmup_rounds=args.warmup,
        repeats=args.repeats,
        workers=args.workers,
        seed=args.seed,
        extra_factor=args.extra_factor,
        min_speedup=args.min_speedup,
    )
    print(format_bench_report(result))
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(result, ensure_ascii=False, indent=2),
                                  encoding="utf-8")
        print(f"基准结果 JSON -> {args.out}")
    return 0 if result["pass"] else 5


def _cmd_selftest(args: argparse.Namespace) -> int:
    """快速内置自检：梯度有限差分 + workers 1/2/4 对齐 + 空轮不变参。"""
    from .selftest import run_selftest

    ok = run_selftest(verbose=not args.quiet)
    return 0 if ok else 1


def build_parser(argv: Sequence[str] | None = None) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="sev_rank",
        description="工艺照片严重程度成对排序：确定性并行训练与恢复核对",
    )
    parser.add_argument("--version", action="version", version=f"sev_rank {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p_make = sub.add_parser("make-data", help="生成演示/基准数据集")
    p_make.add_argument("--out", required=True)
    p_make.add_argument("--kind", choices=["small", "bench"], default="small")
    p_make.add_argument("--photos", type=int, default=100_000)
    p_make.add_argument("--dim", type=int, default=32)
    p_make.add_argument("--rounds", type=int, default=1)
    p_make.add_argument("--seed", type=int, default=20260711)
    p_make.set_defaults(func=_cmd_make_data)

    p_check = sub.add_parser("check-data", help="校验并汇总数据集")
    p_check.add_argument("--data", required=True)
    p_check.add_argument("--auto-register-groups", action="store_true")
    p_check.set_defaults(func=_cmd_check_data)

    p_train = sub.add_parser("train", help="训练（含恢复 / 故障演练）")
    _add_train_args(p_train)
    p_train.add_argument("--json-out", default=None, help="把运行摘要写入 JSON")
    p_train.set_defaults(func=_cmd_train)

    p_rec = sub.add_parser("reconcile", help="核对运行记录与恢复点")
    p_rec.add_argument("--run-dir", required=True)
    p_rec.add_argument("--recompute", action="store_true", help="从数据重放全部轮次并逐条比对")
    p_rec.add_argument("--tol", type=float, default=1e-9)
    p_rec.set_defaults(func=_cmd_reconcile)

    p_bench = sub.add_parser("bench", help="10 万特征规模稳态吞吐基准")
    p_bench.add_argument("--photos", type=int, default=100_000)
    p_bench.add_argument("--dim", type=int, default=32)
    p_bench.add_argument("--rounds", type=int, default=12, help="每个计时窗口的轮数")
    p_bench.add_argument("--warmup", type=int, default=2)
    p_bench.add_argument("--repeats", type=int, default=3, help="计时窗口重复次数（取中位）")
    p_bench.add_argument("--workers", type=int, default=4, choices=[2, 3, 4])
    p_bench.add_argument("--seed", type=int, default=71127)
    p_bench.add_argument("--extra-factor", type=float, default=0.0,
                         help="每组在对照比较之外追加的组内成对标注密度（0=仅成员对对照）")
    p_bench.add_argument("--min-speedup", type=float, default=1.6)
    p_bench.add_argument("--out", default=None)
    p_bench.set_defaults(func=_cmd_bench)

    p_self = sub.add_parser("selftest", help="内置快速自检")
    p_self.add_argument("--quiet", action="store_true")
    p_self.set_defaults(func=_cmd_selftest)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser(argv)
    args = parser.parse_args(argv)
    # 记录 --workers 是否在命令行显式给出（恢复时默认沿用 config）。
    args._workers_explicit = "--workers" in (argv if argv is not None else sys.argv[1:])
    try:
        return int(args.func(args))
    except SevRankError as exc:
        print(f"[错误] {exc}", file=sys.stderr)
        return int(getattr(exc, "exit_code", 1))
    except KeyboardInterrupt:
        print("\n[中断] 用户取消", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
