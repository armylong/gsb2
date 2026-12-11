#!/usr/bin/env python3
"""Independent per-segment check for a mixed two-port batch.

Builds a small deterministic case that exercises every subtle rule:
  * two loading ports multiplexed in one batch (4 segments),
  * calibration handoff boundaries crossed by winning intervals,
  * missing interior/endpoint readings stored as the zero sentinel,
  * exact ties and values at signed-integer fixed-point boundaries,
  * single-segment wrapper vs the exact local oracle.

Then it recomputes every segment three independent ways:
  1. the C++ component (analyze_batch),
  2. the exact pure-Python scalar oracle (reference_batch_scalar),
  3. the vectorized NumPy reference (reference_batch_numpy),
and prints a per-segment/per-span table. Exits non-zero on any mismatch.

This is the "每段结果要能独立核对" entry point: the C++ code is not trusted.

Usage: python3 tools/independently_check.py
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402

from scalefast import (  # noqa: E402
    Calibration,
    Segment,
    analyze_segment,
    analyze_batch,
    reference_batch_numpy,
    reference_batch_scalar,
)


def build_case():
    n = 240
    raw = np.zeros(n, dtype=np.int32)
    valid = np.ones(n, dtype=np.uint8)

    # Segment 1 [0,80), shared batch quantum D=6:
    # gain_q=1_000_000 means gain 1.0 count -> engineering unit.
    # Exact W=4 tie between starts 0 and 1:
    #   D(0,4) = raw[4]-raw[0] = 1_000_000
    #   D(1,5) = raw[5]-raw[1] = 1_000_007 - 7 = 1_000_000
    raw[0] = 0
    raw[1] = 7
    raw[4] = 1_000_000
    raw[5] = 1_000_007
    # A sharp structured event around positions 30..60.
    raw[30:60] = np.linspace(0, 9000, 30, dtype=np.int32)

    # Missing outages (raw stays 0 = dangerous zero sentinel).
    valid[20:23] = 0
    valid[100] = 0

    # Segment 2 [80,150): port 2, scale gain 2.0 + offset 100.
    raw[120] = 500
    raw[140] = -250

    # Segment 3 [150,200): port 1, gain 0.001 + offset 2.5.
    raw[150:200] = np.arange(0, 50, dtype=np.int32)

    # Segment 4 [200,240): port 2, reverse flow gain -3.0.
    raw[200:240] = np.linspace(0, -400, 40, dtype=np.int32)

    raw[valid == 0] = 0

    # One shared fixed-point quantum (D=6) across the whole batch so intervals
    # crossing a handoff compare calibrated increments in the same units; each
    # segment still carries its own gain/offset.
    segs = [
        Segment(0, 80, Calibration.integer(1_000_000, 0, decimals=6), 1, 1),
        Segment(80, 150, Calibration.integer(2_000_000, 100_000_000, decimals=6), 2, 2),
        Segment(150, 200, Calibration.integer(1_000, 2_500_000, decimals=6), 3, 1),
        Segment(200, 240, Calibration.integer(-3_000_000, 0, decimals=6), 4, 2),
    ]
    spans = [1, 2, 4, 8, 16, 32]
    return raw, valid, segs, spans


def _sig(r):
    return (r.status, r.best_delta_q, r.tie_starts(),
            tuple(t.delta_q for t in r.ties))


def main() -> int:
    raw, valid, segs, spans = build_case()
    native = analyze_batch(raw, valid, segs, spans, threads=1)
    scalar = reference_batch_scalar(raw, valid, segs, spans)
    numpy_ref = reference_batch_numpy(raw, valid, segs, spans)

    ok = True
    print(f"{'seg':>4} {'port':>4} {'span':>5} {'status':>9} "
          f"{'best_delta':>16} {'interval':>15} {'ties':>5} {'tie_starts':>24} "
          f"{'check':>9}")
    for ns, ss, nn in zip(native.segments, scalar.segments, numpy_ref.segments):
        for a, b, c in zip(ns.spans, ss.spans, nn.spans):
            match = _sig(a) == _sig(b) == _sig(c)
            ok &= match
            order = ",".join(str(t) for t in a.tie_starts()[:6])
            if len(a.tie_starts()) > 6:
                order += ",..."
            interval = "" if a.best_start is None else f"[{a.best_start},{a.best_end}]"
            print(f"{ns.segment_id:>4} {ns.port:>4} {a.span:>5} {a.status:>9} "
                  f"{(a.best_text or '-'):>16} {interval:>15} {a.tie_count:>5} "
                  f"{order:>24} {'PASS' if match else 'MISMATCH':>9}")

    # Requirement 3 spot check: segment 1 as a standalone local report must
    # match the exact oracle on that same local slice (identical conditions).
    s1 = segs[0]
    a0, b0 = s1.start, s1.end
    local = analyze_segment(
        raw[a0:b0].copy(), valid[a0:b0].copy(), s1.calibration, spans,
        segment_id=s1.segment_id, port=s1.port, threads=1)
    local_oracle = reference_batch_scalar(
        raw[a0:b0].copy(), valid[a0:b0].copy(),
        [Segment(0, b0 - a0, s1.calibration, segment_id=s1.segment_id,
                 port=s1.port)], spans)
    for a, b in zip(local.spans, local_oracle.segments[0].spans):
        if _sig(a) != _sig(b):
            ok = False
            print(f"single-segment mismatch span={a.span}")

    print()
    print("INDEPENDENT CHECK:",
          "ALL SEGMENTS MATCH (C++ == scalar == NumPy)" if ok
          else "FAILURES PRESENT")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
