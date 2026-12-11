#!/usr/bin/env python3
"""run_acceptance.py — 大样本验收。

流程：读入样本 -> 逐批提交 8 个版次 -> 单批提交 4 万条混合版次查询。
报告核心耗时（读入->取得整批结果）与额外峰值内存，并做：
  1. 结果不变量检查（visible<=covered, covered+blank==窗口面积, 非负）
  2. 确定性：全新引擎重放同一记录，4 万条结果逐项相同
  3. 拆批交错：17 个交错子批分别提交，拼接后与单批结果一致
  4. 独立交叉核对：随机抽 240 条小窗查询，用纯 Python 逐像素暴力重算比对

用法: python3 tools/run_acceptance.py [sample.bin]
"""
import os
import random
import resource
import struct
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
import gsb

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "sample.bin")


def rss_bytes():
    r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return r if sys.platform == "darwin" else r * 1024  # macOS: 字节; Linux: KiB


def load_sample(path):
    with open(path, "rb") as f:
        data = f.read()
    mv = memoryview(data)
    magic, W, H = struct.unpack_from("<4sii", mv, 0)
    assert magic == b"GSB1", "bad magic"
    off = 12
    (n_commits,) = struct.unpack_from("<i", mv, off); off += 4
    commits = []
    for _ in range(n_commits):
        (n,) = struct.unpack_from("<i", mv, off); off += 4
        ups = list(struct.iter_unpack("<I6i", mv[off:off + 28 * n]))
        off += 28 * n
        commits.append(ups)
    (nq,) = struct.unpack_from("<i", mv, off); off += 4
    queries = list(struct.iter_unpack("<5iI", mv[off:off + 24 * nq]))
    return W, H, commits, queries


def to_py_updates(ups):
    """(id,op,x0,y0,x1,y1,z) -> Board.commit 接受的序列"""
    return [(u[0], u[2], u[3], u[4], u[5], u[6]) if u[1] == 1 else (u[0], None)
            for u in ups]


def replay(W, H, commits, queries):
    b = gsb.Board(W, H)
    t0 = time.perf_counter()
    for ups in commits:
        b.commit(to_py_updates(ups))
    t_commit = time.perf_counter() - t0
    t0 = time.perf_counter()
    results = b.query(queries)
    t_query = time.perf_counter() - t0
    return b, results, t_commit, t_query


# ---------- 独立交叉核对：纯 Python 逐像素 ----------

