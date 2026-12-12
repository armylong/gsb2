"""Hand-computed cases + randomized cross-check of the C++ core against the
pure-Python reference implementation."""

import numpy as np
import pytest

from gapcheck import Roll
from gapcheck.reference import RefRoll, query_one


def i32(xs):
    return np.array(xs, dtype=np.int32)


def empty_dis():
    return np.zeros((0, 2), dtype=np.int32)


def run_cpp(roll, queries):
    """queries: list of (id, start, range, min_len) -> {id: [(e1, e2, len), ...]}"""
    ids = i32([q[0] for q in queries])
    starts = i32([q[1] for q in queries])
    ranges = i32([q[2] for q in queries])
    minlens = i32([q[3] for q in queries])
    res = roll.query(ids, starts, ranges, minlens)
    out = {}
    idx = 0
    for qi, c in enumerate(res["counts"]):
        rows = []
        for _ in range(int(c)):
            rows.append(
                (int(res["end1"][idx]), int(res["end2"][idx]), int(res["length"][idx]))
            )
            idx += 1
        out[int(ids[qi])] = rows
    assert idx == len(res["id"])
    return out


# ---------------------------------------------------------------- hand cases

def test_basic_wrap_gap():
    # L=10, marks 1,4,7 -> gaps (1,4)len3, (4,7)len3, (7,1)len4 across the head
    roll = Roll(10, i32([1, 4, 7]), empty_dis())
    assert roll.num_gaps == 3
    out = run_cpp(roll, [(1, 0, 10, 0)])  # range >= L: whole circle
    assert out[1] == [(7, 1, 4)]


def test_window_boundaries_inclusive():
    roll = Roll(10, i32([1, 4, 7]), empty_dis())
    out = run_cpp(
        roll,
        [
            (1, 1, 3, 0),   # window [1,4]: gap (1,4) exactly fits
            (2, 2, 4, 0),   # window [2,6]: nothing fully inside
            (3, 8, 4, 0),   # window [8,12]: wrap gap starts at 7, not inside
            (4, 7, 4, 0),   # window [7,11]: wrap gap (7,1) exactly fits
        ],
    )
    assert out[1] == [(1, 4, 3)]
    assert out[2] == []
    assert out[3] == []
    assert out[4] == [(7, 1, 4)]


def test_min_len_filter():
    roll = Roll(10, i32([1, 4, 7]), empty_dis())
    out = run_cpp(roll, [(1, 0, 10, 4), (2, 0, 10, 5), (3, 0, 10, 0)])
    assert out[1] == [(7, 1, 4)]
    assert out[2] == []          # longest (4) is below the acceptable length
    assert out[3] == [(7, 1, 4)]


def test_ties_ordered_by_ref_point():
    # four equal gaps; order follows (start - ref) mod L along reading direction
    roll = Roll(12, i32([0, 3, 6, 9]), empty_dis(), ref_point=5)
    out = run_cpp(roll, [(1, 0, 12, 0)])
    assert out[1] == [(6, 9, 3), (9, 0, 3), (0, 3, 3), (3, 6, 3)]


def test_ties_ref_inside_a_gap():
    # ref=4 lies inside gap (3,6); the fixed order must still hold
    roll = Roll(12, i32([0, 3, 6, 9]), empty_dis(), ref_point=4)
    out = run_cpp(roll, [(1, 0, 12, 0)])
    assert out[1] == [(6, 9, 3), (9, 0, 3), (0, 3, 3), (3, 6, 3)]


def test_disabled_adjacent_segments_merge():
    # [3,5] and [6,8] abut -> merged [3,8]; mark at 5 is on a disabled
    # position and dropped. Enabled arc (8, 3+20): marks 10,12,18,1,2.
    roll = Roll(20, i32([1, 2, 5, 10, 12, 18]), i32([[3, 5], [6, 8]]))
    starts, lens = roll.gaps()
    # gaps: (10,12)2, (12,18)6, (18,21)3, (21,22)1 -- starts stored mod L
    pairs = sorted(zip(starts.tolist(), lens.tolist()))
    assert pairs == [(1, 1), (10, 2), (12, 6), (18, 3)]
    out = run_cpp(roll, [(1, 0, 20, 0), (2, 9, 4, 0)])
    assert out[1] == [(12, 18, 6)]
    assert out[2] == [(10, 12, 2)]


def test_marks_on_disabled_boundary_dropped():
    roll = Roll(10, i32([2, 3, 5, 6, 8]), i32([[3, 5]]))
    # marks 3 and 5 are on the disabled segment; enabled arc (5, 13): 6, 8, 2+10
    out = run_cpp(roll, [(1, 0, 10, 0)])
    assert out[1] == [(8, 2, 4)]


