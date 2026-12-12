"""零依赖测试/核对套件 (直接 ``python3 tests/test_core.py`` 或 ``python -m dryer_batch.cli test``)。

覆盖任务五条要求对应的不变量:
  A. 手工反向 vs 中心有限差分 (梯度正确性);
  B. 单根推断 / 混批推断 / 乱序 / 不同分块 / padding 占位任意填 -> 与逐根参考一致 (<=1e-6);
  C. 不同分组与到达顺序的周期更新一致; 全空批不更新; 空段混入不改变有效更新;
  D. 周期中途快照/落盘/恢复; 重送 rid 只计一次; 暂停点权重/累计量/进度分别核对;
  E. 确定性: 同种子重复生成与训练得到相同指纹。
"""

from __future__ import annotations

import os
import tempfile
import traceback
from dataclasses import dataclass, field

import numpy as np

from .config import ModelConfig, TrainConfig, ALIGN_TOL
from .data import Roller, make_roller, generate_small_dataset, pack_rollers
from .model import init_params, batched_gradients
from .reference import (
    reference_cycle,
    reference_accumulate,
    reference_predict_all,
    reference_predict_roller,
    canonical_order,
)
from .trainer import CycleTrainer, CycleCheckpoint
from .infer import predict_rollers
from .metrics import max_abs_param_diff, max_abs_map_diff, params_sha256


@dataclass
class CheckReport:
    results: list[dict] = field(default_factory=list)

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.results.append({"name": name, "ok": bool(ok), "detail": str(detail)})
        return bool(ok)

    @property
    def n_pass(self) -> int:
        return sum(1 for r in self.results if r["ok"])

    @property
    def n_fail(self) -> int:
        return sum(1 for r in self.results if not r["ok"])

    def print(self) -> None:
        for i, r in enumerate(self.results, 1):
            mark = "PASS" if r["ok"] else "FAIL"
            line = f"[{mark}] {i:02d} {r['name']}"
            if r["detail"]:
                line += f"  -- {r['detail']}"
            print(line)
        print(f"\n合计 {self.n_pass} 通过 / {self.n_fail} 失败 (门限 |max err| <= {ALIGN_TOL:g})")


# ---------------------------------------------------------------------------
# A. 梯度有限差分校验
# ---------------------------------------------------------------------------

def check_gradient_finite_difference(rep: CheckReport) -> None:
    cfg = ModelConfig(feature_dim=4, hidden=4, seed=4242)
    params = init_params(cfg)
    rng = np.random.default_rng(7)
    rollers = [
        make_roller(rng, 1, 3, miss_prob=0.2, interior_sup_prob=1.0),
        make_roller(rng, 2, 0),
        make_roller(rng, 3, 4, miss_prob=0.25, interior_sup_prob=0.7),
    ]
    # 显式固定监督, 让有限差分目标确定且包含 padding/空行。
    rollers[0].sup[:] = True
    rollers[2].sup[:] = [True, False, True, True]
    batch = pack_rollers(rollers, pad_value=3.25)

    def loss(p: dict[str, np.ndarray]) -> float:
        from .model import batched_loss_sum
        return batched_loss_sum(p, batch)

    analytic = batched_gradients(params, batch)
    eps = 1e-6
    worst = 0.0
    n_coord = 0
    for key, arr in params.items():
        it = np.ndindex(arr.shape)
        for idx in it:
            orig = arr[idx]
            arr[idx] = orig + eps
            lp = loss(params)
            arr[idx] = orig - eps
            lm = loss(params)
            arr[idx] = orig
            fd = (lp - lm) / (2 * eps)
            err = abs(float(analytic[key][idx]) - fd)
            worst = max(worst, err)
            n_coord += 1
    rep.check(
        "A1 掩码GRU手工反向与中心有限差分一致",
        worst <= 1e-6,
        f"核对 {n_coord} 个参数坐标, max|grad-analytic - grad-fd| = {worst:.3e}",
    )


# ---------------------------------------------------------------------------
# B. 推断: 单根 / 混批 / 乱序 / 分块 / padding 占位任意填
# ---------------------------------------------------------------------------

