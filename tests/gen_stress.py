#!/usr/bin/env python3
"""生成随机正确性压力样本（混合批次/缺失/改回缺失/旧修订噪声）。"""
import argparse
import random


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--submissions", type=int, default=2000)
    ap.add_argument("--ops", type=int, default=8000)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--batch-size", type=int, default=64)
    args = ap.parse_args()
    rng = random.Random(args.seed)
    n = args.submissions

    def score(allow_missing=True):
        if allow_missing and rng.random() < 0.15:
            return "."
        return str(rng.randrange(4096))

    print(f"RESERVE {n}")
    revs = [1] * n
    for i in range(n):
        print(f"PUT id{i} 1 {score()} {score()}")
    print("REPORT")
    print("SELFCHECK")

    done = 0
    while done < args.ops:
        b = min(args.batch_size, args.ops - done)
        print("BEGIN")
        for _ in range(b):
            i = rng.randrange(n)
            roll = rng.random()
            if roll < 0.1:  # 噪声：旧修订或同修订重放，必须被忽略
                r = max(1, revs[i] - rng.randrange(0, 2))
            else:
                revs[i] += 1
                r = revs[i]
            print(f"PUT id{i} {r} {score()} {score()}")
            if rng.random() < 0.25:
                print("REPORT")  # 批内报表，应保持批次前状态
        print("COMMIT")
        print("REPORT")
        if rng.random() < 0.2:
            print("SELFCHECK")
        done += b
    print("SELFCHECK")


if __name__ == "__main__":
    main()
