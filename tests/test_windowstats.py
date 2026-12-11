"""Tests for windowstats.  Run with ``python -m pytest tests``."""

from __future__ import annotations

import numpy as np

try:
    import pytest
except ImportError:  # tiny shim so the suite also runs without pytest
    class _Mark:
        def __init__(self, name, args):
            self.name = name
            self.args = args

    class _MarkGen:
        def parametrize(self, argname, values):
            def deco(fn):
                fn.pytestmark = list(getattr(fn, "pytestmark", [])) + [
                    _Mark("parametrize", (argname, values))
                ]
                return fn

            return deco

        def __getattr__(self, name):
            def deco(*args, **kwargs):
                if len(args) == 1 and callable(args[0]) and not kwargs:
                    return args[0]
                return lambda f: f

            return deco

    class _Raises:
        def __init__(self, exc):
            self.exc = exc

        def __enter__(self):
            return self

        def __exit__(self, typ, val, tb):
            if typ is None:
                raise AssertionError(f"expected {self.exc} to be raised")
            return issubclass(typ, self.exc)

    pytest = type("pytest", (), {"mark": _MarkGen(), "raises": _Raises,
                                 "approx": staticmethod(lambda v, rel=1e-6, abs=1e-12: _Approx(v, rel, abs))})

    class _Approx:
        def __init__(self, v, rel, abs):
            self.v, self.rel, self.abs = v, rel, abs

        def __eq__(self, other):
            return abs(other - self.v) <= max(self.abs, self.rel * abs(self.v))

    pytest.approx = lambda v, rel=1e-6, abs=1e-12: _Approx(v, rel, abs)

from windowstats import QUANTILE_METHODS, WindowStats, window_stats

from tests.reference import reference_stats


def _board(seed=0, shape=(48, 53), dtype=np.int16):
    rng = np.random.default_rng(seed)
    info = np.iinfo(dtype) if dtype is not np.bool_ else None
    if dtype is np.bool_:
        return rng.integers(0, 2, size=shape).astype(np.bool_), rng
    return rng.integers(info.min, info.max, size=shape, dtype=dtype), rng


def test_matches_reference_with_mask_and_sentinels():
    v, rng = _board(1)
    pts = rng.integers(-4, 55, size=(200, 2))
    hs = rng.integers(0, 7, size=(200, 2))
    mask = rng.random(v.shape) < 0.1
    qs = [0.0, 0.05, 0.25, 0.5, 0.75, 0.95, 1.0]
    got = window_stats(v, points=pts, half_sizes=hs, quantiles=qs, mask=mask,
                       missing_values=[-32768, 32767])
    ref = reference_stats(v, pts, hs, qs, mask=mask, missing_values=[-32768, 32767])
    assert np.array_equal(got.count, ref["count"])
    assert np.array_equal(got.min, ref["min"])
    assert np.array_equal(got.max, ref["max"])
    assert np.array_equal(got.empty, ref["empty"])
    assert np.allclose(got.quantiles, ref["quantiles"], equal_nan=True)


@pytest.mark.parametrize("method", QUANTILE_METHODS)
def test_all_quantile_methods_match_numpy(method):
    v, rng = _board(2, shape=(40, 37))
    pts = rng.integers(0, 40, size=(120, 2))
    hs = rng.integers(0, 6, size=(120, 2))
    qs = np.array([0.0, 0.1, 1 / 3, 0.5, 0.9, 1.0])
    got = window_stats(v, points=pts, half_sizes=hs, quantiles=qs, method=method)
    ref = reference_stats(v, pts, hs, qs, method=method)
    assert np.allclose(got.quantiles, ref["quantiles"], equal_nan=True)


@pytest.mark.parametrize(
    "dtype",
    [np.int8, np.int16, np.int32, np.int64, np.uint8, np.uint16, np.uint32, np.bool_],
)
def test_every_dtype(dtype):
    v, rng = _board(3, shape=(50, 45), dtype=dtype)
    pts = rng.integers(-3, 48, size=(80, 2))
    hs = rng.integers(0, 5, size=(80, 2))
    qs = [0.0, 0.5, 1.0]
    got = window_stats(v, points=pts, half_sizes=hs, quantiles=qs)
    ref = reference_stats(v, pts, hs, qs)
    assert np.array_equal(got.count, ref["count"])
    assert np.array_equal(got.min, ref["min"])
    assert np.array_equal(got.max, ref["max"])
    assert np.allclose(got.quantiles, ref["quantiles"], equal_nan=True)