def test_gap_cannot_cross_disabled():
    # without the disabled segment the longest gap would be (18, 2) len 4+... ;
    # with [9, 11] disabled, marks 8 and 12 sit in different enabled arcs
    roll = Roll(20, i32([2, 8, 12, 18]), i32([[9, 11]]))
    starts, lens = roll.gaps()
    pairs = sorted(zip(starts.tolist(), lens.tolist()))
    # enabled arc (11, 9+20): marks 12, 18, 2+20, 8+20 -> gaps (12,18)6,
    # (18,22)4, (22,28)6; starts stored mod 20
    assert pairs == [(2, 6), (12, 6), (18, 4)]


def test_reversed_direction():
    # same physical roll read backwards: positions map p -> (L-p) mod L
    roll = Roll(10, i32([1, 4, 7]), empty_dis(), direction=-1)
    # reading marks: 9, 6, 3 -> gaps (3,6)3, (6,9)3, (9,3)4
    out = run_cpp(roll, [(1, 7, 10, 0)])
    # longest gap in reading coords is (9, 3): original positions 1 -> 7
    assert out[1] == [(1, 7, 4)]


def test_degenerate_rolls():
    # no marks
    roll = Roll(10, i32([]), empty_dis())
    assert roll.num_gaps == 0
    assert run_cpp(roll, [(1, 0, 10, 0)])[1] == []
    # everything disabled
    roll = Roll(10, i32([1, 2, 3]), i32([[0, 9]]))
    assert roll.num_gaps == 0
    assert run_cpp(roll, [(1, 0, 10, 0)])[1] == []
    # single mark: no pair, no gap
    roll = Roll(10, i32([3]), empty_dis())
    assert roll.num_gaps == 0
    # duplicate marks collapse
    roll = Roll(10, i32([3, 3, 5]), empty_dis())
    out = run_cpp(roll, [(1, 0, 10, 0)])
    assert out[1] == [(5, 3, 8)]
    # zero-length window
    roll = Roll(10, i32([1, 4, 7]), empty_dis())
    assert run_cpp(roll, [(1, 1, 0, 0)])[1] == []


def test_validation():
    with pytest.raises(Exception):
        Roll(10, i32([10]), empty_dis())            # mark out of range
    with pytest.raises(Exception):
        Roll(10, i32([1]), i32([[5, 2]]))           # disabled start > end
    with pytest.raises(Exception):
        Roll(10, i32([1]), empty_dis(), direction=0)
    with pytest.raises(Exception):
        Roll(10, i32([1]), empty_dis(), ref_point=10)
    roll = Roll(10, i32([1, 4]), empty_dis())
    with pytest.raises(Exception):
        run_cpp(roll, [(1, 10, 5, 0)])              # start out of range
    with pytest.raises(Exception):
        run_cpp(roll, [(1, 0, -1, 0)])              # negative range
    with pytest.raises(TypeError):
        Roll(10, np.array([1, 4], dtype=np.int64), empty_dis())


# ------------------------------------------------------- randomized cross-check

def random_roll_and_queries(rng, L, nmarks, ndis, nq):
    marks = rng.integers(0, L, size=nmarks).astype(np.int32)
    a = rng.integers(0, L, size=ndis)
    b = np.minimum(a + rng.integers(0, max(2, L // 4), size=ndis), L - 1)
    dis = np.stack([a, b], axis=1).astype(np.int32)
    ref = int(rng.integers(0, L))
    direction = int(rng.choice([-1, 1]))
    queries = []
    for i in range(nq):
        queries.append(
            (
                i,
                int(rng.integers(0, L)),
                int(rng.integers(0, 2 * L + 2)),
                int(rng.integers(0, max(2, L // 3))),
            )
        )
    return marks, dis, ref, direction, queries


@pytest.mark.parametrize("seed", range(40))
def test_cross_check_reference(seed):
    rng = np.random.default_rng(seed)
    L = int(rng.integers(2, 80))
    marks, dis, ref, direction, queries = random_roll_and_queries(
        rng, L, nmarks=int(rng.integers(0, 40)), ndis=int(rng.integers(0, 5)), nq=60
    )
    cpp = Roll(L, marks, dis, ref_point=ref, direction=direction)
    ref = RefRoll(L, marks, dis, ref_point=ref, direction=direction)

    gs, gl = cpp.gaps()
    assert sorted(zip(gs.tolist(), gl.tolist())) == sorted(ref.gaps)

    got = run_cpp(cpp, queries)
    for qid, start, rng_, min_len in queries:
        want = query_one(ref, start, rng_, min_len)
        assert got[qid] == want, (
            f"seed={seed} L={L} q={(qid, start, rng_, min_len)}: {got[qid]} != {want}"
        )
