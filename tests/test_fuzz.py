"""Randomised fuzzing across many corpus sizes and query shapes.

Runs a larger, independent stream of random corpora and queries through both
engines to catch any edge case the fixed suites miss. Purely additive to the
deterministic test suites.

Run:  python3 tests/test_fuzz.py
"""

from __future__ import annotations

import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastsearch import Engine, ReferenceEngine  # noqa: E402


def random_query(rng, vocab, depth=0):
    if depth >= 4 or rng.random() < 0.4:
        if rng.random() < 0.3:
            words = [vocab[rng.randrange(len(vocab))]
                     for _ in range(rng.randint(1, 5))]
            # Occasionally inject an absent token and repeated words.
            if rng.random() < 0.2:
                words.append("absent_zzz")
            if rng.random() < 0.3 and words:
                words.append(words[0])
            return ("phrase", *words)
        word = vocab[rng.randrange(len(vocab))]
        if rng.random() < 0.15:
            word = "absent_zzz"
        return ("term", word)
    choice = rng.random()
    if choice < 0.35:
        return ("and", *[random_query(rng, vocab, depth + 1)
                         for _ in range(rng.randint(2, 4))])
    if choice < 0.7:
        return ("or", *[random_query(rng, vocab, depth + 1)
                        for _ in range(rng.randint(2, 4))])
    return ("not", random_query(rng, vocab, depth + 1))


def main():
    if Engine is None:
        print("native engine not built; run ./build_native.sh first")
        sys.exit(2)
    rng = random.Random(2026)
    total_queries = 0
    configs = [
        (1, 30, 200),      # tiny
        (50, 60, 400),     # small
        (500, 300, 600),   # medium
        (5_000, 1_000, 800),
        (20_000, 2_000, 800),
    ]
    for doc_n, vocab_n, q_n in configs:
        vocab = [f"t{i:05d}" for i in range(vocab_n)]
        weights = [1.0 / (i + 1) ** 1.4 for i in range(vocab_n)]
        docs = [rng.choices(vocab, weights=weights,
                            k=rng.randint(0, 80)) for _ in range(doc_n)]
        ref = ReferenceEngine()
        nat = Engine()
        for i, toks in enumerate(docs):
            ref.add_doc(i, toks)
            nat.add_doc(i, toks)
        ref.freeze()
        nat.freeze()
        for _ in range(q_n):
            q = random_query(rng, vocab)
            k = rng.choice([1, 2, 5, 10, 50, 1000])
            r = ref.search(q, k)
            n = nat.search(q, k)
            if [d for d, _ in r] != [d for d, _ in n]:
                raise AssertionError(
                    f"docs={doc_n} id mismatch q={q!r}\n ref={r[:10]}\n nat={n[:10]}"
                )
            for (rid, rs), (nid, ns) in zip(r, n):
                if not math.isclose(rs, ns, rel_tol=1e-9, abs_tol=1e-9):
                    raise AssertionError(
                        f"docs={doc_n} score mismatch doc={rid} "
                        f"{rs!r} vs {ns!r} q={q!r}"
                    )
            total_queries += 1
        print(f"  [ok] fuzz corpus docs={doc_n:6d} vocab={vocab_n:5d} "
              f"queries={q_n}")
    print(f"FUZZ PASSED: {total_queries} random queries across "
          f"{len(configs)} corpora")


if __name__ == "__main__":
    main()
