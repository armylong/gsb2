#!/usr/bin/env python3
"""gen_sample.py — 生成可重复的大样本（固定种子）。

展板 4096 x 4096；基础版次约 12.8 万张盖片，8 个版次共 7 批更新，
累计放置 16 万+ 张次；4 万条混合版次查询。
场景覆盖：大块遮挡、密集细条（成片+散布）、完全重叠堆叠（含同层并列）。

用法: python3 tools/gen_sample.py [输出路径，默认 sample.bin]

文件格式（小端）：
  4s   magic "GSB1"
  i32  W, i32 H
  i32  n_commits
  重复 n_commits 次: i32 n_updates, 然后每条 <I6i>: id, op(0=撤下,1=放置), x0, y0, x1, y1, z
  i32  n_queries
  每条 <5iI>: version, x0, y0, x1, y1, id
"""
import random
import struct
import sys

SEED = 50148
W = H = 4096
N_BASE = 128_000
N_COMMITS = 7          # 基础版次 + 7 批更新 = 8 个可查版次
N_UPDATES = 5_000
N_QUERIES = 40_000

BIG_BLOCKS = 600
STRIP_FIELDS = 20
FIELD_STRIPS = 800
SCATTER_STRIPS = 29_000
STACKS = 300
STACK_SIZE = 40


