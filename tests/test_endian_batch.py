"""Endianness handling and split-batch consistency."""

import numpy as np
import pytest

from gapcheck import Roll

from test_correctness import i32, run_cpp


def be(a):
    return np.ascontiguousarray(a, dtype=">i4")


def make_case(rng, L=200, nmarks=80, ndis=8, nq=200):
    marks = rng.integers(0, L, size=nmarks).astype(np.int32)
    a = rng.integers(0, L, size=ndis)
    b = np.minimum(a + rng.integers(0, 20, size=ndis), L - 1)
    dis = np.stack([a, b], axis=1).astype(np.int32)
    ref = int(rng.integers(0, L))
    direction = int(rng.choice([-1, 1]))
    queries = [
        (1000 + i, int(rng.integers(0, L)), int(rng.integers(0, 2 * L + 2)), int(rng.integers(0, 30)))
        for i in range(nq)
    ]
    return marks, dis, ref, direction, queries


def test_big_endian_inputs_match_native():
    rng = np.random.default_rng(7)
    marks, dis, ref, direction, queries = make_case(rng)

    native = Roll(200, marks, dis, ref_point=ref, direction=direction)
    big = Roll(200, be(marks), be(dis), ref_point=ref, direction=direction)
    assert native.gaps()[0].tolist() == big.gaps()[0].tolist()
    assert native.gaps()[1].tolist() == big.gaps()[1].tolist()

    got_native = run_cpp(native, queries)
    ids = be(i32([q[0] for q in queries]))
    starts = be(i32([q[1] for q in queries]))
    ranges = be(i32([q[2] for q in queries]))
    minlens = be(i32([q[3] for q in queries]))
    res = big.query(ids, starts, ranges, minlens)
    # rebuild results keyed by query id
    by_id = {}
    idx = 0
    for qi, c in enumerate(res["counts"]):
        qid = None
        rows = []
        for _ in range(int(c)):
            qid = int(res["id"][idx])
            rows.append((int(res["end1"][idx]), int(res["end2"][idx]), int(res["length"][idx])))
            idx += 1
        if qid is not None:
            by_id[qid] = rows
    for qid, s, r, ml in queries:
        want = got_native[qid]
        if want:
            assert by_id[qid] == want
        else:
            assert qid not in by_id


def test_mixed_endianness_arrays():
    rng = np.random.default_rng(11)
    marks, dis, ref, direction, queries = make_case(rng, L=60, nmarks=25, ndis=3, nq=20)
    native = Roll(60, marks, dis, ref_point=ref, direction=direction)
    mixed = Roll(60, be(marks), dis, ref_point=ref, direction=direction)
    assert run_cpp(native, queries) == run_cpp(mixed, queries)


def test_split_batches_match_single_batch():
    rng = np.random.default_rng(13)
    marks, dis, ref, direction, queries = make_case(rng, nq=500)
    roll = Roll(200, marks, dis, ref_point=ref, direction=direction)

    single = run_cpp(roll, queries)

    # split into uneven batches, results keyed by query id must be identical
    batches = [queries[:37], queries[37:130], queries[130:131], queries[131:]]
    merged = {}
    for batch in batches:
        merged.update(run_cpp(roll, batch))

    assert set(merged) == set(single)
    for qid in single:
        assert merged[qid] == single[qid], f"qid={qid}"


def test_query_ids_arbitrary():
    roll = Roll(10, i32([1, 4, 7]), np.zeros((0, 2), dtype=np.int32))
    queries = [(0, 0, 10, 0), (2**31 - 1, 0, 10, 0), (-5, 0, 10, 0), (7, 0, 10, 0)]
    out = run_cpp(roll, queries)
    for qid in (0, 2**31 - 1, -5, 7):
        assert out[qid] == [(7, 1, 4)]
