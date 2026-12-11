#!/usr/bin/env python3
"""Independent three-way check: native C++ vs scalar Python oracle vs the
NumPy vectorized checker, on deterministic randomized cases plus the named
narrative scenarios (flat-top fold-back, overflow, edges, mixed widths).

Used by scripts/verify.sh and useful for a quick human audit.  Exit code is
non-zero on the first mismatch.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import toolscan as ts  # noqa: E402

COLS = ("status", "safety", "point_index", "point_grid", "offset",
        "tie_count", "tie")


def check(name, h, tools, qt, qp, valid=None, orientation="forward",
          origin=0, spacing=1, threads=1):
    native = ts.scan_queries(h, tools, qt, qp, valid=valid,
                             orientation=orientation, origin=origin,
                             spacing=spacing, threads=threads)
    scalar = ts.reference_scalar(h, tools, qt, qp, valid=valid,
                                 orientation=orientation, origin=origin,
                                 spacing=spacing)
    numpy_ref = ts.reference_numpy(h, tools, qt, qp, valid=valid,
                                   orientation=orientation, origin=origin,
                                   spacing=spacing)
    for label, ref in (("scalar", scalar), ("numpy", numpy_ref)):
        for c in COLS:
            a = np.asarray(getattr(native, c))
            b = np.asarray(getattr(ref, c))
            if c == "tie":
                a, b = a.astype(bool), b.astype(bool)
            if not np.array_equal(a, b):
                d = np.flatnonzero(a != b)[0]
                raise AssertionError(
                    f"[{name}] native vs {label} column {c} row {d}: "
                    f"{a[d]} != {b[d]}")
    print(f"ok  {name}: Q={len(native)} rows, all 7 columns agree "
          f"(ties={int(native.tie.sum())}, empty={int(native.empty_mask.sum())})")


def main() -> int:
    # 1. Narrative: asymmetric flat top, forward and reversed.
    h = np.array([0, 7, 7, 7, 7, 0, 0], dtype=np.int32)
    v = np.ones(7, dtype=np.uint8)
    t = [np.zeros(4, dtype=np.int32)]
    check("flat-top forward", h, t, np.zeros(1, np.int32),
          np.array([1]), valid=v)
    check("flat-top reverse", h[::-1].copy(), t, np.zeros(1, np.int32),
          np.array([1]), valid=v[::-1].copy(), orientation="reverse",
          origin=100, spacing=3)

    # 2. Overflow boundaries.
    check("int32 overflow wrap A",
          np.array([2147483647, 0], dtype=np.int32),
          [np.array([-2147483648, 0], dtype=np.int32)],
          np.zeros(1, np.int32), np.zeros(1, np.int64))
    check("int32 overflow wrap B",
          np.array([-2147483648, 0], dtype=np.int32),
          [np.array([2147483647, 0], dtype=np.int32)],
          np.zeros(1, np.int32), np.zeros(1, np.int64))

    # 3. Random mixed-width / irregular-missing cases across orientations.
    rng = np.random.default_rng(2024)
    for case in range(24):
        n = int(rng.integers(1, 400))
        k = int(rng.integers(1, 6))
        hh = rng.integers(-5000, 5000, size=n, dtype=np.int32)
        vv = (rng.random(n) > 0.12).astype(np.uint8)
        tools = [rng.integers(-1000, 1000,
                              size=int(rng.integers(1, 40))).astype(np.int32)
                 for _ in range(k)]
        moves = rng.integers(-45, n + 10, size=int(rng.integers(1, 60)))
        qt = np.repeat(np.arange(k, dtype=np.int32), len(moves))
        qp = np.tile(moves.astype(np.int64), k)
        orient = "reverse" if case % 2 else "forward"
        check(f"random-{case:02d}-{orient}", hh, tools, qt, qp, valid=vv,
              orientation=orient, threads=(1 if case % 3 else 4))

    # 4. Medium scale with the eight benchmark widths.
    n = 200_000
    hh, vv = ts.synth.make_height_map(n=n, seed=4242, missing_rate=0.1)
    tools = ts.synth.make_tools(seed=4242)
    moves = ts.synth.make_gate_moves(p=20_000, n=n)
    qt = np.repeat(np.arange(len(tools), dtype=np.int32), len(moves))
    qp = np.tile(moves, len(tools))
    check("medium 200k x 8 widths x 20k moves", hh, tools, qt, qp, valid=vv,
          threads=0)

    print("INDEPENDENT THREE-WAY CHECK PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
