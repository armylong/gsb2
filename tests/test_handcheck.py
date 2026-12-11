#!/usr/bin/env python3
"""test_handcheck.py — 可手工核对的小样例。

版面 10 x 8。v1 三张盖片（半开区间）：
    A id=1 [1,1,7,5)  z=1   面积 24
    B id=2 [4,3,9,7)  z=2   面积 20
    C id=3 [0,0,3,2)  z=3   面积 6
交叠：A∩B=6, A∩C=2, B∩C=0。

每个期望值都能按定义手工推出（注释给出推导）。同时与参考实现交叉验证。
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
import gsb
import reference

W, H = 10, 8


def build(make):
    b = make(W, H)
    v0 = 0
    v1 = b.commit([(1, 1, 1, 7, 5, 1), (2, 4, 3, 9, 7, 2), (3, 0, 0, 3, 2, 3)], parent=v0)
    v2 = b.commit([(1, 2, 2, 8, 6, 1), (2, 4, 3, 9, 7, 0), (3, None)], parent=v1)
    v3 = b.commit([(5, 0, 0, 4, 4, 7), (7, 0, 0, 4, 4, 7)], parent=v0)  # 同位置同层：编号大者在上
    v4 = b.commit([(7, None)], parent=v3)                                # 撤掉上层，底下重新露出
    v5 = b.commit([(10, 0, 0, 2, 2, 1), (10, 5, 5, 8, 8, 2),             # 同批同编号：后者生效
                   (11, 100, 100, 200, 200, 5),                          # 完全在展板外：等同未放置
                   (12, 0, 0, 10, 8, 0)], parent=v0)
    return b, (v0, v1, v2, v3, v4, v5)


# (version, x0, y0, x1, y1, id) -> (visible, covered, blank)
CASES = [
    # 空版面：全窗空白
    ((0, 0, 0, 10, 8, 1), (0, 0, 80)),
    # v1 全窗查 A：A=24，被 B 盖 6、被 C 盖 2 -> 16；覆盖=24+20+6-6-2=42；空白=80-42
    ((1, 0, 0, 10, 8, 1), (16, 42, 38)),
    # 窗口恰为 B：B 之上无片相交 -> 20；整窗被 B 盖满
    ((1, 4, 3, 9, 7, 2), (20, 20, 0)),
    # 窗 [0,0,4,3)：C 露出 6；A∩窗=6，A∩C=2 -> 覆盖 10，空白 2
    ((1, 0, 0, 4, 3, 3), (6, 10, 2)),
    # 没放过的编号：visible=0，覆盖/空白照常
    ((1, 0, 0, 10, 8, 99), (0, 42, 38)),
    # 空窗
    ((1, 5, 5, 5, 5, 1), (0, 0, 0)),
    # 窗越界裁剪为 [0,0,2,2)：被 C 盖满；A 在窗内部分被 C 盖光
    ((1, -5, -5, 2, 2, 1), (0, 4, 0)),
    # 窗 [8,0,20,20) 裁剪为 [8,0,10,8)：只有 B∩窗=4
    ((1, 8, 0, 20, 20, 2), (4, 4, 12)),
    # v2：A 移到 [2,2,8,6) z=1，B 降到 z=0，C 撤下。A∩B=12
    ((2, 0, 0, 10, 8, 2), (8, 32, 48)),   # B=20 被 A 盖 12 -> 8；覆盖 24+20-12=32
    ((2, 0, 0, 10, 8, 1), (24, 32, 48)),  # A 之上无片 -> 24
    ((2, 0, 0, 10, 8, 3), (0, 32, 48)),   # C 已撤下
    # v1 旧版次结果不变（持久化）
    ((1, 0, 0, 10, 8, 1), (16, 42, 38)),
    # v3：id=5 与 id=7 同位置同层 -> 编号大的 7 在上
    ((3, 0, 0, 10, 8, 5), (0, 16, 64)),
    ((3, 0, 0, 10, 8, 7), (16, 16, 64)),
    # v4：撤掉 7 后 5 重新露出
    ((4, 0, 0, 10, 8, 5), (16, 16, 64)),
    ((4, 0, 0, 10, 8, 7), (0, 16, 64)),
    # v5：id=10 同批两次放置，后者生效 -> [5,5,8,8) z=2，露出 9；id=12 满版 z=0
    ((5, 0, 0, 10, 8, 10), (9, 80, 0)),
    ((5, 0, 0, 10, 8, 11), (0, 80, 0)),   # 完全在展板外，等同未放置
    ((5, 5, 5, 8, 8, 12), (0, 9, 0)),     # id=12 在窗内被 id=10 盖光
]


def main():
    b, _ = build(gsb.Board)
    rb, _ = build(reference.RefBoard)
    queries = [c[0] for c in CASES]
    got = b.query(queries)
    ref = rb.query(queries)

    print(f"{'查询 (版次,窗,编号)':<34} {'期望':>16} {'native':>16} {'参考':>16}")
    bad = 0
    for (q, exp), g, r in zip(CASES, got, ref):
        ok = tuple(g) == exp and tuple(r) == exp
        if not ok:
            bad += 1
        print(f"{str(q):<34} {str(exp):>16} {str(tuple(g)):>16} {str(tuple(r)):>16} "
              + ("OK" if ok else "MISMATCH"))
    # 确定性：同一份查询再跑一遍，逐项相同
    again = b.query(queries)
    assert [tuple(t) for t in again] == [tuple(t) for t in got], "重复执行结果不一致"
    # 拆批、交错提交：结果应与整批一致
    mixed1 = b.query([queries[i] for i in range(0, len(queries), 2)])
    mixed2 = b.query([queries[i] for i in range(1, len(queries), 2)])
    merged = [None] * len(queries)
    merged[::2] = [tuple(t) for t in mixed1]
    merged[1::2] = [tuple(t) for t in mixed2]
    assert merged == [tuple(t) for t in got], "拆批交错结果不一致"

    if bad:
        print(f"\n{bad} 处不一致")
        return 1
    print(f"\n全部 {len(CASES)} 个手工核对用例通过；确定性、拆批交错一致。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
