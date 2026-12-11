#!/usr/bin/env python3
"""独立核对器：用 O(n^2) 暴力重算每个 REPORT 的期望五个对数，
与 scoretool 的实际输出逐条比对；并支持把连续 PUT / 批次内 PUT
打乱重放，验证“相同修订单与送达顺序无关”。

用法：
  python3 -I check_small.py <scoretool> <commands.txt> [--shuffle-seed S]
"""
import argparse
import itertools
import random
import subprocess
import sys

MISSING = "."


def read_commands(path):
    cmds = []  # (lineno, tokens)
    with open(path, "r", encoding="utf-8") as f:
        for lineno, raw in enumerate(f, 1):
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            cmds.append((lineno, line.split()))
    return cmds


def shuffle_commands(cmds, seed):
    """只打乱“观察不到中间状态”的 PUT 顺序：
    1) 批次外连续 PUT 段（中间无 REPORT/SELFCHECK）；
    2) BEGIN..COMMIT 内：PUT 整体洗牌后放在块首，块内 REPORT 依次保留
       （批内报表恒为批次前状态，期望值不变）。
    """
    rng = random.Random(seed)
    out = []
    i = 0
    while i < len(cmds):
        ln, tok = cmds[i]
        if tok[0] == "BEGIN":
            block = []
            j = i + 1
            while cmds[j][1][0] != "COMMIT":
                block.append(cmds[j])
                j += 1
            commit = cmds[j]
            puts = [c for c in block if c[1][0] == "PUT"]
            others = [c for c in block if c[1][0] != "PUT"]
            rng.shuffle(puts)
            out.append(cmds[i])
            out.extend(puts)
            out.extend(others)
            out.append(commit)
            i = j + 1
            continue
        if tok[0] == "PUT":
            j = i
            while j < len(cmds) and cmds[j][1][0] == "PUT":
                j += 1
            run = cmds[i:j]
            rng.shuffle(run)
            out.extend(run)
            i = j
            continue
        out.append(cmds[i])
        i += 1
    return out


class Simulator:
    """按修订号规则维护状态，暴力重算报表。"""

    def __init__(self):
        self.state = {}       # id -> [rev, left|None, right|None]
        self.staged = []      # list of put tuples
        self.in_batch = False

    def put(self, ident, rev, left, right):
        self.staged.append((ident, rev, left, right))

    def apply(self, ident, rev, left, right):
        cur = self.state.get(ident)
        if cur is not None and rev <= cur[0]:
            return
        self.state[ident] = [rev, left, right]

    def begin(self):
        assert not self.in_batch
        self.in_batch = True
        self.staged = []

    def commit(self):
        for p in self.staged:
            self.apply(*p)
        self.staged = []
        self.in_batch = False

    def rollback(self):
        self.staged = []
        self.in_batch = False

    def expected_report(self):
        complete = [
            (v[1], v[2]) for v in self.state.values()
            if v[1] is not None and v[2] is not None
        ]
        counts = [0, 0, 0, 0, 0]  # concord, discord, left_only, right_only, both
        for (l1, r1), (l2, r2) in itertools.combinations(complete, 2):
            if l1 == l2 and r1 == r2:
                counts[4] += 1
            elif l1 == l2:
                counts[2] += 1
            elif r1 == r2:
                counts[3] += 1
            elif (l1 - l2) * (r1 - r2) > 0:
                counts[0] += 1
            else:
                counts[1] += 1
        incomplete = len(self.state) - len(complete)
        return (*counts, incomplete)


def parse_score(tok):
    return None if tok == MISSING else int(tok)


def run(scoretool, cmds, stream_text):
    sim = Simulator()
    expected_reports = []
    for lineno, tok in cmds:
        c = tok[0]
        if c == "PUT":
            _, ident, rev, left, right = tok
            sim.put(ident, int(rev), parse_score(left), parse_score(right))
            if not sim.in_batch:
                sim.apply(ident, int(rev), parse_score(left), parse_score(right))
        elif c == "BEGIN":
            sim.begin()
        elif c == "COMMIT":
            sim.commit()
        elif c == "ROLLBACK":
            sim.rollback()
        elif c == "RESERVE":
            pass
        elif c == "REPORT":
            expected_reports.append((sim.expected_report(), len(sim.state)))
        elif c == "SELFCHECK":
            expected_reports.append((sim.expected_report(), len(sim.state)))
        elif c in ("MARK", "METRICS"):
            pass
        else:
            raise SystemExit(f"line {lineno}: unknown command {c}")

    proc = subprocess.run(
        [scoretool], input=stream_text, text=True, capture_output=True, check=False
    )
    if proc.returncode != 0:
        raise SystemExit(f"scoretool failed (rc={proc.returncode}):\n{proc.stderr}")

    got = [ln.split() for ln in proc.stdout.splitlines() if ln]
    idx = 0
    for tokens in got:
        if tokens[0] == "REPORT":
            want, state_size = expected_reports[idx]
            idx += 1
            got_vals = tuple(int(x) for x in tokens[1:])
            if got_vals != want:
                raise SystemExit(
                    f"REPORT mismatch: got {got_vals} expected {want}"
                )
            # 五类互斥穷尽：各项非负，对数之和等于 C(完整数,2)
            assert all(v >= 0 for v in got_vals), f"negative count: {got_vals}"
            n_complete = state_size - want[5]
            pair_sum = sum(got_vals[:5])
            assert pair_sum == n_complete * (n_complete - 1) // 2, \
                f"five pair counts do not partition C(n,2): {got_vals}"
        elif tokens[0] == "SELFCHECK":
            want, _ = expected_reports[idx]
            idx += 1
            if tokens[1] != "OK" or tuple(int(x) for x in tokens[2:]) != want:
                raise SystemExit(f"SELFCHECK mismatch: {tokens} vs {want}")
        elif tokens[0] == "METRICS":
            pass
        else:
            raise SystemExit(f"unexpected output line: {tokens}")
    if idx != len(expected_reports):
        raise SystemExit(
            f"missing reports: tool produced {idx}, expected {len(expected_reports)}"
        )
    return proc.stdout


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("scoretool")
    ap.add_argument("commands")
    ap.add_argument("--shuffle-seed", type=int, default=None)
    args = ap.parse_args()

    cmds = read_commands(args.commands)
    if args.shuffle_seed is not None:
        cmds = shuffle_commands(cmds, args.shuffle_seed)
    stream = "".join(" ".join(t) + "\n" for _, t in cmds)
    out = run(args.scoretool, cmds, stream)
    sys.stdout.write(out)
    print(f"OK: {args.commands} "
          f"(shuffle_seed={args.shuffle_seed})", file=sys.stderr)


if __name__ == "__main__":
    main()
