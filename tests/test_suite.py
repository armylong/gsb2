"""sensor_window 全量正确性 / 边界 / 差分测试。

既可以直接运行:  python3 tests/test_suite.py
也兼容 pytest:   pytest -q tests/

覆盖: 分位数定义、空/单点/全重复时间戳、窗口边界淘汰、微幅乱序、
连续越限告警状态机(含 K=1/多段/上下限/分组阈值)、多分组键、
随机化差分(三套实现)、分批状态连续、列式路径、非法输入、大偏移精度、
百万级数据集对齐。
"""

from __future__ import annotations

import math
import os
import random
import sys
import traceback
from array import array
from typing import Any, Callable, Dict, List, Tuple

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from sensor_window.spec import Event  # noqa: E402
from sensor_window.reference import ReferenceWindowEngine  # noqa: E402
from sensor_window.baseline import NaivePrototypeEngine  # noqa: E402
from sensor_window.fast import FastWindowEngine, run_columnar, core_available  # noqa: E402
from sensor_window.alignment import compare_results  # noqa: E402
from sensor_window.data import (  # noqa: E402
    build_dataset,
    default_limits,
    DEFAULT_WINDOW_SEC,
    DEFAULT_QUANTILES,
    DEFAULT_CONSECUTIVE,
)

ENGINES = {
    "reference": ReferenceWindowEngine,
    "naive": NaivePrototypeEngine,
    "fast": FastWindowEngine,
}


def run_three(events, **cfg):
    return {name: cls(**cfg).run(events) for name, cls in ENGINES.items()}


def keyed_stats(result):
    return {g.group: g for g in result.groups}


# ---------------------------------------------------------------------------
# 1. 口径单元测试
# ---------------------------------------------------------------------------

def test_quantile_known_values():
    from sensor_window.spec import quantile_linear
    vals = list(range(1, 101))  # 1..100 已升序
    assert quantile_linear(vals, 0.5) == 50.5
    # 注意 0.9*99 的浮点结果是 89.10000000000001, 与 C++ 同序运算保持一致
    assert abs(quantile_linear(vals, 0.9) - 90.1) < 1e-12
    assert quantile_linear(vals, 0.0) == 1.0
    assert quantile_linear(vals, 1.0) == 100.0
    assert quantile_linear([42.0], 0.99) == 42.0


def test_empty_input():
    for name, cls in ENGINES.items():
        res = cls(window_sec=10.0).run([])
        assert res.groups == () and res.alerts == () and res.event_count == 0, name
    # 一站式空输入
    assert FastWindowEngine().run([]).event_count == 0


def test_single_point():
    events = [(3.14, ("g",), 7.5)]
    results = run_three(events, window_sec=10.0, quantiles=(0.5, 0.99),
                        low=0.0, high=100.0, consecutive=3)
    for name, res in results.items():
        assert len(res.groups) == 1, name
        g = res.groups[0]
        assert (g.group, g.count, g.total_seen) == (("g",), 1, 1), name
        assert g.mean == 7.5 and g.variance == 0.0 and g.std == 0.0, name
        assert g.quantiles == (7.5, 7.5), name
        assert res.alerts == (), name
    # K=1 且越限 -> 恰好一条告警, 字段完整
    res = FastWindowEngine(window_sec=10.0, high=5.0, consecutive=1).run(events)
    assert len(res.alerts) == 1
    a = res.alerts[0]
    assert (a.index, a.group, a.ts, a.value, a.side, a.threshold, a.streak) == (
        0, ("g",), 3.14, 7.5, "high", 5.0, 1)


def test_all_same_timestamp():
    events = [(100.0, ("g",), float(i % 7)) for i in range(500)]
    cfg = dict(window_sec=1.0, quantiles=(0.1, 0.5, 0.9), consecutive=3,
               low=-1.0, high=6.0)
    results = run_three(events, **cfg)
    rep_rf = compare_results(results["reference"], results["fast"])
    assert rep_rf.ok, rep_rf.summary()
    rep_nf = compare_results(results["naive"], results["fast"])
    assert rep_nf.ok, rep_nf.summary()
    g = results["fast"].groups[0]
    assert g.count == 500
    # 全重复时间戳 + 小窗口: 边界 ts == wm-W 不被淘汰
    assert g.mean == sum(float(i % 7) for i in range(500)) / 500


