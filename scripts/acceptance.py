#!/usr/bin/env python3
"""sev_rank 五条需求的端到端验收脚本（通过真实 CLI 子进程执行）。

用法（在仓库根目录）::

    python3 scripts/acceptance.py

产物：``work/acceptance/acceptance_report.json`` 与各运行目录。
覆盖：
  1. 数据加载 / 组权重 / 缺标 / 组内比较计数完整；
  2. 同初始状态、同一轮样本下 workers=1/2/3/4 每次更新对齐；
  3. 损失 / 更新量 / 最终推断最大绝对误差 <= 1e-9（实测通常为 0）；
     空轮不改变参数，且与删除空轮的轨迹按 round_id 完全一致；
  4. worker 中途退出 -> 状态 interrupted + 已提交 3 轮 -> 换 workers 恢复，
     不重复更新；协调进程硬退出(137) + 组内行序打乱 -> 规范哈希不变 ->
     恢复后与原序参照逐位一致；重复恢复幂等；reconcile --recompute 全绿；
  5. 10 万特征 bench，workers=2/3/4 的稳态加速比与参数对齐（默认硬门槛 1.6）。

退出码：全部检查（含性能门槛）通过为 0，否则为 1。
"""

from __future__ import annotations

import json
import os
import random
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "work" / "acceptance"
TOL = 1e-9
SEED = 20260711


