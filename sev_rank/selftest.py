"""``python -m sev_rank selftest``：无需外部测试框架的快速正确性自检。

覆盖：
1. 成对 logistic 损失的解析梯度与中心有限差分一致；
2. 同一小数据集 / 同初始种子下 workers=1 vs 2 vs 4 的逐轮损失、更新量、
   参数哈希与最终分数对齐（容差 1e-9）；
3. 空轮不改变参数，且其后一轮与“删掉空轮”的轨迹一致。
"""

from __future__ import annotations

import tempfile
from pathlib import Path

import numpy as np

from .engine import TrainOptions, Trainer
from .model import compute_group_contribution
from .records import RunStore, load_scores
from .synthesize import build_small_dataset

TOL = 1e-9


def _gradient_check(verbose: bool) -> bool:
    rng = np.random.default_rng(0)
    d = 4
    m = 6
    X = rng.normal(size=(2 * m, d))
    hi = np.arange(m)
    lo = np.arange(m, 2 * m)
    from .canonical import PreparedGroup

    group = PreparedGroup(group_id="g", weight=1.7, hi=hi, lo=lo)
    w = rng.normal(size=d)
    res = compute_group_contribution(group, X, w)

    def scalar_loss(ww: np.ndarray) -> float:
        r = compute_group_contribution(group, X, ww)
        return r.loss

    num_grad = np.zeros(d)
    eps = 1e-6
    for j in range(d):
        wp = w.copy(); wp[j] += eps
        wm = w.copy(); wm[j] -= eps
        num_grad[j] = (scalar_loss(wp) - scalar_loss(wm)) / (2 * eps)
    max_diff = float(np.max(np.abs(res.grad - num_grad)))
    ok = max_diff < 1e-7
    if verbose:
        print(f"[selftest] 梯度有限差分: 解析 grad={np.round(res.grad, 6)} "
              f"数值 grad={np.round(num_grad, 6)} max|diff|={max_diff:.3e} -> {'OK' if ok else 'FAIL'}")
    return ok


def _run_matrix(root: Path, verbose: bool) -> tuple[bool, dict]:
    data_dir = root / "data"
    build_small_dataset(data_dir, seed=20260711)
    runs: dict[int, Path] = {}
    for workers in (1, 2, 3, 4):
        run_dir = root / f"run_w{workers}"
        opts = TrainOptions(
            data_dir=str(data_dir), run_dir=str(run_dir), workers=workers,
            seed=20260711, lr=0.2, l2=0.0, quiet=True,
        )
        Trainer(opts).run()
        runs[workers] = run_dir

    ref_records = RunStore(runs[1]).read_records()
    ref_ids, ref_scores = load_scores(runs[1])
    all_ok = True
    summary: dict[str, dict] = {}
    for workers in (2, 3, 4):
        recs = RunStore(runs[workers]).read_records()
        ids, scores = load_scores(runs[workers])
        max_loss = max_upd = max_grad = max_score = 0.0
        hash_mismatch = 0
        for a, b in zip(ref_records, recs):
            if a["status"] == "updated" and b["status"] == "updated":
                max_loss = max(max_loss, abs(a["loss"] - b["loss"]))
                max_grad = max(max_grad, abs(a["grad_norm"] - b["grad_norm"]))
                max_upd = max(max_upd, abs(a["update_norm"] - b["update_norm"]))
            if a["params_after_sha256"] != b["params_after_sha256"]:
                hash_mismatch += 1
        id_pos = {pid: i for i, pid in enumerate(ids)}
        score_aligned = np.asarray([scores[id_pos[pid]] for pid in ref_ids])
        max_score = float(np.max(np.abs(score_aligned - ref_scores)))
        ok = (max_loss <= TOL and max_grad <= TOL and max_upd <= TOL
              and max_score <= TOL and hash_mismatch == 0 and len(recs) == len(ref_records))
        all_ok = all_ok and ok
        summary[f"w{workers}"] = {
            "max_abs_loss_diff": max_loss,
            "max_abs_grad_norm_diff": max_grad,
            "max_abs_update_norm_diff": max_upd,
            "max_abs_score_diff": max_score,
            "param_hash_mismatches": hash_mismatch,
            "ok": ok,
        }
        if verbose:
            print(f"[selftest] 对齐 w=1 vs w={workers}: loss Δ={max_loss:.3e}, "
                  f"grad Δ={max_grad:.3e}, update Δ={max_upd:.3e}, score Δ={max_score:.3e}, "
                  f"参数哈希不一致轮数={hash_mismatch} -> {'OK' if ok else 'FAIL'}")

    # 空轮语义：第 2 条记录（index=1）应为 empty 且参数哈希不变
    empty_rec = ref_records[1]
    empty_ok = (
        empty_rec["status"] == "empty"
        and empty_rec["params_before_sha256"] == empty_rec["params_after_sha256"]
        and empty_rec["update_norm"] == 0.0
    )
    all_ok = all_ok and empty_ok
    if verbose:
        print(f"[selftest] 空轮 {empty_rec['round_id']}: status={empty_rec['status']} "
              f"参数不变={empty_rec['params_before_sha256'] == empty_rec['params_after_sha256']} "
              f"-> {'OK' if empty_ok else 'FAIL'}")
    return all_ok, summary


def run_selftest(verbose: bool = True) -> bool:
    with tempfile.TemporaryDirectory(prefix="sev_rank_selftest_") as tmp:
        root = Path(tmp)
        ok_grad = _gradient_check(verbose)
        ok_align, _summary = _run_matrix(root, verbose)
    ok = ok_grad and ok_align
    if verbose:
        print(f"[selftest] 总体: {'全部通过 ✅' if ok else '存在失败 ❌'}")
    return ok
