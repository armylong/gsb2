"""Pure-Python reference retrieval engine.

This module is the *specification* of the retrieval semantics. The native
engine (``fastsearch._native``) must reproduce its results bit-for-bit on
document ids/order and within a floating-point tolerance on scores.

Query language (nested tuples/lists, every node is a plain tuple)
-----------------------------------------------------------------
- ``("term", word)``                 single term
- ``("and", q1, q2, ...)``           conjunction (intersection)
- ``("or",  q1, q2, ...)``           disjunction (union)
- ``("not", q)``                     set complement over the whole corpus
- ``("phrase", word1, word2, ...)``  ordered, adjacent phrase match

Semantics
---------
* Boolean operators operate on *sets of document ids*. ``not`` is the
  complement over every document ever added to the index, so pure-exclusion
  queries (``("not", ("term", "x"))``) are legal and return the rest of the
  corpus.
* A phrase matches a document when its terms occur consecutively in order at
  least once. A one-word phrase is equivalent to a term.
* Matching and scoring are separate. BM25 scores use the distinct terms of
  the *positive* query leaves (term / phrase leaves that are reached through
  an even number of ``not`` nodes); excluded terms never contribute scores.
* Ranking is ``(-score, docid)`` ascending, i.e. higher score first and the
  smaller docid first on exact ties, which makes results fully deterministic.

BM25 (the standard rank-1 variant, Lucene conventions)
------------------------------------------------------
For query term ``t`` and document ``d`` of length ``|d|``::

    idf(t) = ln(1 + (N - n(t) + 0.5) / (n(t) + 0.5))      # always > 0
    score(d) = sum_t idf(t) * (tf * (k1 + 1))
                       / (tf + k1 * (1 - b + b * |d| / avgdl))

with ``k1 = 1.2``, ``b = 0.75``. ``tf`` is the raw term frequency in ``d``.
Scores are summed over the distinct positive terms sorted by term text so
that every implementation performs the additions in the same order.
"""

from __future__ import annotations

import math
from typing import Iterable, List, Sequence, Tuple

K1 = 1.2
B = 0.75

Query = tuple


