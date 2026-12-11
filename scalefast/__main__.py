"""``python3 -m scalefast`` — quick native/oracle self-check and version."""
from __future__ import annotations

import numpy as np

from . import (
    Calibration,
    Segment,
    analyze_batch,
    engine,
    reference_batch_scalar,
)


def main() -> int:
    eng = engine()
    print(f"scalefast {__import__('scalefast').__version__}")
    print(f"native engine {eng.version()} at {eng.path}")

    rng = np.random.default_rng(0)
    n = 4096
    raw = rng.integers(-1000, 1000, size=n, dtype=np.int32)
    valid = np.ones(n, dtype=np.uint8)
    valid[100:105] = 0
    segments = [
        Segment(0, 2048, Calibration.integer(3, -10, decimals=0),
                segment_id=1, port=1),
        Segment(2048, n, Calibration.integer(5, 20, decimals=0),
                segment_id=2, port=2),
    ]
    spans = [1, 2, 7, 32, 128]
    got = analyze_batch(raw, valid, segments, spans, threads=1)
    want = reference_batch_scalar(raw, valid, segments, spans)
    if got.tie_order_signature() != want.tie_order_signature():
        print("SELF-CHECK FAILED: native != scalar oracle")
        return 1
    for s in got.segments:
        for r in s.spans:
            print(f"seg={s.segment_id} port={s.port} span={r.span:3d} "
                  f"status={r.status:8s} best={r.best_text} "
                  f"interval=[{r.best_start},{r.best_end}] ties={r.tie_count}")
    print("SELF-CHECK OK: native matches exact scalar oracle")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