def test_window_boundary_eviction_hand_computed():
    events = [
        (0.0, ("g",), 1.0),
        (1.0, ("g",), 2.0),
        (9.0, ("g",), 9.0),
        (10.0, ("g",), 10.0),
        (10.5, ("g",), 11.0),
        (20.0, ("g",), 999.0),  # 水位跳到 20, W=10 -> cut=10
    ]
    # 最后一条处理时: cut=10; 队首 ts=0(v1)、ts=1(v2)、ts=9(v9) 依次 <10 被淘汰;
    # ts=10 的条目 10<10 为假 -> 保留; ts=10.5(v11) 也保留; 再插入 ts=20(v999)。
    # 最终窗口 = [(10,10),(10.5,11),(20,999)]。
    cfg = dict(window_sec=10.0, quantiles=(0.5,), consecutive=99)
    results = run_three(events, **cfg)
    for name, res in results.items():
        g = res.groups[0]
        assert g.count == 3, (name, g.count)
        assert g.total_seen == 6
        assert g.mean == 340.0, (name, g.mean)          # (10+11+999)/3
        assert abs(g.variance - 651422.0 / 3.0) < 1e-9, (name, g.variance)
        assert g.quantiles[0] == 11.0                   # 三值中位数
    rep = compare_results(results["reference"], results["fast"])
    assert rep.ok, rep.summary()


def test_micro_disorder_and_late_events():
    events = [
        (10.00, ("g",), 1.0),
        (10.10, ("g",), 2.0),
        (9.99, ("g",), 3.0),    # 微幅乱序(晚到的小时间戳)
        (10.05, ("g",), 4.0),
        (10.20, ("h",), 10.0),  # 另一个分组
        (10.15, ("g",), 5.0),
    ]
    cfg = dict(window_sec=1.0, quantiles=(0.5, 0.9), consecutive=2)
    results = run_three(events, **cfg)
    assert compare_results(results["reference"], results["fast"]).ok
    assert compare_results(results["naive"], results["fast"]).ok
    gg = keyed_stats(results["fast"])[("g",)]
    assert gg.count == 5  # 全部在 1s 窗口内


def test_alert_state_machine_crafted():
    # 两个 high 越限段 + 一个 low 段; K=3; 每段只在第 3 连时告警一次。
    events = [
        (0, ("g",), 1.0),
        (1, ("g",), 11.0),   # B streak1
        (2, ("g",), 11.0),   # B streak2
        (3, ("g",), 11.0),   # B streak3 -> alert index3
        (4, ("g",), 1.0),    # reset
        (5, ("g",), 11.0),   # B1
        (6, ("g",), 11.0),   # B2
        (7, ("g",), 11.0),   # B3 -> alert index7
        (8, ("g",), 11.0),   # streak4 不重复告警
        (9, ("g",), 1.0),
        (10, ("g",), -1.0),  # low streak1 (low=0)
        (11, ("g",), -1.0),  # low streak2
        (12, ("g",), -1.0),  # low streak3 -> alert index12
    ]
    cfg = dict(window_sec=100.0, quantiles=(0.5,), low=0.0, high=10.0, consecutive=3)
    results = run_three(events, **cfg)
    expected = [
        (3, ("g",), 3.0, 11.0, "high", 10.0, 3),
        (7, ("g",), 7.0, 11.0, "high", 10.0, 3),
        (12, ("g",), 12.0, -1.0, "low", 0.0, 3),
    ]
    for name, res in results.items():
        got = [a.as_tuple() for a in res.alerts]
        assert got == expected, (name, got)
    assert compare_results(results["reference"], results["fast"]).ok
    assert compare_results(results["naive"], results["fast"]).ok


def test_alert_k1_emits_every_breach():
    events = [(i, ("g",), 100.0 if i % 2 == 0 else 1.0) for i in range(10)]
    res = FastWindowEngine(window_sec=1000.0, high=50.0, consecutive=1).run(events)
    assert [a.index for a in res.alerts] == [0, 2, 4, 6, 8]
    assert all(a.side == "high" and a.streak == 1 for a in res.alerts)