class ReferenceEngine:
    """Straightforward, deliberately unoptimised reference implementation."""

    def __init__(self, k1: float = K1, b: float = B):
        self.k1 = float(k1)
        self.b = float(b)
        # tokenised documents, indexed by *position* == docid (0-based)
        self._docs: List[List[str]] = []
        # term -> {docid: term frequency}
        self._tf: dict[str, dict[int, int]] = {}
        # term -> {docid: [token positions]}
        self._pos: dict[str, dict[int, List[int]]] = {}
        self._total_len = 0
        self._frozen = False

    # ------------------------------------------------------------------ build
    def add_doc(self, docid: int, tokens: Iterable[str]) -> None:
        """Add one document. ``docid`` must be the next sequential id."""
        tokens = list(tokens)
        if docid != len(self._docs):
            raise ValueError(
                f"docid must be sequential: expected {len(self._docs)}, got {docid}"
            )
        self._docs.append(tokens)
        self._total_len += len(tokens)
        local_tf: dict[str, int] = {}
        for position, tok in enumerate(tokens):
            local_tf[tok] = local_tf.get(tok, 0) + 1
            self._pos.setdefault(tok, {}).setdefault(docid, []).append(position)
        for tok, freq in local_tf.items():
            self._tf.setdefault(tok, {})[docid] = freq
        self._frozen = False

    def freeze(self) -> None:
        """Finish indexing. Idempotent. Queries work without it as well."""
        self._frozen = True

    def reset(self) -> None:
        """Drop every document and all index data."""
        self._docs.clear()
        self._tf.clear()
        self._pos.clear()
        self._total_len = 0
        self._frozen = False

    # ------------------------------------------------------------------ stats
    @property
    def doc_count(self) -> int:
        return len(self._docs)

    def index_bytes(self) -> int:
        """Rough resident size of the index structures, in bytes."""
        import sys

        seen: set[int] = set()

        def size(obj) -> int:
            oid = id(obj)
            if oid in seen:
                return 0
            seen.add(oid)
            total = sys.getsizeof(obj)
            if isinstance(obj, dict):
                for k, v in obj.items():
                    total += size(k) + size(v)
            elif isinstance(obj, (list, tuple, set)):
                for v in obj:
                    total += size(v)
            return total

        return size(self._tf) + size(self._pos) + size(self._docs)

    # ------------------------------------------------------------- query plan
    def _match(self, query: Query, negated: bool) -> set[int]:
        """Return the matching docid set for ``query``.

        ``negated`` flips when descending into a ``not`` node; the node
        itself returns the complement, which keeps pure-exclusion queries
        well defined.
        """
        kind = query[0]
        if kind == "term":
            docs = set(self._tf.get(query[1], ()))
            return self._all_ids() - docs if negated else docs
        if kind == "and":
            result = None
            for child in query[1:]:
                part = self._match(child, negated)
                result = part if result is None else (result & part)
            return result if result is not None else set()
        if kind == "or":
            result: set[int] = set()
            for child in query[1:]:
                result |= self._match(child, negated)
            return result
        if kind == "not":
            if len(query) != 2:
                raise ValueError("not node takes exactly one child")
            return self._match(query[1], not negated)
        if kind == "phrase":
            docs = self._match_phrase(query[1:])
            return self._all_ids() - docs if negated else docs
        raise ValueError(f"unknown query kind: {kind!r}")

    def _all_ids(self) -> set[int]:
        return set(range(len(self._docs)))

    def _match_phrase(self, words: Sequence[str]) -> set[int]:
        if not words:
            return set()
        if len(words) == 1:
            return set(self._tf.get(words[0], ()))
        # anchor on the rarest term to keep candidate documents small
        anchor = min(
            range(len(words)),
            key=lambda i: len(self._pos.get(words[i], {})),
        )
        anchor_postings = self._pos.get(words[anchor], {})
        matched: set[int] = set()
        for docid, anchor_positions in anchor_postings.items():
            for pos in anchor_positions:
                start = pos - anchor
                if start < 0:
                    continue
                ok = True
                for j, word in enumerate(words):
                    plist = self._pos.get(word, {}).get(docid)
                    if not plist:
                        ok = False
                        break
                    expected = start + j
                    # postings position lists are sorted -> binary search
                    if not _bin_search(plist, expected):
                        ok = False
                        break
                if ok:
                    matched.add(docid)
                    break
        return matched

    def _positive_terms(self, query: Query, negated: bool) -> set[str]:
        """Distinct scoring terms reachable through an even number of nots."""
        kind = query[0]
        if kind == "term":
            return set() if negated else {query[1]}
        if kind in ("and", "or"):
            out: set[str] = set()
            for child in query[1:]:
                out |= self._positive_terms(child, negated)
            return out
        if kind == "not":
            return self._positive_terms(query[1], not negated)
        if kind == "phrase":
            return set() if negated else set(query[1:])
        raise ValueError(f"unknown query kind: {kind!r}")

    # ----------------------------------------------------------------- search
    def search(self, query: Query, k: int = 10) -> List[Tuple[int, float]]:
        if k <= 0:
            return []
        n = len(self._docs)
        if n == 0:
            return []
        candidates = self._match(query, False)
        if not candidates:
            return []
        avgdl = self._total_len / n
        terms = sorted(self._positive_terms(query, False))
        scored: List[Tuple[int, float]] = []
        for docid in candidates:
            score = 0.0
            doc_len = len(self._docs[docid])
            norm = 1.0 - self.b + self.b * (doc_len / avgdl)
            for term in terms:
                postings = self._tf.get(term)
                if postings is None or docid not in postings:
                    continue
                df = len(postings)
                tf = postings[docid]
                idf = math.log(1.0 + (n - df + 0.5) / (df + 0.5))
                denom = tf + self.k1 * norm
                score += idf * (tf * (self.k1 + 1.0)) / denom
            scored.append((docid, score))
        # (-score, docid): higher score wins, smaller docid breaks exact ties
        scored.sort(key=lambda item: (-item[1], item[0]))
        return scored[:k]


def _bin_search(sorted_list: Sequence[int], target: int) -> bool:
    lo, hi = 0, len(sorted_list)
    while lo < hi:
        mid = (lo + hi) // 2
        value = sorted_list[mid]
        if value == target:
            return True
        if value < target:
            lo = mid + 1
        else:
            hi = mid
    return False
