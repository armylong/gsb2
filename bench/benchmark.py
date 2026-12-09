"""End-to-end performance and memory benchmark.

Measures, for both engines:
  * index build time,
  * resident index footprint (native reports its compact-array size, the
    reference reports a recursive Python-object size),
  * total wall time for a few thousand mixed complex queries measured from
    the Python call site to the ranked result (true end-to-end),
  * the achieved speed-up.

Run:  python3 bench/benchmark.py
"""

from __future__ import annotations

import os
import resource
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastsearch import Engine, ReferenceEngine  # noqa: E402
from tests import corpus_gen  # noqa: E402


def peak_rss_mb() -> float:
    # ru_maxrss is reported in bytes on macOS and kilobytes on Linux.
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return rss / (1024.0 * 1024.0)
    return rss / 1024.0


def build(engine_cls, docs):
    eng = engine_cls()
    t0 = time.perf_counter()
    for docid, tokens in enumerate(docs):
        eng.add_doc(docid, tokens)
    eng.freeze()
    return eng, time.perf_counter() - t0


def time_queries(eng, queries):
    t0 = time.perf_counter()
    total_hits = 0
    for query, k in queries:
        total_hits += len(eng.search(query, k))
    elapsed = time.perf_counter() - t0
    return elapsed, total_hits


def main():
    doc_count = int(os.environ.get("BENCH_DOCS", "100000"))
    query_count = int(os.environ.get("BENCH_QUERIES", "3000"))
    vocab_size = int(os.environ.get("BENCH_VOCAB", "4000"))

    print(f"benchmark: {doc_count:,} docs, {query_count:,} queries, "
          f"vocab={vocab_size:,}")
    docs, vocab = corpus_gen.make_corpus(
        seed=123, doc_count=doc_count, vocab_size=vocab_size,
        min_len=10, max_len=120,
    )
    total_tokens = sum(len(d) for d in docs)
    print(f"total tokens: {total_tokens:,} "
          f"(avg {total_tokens / doc_count:.1f}/doc)")

    queries = corpus_gen.make_queries(seed=321, count=query_count,
                                      vocab=vocab, max_depth=3)
    queries += corpus_gen.make_edge_queries(vocab)

    # ------------------------------------------------------------ reference
    print("\n[1/2] pure-python reference engine ...")
    rss_before = peak_rss_mb()
    ref, ref_build = build(ReferenceEngine, docs)
    rss_after_ref = peak_rss_mb()
    ref_bytes = ref.index_bytes()
    ref_time, ref_hits = time_queries(ref, queries)
    print(f"  build:        {ref_build:8.3f} s")
    print(f"  index_bytes:  {ref_bytes / 1e6:8.1f} MB (python objects)")
    print(f"  query total:  {ref_time:8.3f} s "
          f"({ref_time / len(queries) * 1000:8.3f} ms/query)")
    print(f"  peak RSS:     {rss_after_ref:8.1f} MB "
          f"(+{rss_after_ref - rss_before:.1f})")

    # --------------------------------------------------------------- native
    print("\n[2/2] native engine ...")
    rss_before_nat = peak_rss_mb()
    nat, nat_build = build(Engine, docs)
    rss_after_nat = peak_rss_mb()
    nat_bytes = nat.index_bytes()
    nat_time, nat_hits = time_queries(nat, queries)
    print(f"  build:        {nat_build:8.3f} s "
          f"({ref_build / nat_build:6.1f}x faster)")
    print(f"  index_bytes:  {nat_bytes / 1e6:8.1f} MB (compact arrays)")
    print(f"  query total:  {nat_time:8.3f} s "
          f"({nat_time / len(queries) * 1000:8.3f} ms/query)")
    print(f"  peak RSS:     {rss_after_nat:8.1f} MB")

    # ------------------------------------------------------------- verdict
    speedup = ref_time / nat_time
    mem_ratio = ref_bytes / nat_bytes
    print("\n" + "=" * 64)
    print(f"query speed-up:        {speedup:8.1f}x  "
          f"(target >= 40x: {'PASS' if speedup >= 40 else 'FAIL'})")
    print(f"index size reduction:  {mem_ratio:8.1f}x smaller "
          f"({ref_bytes/1e6:.1f} MB -> {nat_bytes/1e6:.1f} MB)")
    print(f"build speed-up:        {ref_build / nat_build:8.1f}x")
    print(f"result count parity:   "
          f"{'PASS' if ref_hits == nat_hits else 'FAIL'} "
          f"({ref_hits} vs {nat_hits} hits)")
    print("=" * 64)


if __name__ == "__main__":
    main()