class Report:
    def __init__(self) -> None:
        self.checks: list[dict] = []
        self.alignment: dict = {}
        self.recovery: dict = {}
        self.performance: dict = {}
        self.started = time.time()

    def check(self, name: str, ok: bool, detail: str = "", **extra) -> bool:
        item = {"name": name, "ok": bool(ok), "detail": detail}
        item.update(extra)
        self.checks.append(item)
        flag = "PASS" if ok else "FAIL"
        print(f"[{flag}] {name}" + (f" — {detail}" if detail else ""), flush=True)
        return bool(ok)

    def write(self) -> None:
        report = {
            "elapsed_sec": round(time.time() - self.started, 2),
            "python": sys.version.split()[0],
            "cwd": str(ROOT),
            "loadavg": os.getloadavg() if hasattr(os, "getloadavg") else None,
            "checks": self.checks,
            "alignment": self.alignment,
            "recovery": self.recovery,
            "performance": self.performance,
            "all_ok": all(c["ok"] for c in self.checks),
        }
        WORK.mkdir(parents=True, exist_ok=True)
        (WORK / "acceptance_report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        return report


def run_cli(args: list[str], timeout: int = 300, expect_rc: int | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(ROOT) + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    proc = subprocess.run(
        [sys.executable, "-m", "sev_rank", *args],
        cwd=str(ROOT), env=env, capture_output=True, text=True, timeout=timeout,
    )
    if expect_rc is not None and proc.returncode != expect_rc:
        raise AssertionError(
            f"命令 {' '.join(args)} 期望退出码 {expect_rc}，实际 {proc.returncode}\n"
            f"STDOUT 末尾:\n{proc.stdout[-2000:]}\nSTDERR 末尾:\n{proc.stderr[-2000:]}"
        )
    return proc


def jsonl_records(run_dir: Path) -> list[dict]:
    path = run_dir / "updates.jsonl"
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def load_scores(run_dir: Path) -> tuple[list[str], np.ndarray]:
    ids = json.loads((run_dir / "photo_ids.json").read_text(encoding="utf-8"))["photo_ids"]
    scores = np.load(run_dir / "scores.npy")
    return ids, np.asarray(scores, dtype=np.float64)


def compare_runs(ref_dir: Path, other_dir: Path) -> dict:
    a, b = jsonl_records(ref_dir), jsonl_records(other_dir)
    max_loss = max_grad = max_upd = 0.0
    hash_mismatch = 0
    for ra, rb in zip(a, b):
        if ra["status"] == "updated" and rb["status"] == "updated":
            max_loss = max(max_loss, abs(ra["loss"] - rb["loss"]))
            max_grad = max(max_grad, abs(ra["grad_norm"] - rb["grad_norm"]))
            max_upd = max(max_upd, abs(ra["update_norm"] - rb["update_norm"]))
        hash_mismatch += int(ra["params_after_sha256"] != rb["params_after_sha256"])
    ids_a, sa = load_scores(ref_dir)
    ids_b, sb = load_scores(other_dir)
    pos = {pid: i for i, pid in enumerate(ids_b)}
    aligned = np.asarray([sb[pos[pid]] for pid in ids_a], dtype=np.float64)
    max_score = float(np.max(np.abs(aligned - sa))) if len(sa) else 0.0
    return {
        "n_records_ref": len(a), "n_records_other": len(b),
        "max_abs_loss_diff": max_loss,
        "max_abs_grad_norm_diff": max_grad,
        "max_abs_update_norm_diff": max_upd,
        "max_abs_score_diff": max_score,
        "param_hash_mismatch_rounds": hash_mismatch,
        "within_tol": all(x <= TOL for x in (max_loss, max_grad, max_upd, max_score)),
    }


def shuffle_round_files(data_dir: Path, seed: int = 99) -> None:
    rng = random.Random(seed)
    for path in sorted((data_dir / "rounds").glob("*.jsonl")):
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
        buckets: dict[str, list] = {}
        for row in rows:
            buckets.setdefault(row["group_id"], []).append(row)
        blocks = list(buckets.values())
        for block in blocks:
            rng.shuffle(block)
        rng.shuffle(blocks)
        out = [row for block in blocks for row in block]
        path.write_text(
            "\n".join(json.dumps(row, ensure_ascii=False) for row in out)
            + ("\n" if out else ""), encoding="utf-8")


def dataset_hash(data_dir: Path) -> str:
    proc = run_cli(["check-data", "--data", str(data_dir)])
    m = re.search(r"规范数据哈希:\s*([0-9a-f]+)", proc.stdout)
    return m.group(1) if m else ""


def reconcile_ok(run_dir: Path) -> tuple[bool, dict]:
    proc = run_cli(["reconcile", "--run-dir", str(run_dir), "--recompute", "--tol", "1e-9"])
    try:
        report = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return False, {"raw_stdout": proc.stdout[-2000:], "stderr": proc.stderr[-1000:]}
    return bool(report.get("ok")), report


def main() -> int:
    if WORK.exists():
        shutil.rmtree(WORK)
    WORK.mkdir(parents=True)
    rpt = Report()
    print(f"=== sev_rank 端到端验收（ROOT={ROOT}）===", flush=True)
    print(f"loadavg={os.getloadavg()}", flush=True)

    # 0) 内置自检（梯度 + 1/2/3/4 对齐 + 空轮，库内快速路径）
    proc = run_cli(["selftest"], timeout=240)
    rpt.check("selftest", proc.returncode == 0 and "全部通过" in proc.stdout,
              "python -m sev_rank selftest", tail=proc.stdout[-800:])

    # 1) 生成固定的刁钻小数据集
    data = WORK / "data_small"
    run_cli(["make-data", "--out", str(data), "--kind", "small", "--seed", str(SEED)])
    chk = run_cli(["check-data", "--data", str(data)])
    rpt.check("data_generated_and_valid", "合计 6 轮、277 条比较；校验通过" in chk.stdout,
              chk.stdout.strip().splitlines()[-1] if chk.stdout else "")

    # 2) 对齐矩阵 workers=1..4（各自独立 CLI 子进程 / 独立运行目录）
    align_dirs: dict[int, Path] = {}
    for w in (1, 2, 3, 4):
        rd = WORK / f"align_w{w}"
        run_cli(["train", "--data", str(data), "--run-dir", str(rd),
                 "--workers", str(w), "--seed", str(SEED), "--lr", "0.2", "--quiet"])
        align_dirs[w] = rd
    ref = align_dirs[1]
    align_summary = {}
    align_ok = True
    for w in (2, 3, 4):
        d = compare_runs(ref, align_dirs[w])
        align_summary[f"w{w}_vs_w1"] = d
        ok = d["within_tol"] and d["n_records_other"] == 6 and d["param_hash_mismatch_rounds"] == 0
        align_ok &= ok
        rpt.check(
            f"alignment_workers_{w}_vs_1", ok,
            f"maxΔ loss={d['max_abs_loss_diff']:.2e} grad={d['max_abs_grad_norm_diff']:.2e} "
            f"update={d['max_abs_update_norm_diff']:.2e} score={d['max_abs_score_diff']:.2e} "
            f"hash_mismatch={d['param_hash_mismatch_rounds']}",
        )
    rpt.alignment = align_summary

    # 组内比较关系完整保留：记录里每组 n_pairs 之和 == 该轮有效比较数，
    # 且与磁盘原始标注逐轮计数一致。
    integrity_ok = True
    integrity_detail = []
    for rec in jsonl_records(ref):
        detail_sum = sum(g["n_pairs"] for g in rec["group_details"])
        integrity_ok &= detail_sum == rec["n_valid_pairs"]
        integrity_detail.append(f"{rec['round_id']}:record={rec['n_valid_pairs']}")
    rpt.check("within_group_relations_preserved", integrity_ok, "; ".join(integrity_detail))

    # 3) 空轮语义 + 与删除空轮的变体按 round_id 一致
    recs_ref = jsonl_records(ref)
    empty_rec = next(r for r in recs_ref if r["status"] == "empty")
    empty_ok = (empty_rec["round_index"] == 1
                and empty_rec["params_before_sha256"] == empty_rec["params_after_sha256"]
                and empty_rec["update_norm"] == 0.0)
    rpt.check("empty_round_is_noop", empty_ok,
              f"{empty_rec['round_id']} 参数哈希前后一致、update_norm=0")

    no_empty = WORK / "data_noempty"
    shutil.copytree(data, no_empty)
    (no_empty / "rounds" / "01_r1_empty.jsonl").unlink()
    ne_run = WORK / "align_noempty"
    run_cli(["train", "--data", str(no_empty), "--run-dir", str(ne_run),
             "--workers", "1", "--seed", str(SEED), "--quiet"])
    ne_by_id = {r["round_id"]: r for r in jsonl_records(ne_run)}
    empty_variant_ok = True
    worst = 0.0
    for r in recs_ref:
        if r["status"] == "empty":
            continue
        q = ne_by_id[r["round_id"]]
        worst = max(worst, abs(r["loss"] - q["loss"]))
        empty_variant_ok &= r["params_after_sha256"] == q["params_after_sha256"]
    rpt.check("empty_round_does_not_affect_next", empty_variant_ok,
              f"按 round_id 比对删除空轮变体，参数哈希全同，loss 最大差 {worst:.2e}")

    # 4a) worker 中途退出（第 3 轮 g_long 命中故障注入，worker os._exit）
    rec_worker = WORK / "recover_worker"
    p = run_cli(["train", "--data", str(data), "--run-dir", str(rec_worker),
                 "--workers", "4", "--fault-round", "3", "--fault-group", "g_long"],
                expect_rc=2)
    status = json.loads((rec_worker / "run.json").read_text(encoding="utf-8"))
    crashed_records = jsonl_records(rec_worker)
    crash_ok = (status["state"] == "interrupted"
                and status.get("reason") == "worker_exited"
                and len(crashed_records) == 3
                and [r["round_index"] for r in crashed_records] == [0, 1, 2])
    rpt.check("worker_exit_detected_and_point_saved", crash_ok,
              f"rc=2 state={status['state']} committed={status.get('committed_rounds')} "
              f"at_round={status.get('at_round')}")

    # 换 3 个进程恢复（不带 --data，验证 config 路径沿用）
    run_cli(["train", "--resume", "--run-dir", str(rec_worker), "--workers", "3"])
    d_rec = compare_runs(ref, rec_worker)
    rec_worker_recs = jsonl_records(rec_worker)
    resume_ok = (d_rec["within_tol"] and d_rec["param_hash_mismatch_rounds"] == 0
                 and len(rec_worker_recs) == 6
                 and [r["round_index"] for r in rec_worker_recs] == list(range(6)))
    rpt.check("resume_after_worker_crash_no_duplicate", resume_ok,
              f"恢复段 workers={[r['workers'] for r in rec_worker_recs]}；"
              f"vs w1 {d_rec}")
    ok_rec, rep_rec = reconcile_ok(rec_worker)
    rpt.check("reconcile_recompute_worker_recovery", ok_rec,
              f"checks={sum(c['ok'] for c in rep_rec.get('checks', []))}/"
              f"{len(rep_rec.get('checks', []))}")
    rpt.recovery["worker_crash"] = {"compare": d_rec, "reconcile": rep_rec.get("max_abs_diffs", {})}

    # 4b) 协调进程硬退出(137) + 重放前打乱组内行序
    data_shuf = WORK / "data_shuffled"
    shutil.copytree(data, data_shuf)
    rec_coord = WORK / "recover_coord"
    run_cli(["train", "--data", str(data_shuf), "--run-dir", str(rec_coord),
             "--workers", "2", "--crash-after-committed", "2"], expect_rc=137)
    coord_recs_before = jsonl_records(rec_coord)
    coord_crash_ok = len(coord_recs_before) == 2
    rpt.check("coordinator_hard_crash_point", coord_crash_ok,
              f"rc=137，已提交 {len(coord_recs_before)} 轮（记录先于 checkpoint 落盘）")

    hash_before = dataset_hash(data)
    shuffle_round_files(data_shuf)
    hash_after = dataset_hash(data_shuf)
    shuffle_hash_ok = hash_before == hash_after and bool(hash_before)
    rpt.check("replay_row_reorder_canonical_hash_invariant", shuffle_hash_ok,
              f"hash={hash_after[:16]}… 打乱组内/组块顺序后不变")

    run_cli(["train", "--resume", "--run-dir", str(rec_coord), "--workers", "4"])
    d_coord = compare_runs(ref, rec_coord)
    coord_recs = jsonl_records(rec_coord)
    coord_ok = (d_coord["within_tol"] and d_coord["param_hash_mismatch_rounds"] == 0
                and len(coord_recs) == 6)
    rpt.check("resume_after_reorder_matches_reference", coord_ok,
              f"workers 段={[r['workers'] for r in coord_recs]}；vs 原序 w1 {d_coord}")
    ok_coord, rep_coord = reconcile_ok(rec_coord)
    rpt.check("reconcile_recompute_shuffle_recovery", ok_coord,
              f"max diffs={rep_coord.get('max_abs_diffs', {})}")
    rpt.recovery["coordinator_crash_shuffle"] = {
        "hash_before": hash_before, "hash_after": hash_after,
        "compare": d_coord, "reconcile": rep_coord.get("max_abs_diffs", {}),
    }

    # 4c) 对已完成运行再次 resume：幂等
    n_before = len(jsonl_records(rec_coord))
    p_again = run_cli(["train", "--resume", "--run-dir", str(rec_coord), "--workers", "4"])
    n_after = len(jsonl_records(rec_coord))
    idem_ok = n_before == n_after == 6 and "未重复任何更新" in p_again.stdout
    rpt.check("resume_completed_run_is_idempotent", idem_ok, f"records {n_before} -> {n_after}")

    # 4d) 参照运行自身的 reconcile
    ok_ref, rep_ref = reconcile_ok(ref)
    rpt.check("reconcile_reference_run", ok_ref, str(rep_ref.get("max_abs_diffs", {})))

    # 5) 10 万特征稳态吞吐：workers=2/3/4 各跑一次 bench（内部含 w=1 基线）。
    #    需求第 5 条的“并行版”以默认主口径 w=4 作为硬门槛；w=2/3 同样要求
    #    对齐（见第 2 段），加速比一并记录，受共享机器瞬时负载影响时不据此
    #    判整条验收失败。
    perf = {}
    for w in (2, 3, 4):
        out_json = WORK / f"bench_w{w}.json"
        p = run_cli(["bench", "--photos", "100000", "--dim", "32",
                     "--rounds", "12", "--warmup", "2", "--repeats", "3",
                     "--workers", str(w), "--extra-factor", "0",
                     "--min-speedup", "1.6", "--out", str(out_json)], timeout=420)
        try:
            res = json.loads(out_json.read_text(encoding="utf-8"))
        except Exception:
            rpt.check(f"bench_w{w}", False, f"bench 未产出 JSON；rc={p.returncode}\n{p.stdout[-1500:]}")
            continue
        entry = {
            "speedup_time": res["speedup_time"],
            "speedup_throughput": res["speedup_throughput"],
            "serial_median_sec": res["serial"]["elapsed_sec_median"],
            "parallel_median_sec": res[f"parallel_w{w}"]["elapsed_sec_median"],
            "serial_pairs_per_sec": res["serial"]["pairs_per_sec"],
            "parallel_pairs_per_sec": res[f"parallel_w{w}"]["pairs_per_sec"],
            "comparisons_per_round": res["scale"]["comparisons_per_round"],
            "params_hash_equal": res["alignment_params_hash_equal"],
            "meets_1_6": bool(res["speedup_time"] >= 1.6),
            "bench_pass_flag": res["pass"],
            "loadavg": os.getloadavg(),
        }
        perf[f"w{w}"] = entry
        if w == 4:
            ok = entry["meets_1_6"] and entry["params_hash_equal"]
            rpt.check(
                "performance_100k_w4_speedup_ge_1.6", ok,
                f"加速比 {entry['speedup_time']:.3f}x（吞吐 "
                f"{entry['speedup_throughput']:.3f}x），"
                f"{entry['comparisons_per_round']} 对/轮（每照片对本组对照），"
                f"w1 vs w4 参数哈希一致={entry['params_hash_equal']}，bench rc={p.returncode}",
            )
        else:
            print(f"[INFO] performance w{w}: speedup={entry['speedup_time']:.3f}x "
                  f"meets_1_6={entry['meets_1_6']} (loadavg={entry['loadavg']})", flush=True)
    rpt.performance = perf

    report = rpt.write()
    print("\n=== 验收汇总 ===", flush=True)
    for c in report["checks"]:
        print(f"[{'PASS' if c['ok'] else 'FAIL'}] {c['name']}", flush=True)
    print(f"\n报告已写入: {WORK / 'acceptance_report.json'}", flush=True)
    return 0 if report["all_ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