def check_inference_equivalence(rep: CheckReport, ds: list[Roller], w0: dict) -> None:
    # B1 逐根批引擎(B=1 分块) vs 独立逐根参考
    single = predict_rollers(w0, ds, config=TrainConfig(chunk_rollers=1, dense_slot_cap=10**9))
    ref_single = {r.rid: reference_predict_roller(w0, r) for r in ds}
    err = max_abs_map_diff(single, ref_single)
    rep.check("B1 单根推断 vs 逐根参考", err <= ALIGN_TOL, f"max abs err = {err:.3e}")

    # B2 一次混批 (默认预算, 小语料实际一块) vs 参考
    mixed = predict_rollers(w0, ds)
    err = max_abs_map_diff(mixed, ref_single)
    rep.check("B2 混批推断(按原编号) vs 逐根参考", err <= ALIGN_TOL, f"max abs err = {err:.3e}")

    # B3 强制小块 + 乱序 -> 与一次性混批一致
    rng = np.random.default_rng(99)
    shuffled = list(ds)
    rng.shuffle(shuffled)
    chunked_shuffled = predict_rollers(
        w0, shuffled, config=TrainConfig(chunk_rollers=3, dense_slot_cap=4096)
    )
    err = max_abs_map_diff(chunked_shuffled, mixed)
    rep.check("B3 乱序+小块分块推断与整批一致", err <= ALIGN_TOL, f"max abs err = {err:.3e}")

    # B4 padding 槽任意占位值不改变输出 (0 / 大数 / 负数)
    base = predict_rollers(w0, ds, pad_value=0.0)
    worst_pad = 0.0
    for pv in (1234.5, -999.0, 0.777):
        got = predict_rollers(w0, ds, pad_value=pv)
        worst_pad = max(worst_pad, max_abs_map_diff(got, base))
    rep.check("B4 padding 占位填任意数输出不变", worst_pad <= 1e-12,
              f"三种占位值 max abs diff = {worst_pad:.3e}")

    # B5 空段输出唯一确定 = bo, 且单根/混批一致
    empty_rids = [r.rid for r in ds if r.length == 0]
    bo = float(w0["bo"][0])
    empty_ok = all(abs(mixed[rid] - bo) == 0.0 for rid in empty_rids)
    rep.check("B5 空段推断输出为确定的 bo 且编号齐全", empty_ok and len(empty_rids) >= 2,
              f"空段 rids={empty_rids}, bo={bo:.6f}")

    # B6 输出编号集合恰好等于输入原编号集合 (含乱序)
    rep.check("B6 输出按原编号一一对应", set(mixed) == {r.rid for r in ds}
              and len(mixed) == len(ds), f"输出 {len(mixed)} 条 / 输入 {len(ds)} 根")


# ---------------------------------------------------------------------------
# C. 周期更新: 分组 / 到达顺序不变性; 全空与空段混入
# ---------------------------------------------------------------------------

def _run_grouped_cycle(w0, groups, model_cfg, train_cfg) -> CycleTrainer:
    t = CycleTrainer(model_cfg, train_cfg, params=w0)
    for i, g in enumerate(groups):
        t.add_group(g, tag=f"g{i}")
    t.finish_cycle()
    return t


