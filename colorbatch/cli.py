"""colorbatch 命令行：造数 / 跑班次 / 续跑 / 状态 / 导出 / 对账。

所有命令只用 Python 标准库；推荐以隔离模式运行：
``python3 -I cbatch.py <command> ...``
"""

from __future__ import annotations

import argparse
import json
import resource
import sys
import time
from pathlib import Path
from typing import Any, Optional

from .core import Calibration
from .store import ShiftStore


def _rss_bytes() -> int:
    """当前进程历史峰值 RSS（macOS 单位字节，Linux 单位 KiB）。"""
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return int(rss)
    return int(rss) * 1024


def _parse_pair(text: Optional[str], default: tuple[float, float]) -> tuple[float, float]:
    if not text:
        return default
    parts = [p.strip() for p in text.replace(";", ",").split(",") if p.strip()]
    if len(parts) != 2:
        raise ValueError("初始参数格式应为 gain,offset，例如 0.9875,0.18")
    return float(parts[0]), float(parts[1])


def _emit_result(payload: dict[str, Any]) -> None:
    print("CBATCH_RESULT " + json.dumps(payload, ensure_ascii=False, sort_keys=True),
          flush=True)


def _emit_mem(base_rss: int) -> None:
    peak = _rss_bytes()
    print("MEMREPORT " + json.dumps({
        "peak_rss_bytes": peak,
        "extra_peak_bytes": max(0, peak - base_rss),
        "budget_bytes": 128 * 1024 * 1024,
    }, sort_keys=True), flush=True)


# ---------------------------------------------------------------------------
# 子命令实现
# ---------------------------------------------------------------------------

def cmd_gen(args: argparse.Namespace) -> int:
    from .synthetic import write_shift_file
    info = write_shift_file(
        args.out, seed=args.seed, n_samples=args.n,
        duplicates=args.duplicates, conflicts=args.conflicts,
        all_missing=args.all_missing, as_canonical=args.canonical,
    )
    print(json.dumps(info, ensure_ascii=False, indent=2))
    return 0


def _config_from_args(args: argparse.Namespace, command: str) -> dict[str, Any]:
    return {
        "command": command,
        "input": getattr(args, "input", None),
        "batch_size": args.batch_size,
        "workers": args.workers,
        "initial": list(args.initial) if getattr(args, "initial", None) else None,
        "stop_after_batches": getattr(args, "stop_after_batches", None),
        "crash_after_batch": getattr(args, "crash_after_batch", None),
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }


def cmd_run(args: argparse.Namespace) -> int:
    base_rss = _rss_bytes()
    run_dir = Path(args.run_dir)
    db_path = run_dir / "batch.db"
    if db_path.exists():
        print(f"[error] 运行目录已存在台账: {db_path}；续跑请用 resume 子命令",
              file=sys.stderr)
        return 2

    initial_pair = _parse_pair(args.initial, (0.9875, 0.18))
    theta0 = Calibration(*initial_pair)

    with ShiftStore(run_dir, create=True) as store:
        store.put_meta("config_json",
                       json.dumps(_config_from_args(args, "run"), ensure_ascii=False))
        store.init_state(theta0)
        n_lines = store.ingest_jsonl(args.input)
        n_unique = store.canonicalize()
        print(f"[run] 读入回执 {n_lines} 行，规范样本 {n_unique} 条；"
              f"batch_size={args.batch_size} workers={args.workers}", flush=True)
        result = store.process(
            theta0, batch_size=args.batch_size, workers=args.workers,
            stop_after_batches=args.stop_after_batches,
            crash_after_batch=args.crash_after_batch,
            progress_every=args.progress_every,
        )
        if result["status"] == "completed":
            report = result["report"]
            _print_report_brief(report, run_dir)
            _emit_result({"status": "completed", "run_dir": str(run_dir),
                          "receipts": report["counts"]["receipts_total"],
                          "samples": report["counts"]["unique_samples"],
                          "updated_params": report["updated_params"],
                          "report": str(run_dir / "report.json")})
        else:
            st = store.status()
            _emit_result({"status": "paused", "run_dir": str(run_dir),
                          "batches_done": st["batches_done"],
                          "samples_done": st["samples_done"],
                          "samples_total": st["samples_total"]})
    if args.mem_report:
        _emit_mem(base_rss)
    return 0


