#!/usr/bin/env python3
"""
verify.py — spatial3d 交付验收脚本(无需 pytest/numpy)。

用法:
    python3 verify.py            # 全量正确性 + 边界 + 大规模抽检 + 内存报告
    python3 verify.py --quick    # 只跑小规模快速集

退出码 0 表示全部通过; 非 0 表示存在与纯 Python 精确参考不一致的结果。
"""

from __future__ import annotations

import math
import os
import random
import resource
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from spatial3d import PointIndex, native_available, native_info  # noqa: E402
from spatial3d import reference as ref  # noqa: E402

QUICK = "--quick" in sys.argv

FAILURES = []
CHECKS = 0


def check(cond, msg):
    global CHECKS
    CHECKS += 1
    if not cond:
        FAILURES.append(msg)
        print(f"  [FAIL] {msg}")


def pairs_equal(got, expected, label):
    """逐元素精确比较(含浮点距离位模式一致性)。"""
    if len(got) != len(expected):
        check(False, f"{label}: 长度不一致 got={len(got)} ref={len(expected)}; "
                     f"got={got[:10]} ref={expected[:10]}")
        return False
    for idx, (g, e) in enumerate(zip(got, expected)):
        if g[0] != e[0] or g[1] != e[1]:
            check(False, f"{label}: 第 {idx} 项不一致 got={g!r} ref={e!r}")
            return False
    check(True, label)
    return True


def ids_equal(got, expected, label):
    if list(got) != list(expected):
        check(False, f"{label}: 编号序列不一致\ngot ={list(got)[:20]}\nref ={list(expected)[:20]}")
        return False
    check(True, label)
    return True


# ---------------------------------------------------------------------------
# 场景生成器
# ---------------------------------------------------------------------------

def gen_uniform(rng, n, lo=0.0, hi=1.0):
    span = hi - lo
    return [(lo + rng.random() * span,
             lo + rng.random() * span,
             lo + rng.random() * span) for _ in range(n)]


def gen_grid(n_per_axis=5):
    """整数网格: 天然产生大量等距平局。点编号按 (x,y,z) 嵌套顺序。"""
    pts = []
    for ix in range(n_per_axis):
        for iy in range(n_per_axis):
            for iz in range(n_per_axis):
                pts.append((float(ix), float(iy), float(iz)))
    return pts


def gen_duplicates(rng, n, n_unique=8):
    """重合重复坐标: 从少量唯一位置随机抽取, 编号交错。"""
    centers = [(rng.random(), rng.random(), rng.random()) for _ in range(n_unique)]
    return [centers[rng.randrange(n_unique)] for _ in range(n)]


def gen_clusters(rng, n, n_clusters=6, sigma=0.015):
    """高度偏斜聚集分布: 多数点集中在少数簇心附近, 少量均匀背景。"""
    centers = [(rng.uniform(0.1, 0.9), rng.uniform(0.1, 0.9), rng.uniform(0.1, 0.9))
               for _ in range(n_clusters)]
    pts = []
    for i in range(n):
        if rng.random() < 0.88:
            c = centers[rng.randrange(n_clusters)]
            pts.append((min(1.0, max(0.0, c[0] + rng.gauss(0, sigma))),
                        min(1.0, max(0.0, c[1] + rng.gauss(0, sigma))),
                        min(1.0, max(0.0, c[2] + rng.gauss(0, sigma)))))
        else:
            pts.append((rng.random(), rng.random(), rng.random()))
    return pts


def gen_extreme_scale(rng, n, scale):
    if scale >= 1.0:
        return [(scale + rng.random() * 10.0,
                 scale + rng.random() * 10.0,
                 scale + rng.random() * 10.0) for _ in range(n)]
    # 极小尺度: 坐标本身就在 scale 量级
    return [(rng.random() * scale,
             rng.random() * scale,
             rng.random() * scale) for _ in range(n)]


# ---------------------------------------------------------------------------
# 单云全查询比对
# ---------------------------------------------------------------------------