def check_grouping_invariance(rep: CheckReport, ds: list[Roller], cfg: ModelConfig) -> None:
    lr = 0.1
    tcfg = TrainConfig(lr=lr)
    ordered = canonical_order(ds)
    ref = reference_cycle(ordered, _W0, lr=lr)

    def partition(items, size):
        return [items[i:i + size] for i in range(0, len(items), size)]

    schemes: dict[str, list[list[Roller]]] = {
        "逐根(size=1, 按rid序)": partition(ordered, 1),
        "size=2": partition(ordered, 2),
        "size=3": partition(ordered, 3),
        "size=5": partition(ordered, 5),
        "整批一块(到达序)": [list(ds)],
        "乱序size=4": partition(_shuffled(ordered, 2024), 4),
    }
    finals: dict[str, dict] = {}
    grads: dict[str, dict] = {}
    for name, groups in schemes.items():
        t = _run_grouped_cycle(_W0, groups, cfg, tcfg)
        finals[name] = t.last_result.params
        grads[name] = t.last_result.grad_sum
        err_p = max_abs_param_diff(t.last_result.params, ref.params_end)
        err_g = max_abs_param_diff(t.last_result.grad_sum, ref.grad_sum)
        rep.check(f"C1 分组[{name}] 更新对齐逐根参考", err_p <= ALIGN_TOL and err_g <= ALIGN_TOL,
                  f"param max err={err_p:.3e}, grad max err={err_g:.3e}, S={t.last_result.point_count}")

    names = list(schemes)
    worst_pair = max(
        max_abs_param_diff(finals[a], finals[b])
        for i, a in enumerate(names) for b in names[i + 1:]
    )
    rep.check("C2 不同分组/到达顺序的周期参数两两一致", worst_pair <= ALIGN_TOL,
              f"跨方案最大 param diff = {worst_pair:.3e}")

    # C3 全空批: 不更新, 权重与周期初完全相同
    rng = np.random.default_rng(5)
    empties = [make_roller(rng, 900000 + i, 0) for i in range(5)]
    te = CycleTrainer(cfg, tcfg, params=_W0)
    rep_ing = te.add_group(empties, tag="all-empty")
    res_e = te.finish_cycle()
    err_e = max_abs_param_diff(res_e.params, _W0)
    ref_empty = reference_cycle(empties, _W0, lr=lr)
    rep.check("C3 一批全空输入不改变权重且与参考一致",
              (not res_e.updated) and res_e.point_count == 0 and err_e == 0.0
              and not ref_empty.updated and max_abs_param_diff(res_e.params, ref_empty.params_end) == 0.0
              and rep_ing.accepted == 5,
              f"point_count={res_e.point_count}, param diff vs W0={err_e:.3e}, "
              f"ledger_sup={rep_ing.groups[0]['supervised_points']}")

    # C4 空段混入有效周期 (前/后/交错) 与纯有效轴结果一致
    nonempty = [r for r in ordered if r.length > 0]
    empty_r = [r for r in ordered if r.length == 0]
    ref_valid = reference_cycle(nonempty, _W0, lr=lr)
    arrangements = {
        "空段在前": empty_r + nonempty,
        "空段在后": nonempty + empty_r,
        "空段交错": _interleave(nonempty, empty_r),
    }
    worst_mix = 0.0
    for name, combo in arrangements.items():
        t = CycleTrainer(cfg, tcfg, params=_W0)
        t.add_group(combo, tag=name)
        res = t.finish_cycle()
        worst_mix = max(worst_mix, max_abs_param_diff(res.params, ref_valid.params_end))
    # 自动分块路径也跑一次含空段的完整到达序列
    t_auto = CycleTrainer(cfg, tcfg, params=_W0)
    t_auto.add_rollers(list(ds))
    res_auto = t_auto.finish_cycle()
    worst_mix = max(worst_mix, max_abs_param_diff(res_auto.params, ref_valid.params_end))
    rep.check("C4 空段任意位置混入/自动分块均不改变有效更新",
              worst_mix <= ALIGN_TOL, f"vs 纯有效参考 max param err = {worst_mix:.3e}")


def _shuffled(items, seed):
    rng = np.random.default_rng(seed)
    out = list(items)
    rng.shuffle(out)
    return out


def _interleave(a, b):
    out = []
    for i, x in enumerate(a):
        out.append(x)
        if i < len(b):
            out.append(b[i])
    out.extend(b[len(a):])
    return out


# ---------------------------------------------------------------------------
# D. 暂停 / 恢复 / 重送去重 / 检查点
# ---------------------------------------------------------------------------

