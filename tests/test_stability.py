"""Stability and boundary-safety tests.

Covers the robustness requirements that correctness tests do not stress:

* repeated build / reset cycles on large corpora (no growth / leak),
* querying an empty index and an index after reset,
* extremely long phrase and boolean queries,
* unknown-term and malformed-query handling,
* sequential docid enforcement,
* repeated queries returning identical, stable results.

Run:  python3 tests/test_stability.py
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastsearch import Engine, ReferenceEngine  # noqa: E402
from tests import corpus_gen  # noqa: E402


def test_empty_index():
    eng = Engine()
    assert eng.doc_count == 0
    assert eng.search(("term", "x"), 10) == []
    assert eng.search(("not", ("term", "x")), 10) == []
    assert eng.search(("phrase", "a", "b"), 10) == []
    assert eng.search(("and", ("term", "a"), ("term", "b")), 10) == []
    assert eng.index_bytes() >= 0
    print("  [ok] empty index returns empty results without error")


def test_reset_and_rebuild():
    docs, vocab = corpus_gen.make_corpus(seed=1, doc_count=5_000, vocab_size=300)
    eng = Engine()
    sizes = []
    for cycle in range(4):
        for docid, tokens in enumerate(docs):
            eng.add_doc(docid, tokens)
        eng.freeze()
        assert eng.doc_count == len(docs)
        # A representative query must work after every (re)build.
        hits = eng.search(("term", vocab[0]), 10)
        assert len(hits) > 0
        sizes.append(eng.index_bytes())
        eng.reset()
        assert eng.doc_count == 0
        assert eng.search(("term", vocab[0]), 10) == []
    # Footprint after rebuild must not grow unboundedly (allow small slack).
    assert max(sizes) <= min(sizes) * 1.10, f"footprint grew: {sizes}"
    print(f"  [ok] reset/rebuild x4 stable, index ~{sizes[0] / 1e6:.1f} MB")


def test_long_queries():
    docs, vocab = corpus_gen.make_corpus(seed=2, doc_count=2_000, vocab_size=200)
    eng = Engine()
    ref = ReferenceEngine()
    for docid, tokens in enumerate(docs):
        eng.add_doc(docid, tokens)
        ref.add_doc(docid, tokens)
    eng.freeze()
    ref.freeze()

    # Very deep AND / OR trees and a very long phrase.
    long_and = ("and", *[("term", vocab[i % len(vocab)]) for i in range(200)])
    long_or = ("or", *[("term", vocab[i % len(vocab)]) for i in range(200)])
    long_phrase = ("phrase", *[vocab[i % 50] for i in range(100)])
    nested = ("term", vocab[0])
    for _ in range(50):
        nested = ("not", nested)

    for q, k in [(long_and, 10), (long_or, 10), (long_phrase, 5),
                 (nested, 10)]:
        native = eng.search(q, k)
        reference = ref.search(q, k)
        assert [d for d, _ in native] == [d for d, _ in reference], (
            f"long query mismatch: {q[0]}"
        )
    print("  [ok] 200-way AND/OR, 100-word phrase, 50-deep NOT all aligned")


def test_repeated_stable_results():
    uvocab = [f"u{i}" for i in range(30)]
    docs = corpus_gen.make_uniform_corpus(
        seed=3, doc_count=2_000, vocab=uvocab, length=6
    )
    eng = Engine()
    for docid, tokens in enumerate(docs):
        eng.add_doc(docid, tokens)
    eng.freeze()
    q = ("or", ("term", "u1"), ("term", "u2"), ("not", ("term", "u3")))
    first = eng.search(q, 20)
    for _ in range(50):
        assert eng.search(q, 20) == first
    print("  [ok] repeated queries return bit-identical stable rankings")


def test_docid_and_input_validation():
    eng = Engine()
    eng.add_doc(0, ["a"])
    # Out-of-order docid is rejected rather than corrupting the index.
    try:
        eng.add_doc(5, ["b"])
    except ValueError:
        pass
    else:
        raise AssertionError("expected ValueError on non-sequential docid")

    # Malformed queries raise ValueError, not a crash.
    eng.add_doc(1, ["b"])
    eng.freeze()
    malformed = [
        (),
        ("unknown_kind", "x"),
        ("and",),
        ("not", ("term", "a"), ("term", "b")),
        ("term", 123),
    ]
    for q in malformed:
        try:
            eng.search(q, 10)
        except (ValueError, TypeError):
            continue
        raise AssertionError(f"expected error on malformed query {q!r}")
    print("  [ok] docid sequencing and malformed-query validation safe")


def test_k_boundaries():
    docs, vocab = corpus_gen.make_corpus(seed=4, doc_count=1_000, vocab_size=100)
    eng = Engine()
    for docid, tokens in enumerate(docs):
        eng.add_doc(docid, tokens)
    eng.freeze()
    q = ("term", vocab[0])
    assert eng.search(q, 0) == []
    huge = eng.search(q, 1_000_000)
    # Must not exceed the number of matching documents.
    assert len(huge) <= eng.doc_count
    # k == 1 returns exactly the single best hit.
    assert len(eng.search(q, 1)) == 1
    print("  [ok] k=0, k=1 and oversized k handled correctly")


def main():
    if Engine is None:
        print("native engine not built; run ./build_native.sh first")
        sys.exit(2)
    print("stability / boundary safety:")
    test_empty_index()
    test_reset_and_rebuild()
    test_long_queries()
    test_repeated_stable_results()
    test_docid_and_input_validation()
    test_k_boundaries()
    print("ALL STABILITY CHECKS PASSED")


if __name__ == "__main__":
    main()
