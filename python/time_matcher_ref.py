"""Pure-Python reference implementation of the fixed matching convention.

This mirrors cpp/time_matcher.cpp statement for statement. Both sides compute
in IEEE-754 doubles with identical operation order, so results are bit-for-bit
identical and can be compared record by record. It is intentionally plain
Python (no numpy) and serves as the correctness oracle and the performance
baseline ("普通 Python 对照").

Convention:
  * Candidate pair (i, j) exists iff abs(L[i] - R[j]) <= tol. NaN timestamps
    never produce candidates.
  * Candidates are ordered by (error, left index, right index) ascending and
    assigned greedily; each left and each right record is used at most once.
  * Per-left status: 0 = MATCHED, 1 = NO_CANDIDATE, 2 = TAKEN.
"""

import bisect
import math

MATCHED = 0
NO_CANDIDATE = 1
TAKEN = 2


def run_match(left, right, tol):
    """Match two sequences of timestamps. Returns a dict of plain lists."""
    if tol < 0 or math.isnan(tol):
        raise ValueError("tol must be a non-negative number")
    left = [float(t) for t in left]
    right = [float(t) for t in right]
    n, m = len(left), len(right)

    right_index = [-1] * n
    err = [float("nan")] * n
    status = [NO_CANDIDATE] * n

    # Right records with a usable timestamp, ordered by (time, index).
    rs = sorted((t, j) for j, t in enumerate(right) if not math.isnan(t))
    rt = [t for t, _ in rs]

    # Enumerate candidate pairs.
    cands = []
    for i, l in enumerate(left):
        if math.isnan(l):
            continue
        lo = l - tol
        hi = l + tol
        first = bisect.bisect_left(rt, lo)
        last = bisect.bisect_right(rt, hi)
        for p in range(first, last):
            t, j = rs[p]
            e = abs(l - t)
            if e <= tol:
                cands.append((e, i, j))

    # Total deterministic order: (error, left index, right index).
    cands.sort()

    left_used = bytearray(n)
    right_used = bytearray(m)
    had_candidate = bytearray(n)
    for e, i, j in cands:
        had_candidate[i] = 1
    match_count = 0
    for e, i, j in cands:
        if left_used[i] or right_used[j]:
            continue
        left_used[i] = 1
        right_used[j] = 1
        right_index[i] = j
        err[i] = e
        status[i] = MATCHED
        match_count += 1
    for i in range(n):
        if status[i] == NO_CANDIDATE and had_candidate[i]:
            status[i] = TAKEN
    unmatched_right = [j for j in range(m) if not right_used[j]]

    return {
        "left_index": list(range(n)),
        "right_index": right_index,
        "err": err,
        "status": status,
        "unmatched_right": unmatched_right,
        "match_count": match_count,
    }


class TimeMatcherRef:
    """Batched counterpart of the C++ TimeMatcher: buffer, then match all."""

    def __init__(self, tol):
        if tol < 0 or math.isnan(tol):
            raise ValueError("tol must be a non-negative number")
        self._tol = float(tol)
        self._left = []
        self._right = []

    def add_left(self, times):
        base = len(self._left)
        self._left.extend(float(t) for t in times)
        return base

    def add_right(self, times):
        base = len(self._right)
        self._right.extend(float(t) for t in times)
        return base

    def finalize(self):
        return run_match(self._left, self._right, self._tol)

    def reset(self):
        self._left = []
        self._right = []

    def left_count(self):
        return len(self._left)

    def right_count(self):
        return len(self._right)


def match(left, right, tol):
    """One-shot match of two timestamp sequences under the fixed convention."""
    return run_match(list(left), list(right), tol)