def check_pause_resume(rep: CheckReport, ds: list[Roller], cfg: ModelConfig) -> None:
    tcfg = TrainConfig(lr=0.1, chunk_rollers=4)
    ordered = canonical_order(ds)
    prefix = ordered[:10]
    suffix = ordered[10:]
    all_ids = [r.rid for r in ordered]

    # --- 第一次运行: 处理两个分组后暂停 ---
    trainer = CycleTrainer(cfg, tcfg, params=_W0)
    trainer.add_group(prefix[:4], tag="pause-g1")
    trainer.add_group(prefix[4:10], tag="pause-g2")
    ckpt = trainer.snapshot()

    # D1 暂停点 "此前权重" 仍是周期起始 W0 (周期末才更新)
    d_now = max_abs_param_diff(ckpt.params, _W0)
    d_start = max_abs_param_diff(ckpt.params_start, _W0)
    rep.check("D1 暂停时在线权重=周期起始权重(此前权重可核对)",
              d_now == 0.0 and d_start == 0.0,
              f"max diff ckpt.params vs W0 = {d_now:.3e}; params_start vs W0 = {d_start:.3e}")

    # D2 尚未更新的累计梯度/监督量/进度与逐根参考前缀分别一致
    g_prefix, s_prefix, _ = reference_accumulate(prefix, _W0)
    d_grad = max_abs_param_diff(ckpt.grad_sum, g_prefix)
    progress_ok = ckpt.seen_order == [r.rid for r in prefix]
    rep.check("D2 暂停点累计梯度/监督点数/进度=参考前缀",
              d_grad <= ALIGN_TOL and ckpt.point_count == s_prefix and progress_ok,
              f"grad max err={d_grad:.3e}, S ckpt={ckpt.point_count} ref={s_prefix}, "
              f"progress={len(ckpt.seen_order)}/24, order_match={progress_ok}, groups={len(ckpt.ledger)}")
    rep.check("D2b 检查点已计入轴数=前缀 10", len(ckpt.seen_order) == 10 and len(set(ckpt.seen_order)) == 10,
              f"seen={len(ckpt.seen_order)}")

    # D3 检查点落盘 -> 全新实例恢复, 数组无损
    fd, path = tempfile.mkstemp(suffix=".npz", prefix="cycle-ckpt-")
    os.close(fd)
    try:
        ckpt.save(path)
        restored = CycleCheckpoint.load(path)
        d_ck = max_abs_param_diff(restored.grad_sum, ckpt.grad_sum)
        trainer2 = CycleTrainer.load_checkpoint(path)
        d_tr = max_abs_param_diff(trainer2.grad, ckpt.grad_sum)
        rep.check("D3 检查点落盘并由新训练器无损恢复",
                  d_ck == 0.0 and d_tr == 0.0 and trainer2.accepted_count == 10,
                  f"npz 往返 grad max diff={d_ck:.3e}; 新实例 grad diff={d_tr:.3e}")

        # D4 恢复后继续: 剩余轴 + 重送前缀里的两根 + 整根重送第一根
        resend_batch = list(suffix) + [prefix[2], prefix[5]]
        report = trainer2.add_rollers(resend_batch)
        report_dup_group = trainer2.add_group([prefix[0]], tag="resend-whole")
        total_dup = trainer2.dup_skipped
        dedup_ok = trainer2.accepted_count == len(all_ids) and trainer2.seen == set(all_ids)
        rep.check("D4 恢复后重送同一根轴只计一次",
                  report.duplicate_skipped == 2 and report_dup_group.duplicate_skipped == 1
                  and total_dup >= 3 and dedup_ok,
                  f"本批拦截重复={report.duplicate_skipped}, 整根重送拦截="
                  f"{report_dup_group.duplicate_skipped}, 累计 dup={total_dup}, "
                  f"唯一轴={trainer2.accepted_count}/24")

        result_resume = trainer2.finish_cycle()

        # D5 中断恢复的最终参数 == 未中断完整轮参考
        ref_full = reference_cycle(ds, _W0, lr=tcfg.lr)
        d_resume_ref = max_abs_param_diff(result_resume.params, ref_full.params_end)
        rep.check("D5 中断恢复周期参数 == 逐根完整轮参考",
                  d_resume_ref <= ALIGN_TOL and result_resume.updated,
                  f"resume vs reference full param max err={d_resume_ref:.3e}, S={result_resume.point_count}")

        # D6 与未中断的批训练完整轮也一致 (分组/恢复路径差异)
        full_trainer = CycleTrainer(cfg, tcfg, params=_W0)
        full_trainer.add_rollers(ds)
        result_full = full_trainer.finish_cycle()
        d_resume_batch = max_abs_param_diff(result_resume.params, result_full.params)
        rep.check("D6 中断恢复结果 == 未中断批训练完整轮",
                  d_resume_batch <= ALIGN_TOL, f"max param diff={d_resume_batch:.3e}")

        # D7 最终参数上的输出三方对齐: 恢复批推断 vs 逐根参考(更新后权重) vs 完整批
        pred_resume = predict_rollers(result_resume.params, ds)
        pred_ref_end = reference_predict_all(ref_full.params_end, canonical_order(ds))
        pred_full = predict_rollers(result_full.params, ds)
        e1 = max_abs_map_diff(pred_resume, pred_ref_end)
        e2 = max_abs_map_diff(pred_resume, pred_full)
        rep.check("D7 恢复后输出 vs 参考/未中断批推断 <=1e-6",
                  e1 <= ALIGN_TOL and e2 <= ALIGN_TOL,
                  f"vs 参考输出 max err={e1:.3e}; vs 未中断批输出 max err={e2:.3e}")

        # D8 若重送被错误计入, 梯度必然偏离完整参考; 这里直接核对恢复前累计梯度
        # (finish 后 grad_sum 即最终累计) 与完整参考梯度。
        d_grad_full = max_abs_param_diff(result_resume.grad_sum, ref_full.grad_sum)
        rep.check("D8 去重后累计梯度 == 完整轮参考梯度 (重送未重复计)",
                  d_grad_full <= ALIGN_TOL, f"grad max err={d_grad_full:.3e}")
    finally:
        if os.path.exists(path):
            os.remove(path)


