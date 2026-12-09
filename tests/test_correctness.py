"""Cross-engine correctness: native results must match the Python reference.

Runs the same documents and queries through ReferenceEngine and the native
Engine, asserting:
  * identical document ids in identical order,
  * BM25 scores within a floating-point tolerance,
  * identical handling of every boundary case.

Run:  python3 tests/test_correctness.py
"""

from __future__ import annotations

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastsearch import Engine, ReferenceEngine  # noqa: E402
from tests import corpus_gen  # noqa: E402

SCORE_REL_TOL = 1e-9
SCORE_ABS_TOL = 1e-9


def build_both(docs):
    ref = ReferenceEngine()
    nat = Engine()
    for docid, tokens in enumerate(docs):
        ref.add_doc(docid, tokens)
        nat.add_doc(docid, tokens)
    ref.freeze()
    nat.freeze()
    return ref, nat


def compare_results(query, k, ref_hits, nat_hits, ctx):
    ref_ids = [docid for docid, _ in ref_hits]
    nat_ids = [docid for docid, _ in nat_hits]
    if ref_ids != nat_ids:
        raise AssertionError(
            f"{ctx}: docid order mismatch for query={query!r} k={k}\n"
            f"  reference={ref_ids[:20]}\n  native   ={nat_ids[:20]}"
        )
    if len(ref_hits) != len(nat_hits):
        raise AssertionError(
            f"{ctx}: result length mismatch {len(ref_hits)} vs {len(nat_hits)}"
        )
    for (rid, rs), (nid, ns) in zip(ref_hits, nat_hits):
        if not math.isclose(
            rs, ns, rel_tol=SCORE_REL_TOL, abs_tol=SCORE_ABS_TOL
        ):
            raise AssertionError(
                f"{ctx}: score mismatch docid={rid} ref={rs!r} native={ns!r} "
                f"diff={abs(rs - ns):.3e} query={query!r}"
            )
        # Exact ties must be broken by ascending docid.
    for i in range(1, len(nat_hits)):
        prev_id, prev_score = nat_hits[i - 1]
        cur_id, cur_score = nat_hits[i]
        if prev_score == cur_score and cur_id < prev_id:
            raise AssertionError(
                f"{ctx}: tie-break violated at {i}: {prev_id} before {cur_id}"
            )


def run_suite(name, docs, vocab, query_count, seed):
    ref, nat = build_both(docs)
    assert ref.doc_count == nat.doc_count == len(docs)
    queries = corpus_gen.make_queries(seed, query_count, vocab)
    queries += corpus_gen.make_edge_queries(vocab)

    checked = 0
    for query, k in queries:
        ref_hits = ref.search(query, k)
        nat_hits = nat.search(query, k)
        compare_results(query, k, ref_hits, nat_hits, name)
        checked += 1
    print(f"  [ok] {name}: {len(docs)} docs, {checked} queries aligned")
    return ref, nat


def main():
    if Engine is None:
        print("native engine not built; run ./build_native.sh first")
        sys.exit(2)

    print("correctness: native vs pure-python reference")

    # Small hand-checkable corpus with empty documents and repeats.
    tiny = [
        ["alpha", "beta", "gamma", "alpha"],
        ["beta", "gamma", "delta"],
        ["alpha", "alpha", "beta"],
        ["gamma", "delta", "epsilon", "alpha", "beta"],
        [],
        ["beta"],
    ]
    tiny_vocab = sorted({t for d in tiny for t in d})
    run_suite("tiny", tiny, tiny_vocab, query_count=200, seed=1)

    # Mid-size Zipf corpus (hot intersections + rare tail).
    docs, vocab = corpus_gen.make_corpus(seed=42, doc_count=2_000, vocab_size=500)
    run_suite("zipf-2k", docs, vocab, query_count=1_000, seed=42)

    # Uniform short documents -> abundant exact score ties.
    uniform = corpus_gen.make_uniform_corpus(
        seed=7, doc_count=3_000, vocab=vocab[:40], length=8
    )
    run_suite("uniform-ties-3k", uniform, vocab[:40],
              query_count=1_000, seed=7)

    # Larger corpus to exercise the compact index at realistic scale.
    big, big_vocab = corpus_gen.make_corpus(
        seed=99, doc_count=30_000, vocab_size=2_000,
        min_len=10, max_len=120,
    )
    run_suite("zipf-30k", big, big_vocab, query_count=1_500, seed=99)

    print("ALL CORRECTNESS CHECKS PASSED")


if __name__ == "__main__":
    main()
