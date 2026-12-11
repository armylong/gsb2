#!/usr/bin/env python3
"""Generate a million-row energy stream with an exactly known slope.

The model is y_i = intercept + slope*(t_i - t0) + noise, so the *expected*
weighted LS slope is ~slope with a tiny sampling error; the tool's slope must
reconcile with a closed-form reference to <= 1e-6 relative.  Uses a fixed
seed so the file is reproducible.
"""
import sys


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 1_000_000
    path = sys.argv[2] if len(sys.argv) > 2 else "big.txt"
    slope = 0.25          # energy-units per second, exactly representable
    intercept = 17.0
    t0 = 1_700_000_000
    dt = 2                # 2 s sampling, 1M rows => ~23 days
    # xorshift-free deterministic pseudo-noise (no numpy)
    s = 123456789
    with open(path, "w") as f:
        for i in range(n):
            s = (s * 1103515245 + 12345) & 0x7fffffff
            noise = (s % 2001 - 1000) * 1e-3   # +-1.0, deterministic
            y = intercept + slope * dt * i + noise
            w = 1.0 + (i % 7) * 0.25
            f.write(f"{t0 + dt * i} {y:.6f} {w:.2f}\n")


if __name__ == "__main__":
    main()