def test_multiple_group_keys_and_order():
    events = []
    for i in range(30):
        events.append((float(i), ("a", "b"), float(i)))
        events.append((float(i), ("a", "c"), float(i) * 2))
        events.append((float(i), ("x",), float(i) * 3))
    res = FastWindowEngine(window_sec=1000.0, quantiles=(0.5,)).run(events)
    assert [g.group for g in res.groups] == [("a", "b"), ("a", "c"), ("x",)]
    stats = keyed_stats(res)
    assert stats[("a", "b")].mean == 14.5
    assert stats[("a", "c")].mean == 29.0
    assert stats[("x",)].mean == 43.5


def test_per_group_limits_override():
    events = [(i, ("g",), v) for i, v in enumerate([1, 6, 6, 1, 6, 6, 6])]
    limits = {("g",): (None, 5.0)}
    res = FastWindowEngine(window_sec=100.0, consecutive=2, limits=limits).run(events)
    # 段: 位置1,2 两个6 -> index2 告警; 位置4,5,6 三个6 -> index5 告警
    assert [a.index for a in res.alerts] == [2, 5]
    assert all(a.threshold == 5.0 and a.side == "high" for a in res.alerts)
    # 全局阈值更宽且不产生告警
    res2 = FastWindowEngine(window_sec=100.0, consecutive=2, high=100.0,
                            limits=limits).run(events)
    assert len(res2.alerts) == 2


def test_event_namedtuple_and_plain_tuple_equivalent():
    raw = [(1.0, ("g",), 2.0), (2.0, ("g",), 3.0)]
    nt = [Event(1.0, ("g",), 2.0), Event(2.0, ("g",), 3.0)]
    r1 = FastWindowEngine(window_sec=10).run(raw)
    r2 = FastWindowEngine(window_sec=10).run(nt)
    assert compare_results(r1, r2).ok


# ---------------------------------------------------------------------------
# 2. 随机化差分 / 分批 / 列式 / 精度
# ---------------------------------------------------------------------------

def test_randomized_differential_many_configs():
    rng = random.Random(49698)
    key_pool = [("d0", "t"), ("d1", "t"), ("d0", "p"), ("motor", "vib", "x")]
    for trial in range(60):
        n = rng.randint(0, 400)
        events = []
        t = rng.uniform(0, 100)
        for i in range(n):
            t += rng.uniform(-0.05, 0.5)  # 微幅乱序/空洞
            if rng.random() < 0.1:
                t += rng.uniform(1, 8)    # 窗口空洞
            k = rng.choice(key_pool)
            v = rng.gauss(20.0, 5.0)
            if rng.random() < 0.05:
                v += rng.choice([-1, 1]) * rng.uniform(20, 200)  # 尖峰
            events.append((t, k, v))
        qs = tuple(rng.choice([0.0, 0.1, 0.5, 0.9, 0.95, 0.99, 1.0])
                   for _ in range(rng.randint(1, 4)))
        cfg = dict(
            window_sec=rng.choice([0.5, 1.0, 5.0, 30.0, 1000.0]),
            quantiles=qs,
            low=rng.choice([None, -100.0, 10.0]),
            high=rng.choice([None, 100.0, 30.0]),
            consecutive=rng.randint(1, 5),
        )
        ref = ReferenceWindowEngine(**cfg).run(events)
        fast = FastWindowEngine(**cfg).run(events)
        naive = NaivePrototypeEngine(**cfg).run(events)
        rep = compare_results(ref, fast, rel_tol=1e-12, abs_tol=1e-12)
        assert rep.ok, f"trial {trial} fast vs ref:\n{rep.summary()}"
        rep2 = compare_results(naive, fast, rel_tol=1e-10, abs_tol=1e-10)
        assert rep2.ok, f"trial {trial} naive vs fast:\n{rep2.summary()}"