def compare_cloud(name, points, queries, radii, boxes, ks, backends=("auto", "pure")):
    print(f"\n== 场景: {name} (n={len(points)}, nq={len(queries)}) ==")
    for backend in backends:
        tag = f"{name}[{backend}]"
        try:
            idx = PointIndex(points, backend=backend)
        except Exception as exc:
            check(False, f"{tag}: 构建索引异常 {exc!r}")
            continue
        check(idx.n == len(points), f"{tag}: n 属性错误")

        for qi, q in enumerate(queries):
            for ri, r in enumerate(radii):
                got_ids = idx.radius(q, r)
                ref_ids = ref.radius_indices_ref(points, q, r)
                ids_equal(got_ids, ref_ids, f"{tag} radius q{qi} r={r!r}")
                got_pairs = idx.radius_pairs(q, r)
                ref_pairs = ref.radius_pairs_ref(points, q, r)
                pairs_equal(got_pairs, ref_pairs, f"{tag} radius_pairs q{qi} r={r!r}")

                # 批量半径(标量半径)与单查一致, 且与参考批量一致
                b_ids = idx.radius_batch([q], r)
                ids_equal(b_ids[0], ref_ids, f"{tag} radius_batch1 q{qi} r={r!r}")

            for bi, (lo, hi) in enumerate(boxes):
                got = idx.box(lo, hi)
                expected = ref.box_indices_ref(points, lo, hi)
                ids_equal(got, expected, f"{tag} box b{bi} q{qi}")
                b = idx.box_batch([(lo, hi)])
                ids_equal(b[0], expected, f"{tag} box_batch1 b{bi} q{qi}")

            for k in ks:
                got = idx.knn(q, k)
                expected = ref.knn_pairs_ref(points, q, k)
                pairs_equal(got, expected, f"{tag} knn q{qi} k={k}")
                ids_equal(idx.knn_indices(q, k), [i for i, _ in expected],
                          f"{tag} knn_indices q{qi} k={k}")
                bk = idx.knn_batch([q], k)
                pairs_equal(bk[0], expected, f"{tag} knn_batch1 q{qi} k={k}")

        # 整批一致性: 同一固定半径/同一 k 下, 批量结果必须等于逐查询单查
        if queries:
            r0 = radii[0]
            rb = idx.radius_batch(queries, r0)
            for qi, q in enumerate(queries):
                ids_equal(rb[qi], idx.radius(q, r0),
                          f"{tag} radius_batch-vs-single q{qi}")
            if boxes:
                bb = idx.box_batch(boxes)
                for bi, box in enumerate(boxes):
                    ids_equal(bb[bi], idx.box(*box),
                              f"{tag} box_batch-vs-single b{bi}")
            k_pos = next((k for k in ks if k >= 1), 1)
            kb = idx.knn_batch(queries, k_pos)
            for qi, q in enumerate(queries):
                pairs_equal(kb[qi], idx.knn(q, k_pos),
                            f"{tag} knn_batch-vs-single q{qi}")
        idx.close()