def cmd_resume(args: argparse.Namespace) -> int:
    base_rss = _rss_bytes()
    run_dir = Path(args.run_dir)
    if not (run_dir / "batch.db").exists():
        print(f"[error] 找不到台账: {run_dir / 'batch.db'}；请先用 run 启动",
              file=sys.stderr)
        return 2

    with ShiftStore(run_dir, create=False) as store:
        theta0 = store.theta0()
        # 续跑允许改变批大小/进程数（验收要求换划分结果一致），
        # 但初始参数必须沿用台账里的同一初始值。
        cfg = json.loads(store.get_meta("config_json") or "{}")
        cfg.update({"command": "resume", "batch_size": args.batch_size,
                    "workers": args.workers,
                    "resumed_at": time.strftime("%Y-%m-%dT%H:%M:%S")})
        store.put_meta("config_json", json.dumps(cfg, ensure_ascii=False))
        store.canonicalize()
        result = store.process(
            theta0, batch_size=args.batch_size, workers=args.workers,
            progress_every=args.progress_every,
        )
        if result["status"] != "completed":
            st = store.status()
            _emit_result({"status": "paused", "run_dir": str(run_dir),
                          "batches_done": st["batches_done"],
                          "samples_done": st["samples_done"],
                          "samples_total": st["samples_total"]})
            if args.mem_report:
                _emit_mem(base_rss)
            return 0
        report = result["report"]
        _print_report_brief(report, run_dir)
        recon = store.reconcile()
        print("[reconcile] " + json.dumps(recon, ensure_ascii=False, sort_keys=True),
              flush=True)
        _emit_result({"status": "completed", "run_dir": str(run_dir),
                      "updated_params": report["updated_params"],
                      "counts": report["counts"],
                      "reconcile": recon})
    if args.mem_report:
        _emit_mem(base_rss)
    return 0 if recon["ok"] else 3


def cmd_status(args: argparse.Namespace) -> int:
    with ShiftStore(args.run_dir, create=False) as store:
        print(json.dumps(store.status(), ensure_ascii=False, indent=2,
                         allow_nan=False))
    return 0


def cmd_ingest(args: argparse.Namespace) -> int:
    """向既有班次追加晚到回执文件（新编号入队，已确认样本不受影响）。"""
    run_dir = Path(args.run_dir)
    if not (run_dir / "batch.db").exists():
        print(f"[error] 找不到台账: {run_dir / 'batch.db'}；请先用 run 启动",
              file=sys.stderr)
        return 2
    with ShiftStore(run_dir, create=False) as store:
        info = store.append_receipts(args.input)
        print("[ingest] " + json.dumps(info, ensure_ascii=False, sort_keys=True))
        # info 内的 status 是台账状态（paused/completed）；命令结果状态
        # 用独立的 outcome 字段，避免被展开覆盖。
        _emit_result({"outcome": "ingested", "run_dir": str(run_dir), **info})
    return 0


def cmd_export(args: argparse.Namespace) -> int:
    with ShiftStore(args.run_dir, create=False) as store:
        report = store.export()
    print(json.dumps({"exported": True, "run_dir": args.run_dir,
                      "status": report["status"],
                      "updated_params": report["updated_params"]},
                     ensure_ascii=False, indent=2))
    return 0