def test_extreme_int16_values_are_not_missing_by_default():
    v = np.full((5, 5), -32768, dtype=np.int16)
    v[2, 2] = 32767
    got = window_stats(v, points=[[2, 2], [0, 4]], half_sizes=2, quantiles=[0.5])
    assert got.count.tolist() == [25, 9]
    assert got.min.tolist() == [-32768, -32768]
    assert got.max.tolist() == [32767, 32767]
    assert got.empty.tolist() == [False, False]
    assert got.quantiles[0, 0] == -32768.0

    with_missing = window_stats(
        v, points=[[2, 2], [0, 0]], half_sizes=0, quantiles=[0.5],
        missing_values=[-32768],
    )
    assert with_missing.count.tolist() == [1, 0]
    assert with_missing.min.tolist() == [32767, 0]
    assert with_missing.max.tolist() == [32767, 0]
    assert with_missing.empty.tolist() == [False, True]
    assert with_missing.quantiles[0, 0] == 32767.0
    assert np.isnan(with_missing.quantiles[1, 0])


def test_all_zero_window_differs_from_empty_window():
    v = np.zeros((6, 6), dtype=np.int16)
    got = window_stats(v, points=[[2, 2], [99, 99]], half_sizes=1,
                       quantiles=[0.5, 0.9])
    assert got.count.tolist() == [9, 0]
    assert got.empty.tolist() == [False, True]
    assert got.min.tolist() == [0, 0] and got.max.tolist() == [0, 0]
    assert np.allclose(got.quantiles[0], [0.0, 0.0])
    assert np.isnan(got.quantiles[1]).all()


def test_window_clipped_to_board_and_offscreen():
    v = np.arange(20 * 25, dtype=np.int16).reshape(20, 25)
    got = window_stats(
        v, bounds=[[-9, 3, -4, 2], [17, 30, 21, 40], [40, 50, 40, 60], [0, 0, 0, 0]],
        quantiles=[0.5],
    )
    assert got.count.tolist() == [6, 12, 0, 0]
    assert got.empty.tolist() == [False, False, True, True]
    assert got.quantiles[0, 0] == np.median(v[0:3, 0:2].astype(np.float64))
    assert np.allclose(got.quantiles[1], np.median(v[17:20, 21:25]))


def test_sizes_and_points_agree_with_bounds():
    v, rng = _board(7)
    pts = rng.integers(-2, 50, size=(50, 2))
    sizes = rng.integers(0, 9, size=(50, 2))
    got = window_stats(v, points=pts, sizes=sizes, quantiles=[0.25, 0.5])
    bounds = np.empty((50, 4), dtype=np.int64)
    for i, ((pr, pc), (h, w)) in enumerate(zip(pts, sizes)):
        r0 = pr - h // 2
        c0 = pc - w // 2
        bounds[i] = (r0, r0 + h, c0, c0 + w)
    ref = window_stats(v, bounds=bounds, quantiles=[0.25, 0.5])
    assert np.array_equal(got.count, ref.count)
    assert np.array_equal(got.min, ref.min)
    assert np.allclose(got.quantiles, ref.quantiles, equal_nan=True)


def test_rows_cols_equivalent_to_points():
    v, rng = _board(8)
    pts = rng.integers(0, 45, size=(60, 2))
    hs = rng.integers(0, 4, size=(60, 2))
    a = window_stats(v, points=pts, half_sizes=hs, quantiles=[0.1, 0.9])
    b = window_stats(v, rows=pts[:, 0], cols=pts[:, 1], half_sizes=hs,
                     quantiles=[0.1, 0.9])
    assert np.array_equal(a.count, b.count)
    assert np.array_equal(a.quantiles, b.quantiles, equal_nan=True)


def test_single_point_matches_batch():
    v, rng = _board(9, shape=(60, 64))
    pts = rng.integers(0, 60, size=(40, 2))
    hs = rng.integers(0, 5, size=(40, 2))
    qs = [0.05, 0.5, 0.95]
    batch = window_stats(v, points=pts, half_sizes=hs, quantiles=qs)
    for i in range(len(pts)):
        one = window_stats(v, points=pts[i : i + 1], half_sizes=hs[i : i + 1],
                           quantiles=qs)
        assert one.count[0] == batch.count[i]
        assert one.min[0] == batch.min[i]
        assert one.max[0] == batch.max[i]
        assert np.array_equal(one.quantiles[0], batch.quantiles[i], equal_nan=True)