def test_chunked_processing_matches_batch():
    rng = random.Random(777)
    events = [(float(i) * 0.01 + rng.uniform(-0.002, 0.002),
               (f"d{i % 5}", "m"), rng.gauss(10, 2)) for i in range(3000)]
    cfg = dict(window_sec=2.0, quantiles=(0.25, 0.5, 0.75, 0.99),
               low=0.0, high=20.0, consecutive=4)
    batch_ref = ReferenceWindowEngine(**cfg).run(events)
    batch_fast = FastWindowEngine(**cfg).run(events)
    assert compare_results(batch_ref, batch_fast).ok

    chunk_ref = ReferenceWindowEngine(**cfg)
    chunk_fast = FastWindowEngine(**cfg)
    size = 37
    for start in range(0, len(events), size):
        chunk = events[start:start + size]
        chunk_ref.process(chunk)
        chunk_fast.process(chunk)
        cr = chunk_ref.snapshot()
        cf = chunk_fast.snapshot()
        rep = compare_results(cr, cf)
        assert rep.ok, f"chunk @{start}:\n{rep.summary()}"
    assert compare_results(chunk_ref.snapshot(), batch_ref).ok
    assert compare_results(chunk_fast.snapshot(), batch_fast).ok
    assert chunk_fast._core.event_count() == len(events)


def test_columnar_matches_row_keyed():
    events = [
        (0.0, ("g",), 1.0), (1.0, ("h",), 10.0), (2.0, ("g",), 2.0),
        (3.0, ("g",), 3.0), (4.0, ("h",), 20.0), (5.0, ("g",), 100.0),
        (6.0, ("g",), 100.0), (7.0, ("g",), 100.0),  # g 段 K=3 -> alert idx7
    ]
    table = (("g",), ("h",))
    gid_of_key = {("g",): 0, ("h",): 1}
    ts = array("d", (e[0] for e in events))
    gids = array("i", (gid_of_key[e[1]] for e in events))
    vals = array("d", (e[2] for e in events))
    cfg = dict(window_sec=100.0, quantiles=(0.5, 0.9), high=50.0, consecutive=3)

    row = FastWindowEngine(**cfg).run(events)
    col = run_columnar(ts, gids, vals, table, **cfg)

    assert [a.as_tuple() for a in col.alerts] == [a.as_tuple() for a in row.alerts]
    row_stats = keyed_stats(row)
    col_stats = keyed_stats(col)
    assert set(row_stats) == set(col_stats)
    for k in row_stats:
        a, b = row_stats[k], col_stats[k]
        assert a.count == b.count and a.mean == b.mean
        assert a.variance == b.variance and a.quantiles == b.quantiles

    # 序列(list)回退路径 + int64 gid 缓冲
    col2 = run_columnar(
        [e[0] for e in events], [gid_of_key[e[1]] for e in events],
        [e[2] for e in events], table, **cfg)
    assert [a.as_tuple() for a in col2.alerts] == [a.as_tuple() for a in row.alerts]


def test_large_offset_and_scale_precision():
    # 超大常数偏移: 两趟中心化方差不应出现负方差/抵消; 两套实现逐位一致。
    base = 1e8
    events = [(float(i) * 0.01, ("g",), base + math.sin(i / 7.0) * 10.0 + (i % 3))
              for i in range(20000)]
    cfg = dict(window_sec=1000.0, quantiles=(0.5, 0.99))
    ref = ReferenceWindowEngine(**cfg).run(events)
    fast = FastWindowEngine(**cfg).run(events)
    rep = compare_results(ref, fast, rel_tol=1e-12, abs_tol=1e-9)
    assert rep.ok, rep.summary()
    g = fast.groups[0]
    assert g.variance > 0.0 and g.std > 0.0
    # 方差量级与 sin+整数扰动的理论量级一致(数十~百余)
    assert 10.0 < g.variance < 200.0, g.variance

    # 极大尺度: 平移/缩放按数学定义缩放且两实现一致
    scale = 1e12
    events2 = [(t, k, v * scale) for t, k, v in events[:5000]]
    r2 = ReferenceWindowEngine(**cfg).run(events2)
    f2 = FastWindowEngine(**cfg).run(events2)
    assert compare_results(r2, f2, rel_tol=1e-12, abs_tol=1e-3).ok
    assert abs(f2.groups[0].variance - r2.groups[0].variance) / r2.groups[0].variance < 1e-12


