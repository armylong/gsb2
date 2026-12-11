"""Generate synthetic drop-test records for the memory benchmark.

Writes gzip-free CSV so the generator stays cheap; ``--records`` controls the
row count.  Boxes are reused across faces and repeats, and some boxes stop
early, so the aggregator's deduplication path is exercised.
"""

from __future__ import annotations

import argparse
import random


def generate(path: str, records: int, seed: int = 7) -> int:
    rng = random.Random(seed)
    boxes_per_arm = 12
    faces = ("bottom", "top", "side", "corner")
    written = 0
    batch_index = 0
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write("batch,box,face,packaging,reinspected\n")
        while written < records:
            batch_index += 1
            batch = f"PB{batch_index:05d}"
            # most batches carry both packagings; a few are single-arm
            arms = ("A", "B")
            if rng.random() < 0.15:
                arms = (rng.choice(arms),)
            batch_level = rng.gauss(0.0, 0.5)
            for arm in arms:
                for j in range(boxes_per_arm):
                    box = f"{arm}X{j:05d}"
                    p = 0.12 + 0.08 * (arm == "A") + batch_level * 0.05
                    p = min(max(p, 0.01), 0.9)
                    damaged_faces = {i for i in range(4) if rng.random() < p}
                    face_order = list(range(4))
                    rng.shuffle(face_order)
                    for fi in face_order:
                        face = faces[fi]
                        trials = 1 + (1 if rng.random() < 0.35 else 0)
                        if rng.random() < 0.1:
                            trials += 1
                        hit_face = fi in damaged_faces
                        for _ in range(trials):
                            hit = int(hit_face) if rng.random() < 0.8 else 0
                            handle.write(f"{batch},{box},{face},{arm},{hit}\n")
                            written += 1
                            if written >= records:
                                return written
    return written


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("output")
    parser.add_argument("--records", type=int, default=500_000)
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args(argv)
    written = generate(args.output, args.records, args.seed)
    print(f"{written} records -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