def test_per_point_quantiles_are_ragged():
    v, rng = _board(10, shape=(30, 30))
    pts = rng.integers(0, 30, size=(6, 2))
    half = 2
    selections = [[0, 2], [1], [0, 1, 2], [], [2, 2], [0]]
    got = window_stats(
        v, points=pts, half_sizes=half, quantiles=[0.1, 0.5, 0.9],
        quantiles_per_point=selections,
    )
    assert got.quantiles.shape == (6, 3)
    for i, sel in enumerate(selections):
        for j, g in enumerate(sel):
            assert got.quantiles[i, j] == pytest.approx(
                np.quantile(
                    v[max(0, pts[i, 0] - half) : pts[i, 0] + half + 1,
                      max(0, pts[i, 1] - half) : pts[i, 1] + half + 1].ravel(),
                    [0.1, 0.5, 0.9][g],
                )
            )
        for j in range(len(sel), 3):
            assert np.isnan(got.quantiles[i, j])


def test_empty_batch():
    v, _ = _board(11)
    got = window_stats(v, points=np.empty((0, 2), dtype=np.int64), half_sizes=3,
                       quantiles=[0.5, 0.9])
    assert isinstance(got, WindowStats)
    assert len(got) == 0
    assert got.count.shape == (0,)
    assert got.quantiles.shape == (0, 2)
    assert got.as_dict()["empty"].shape == (0,)


def test_repeated_calls_are_stable_and_do_not_share_state():
    v, rng = _board(12, shape=(70, 70))
    pts = rng.integers(0, 70, size=(300, 2))
    hs = rng.integers(0, 5, size=(300, 2))
    qs = [0.01, 0.5, 0.99]
    first = window_stats(v, points=pts, half_sizes=hs, quantiles=qs)
    for _ in range(3):
        again = window_stats(v, points=pts, half_sizes=hs, quantiles=qs)
        assert np.array_equal(first.count, again.count)
        assert np.allclose(first.quantiles, again.quantiles, equal_nan=True)


def test_large_window_histogram_path():
    rng = np.random.default_rng(13)
    v = rng.integers(-32768, 32767, size=(1200, 1200), dtype=np.int16)
    got = window_stats(v, points=[[600, 600]], half_sizes=600,
                       quantiles=[0.0, 0.01, 0.5, 0.99, 1.0], threads=1)
    expected = np.quantile(v.astype(np.float64).ravel(), [0.0, 0.01, 0.5, 0.99, 1.0])
    assert got.count[0] == v.size
    assert np.allclose(got.quantiles[0], expected)


def test_large_window_wide_dtype_path():
    rng = np.random.default_rng(14)
    v = rng.integers(-(2**40), 2**40, size=(500, 500), dtype=np.int64)
    mask = rng.random(v.shape) < 0.01
    got = window_stats(v, points=[[250, 250]], half_sizes=250,
                       quantiles=[0.0, 0.02, 0.5, 0.98, 1.0], mask=mask, threads=1)
    vals = v[~mask].astype(np.float64)
    expected = np.quantile(vals, [0.0, 0.02, 0.5, 0.98, 1.0])
    assert got.count[0] == vals.size
    assert np.allclose(got.quantiles[0], expected)


def test_input_validation():
    v, _ = _board(15, shape=(10, 10))
    with pytest.raises(ValueError):
        window_stats(v, points=[[1, 1]], quantiles=[0.5], half_sizes=-1)
    with pytest.raises(ValueError):
        window_stats(v, points=[[1, 1, 2]], quantiles=[0.5])
    with pytest.raises(ValueError):
        window_stats(v, points=[[1, 1]], quantiles=[1.5])
    with pytest.raises(ValueError):
        window_stats(v, points=[[1, 1]], quantiles=[0.5], method="nope")
    with pytest.raises(TypeError):
        window_stats(v.astype(np.float64), points=[[1, 1]], quantiles=[0.5])
    with pytest.raises(ValueError):
        window_stats(v, quantiles=[0.5])
    with pytest.raises(ValueError):
        window_stats(v, rows=[1, 2], cols=[1], quantiles=[0.5])


