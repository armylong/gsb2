"""Pure-Python reference implementation of the gapcheck semantics.

Two uses:

* the test-suite cross-checks the C++ core (``gapcheck.Roll``) against this
  implementation on randomized rolls and queries;
* the benchmark uses it as the per-item pure-Python baseline.

The semantics must match ``src/gapcheck/_core.cpp`` exactly (see README.md).
It is written for clarity, not speed: per query it bisects the sorted gap
list and then scans the qualifying ranges linearly.
"""

from bisect import bisect_left, bisect_right


def _to_read(p, L, d):
    return p if d == 1 else (L - p) % L


def _to_orig(y, L, d):
    y %= L
    return y if d == 1 else (L - y) % L


class RefRoll:
    """Reference version of gapcheck.Roll (same constructor arguments)."""

    def __init__(self, length, marks, disabled, ref_point=0, direction=1):
        L = int(length)
        d = int(direction)
        if L <= 0:
            raise ValueError("length must be positive")
        if d not in (1, -1):
            raise ValueError("direction must be +1 or -1")
        if not (0 <= ref_point < L):
            raise ValueError("ref_point out of range [0, length)")
        self.L = L
        self.d = d
        self.ref = _to_read(int(ref_point), L, d)

        # Disabled segments -> merged inclusive intervals in reading coords.
        segs = []
        covered = False
        for pair in disabled:
            a, b = int(pair[0]), int(pair[1])
            if not (0 <= a <= b < L):
                raise ValueError("disabled segment out of range")
            ln = b - a + 1
            if ln >= L:
                covered = True
                break
            lo = a if d == 1 else (L - b) % L
            hi = lo + ln - 1
            if hi >= L:
                segs.append((lo, L - 1))
                segs.append((0, hi - L))
            else:
                segs.append((lo, hi))
        if covered:
            segs = [(0, L - 1)]
        segs.sort()
        merged = []
        for lo, hi in segs:
            if merged and lo <= merged[-1][1] + 1:
                merged[-1] = (merged[-1][0], max(merged[-1][1], hi))
            else:
                merged.append((lo, hi))
        self.disabled = merged

        ms = sorted({_to_read(int(m), L, d) for m in marks})
        self.marks = ms

        gaps = []  # (start mod L, length), in reading coordinates
        if len(ms) >= 2:
            if not merged:
                for i in range(len(ms) - 1):
                    gaps.append((ms[i], ms[i + 1] - ms[i]))
                gaps.append((ms[-1], ms[0] + L - ms[-1]))
            else:
                for i in range(len(merged)):
                    lo = merged[i][1]
                    hi = merged[i + 1][0] if i + 1 < len(merged) else merged[0][0] + L
                    if lo + 1 >= hi:
                        continue
                    if hi <= L:
                        seq = ms[bisect_right(ms, lo):bisect_left(ms, hi)]
                    else:
                        seq = ms[bisect_right(ms, lo):] + [
                            m + L for m in ms[:bisect_left(ms, hi - L)]
                        ]
                    for j in range(len(seq) - 1):
                        gaps.append((seq[j] % L, seq[j + 1] - seq[j]))
                gaps.sort()
        self.gaps = gaps
        self.starts = [g[0] for g in gaps]
        self.ends = [g[0] + g[1] for g in gaps]  # non-decreasing


def query_one(roll, start, rng, min_len):
    """Reference version of one query.

    Returns a list of (end1, end2, length) rows in original roll coordinates,
    ties ordered by (gap_start - ref) mod L along the reading direction.
    """
    L = roll.L
    if not (0 <= start < L):
        raise ValueError("query start out of range [0, length)")
    if rng < 0:
        raise ValueError("query range must be >= 0")
    S = _to_read(start, L, roll.d)
    starts, ends, gaps = roll.starts, roll.ends, roll.gaps
    n = len(gaps)
    if n == 0:
        return []
    if rng >= L:
        spans = [(0, n)]
    else:
        hi = S + rng
        iA = bisect_left(starts, S)
        spans = [
            (iA, bisect_right(ends, hi, iA, n)),
            (0, bisect_right(ends, hi - L, 0, iA)),
        ]
    best = -1
    for l, r in spans:
        for i in range(l, r):
            ln = gaps[i][1]
            if ln > best:
                best = ln
    if best < min_len:
        return []
    ties = [i for l, r in spans for i in range(l, r) if gaps[i][1] == best]
    ties.sort(key=lambda i: (gaps[i][0] - roll.ref) % L)
    return [
        (_to_orig(gaps[i][0], L, roll.d), _to_orig(gaps[i][0] + gaps[i][1], L, roll.d), gaps[i][1])
        for i in ties
    ]