# ---------------------------------------------------------------------------
# E. 确定性复现
# ---------------------------------------------------------------------------

def check_determinism(rep: CheckReport) -> None:
    a = generate_small_dataset(seed=20261212)
    b = generate_small_dataset(seed=20261212)
    same_data = all(
        x.rid == y.rid and np.array_equal(x.temp, y.temp) and np.array_equal(x.sup, y.sup)
        for x, y in zip(a, b)
    )
    p1 = init_params(ModelConfig(seed=71337))
    p2 = init_params(ModelConfig(seed=71337))
    h1, h2 = params_sha256(p1), params_sha256(p2)

    t1 = CycleTrainer(ModelConfig(seed=71337), TrainConfig(), params=p1)
    t1.add_rollers(a)
    r1 = t1.finish_cycle()
    t2 = CycleTrainer(ModelConfig(seed=71337), TrainConfig(), params=p2)
    t2.add_rollers(b)
    r2 = t2.finish_cycle()
    rep.check("E1 同种子数据/初始化/训练两次运行指纹一致",
              same_data and h1 == h2 and params_sha256(r1.params) == params_sha256(r2.params),
              f"init sha={h1[:12]}... final sha={params_sha256(r1.params)[:12]}...")


# 模块级共享 W0 (各检查只读, 训练器内部会拷贝)
_W0 = init_params(ModelConfig(seed=71337))


def run_all(verbose: bool = True) -> CheckReport:
    rep = CheckReport()
    ds = generate_small_dataset(seed=20261212)
    cfg = ModelConfig(seed=71337)
    for fn in (
        lambda r: check_gradient_finite_difference(r),
        lambda r: check_inference_equivalence(r, ds, _W0),
        lambda r: check_grouping_invariance(r, ds, cfg),
        lambda r: check_pause_resume(r, ds, cfg),
        lambda r: check_determinism(r),
    ):
        try:
            fn(rep)
        except Exception:  # 测试套件要把异常记成 FAIL 而不是静默
            rep.check(fn.__name__ if hasattr(fn, "__name__") else "scenario",
                      False, "异常:\n" + traceback.format_exc(limit=6))
    if verbose:
        rep.print()
    return rep


if __name__ == "__main__":
    rep = run_all()
    raise SystemExit(1 if rep.n_fail else 0)