def test_reset_reuse_and_lifecycle():
    eng = FastWindowEngine(window_sec=10.0, consecutive=2, high=5.0)
    eng.process([(0.0, ("g",), 10.0), (1.0, ("g",), 10.0)])
    assert len(eng.snapshot().alerts) == 1
    eng.reset()
    res = eng.run([(0.0, ("g",), 1.0)])
    assert res.event_count == 1 and res.alerts == () and res.groups[0].count == 1
    # 反复创建/销毁大量引擎(泄漏/稳定性粗检; 精确泄漏由 ASan 构建覆盖)
    for _ in range(100):
        e = FastWindowEngine(window_sec=5.0)
        e.process([(float(j), ("k",), float(j)) for j in range(500)])
        _ = e.snapshot()
        del e


def test_malformed_inputs_raise_not_crash():
    def expect_exc(exc_types, fn, *args, **kwargs):
        try:
            fn(*args, **kwargs)
        except exc_types:
            return
        raise AssertionError(f"expected {exc_types}")

    expect_exc(ValueError, FastWindowEngine, window_sec=0)
    expect_exc(ValueError, FastWindowEngine, window_sec=-1.0)
    expect_exc(ValueError, FastWindowEngine, quantiles=[1.5])
    expect_exc(ValueError, FastWindowEngine, quantiles=[-0.1])
    expect_exc(ValueError, FastWindowEngine, consecutive=0)
    expect_exc(ValueError, FastWindowEngine, low=10, high=5)
    expect_exc(ValueError, FastWindowEngine, limits={("g",): (5, 1)})
    eng = FastWindowEngine()
    expect_exc((TypeError, ValueError), eng.run, [(1.0, ("g",), "bad")])
    expect_exc(ValueError, eng.run, [(1.0, ("g",), float("nan"))])
    expect_exc(ValueError, eng.run, [(float("inf"), ("g",), 1.0)])
    expect_exc(ValueError, eng.run, [(1.0, ("g",))])
    expect_exc(TypeError, eng.run, [(1.0, (1, 2), 3.0)])
    expect_exc(ValueError, eng.run, [(1.0, (), 3.0)])
    # 列式长度不匹配 / gid 越界
    expect_exc(ValueError, run_columnar,
               array("d", [1.0, 2.0]), array("i", [0]), array("d", [1.0]),
               (("g",),))
    expect_exc(IndexError, run_columnar,
               array("d", [1.0]), array("i", [9]), array("d", [1.0]),
               (("g",),))


def test_million_scale_alignment():
    """百万级混合数据集: 三套实现全量对齐(verify 也会单独跑并打印精度)。"""
    events = build_dataset(1_000_000)
    cfg = dict(window_sec=DEFAULT_WINDOW_SEC, quantiles=DEFAULT_QUANTILES,
               consecutive=DEFAULT_CONSECUTIVE, limits=default_limits())
    ref = ReferenceWindowEngine(**cfg).run(events)
    fast = FastWindowEngine(**cfg).run(events)
    rep = compare_results(ref, fast)
    assert rep.ok, rep.summary()
    assert len(fast.alerts) > 500  # 数据集注入了数百个越限段
    # 原型基线在百万级也必须一致(它较慢, 但仍是测试的一部分)
    naive = NaivePrototypeEngine(**cfg).run(events)
    rep2 = compare_results(naive, fast, rel_tol=1e-12, abs_tol=1e-12)
    assert rep2.ok, rep2.summary()


# ---------------------------------------------------------------------------
# 零依赖 runner
# ---------------------------------------------------------------------------

def _collect() -> List[Callable]:
    return [v for k, v in sorted(globals().items())
            if k.startswith("test_") and callable(v)]


def main() -> int:
    if not core_available():
        print("FATAL: 原生内核不可用, 请先运行 bash scripts/build.sh")
        return 2
    tests = _collect()
    passed = 0
    failed: List[Tuple[str, str]] = []
    for fn in tests:
        try:
            fn()
            passed += 1
            print(f"  PASS  {fn.__name__}")
        except Exception:  # noqa: BLE001
            failed.append((fn.__name__, traceback.format_exc()))
            print(f"  FAIL  {fn.__name__}")
    print(f"\n{passed}/{len(tests)} tests passed")
    if failed:
        for name, tb in failed:
            print("\n" + "=" * 70 + f"\nFAILED: {name}\n" + tb)
        return 1
    print("ALL TESTS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
