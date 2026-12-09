#!/usr/bin/env python3
"""
Randomized mutation fuzzing for the ZARC decoder.

Seeds from a valid archive, then applies many random byte/bit mutations and
feeds each result to the ASan/UBSan-instrumented fuzz driver.  A correct
decoder must reject every malformed input without crashing, hanging, or
tripping a sanitizer.  Any non-zero exit (crash/ASan report) fails the run.
"""
import os
import random
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FUZZ = os.path.join(ROOT, "zarc-fuzz")
ZARC = os.path.join(ROOT, "zarc")

ITERATIONS = int(os.environ.get("ZARC_FUZZ_ITERS", "2000"))


def mutate(data, rng):
    d = bytearray(data)
    if not d:
        return bytes(d)
    strategy = rng.randrange(7)
    if strategy == 0:                      # single byte flip
        d[rng.randrange(len(d))] ^= 1 << rng.randrange(8)
    elif strategy == 1:                    # overwrite byte
        d[rng.randrange(len(d))] = rng.randrange(256)
    elif strategy == 2:                    # truncate
        cut = rng.randrange(len(d) + 1)
        del d[cut:]
    elif strategy == 3:                    # insert random bytes
        pos = rng.randrange(len(d) + 1)
        d[pos:pos] = bytes(rng.randrange(256) for _ in range(rng.randrange(1, 8)))
    elif strategy == 4:                    # delete a byte
        del d[rng.randrange(len(d))]
    elif strategy == 5:                    # duplicate a region
        pos = rng.randrange(len(d))
        n = rng.randrange(1, min(32, len(d) - pos + 1))
        d[pos:pos] = d[pos:pos + n]
    else:                                  # swap two bytes
        a, b = rng.randrange(len(d)), rng.randrange(len(d))
        d[a], d[b] = d[b], d[a]
    return bytes(d)


def main():
    if not os.path.exists(FUZZ):
        print("build the fuzz driver first: make fuzz", file=sys.stderr)
        return 2

    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "src")
        os.makedirs(os.path.join(src, "nested"))
        with open(os.path.join(src, "a.txt"), "wb") as f:
            f.write(b"repeat " * 1000)
        with open(os.path.join(src, "nested", "r.bin"), "wb") as f:
            f.write(os.urandom(8000))
        good = os.path.join(td, "seed.zarc")
        r = subprocess.run([ZARC, "pack", "-L", "6", src, good],
                           capture_output=True, text=True)
        if r.returncode != 0:
            print("seed pack failed:", r.stderr, file=sys.stderr)
            return 2
        seed = open(good, "rb").read()

        rng = random.Random(0xC0FFEE)
        crashes = 0
        for i in range(ITERATIONS):
            blob = mutate(seed, rng)
            if rng.random() < 0.3:          # sometimes start from garbage
                blob = bytes(rng.randrange(256)
                             for _ in range(rng.randrange(0, 200)))
            cand = os.path.join(td, "cand.zarc")
            with open(cand, "wb") as f:
                f.write(blob)
            p = subprocess.run([FUZZ, cand], capture_output=True,
                               timeout=20)
            if p.returncode != 0:
                crashes += 1
                print(f"CRASH on iteration {i}, exit={p.returncode}")
                print(p.stderr.decode(errors="replace")[:2000])
                if crashes >= 3:
                    break

    print(f"ran {ITERATIONS} mutations, crashes={crashes}")
    return 1 if crashes else 0


if __name__ == "__main__":
    sys.exit(main())