def test_result_helpers():
    v, _ = _board(16, shape=(12, 12))
    got = window_stats(v, points=[[5, 5]], half_sizes=2, quantiles=[0.25, 0.75])
    item = got[0]
    assert item["row"] == 5 and item["col"] == 5
    assert item["count"] == 25
    assert item["quantiles"] == {0.25: got.quantiles[0, 0], 0.75: got.quantiles[0, 1]}
    assert np.array_equal(got.quantile(1), got.quantiles[:, 1])
    assert "nonempty" in repr(got)


def test_repeated_readings_count_as_samples():
    v = np.array([[7, 7], [7, 7]], dtype=np.int16)
    got = window_stats(v, points=[[0, 0]], half_sizes=5, quantiles=[0.5])
    assert got.count.tolist() == [4]
    assert got.min.tolist() == [7] and got.max.tolist() == [7]
    assert got.quantiles[0, 0] == 7.0


def test_mask_dtypes_and_strided_values():
    rng = np.random.default_rng(20)
    v = rng.integers(-50, 50, size=(30, 40), dtype=np.int16)
    m = rng.random(v.shape) < 0.15
    expected = v[3:8, 3:8][~m[3:8, 3:8]]
    base = window_stats(v, mask=m, points=[[5, 5]], half_sizes=2, quantiles=[0.5])
    assert base.count[0] == expected.size
    for mask in (m.astype(np.uint8), m.astype(np.int32), m.astype(np.float64)):
        got = window_stats(v, mask=mask, points=[[5, 5]], half_sizes=2,
                           quantiles=[0.5])
        assert got.count[0] == expected.size
        assert got.quantiles[0, 0] == pytest.approx(np.median(expected))


def test_strided_and_transposed_boards():
    rng = np.random.default_rng(21)
    v = rng.integers(-40, 40, size=(30, 40), dtype=np.int16)
    for view in (v[::2], v[::-1], v.T):
        got = window_stats(view, points=[[2, 2]], half_sizes=2, quantiles=[0.5])
        block = view[0:5, 0:5]
        assert got.count[0] == block.size
        assert got.quantiles[0, 0] == pytest.approx(np.median(block))


def test_thread_count_does_not_change_results():
    rng = np.random.default_rng(22)
    v = rng.integers(-32768, 32767, size=(200, 250), dtype=np.int16)
    pts = rng.integers(0, 200, size=(3000, 2))
    hs = rng.integers(0, 9, size=(3000, 2))
    qs = [0.01, 0.5, 0.99]
    base = window_stats(v, points=pts, half_sizes=hs, quantiles=qs, threads=1)
    for threads in (2, 8, 32):
        got = window_stats(v, points=pts, half_sizes=hs, quantiles=qs,
                           threads=threads)
        assert np.array_equal(got.count, base.count)
        assert np.array_equal(got.quantiles, base.quantiles, equal_nan=True)


def test_bounds_combined_with_mask_and_sentinels():
    rng = np.random.default_rng(23)
    v = rng.integers(-5, 6, size=(12, 12), dtype=np.int16)
    mask = rng.random(v.shape) < 0.2
    bounds = np.array([[0, 5, 0, 5], [7, 12, 6, 12]], dtype=np.int64)
    got = window_stats(v, bounds=bounds, mask=mask, missing_values=[0],
                       quantiles=[0.5])
    for i, (r0, r1, c0, c1) in enumerate(bounds):
        block = v[r0:r1, c0:c1]
        bad = mask[r0:r1, c0:c1] | (block == 0)
        vals = block[~bad]
        assert got.count[i] == vals.size
        if vals.size:
            assert got.quantiles[i, 0] == pytest.approx(np.median(vals))


def test_fractional_geometry_is_rejected():
    v, _ = _board(30, shape=(8, 8))
    with pytest.raises(ValueError):
        window_stats(v, points=[[3, 3]], half_sizes=2.5, quantiles=[0.5])
    with pytest.raises(ValueError):
        window_stats(v, points=[[3, 3]], sizes=3.5, quantiles=[0.5])
    assert window_stats(v, points=[[3, 3]], half_sizes=2.0, quantiles=[0.5]).count[0] == 25