def run_core_scenarios():
    rng = random.Random(49701)

    # 1) 小规模均匀随机(多组种子/尺寸, 含 0/1 点)
    for seed, n in enumerate([0, 1, 2, 3, 7, 16, 33, 64, 128]):
        r = random.Random(1000 + seed)
        pts = gen_uniform(r, n)
        qs = [gen_uniform(r, 1)[0] for _ in range(6)]
        qs.append((0.0, 0.0, 0.0))
        qs.append((1.0, 1.0, 1.0))
        radii = [0.0, 1e-12, 0.05, 0.2, 0.75, 2.0]
        boxes = [((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)),
                 ((0.2, 0.2, 0.2), (0.8, 0.8, 0.8)),
                 ((-1.0, -1.0, -1.0), (0.0, 0.0, 0.0)),
                 ((0.5, 0.5, 0.5), (0.4, 0.4, 0.4))]  # 倒置盒 -> 空
        ks = [0, 1, 2, min(5, max(1, n)), n, n + 1, n + 50, 10**9]
        compare_cloud(f"uniform-n{n}", pts, qs, radii, boxes, ks)

    # 2) 整数网格 + 等距平局(点在球面上距离完全相等)
    grid = gen_grid(5)
    gqs = [(0.0, 0.0, 0.0), (2.0, 2.0, 2.0), (4.0, 4.0, 4.0),
           (2.5, 2.5, 2.5), (1.0, 0.0, 0.0)]
    gradii = [0.0, 1.0, math.sqrt(2.0), math.sqrt(3.0), 2.0, 3.0, 10.0]
    gboxes = [((0, 0, 0), (1, 1, 1)), ((1, 1, 1), (3, 3, 3)),
              ((2.5, 2.5, 2.5), (4.5, 4.5, 4.5))]
    gks = [1, 2, 6, 8, 27, 125, 200]
    compare_cloud("integer-grid-ties", grid, gqs, gradii, gboxes, gks)

    # 显式平局断言: 以原点为查询、r=1 时应恰好是编号最小的 6 个轴点?
    # 网格中 (1,0,0) 等 6 个 d2=1 的点; 它们的编号按嵌套顺序确定, 校验排序
    idx = PointIndex(grid, backend="native")
    got = idx.radius((0, 0, 0), 1.0)
    exp = ref.radius_indices_ref(grid, (0, 0, 0), 1.0)
    ids_equal(got, exp, "grid r=1 等距平局按编号排序")
    unit_axis = {i for i, p in enumerate(grid)
                 if 0.0 < sum(c * c for c in p) <= 1.0}
    check(unit_axis == {1, 5, 25}, f"非负网格上 d2=1 的正轴邻点编号应为 {{1,5,25}}, 实际 {sorted(unit_axis)}")
    check(set(got) == {i for i, p in enumerate(grid)
                       if sum(c * c for c in p) <= 1.0},
          f"grid r=1 结果集合与闭球定义一致(实际 {sorted(got)})")
    tie_group = [i for i in got if sum(c * c for c in grid[i]) == 1.0]
    check(tie_group == [1, 5, 25], f"grid r=1 等距组按编号稳定排序, 实际 {tie_group}")
    # kNN 在纯平局下必须按编号取前 k
    for k in (1, 3, 6):
        got_k = idx.knn_indices((0, 0, 0), k)
        exp_k = ref.knn_indices_ref(grid, (0, 0, 0), k)
        ids_equal(got_k, exp_k, f"grid kNN 平局 k={k}")

    # 3) 重合重复坐标
    dup = gen_duplicates(rng, 2000, n_unique=7)
    dqs = [dup[0], dup[100], (0.5, 0.5, 0.5), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0)]
    dradii = [0.0, 1e-9, 0.05, 0.3]
    dboxes = [((0, 0, 0), (1, 1, 1)), ((0.4, 0.4, 0.4), (0.6, 0.6, 0.6))]
    dks = [1, 5, 20, 2000, 5000]
    compare_cloud("duplicates", dup, dqs, dradii, dboxes, dks)
    # 零半径必须返回与查询点完全同坐标的全部重复点且按编号升序
    q0 = dup[3]
    zidx = PointIndex(dup)
    zr = zidx.radius(q0, 0.0)
    expected_zero = [i for i, p in enumerate(dup) if p == q0]
    ids_equal(zr, expected_zero, "duplicates 零半径返回全部重合点(编号升序)")
    check(zr == sorted(zr), "零半径结果按编号稳定排序")

    # 4) 高度偏斜聚集
    cl = gen_clusters(rng, 5000)
    cqs = [cl[0], cl[1234], (0.5, 0.5, 0.5)] + \
          [(rng.uniform(0, 1), rng.uniform(0, 1), rng.uniform(0, 1)) for _ in range(8)]
    cradii = [0.0, 0.005, 0.02, 0.08, 0.3]
    cboxes = [((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)),
              ((0.45, 0.45, 0.45), (0.55, 0.55, 0.55)),
              ((0.0, 0.0, 0.0), (0.2, 0.2, 0.2))]
    cks = [1, 10, 100, 1000, 5000, 9999]
    compare_cloud("skewed-clusters", cl, cqs, cradii, cboxes, cks)

    # 5) 极端尺度
    for scale in (1e8, 1e-8):
        ext = gen_extreme_scale(random.Random(int(scale * 1e8) & 0xffff), 500, scale)
        eqs = [ext[0], ext[250]]
        er = [0.0, 1e-6 if scale > 1 else 1e-10, 5.0]
        eb = [((scale, scale, scale), (scale + 20, scale + 20, scale + 20))]
        compare_cloud(f"extreme-scale-{scale:g}", ext, eqs, er, eb, [1, 10, 500, 999])

    # 6) 随机模糊: 大量小云 + 随机查询/参数, 三种后端互比
    print("\n== 随机 fuzz (native vs pure vs reference) ==")
    frng = random.Random(20261210)
    for it in range(250 if not QUICK else 40):
        n = frng.randrange(0, 80)
        pts = gen_uniform(frng, n)
        if frng.random() < 0.3 and n:  # 掺重复
            for _ in range(frng.randrange(1, max(2, n // 3 + 1))):
                pts[frng.randrange(n)] = pts[frng.randrange(n)]
        q = (frng.random(), frng.random(), frng.random())
        r = frng.choice([0.0, 1e-9, frng.random() * 0.8, frng.random() ** 2 * 0.5])
        lo = (frng.random(), frng.random(), frng.random())
        hi = (lo[0] + frng.random() * 0.4, lo[1] + frng.random() * 0.4,
              lo[2] + frng.random() * 0.4)
        k = frng.choice([0, 1, 2, frng.randrange(1, max(1, n + 3)), n + frng.randrange(0, 5)])

        native_idx = PointIndex(pts, backend="native")
        pure_idx = PointIndex(pts, backend="pure")

        a1 = native_idx.radius_pairs(q, r)
        b1 = ref.radius_pairs_ref(pts, q, r)
        if a1 != b1:
            check(False, f"fuzz{it} radius n={n} q={q} r={r!r}\n got={a1[:8]}\n ref={b1[:8]}")
        a2 = pure_idx.radius_pairs(q, r)
        if a2 != b1:
            check(False, f"fuzz{it} pure radius 不一致")

        a3 = native_idx.box(lo, hi)
        b3 = ref.box_indices_ref(pts, lo, hi)
        if a3 != b3:
            check(False, f"fuzz{it} box n={n} lo={lo} hi={hi}\n got={a3[:8]} ref={b3[:8]}")

        a4 = native_idx.knn(q, k)
        b4 = ref.knn_pairs_ref(pts, q, k)
        if a4 != b4:
            check(False, f"fuzz{it} knn n={n} k={k} q={q}\n got={a4[:8]}\n ref={b4[:8]}")
        a5 = pure_idx.knn(q, k)
        if a5 != b4:
            check(False, f"fuzz{it} pure knn 不一致")

        # 批量多查询 offsets 解码正确性
        qs = [q, (0.0, 0.0, 0.0), (1.0, 1.0, 1.0)]
        rb = native_idx.radius_batch(qs, [r, r * 0.5 + 1e-12, 1.0])
        for j, qq in enumerate(qs):
            rr = [r, r * 0.5 + 1e-12, 1.0][j]
            if rb[j] != ref.radius_indices_ref(pts, qq, rr):
                check(False, f"fuzz{it} radius_batch 第 {j} 个查询不一致")
        bb = native_idx.box_batch([(lo, hi), ((0, 0, 0), (1, 1, 1))])
        if bb[0] != b3 or bb[1] != ref.box_indices_ref(pts, (0, 0, 0), (1, 1, 1)):
            check(False, f"fuzz{it} box_batch 不一致")
        kb = native_idx.knn_batch(qs, max(1, min(k if k else 1, n or 1)))
        for j, qq in enumerate(qs):
            kk = max(1, min(k if k else 1, n or 1))
            if kb[j] != ref.knn_pairs_ref(pts, qq, kk):
                check(False, f"fuzz{it} knn_batch 第 {j} 个查询不一致")
    print(f"  fuzz 完成 ({250 if not QUICK else 40} 组云)")


def run_api_validation():
    print("\n== API 输入校验 ==")
    idx = PointIndex([(0.0, 0.0, 0.0), (1.0, 1.0, 1.0)])
    for bad_r in (-0.1, "x", float("nan"), float("inf")):
        try:
            idx.radius((0, 0, 0), bad_r)
            check(False, f"非法 radius {bad_r!r} 未报错")
        except (ValueError, TypeError):
            check(True, f"非法 radius {bad_r!r} 正确拒绝")
    for bad_k in (-1, 1.5, "3"):
        try:
            idx.knn((0, 0, 0), bad_k)
            check(False, f"非法 k {bad_k!r} 未报错")
        except (ValueError, TypeError):
            check(True, f"非法 k {bad_k!r} 正确拒绝")
    for bad_pts in [[(1, 2)], [(1, 2, 3, 4)], "abc", [("a", 0, 0)]]:
        try:
            PointIndex(bad_pts)
            check(False, f"非法 points {bad_pts!r} 未报错")
        except (TypeError, ValueError):
            check(True, f"非法 points {str(bad_pts)[:40]!r} 正确拒绝")
    # 列式输入
    col = PointIndex(([0.0, 1.0], [0.0, 1.0], [0.0, 1.0]))
    ids_equal(col.radius((0, 0, 0), 0.5), [0], "列式输入 radius")
    # 上下文管理器 + 重复 close 安全
    with PointIndex([(0, 0, 0)]) as cidx:
        check(cidx.knn((0, 0, 0), 1) == [(0, 0.0)], "with 语法查询")
    cidx.close(); cidx.close()
    check(True, "重复 close 不崩溃")
    # 空批量
    check(idx.radius_batch([] , 1.0) == [], "空 radius_batch")
    check(idx.box_batch([]) == [], "空 box_batch")
    check(idx.knn_batch([], 3) == [], "空 knn_batch")


def run_large_smoke():
    print("\n== 十万级大规模正确性抽检 + 内存 ==")
    rng = random.Random(9973)
    n = 100_000 if not QUICK else 5_000
    t0 = time.perf_counter()
    pts = gen_uniform(rng, n)
    gen_t = time.perf_counter() - t0
    t0 = time.perf_counter()
    idx = PointIndex(pts, backend="native")
    build_t = time.perf_counter() - t0
    print(f"  生成 {n} 点: {gen_t:.3f}s; 原生索引构建: {build_t*1000:.1f}ms; backend={idx.backend_name}")
    check(idx.backend_name == "c-kdtree", "大规模使用 C KD-tree 后端")

    nq = 60 if not QUICK else 10
    qs = [gen_uniform(rng, 1)[0] for _ in range(nq)]
    t0 = time.perf_counter()
    rb = idx.radius_batch(qs, 0.05)
    rt = time.perf_counter() - t0
    t0 = time.perf_counter()
    bb = idx.box_batch([((q[0]-0.05, q[1]-0.05, q[2]-0.05),
                         (q[0]+0.05, q[1]+0.05, q[2]+0.05)) for q in qs])
    bt = time.perf_counter() - t0
    t0 = time.perf_counter()
    kb = idx.knn_batch(qs, 10)
    kt = time.perf_counter() - t0
    print(f"  批量 {nq} 查询耗时: radius={rt*1000:.1f}ms box={bt*1000:.1f}ms knn={kt*1000:.1f}ms")

    # 对前 20 个查询做全量参考比对(每个查询扫描 n)
    for j in range(min(20, nq)):
        q = qs[j]
        check(rb[j] == ref.radius_indices_ref(pts, q, 0.05), f"大云 radius q{j}")
        box = ((q[0]-0.05, q[1]-0.05, q[2]-0.05), (q[0]+0.05, q[1]+0.05, q[2]+0.05))
        check(bb[j] == ref.box_indices_ref(pts, *box), f"大云 box q{j}")
        check(kb[j] == ref.knn_pairs_ref(pts, q, 10), f"大云 knn q{j}")
    print("  大云前 20 查询与参考全部一致")

    # 偏斜十万点也抽检
    if not QUICK:
        cl = gen_clusters(random.Random(555), 100_000)
        cidx = PointIndex(cl, backend="native")
        cqs = [cl[i] for i in (0, 1000, 50000, 99999)]
        crb = cidx.radius_batch(cqs, 0.02)
        for j, q in enumerate(cqs):
            check(crb[j] == ref.radius_indices_ref(cl, q, 0.02), f"十万偏斜 radius q{j}")
        ckb = cidx.knn_batch(cqs, 50)
        for j, q in enumerate(cqs):
            check(ckb[j] == ref.knn_pairs_ref(cl, q, 50), f"十万偏斜 knn q{j}")
        cidx.close()

    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    print(f"  进程峰值 RSS(ru_maxrss, macOS 单位字节/Linux 单位 KB): {rss:,}")
    idx.close()


def main():
    print("spatial3d verify")
    print("native:", native_info())
    if not native_available():
        print("警告: 原生核心不可用, 仅验证纯 Python 后端!")
    run_core_scenarios()
    run_api_validation()
    run_large_smoke()

    print("\n" + "=" * 64)
    if FAILURES:
        print(f"验收失败: {len(FAILURES)} 个问题 / 共 {CHECKS} 项检查")
        for m in FAILURES[:30]:
            print(" -", m)
        sys.exit(1)
    print(f"全部通过: {CHECKS} 项检查一致(含逐位距离比较与边界输入)")
    print("=" * 64)


if __name__ == "__main__":
    main()