def gen():
    rng = random.Random(SEED)
    next_id = [1]
    sheets = []  # (id, x0, y0, x1, y1, z)

    def new_id():
        i = next_id[0]
        next_id[0] += 1
        return i

    # 大块遮挡
    for _ in range(BIG_BLOCKS):
        w = rng.randint(256, 1600)
        h = rng.randint(256, 1600)
        x = rng.randint(0, W - w)
        y = rng.randint(0, H - h)
        sheets.append((new_id(), x, y, x + w, y + h, rng.randint(0, 1_000_000)))

    # 密集细条：成片（若干 512x512 区域，条子并排）+ 散布
    fields = []
    for _ in range(STRIP_FIELDS):
        fx = rng.randint(0, W - 512)
        fy = rng.randint(0, H - 512)
        fields.append((fx, fy))
        vertical = rng.random() < 0.5
        pos = 0
        for _ in range(FIELD_STRIPS):
            t = rng.randint(1, 2)
            gap = rng.randint(0, 1)
            length = rng.randint(128, 512)
            if vertical:
                x = fx + (pos % 512)
                y = fy + rng.randint(0, 512 - min(length, 512))
                sheets.append((new_id(), x, y, x + t, min(y + length, fy + 512),
                               rng.randint(0, 1_000_000)))
            else:
                y = fy + (pos % 512)
                x = fx + rng.randint(0, 512 - min(length, 512))
                sheets.append((new_id(), x, y, min(x + length, fx + 512), y + t,
                               rng.randint(0, 1_000_000)))
            pos += t + gap
    for _ in range(SCATTER_STRIPS):
        t = rng.randint(1, 4)
        if rng.random() < 0.5:
            w, h = t, rng.randint(50, 1500)
        else:
            w, h = rng.randint(50, 1500), t
        x = rng.randint(0, W - w)
        y = rng.randint(0, H - h)
        sheets.append((new_id(), x, y, x + w, y + h, rng.randint(0, 1_000_000)))

    # 完全重叠堆叠：同一矩形几十张，z 取模制造同层并列（归属按编号决胜）
    stacks = []
    for _ in range(STACKS):
        w = rng.randint(8, 300)
        h = rng.randint(8, 300)
        x = rng.randint(0, W - w)
        y = rng.randint(0, H - h)
        z0 = rng.randint(0, 1_000_000)
        stacks.append((x, y, x + w, y + h))
        for j in range(STACK_SIZE):
            sheets.append((new_id(), x, y, x + w, y + h, z0 + (j % 7)))

    # 随机中小矩形填满基础版次
    while len(sheets) < N_BASE:
        w = rng.randint(8, 256)
        h = rng.randint(8, 256)
        x = rng.randint(0, W - w)
        y = rng.randint(0, H - h)
        sheets.append((new_id(), x, y, x + w, y + h, rng.randint(0, 1_000_000)))

    rng.shuffle(sheets)  # 提交顺序与空间/层序无关
    commits = [[(uid, 1, x0, y0, x1, y1, z) for (uid, x0, y0, x1, y1, z) in sheets]]

    # 7 批更新：换位置 40% / 换层次 25% / 撤下 20% / 新片 15%
    live = {s[0]: s[1:] for s in sheets}
    live_versions = [sorted(live)]
    for _ in range(N_COMMITS):
        ups = []
        ids = rng.sample(sorted(live), min(len(live), int(N_UPDATES * 0.85)))
        cursor = 0
        for _ in range(int(N_UPDATES * 0.40)):  # 换位置
            uid = ids[cursor]; cursor += 1
            x0, y0, x1, y1, z = live[uid]
            w, h = x1 - x0, y1 - y0
            nx = rng.randint(0, W - w)
            ny = rng.randint(0, H - h)
            live[uid] = (nx, ny, nx + w, ny + h, z)
            ups.append((uid, 1, nx, ny, nx + w, ny + h, z))
        for _ in range(int(N_UPDATES * 0.25)):  # 换层次
            uid = ids[cursor]; cursor += 1
            x0, y0, x1, y1, _ = live[uid]
            z = rng.randint(0, 1_000_000)
            live[uid] = (x0, y0, x1, y1, z)
            ups.append((uid, 1, x0, y0, x1, y1, z))
        for _ in range(int(N_UPDATES * 0.20)):  # 撤下
            uid = ids[cursor]; cursor += 1
            del live[uid]
            ups.append((uid, 0, 0, 0, 0, 0, 0))
        for _ in range(N_UPDATES - len(ups)):  # 新片
            uid = new_id()
            w = rng.randint(4, 300)
            h = rng.randint(4, 300)
            x = rng.randint(0, W - w)
            y = rng.randint(0, H - h)
            z = rng.randint(0, 1_000_000)
            live[uid] = (x, y, x + w, y + h, z)
            ups.append((uid, 1, x, y, x + w, y + h, z))
        rng.shuffle(ups)
        commits.append(ups)
        live_versions.append(sorted(live))

    # 4 万条混合版次查询
    all_ids = list(range(1, next_id[0]))
    queries = []
    for _ in range(N_QUERIES):
        ver = rng.randint(1, N_COMMITS + 1)
        r = rng.random()
        if r < 0.50:                      # 小窗
            w = rng.randint(1, 96); h = rng.randint(1, 96)
            x = rng.randint(0, W - w); y = rng.randint(0, H - h)
        elif r < 0.72:                    # 中窗
            w = rng.randint(97, 768); h = rng.randint(97, 768)
            x = rng.randint(0, W - w); y = rng.randint(0, H - h)
        elif r < 0.84:                    # 大窗
            w = rng.randint(769, 2048); h = rng.randint(769, 2048)
            x = rng.randint(0, W - w); y = rng.randint(0, H - h)
        elif r < 0.90:                    # 整版
            w, h, x, y = W, H, 0, 0
        elif r < 0.95:                    # 细条成片区域
            fx, fy = rng.choice(fields)
            w = rng.randint(32, 512); h = rng.randint(32, 512)
            x = fx + rng.randint(0, 512 - min(w, 512))
            y = fy + rng.randint(0, 512 - min(h, 512))
        elif r < 0.98:                    # 重叠堆叠
            x0, y0, x1, y1 = rng.choice(stacks)
            pad = rng.randint(0, 64)
            x = max(0, x0 - pad); y = max(0, y0 - pad)
            w = min(W, x1 + pad) - x; h = min(H, y1 + pad) - y
        else:                             # 空窗 / 越界窗
            if rng.random() < 0.5:
                x = rng.randint(-512, W); y = rng.randint(-512, H)
                w = 0; h = rng.randint(0, 100)
            else:
                x = rng.randint(-2048, W + 512); y = rng.randint(-2048, H + 512)
                w = rng.randint(1, 1024); h = rng.randint(1, 1024)
        r = rng.random()
        if r < 0.72:
            uid = rng.choice(live_versions[ver - 1])
        elif r < 0.90:
            uid = rng.choice(all_ids)
        else:
            uid = rng.randint(next_id[0], next_id[0] + 10_000_000)  # 没放过的编号
        queries.append((ver, x, y, x + w, y + h, uid))
    return commits, queries


def write(path, commits, queries):
    with open(path, "wb") as f:
        f.write(struct.pack("<4sii", b"GSB1", W, H))
        f.write(struct.pack("<i", len(commits)))
        for ups in commits:
            f.write(struct.pack("<i", len(ups)))
            f.write(b"".join(struct.pack("<I6i", *u) for u in ups))
        f.write(struct.pack("<i", len(queries)))
        f.write(b"".join(struct.pack("<5iI", *q) for q in queries))


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "sample.bin"
    commits, queries = gen()
    write(path, commits, queries)
    total_updates = sum(len(c) for c in commits)
    print(f"seed={SEED} 版次={len(commits) + 1} 累计放置/更新={total_updates} "
          f"查询={len(queries)} -> {path}")


if __name__ == "__main__":
    main()