class PixelChecker:
    """对单个版次建 128px 网格索引，查询时逐像素找最上层归属。"""

    def __init__(self, W, H, live):
        self.W, self.H = W, H
        self.cell = 128
        self.gw = (W + self.cell - 1) // self.cell
        self.gh = (H + self.cell - 1) // self.cell
        self.grid = [[] for _ in range(self.gw * self.gh)]
        self.rects = {}
        for uid, (x0, y0, x1, y1, z) in live.items():
            x0 = max(x0, 0); y0 = max(y0, 0)
            x1 = min(x1, W); y1 = min(y1, H)
            if x0 >= x1 or y0 >= y1:
                continue
            self.rects[uid] = (x0, y0, x1, y1, z)
            for cy in range(y0 // self.cell, (y1 - 1) // self.cell + 1):
                for cx in range(x0 // self.cell, (x1 - 1) // self.cell + 1):
                    self.grid[cy * self.gw + cx].append(uid)

    def query(self, wx0, wy0, wx1, wy1, qid):
        x0 = max(wx0, 0); y0 = max(wy0, 0)
        x1 = min(wx1, self.W); y1 = min(wy1, self.H)
        if x0 >= x1 or y0 >= y1:
            return (0, 0, 0)
        cand = set()
        for cy in range(y0 // self.cell, (y1 - 1) // self.cell + 1):
            for cx in range(x0 // self.cell, (x1 - 1) // self.cell + 1):
                cand.update(self.grid[cy * self.gw + cx])
        # 按 (z, id) 降序：第一个盖住像素的就是归属
        lay = sorted(((self.rects[u][4], u, self.rects[u]) for u in cand),
                     key=lambda t: (t[0], t[1]), reverse=True)
        visible = covered = 0
        for py in range(y0, y1):
            for px in range(x0, x1):
                for _, u, r in lay:
                    if r[0] <= px < r[2] and r[1] <= py < r[3]:
                        covered += 1
                        if u == qid:
                            visible += 1
                        break
        return (visible, covered, (x1 - x0) * (y1 - y0) - covered)


def cross_check(W, H, commits, queries, results, n_check=240):
    # 重放出版次 -> live 表
    live = {}
    versions = []
    for ups in commits:
        for uid, op, x0, y0, x1, y1, z in ups:
            if op == 0:
                live.pop(uid, None)
            else:
                live[uid] = (x0, y0, x1, y1, z)
        versions.append(dict(live))
    rng = random.Random(20261211)
    small = [i for i, q in enumerate(queries)
             if 0 < min(q[3], W) - max(q[1], 0) <= 48
             and 0 < min(q[4], H) - max(q[2], 0) <= 48]
    picked = rng.sample(small, min(n_check, len(small)))
    checkers = {}
    bad = 0
    for i in picked:
        ver = queries[i][0]
        if ver not in checkers:
            checkers[ver] = PixelChecker(W, H, versions[ver - 1])
        q = queries[i]
        exp = checkers[ver].query(q[1], q[2], q[3], q[4], q[5])
        got = tuple(results[i])
        if got != exp:
            print(f"  交叉核对不一致 #{i} q={q}: native={got} 逐像素={exp}")
            bad += 1
    return bad, len(picked)


def main():
    if not os.path.exists(SAMPLE):
        print(f"样本不存在，先生成: {SAMPLE}")
        import subprocess
        subprocess.check_call([sys.executable, "-I",
                               os.path.join(HERE, "gen_sample.py"), SAMPLE])

    base_rss = rss_bytes()
    t0 = time.perf_counter()
    W, H, commits, queries = load_sample(SAMPLE)
    t_load = time.perf_counter() - t0
    n_updates = sum(len(c) for c in commits)
    print(f"展板 {W}x{H}  版次 {len(commits) + 1}  累计放置/更新 {n_updates}  查询 {len(queries)}")

    board, results, t_commit, t_query = replay(W, H, commits, queries)
    t_core = t_load + t_commit + t_query
    core_peak = rss_bytes()
    print(f"[核心] 读入 {t_load:.2f}s + 建版 {t_commit:.2f}s + 查询 {t_query:.2f}s "
          f"= {t_core:.2f}s （限 25s）")
    print(f"[内存] 核心阶段额外峰值 {(core_peak - base_rss) / 1048576:.0f} MiB （限 192 MiB）")

    # 1. 不变量
    t0 = time.perf_counter()
    bad = 0
    for q, (vis, cov, blk) in zip(queries, results):
        x0 = max(q[1], 0); y0 = max(q[2], 0)
        x1 = min(q[3], W); y1 = min(q[4], H)
        area = max(0, x1 - x0) * max(0, y1 - y0)
        if not (0 <= vis <= cov and 0 <= cov <= area and blk == area - cov):
            bad += 1
    print(f"[检查] 不变量: {'通过' if bad == 0 else f'{bad} 处失败'} ({len(queries)} 条)")

    # 2. 确定性：全新引擎重放，逐项相同（先关掉第一个引擎，避免双份版次数据抬高峰值）
    board.close()
    b2, results2, _, _ = replay(W, H, commits, queries)
    same = all(tuple(a) == tuple(c) for a, c in zip(results, results2))
    print(f"[检查] 确定性重放: {'通过' if same else '失败'}")
    del results2

    # 3. 拆批交错：17 个子批轮询拆分，结果拼接后应与单批一致
    K = 17
    parts = [[] for _ in range(K)]
    for i, q in enumerate(queries):
        parts[i % K].append(q)
    merged = [None] * len(queries)
    for k, part in enumerate(parts):
        rs = b2.query(part)
        for j, r in enumerate(rs):
            merged[k + j * K] = tuple(r)
    same = same and all(tuple(a) == b for a, b in zip(results, merged))
    print(f"[检查] 拆批交错 ({K} 批): {'通过' if same else '失败'}")
    b2.close()
    del merged, parts

    # 4. 独立逐像素交叉核对
    t0 = time.perf_counter()
    bad, nchk = cross_check(W, H, commits, queries, results)
    print(f"[检查] 逐像素交叉核对: {'通过' if bad == 0 else f'{bad} 处失败'} "
          f"({nchk} 条小窗, {time.perf_counter() - t0:.1f}s)")

    peak = rss_bytes()
    print(f"[内存] 含校验全流程峰值 {peak / 1048576:.0f} MiB（仅供参考，不计入限额）")

    ok = bad == 0 and same and t_core <= 25 and (core_peak - base_rss) <= 192 * 1048576
    print("验收:", "通过" if ok else "未通过")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
