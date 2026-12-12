"""Invariance: re-unrolling the roll from a different origin, or reversing the
readings, must yield the same batch of segments once mapped back to the
original roll positions — including the tie order."""

import numpy as np
import pytest

from gapcheck import Roll

from test_correctness import i32, run_cpp


def rot_pos(p, c, L):
    return (p - c) % L


def rot_seg(a, b, c, L):
    """Segment [a,b] shifted to a new unroll origin c; may split at the wrap."""
    lo = (a - c) % L
    hi = (b - c) % L
    if lo <= hi:
        return [(lo, hi)]
    return [(lo, L - 1), (0, hi)]


def rev_pos(p, L):
    return (L - p) % L


def rev_seg(a, b, L):
    """Segment [a,b] under position reversal p -> (L-p) mod L; may split."""
    lo = (L - b) % L
    hi = lo + (b - a)
    if hi < L:
        return [(lo, hi)]
    return [(lo, L - 1), (0, hi - L)]


def transform_dis(dis, fn):
    out = []
    for a, b in dis:
        out.extend(fn(int(a), int(b)))
    return np.array(out, dtype=np.int32).reshape(-1, 2)


def make_case(rng, L, nmarks, ndis, nq):
    marks = rng.integers(0, L, size=nmarks).astype(np.int32)
    a = rng.integers(0, L, size=ndis)
    b = np.minimum(a + rng.integers(0, max(2, L // 4), size=ndis), L - 1)
    dis = np.stack([a, b], axis=1).astype(np.int32)
    ref = int(rng.integers(0, L))
    direction = int(rng.choice([-1, 1]))
    queries = [
        (
            i,
            int(rng.integers(0, L)),
            int(rng.integers(0, 2 * L + 2)),
            int(rng.integers(0, max(2, L // 3))),
        )
        for i in range(nq)
    ]
    return marks, dis, ref, direction, queries


@pytest.mark.parametrize("seed", range(25))
def test_rotation_invariance(seed):
    rng = np.random.default_rng(1000 + seed)
    L = int(rng.integers(10, 120))
    marks, dis, ref, direction, queries = make_case(rng, L, 40, 5, 60)
    c = int(rng.integers(0, L))

    base = Roll(L, marks, dis, ref_point=ref, direction=direction)
    got_base = run_cpp(base, queries)

    moved = Roll(
        L,
        i32([(int(m) - c) % L for m in marks]),
        transform_dis(dis, lambda a, b: rot_seg(a, b, c, L)),
        ref_point=(ref - c) % L,
        direction=direction,
    )
    moved_queries = [(qid, (s - c) % L, r, ml) for qid, s, r, ml in queries]
    got_moved = run_cpp(moved, moved_queries)

    for qid, *_ in queries:
        mapped = [((e1 + c) % L, (e2 + c) % L, ln) for e1, e2, ln in got_moved[qid]]
        assert mapped == got_base[qid], f"seed={seed} qid={qid}"


@pytest.mark.parametrize("seed", range(25))
def test_reversal_invariance(seed):
    rng = np.random.default_rng(2000 + seed)
    L = int(rng.integers(10, 120))
    marks, dis, ref, direction, queries = make_case(rng, L, 40, 5, 60)

    base = Roll(L, marks, dis, ref_point=ref, direction=direction)
    got_base = run_cpp(base, queries)

    reversed_roll = Roll(
        L,
        i32([rev_pos(int(m), L) for m in marks]),
        transform_dis(dis, lambda a, b: rev_seg(a, b, L)),
        ref_point=rev_pos(ref, L),
        direction=-direction,
    )
    rev_queries = [(qid, rev_pos(s, L), r, ml) for qid, s, r, ml in queries]
    got_rev = run_cpp(reversed_roll, rev_queries)

    for qid, *_ in queries:
        mapped = [(rev_pos(e1, L), rev_pos(e2, L), ln) for e1, e2, ln in got_rev[qid]]
        assert mapped == got_base[qid], f"seed={seed} qid={qid}"
