"""fastsearch: local high-performance boolean/phrase/BM25 retrieval.

Two engines share one query language and produce identical results:

* :class:`fastsearch.reference.ReferenceEngine` -- pure-Python specification
  implementation, used as the correctness oracle;
* :class:`fastsearch.Engine` -- the native C++ engine (built from
  ``_native.cpp``), used for production workloads.

Query nodes are plain tuples::

    ("term", "word")
    ("and", q1, q2, ...)
    ("or",  q1, q2, ...)
    ("not", q)
    ("phrase", "word1", "word2", ...)

``search(query, k)`` returns ``[(docid, score), ...]`` ranked by descending
BM25 score with ascending docid as the deterministic tie-breaker.
"""

from .reference import B, K1, ReferenceEngine
from .query import (
    and_q,
    not_q,
    or_q,
    phrase,
    term,
)

try:
    from . import _native  # type: ignore[attr-defined]

    Engine = _native.Engine
    NATIVE_AVAILABLE = True
except ImportError:  # pragma: no cover - exercised only before build
    _native = None
    Engine = None
    NATIVE_AVAILABLE = False

__all__ = [
    "Engine",
    "NATIVE_AVAILABLE",
    "ReferenceEngine",
    "K1",
    "B",
    "term",
    "and_q",
    "or_q",
    "not_q",
    "phrase",
]