def cmd_reconcile(args: argparse.Namespace) -> int:
    with ShiftStore(args.run_dir, create=False) as store:
        recon = store.reconcile()
    print(json.dumps(recon, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if recon["ok"] else 3


def _print_report_brief(report: dict[str, Any], run_dir: Path) -> None:
    up = report["updated_params"]
    li = report["loss_initial"]
    c = report["counts"]
    print(f"[done] {run_dir}")
    print(f"  初始参数 gain={report['initial_params']['gain']:.10g} "
          f"offset={report['initial_params']['offset']:.10g}")
    print(f"  更新参数 gain={up['gain']:.10g} offset={up['offset']:.10g} "
          f"applied={report['update']['applied']} reason={report['update']['reason']}")
    print(f"  样本 unique={c['unique_samples']} ok={c['ok']} "
          f"all_missing={c['all_missing']}；回执={c['receipts_total']} "
          f"重复额外={c['duplicate_receipts']} "
          f"冲突回执={c['conflicting_receipts']}")
    if li.get("rmse") is not None:
        print(f"  初始口径损失 n={li['n_points']} bias={li['bias']:.6e} "
              f"mae={li['mae']:.6e} rmse={li['rmse']:.6e} "
              f"max_abs={li['max_abs']:.6e}")


# ---------------------------------------------------------------------------
# 参数解析
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="cbatch",
        description="印色检测离线批处理：不等长段/缺测/乱序/重复回执的确定性对齐",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_gen = sub.add_parser("gen-synthetic", help="生成确定性演示/验收数据（JSONL）")
    p_gen.add_argument("--out", required=True)
    p_gen.add_argument("--n", type=int, default=60)
    p_gen.add_argument("--seed", type=int, default=50229)
    p_gen.add_argument("--duplicates", type=int, default=10)
    p_gen.add_argument("--conflicts", type=int, default=1)
    p_gen.add_argument("--all-missing", type=int, default=3)
    p_gen.add_argument("--canonical", action="store_true",
                       help="只写规范唯一记录（默认写含重复/乱序的回执流）")
    p_gen.set_defaults(func=cmd_gen)

    def add_common_run(p: argparse.ArgumentParser) -> None:
        p.add_argument("--run-dir", required=True)
        p.add_argument("--batch-size", type=int, default=64)
        p.add_argument("--workers", type=int, default=1)
        p.add_argument("--progress-every", type=int, default=0)
        p.add_argument("--mem-report", action="store_true")

    p_run = sub.add_parser("run", help="从 JSONL 输入启动一个班次（建台账并处理）")
    p_run.add_argument("--input", required=True)
    add_common_run(p_run)
    p_run.add_argument("--initial", default=None,
                       help="初始校准参数 gain,offset（默认 0.9875,0.18）")
    p_run.add_argument("--stop-after-batches", type=int, default=None,
                       help="提交完前 N 批后干净暂停（用于停后继续验证）")
    p_run.add_argument("--crash-after-batch", type=int, default=None,
                       help="测试开关：提交完第 N 批后立即硬退出（码 70）")
    p_run.set_defaults(func=cmd_run)

    p_res = sub.add_parser("resume", help="从既有台账继续（可改批大小/进程数）")
    add_common_run(p_res)
    p_res.set_defaults(func=cmd_resume)

    p_st = sub.add_parser("status", help="查看台账进度与重复诊断计数")
    p_st.add_argument("--run-dir", required=True)
    p_st.set_defaults(func=cmd_status)

    p_ing = sub.add_parser("ingest", help="向既有班次追加晚到回执（新编号入队）")
    p_ing.add_argument("--run-dir", required=True)
    p_ing.add_argument("--input", required=True)
    p_ing.set_defaults(func=cmd_ingest)

    p_ex = sub.add_parser("export", help="从台账重新导出 report/results/diagnostics")
    p_ex.add_argument("--run-dir", required=True)
    p_ex.set_defaults(func=cmd_export)

    p_rc = sub.add_parser("reconcile", help="用台账载荷重算并与落盘结果对账")
    p_rc.add_argument("--run-dir", required=True)
    p_rc.set_defaults(func=cmd_reconcile)

    return parser


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
        print(f"[error] {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
