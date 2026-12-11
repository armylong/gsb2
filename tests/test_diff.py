#!/usr/bin/env python3
"""test_diff.py — 随机差分测试：native 与纯 Python 参考实现逐项比对。

覆盖：随机小版面、随机层序（含同层并列）、编号复用、换位置/换层/撤下、
越界窗、空窗、未知编号、空版面、多版次交错查询。
"""
import os
import random
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
import gsb
import reference


def run_seed(seed):
    rng = random.Random(seed)
    # 混合尺寸：小版面密集对拍 + 跨 64px 块边界的中等版面
    if seed % 3 == 0:
        W = rng.randint(60, 260)
        H = rng.randint(60, 260)
        max_sheets, max_side = 24, 90
    else:
        W = rng.randint(1, 24)
        H = rng.randint(1, 24)
        max_sheets, max_side = 14, 10
    nb = gsb.Board(W, H)
    rb = reference.RefBoard(W, H)
    id_pool = list(range(1, rng.randint(2, max_sheets)))
    all_queries = []

    n_commits = rng.randint(1, 6)
    for _ in range(n_commits):
        parent = rng.choice([rb_latest[0], rng.randint(0, rb_latest[0])]) \
            if rng.random() < 0.7 else rb_latest[0]
        ups = []
        for _ in range(rng.randint(1, max_sheets - 2)):
            uid = rng.choice(id_pool)
            r = rng.random()
            if r < 0.25:
                ups.append((uid, None))  # 撤下
            else:
                x0 = rng.randint(-4, W + 2)
                y0 = rng.randint(-4, H + 2)
                x1 = x0 + rng.randint(0, max_side)  # 允许退化/越界
                y1 = y0 + rng.randint(0, max_side)
                z = rng.randint(0, 3)               # 小范围 z：制造同层并列
                ups.append((uid, x0, y0, x1, y1, z))
        v = nb.commit(ups, parent=parent)
        rv = rb.commit(ups, parent=parent)
        assert v == rv
        rb_latest[0] = v

        for _ in range(rng.randint(5, 30)):
            ver = rng.randint(0, v)
            x0 = rng.randint(-6, W + 4)
            y0 = rng.randint(-6, H + 4)
            x1 = x0 + rng.randint(-1, max_side + 4)  # 允许空窗/反向窗
            y1 = y0 + rng.randint(-1, max_side + 4)
            uid = rng.choice(id_pool + [777, 999999])  # 混入未知编号
            all_queries.append((ver, x0, y0, x1, y1, uid))

    got = [tuple(t) for t in nb.query(all_queries)]
    exp = [tuple(t) for t in rb.query(all_queries)]
    nb.close()
    if got != exp:
        for i, (g, e) in enumerate(zip(got, exp)):
            if g != e:
                print(f"seed={seed} 第 {i} 条查询 {all_queries[i]}: native={g} 参考={e}")
                return False
    return True


rb_latest = [0]


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 2000
    bad = 0
    for seed in range(n):
        rb_latest[0] = 0
        if not run_seed(seed):
            bad += 1
            if bad >= 5:
                break
    if bad:
        print(f"{bad} 个种子不一致")
        return 1
    print(f"{n} 个随机种子全部一致")
    return 0


if __name__ == "__main__":
    sys.exit(main())
