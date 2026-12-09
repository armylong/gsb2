"""Deterministic synthetic corpora and query generators.

Both the reference and native engines are fed exactly the same documents and
queries, so any semantic divergence shows up as a mismatch. The generators
deliberately cover the hard cases called out in the requirements:

* high-frequency term intersections (a small stopword-like vocabulary),
* extremely rare / absent terms,
* empty result sets,
* pure-exclusion (only ``not``) queries,
* phrase and proximity matching with repeated words,
* many exact-score ties (uniform short documents),
* deeply nested boolean trees.
"""

from __future__ import annotations

import random
from typing import List, Sequence, Tuple

from fastsearch.query import and_q, not_q, or_q, phrase, term


def make_corpus(
    seed: int,
    doc_count: int,
    vocab_size: int = 400,
    min_len: int = 5,
    max_len: int = 60,
) -> List[List[str]]:
    """Zipf-flavoured token stream: a few common words, a long rare tail."""
    rng = random.Random(seed)
    vocab = [f"w{i:04d}" for i in range(vocab_size)]
    # Skewed per-word weights to create both hot and cold terms.
    weights = [1.0 / (i + 1) ** 1.5 for i in range(vocab_size)]
    docs: List[List[str]] = []
    for _ in range(doc_count):
        length = rng.randint(min_len, max_len)
        tokens = rng.choices(vocab, weights=weights, k=length)
        docs.append(list(tokens))
    return docs, vocab


def make_uniform_corpus(
    seed: int, doc_count: int, vocab: Sequence[str], length: int = 8
) -> List[List[str]]:
    """Same-length documents over a tiny vocabulary -> many score ties."""
    rng = random.Random(seed + 777)
    return [rng.choices(list(vocab), k=length) for _ in range(doc_count)]


def _pick_word(rng: random.Random, vocab: Sequence[str], rare: bool) -> str:
    if rare:
        # Tail of the vocabulary, most of these occur in few documents.
        return vocab[rng.randint(len(vocab) * 3 // 4, len(vocab) - 1)]
    # Head of the vocabulary, present in a large fraction of documents.
    return vocab[rng.randint(0, max(0, len(vocab) // 20))]


def make_queries(
    seed: int,
    count: int,
    vocab: Sequence[str],
    max_depth: int = 3,
) -> List[Tuple[tuple, int]]:
    """Return a list of (query, k) pairs spanning every query shape."""
    rng = random.Random(seed)
    queries: List[Tuple[tuple, int]] = []

    def leaf(allow_phrase: bool = True) -> tuple:
        roll = rng.random()
        if allow_phrase and roll < 0.30:
            plen = rng.randint(2, 4)
            return phrase(*[_pick_word(rng, vocab, rng.random() < 0.3)
                            for _ in range(plen)])
        rare = rng.random() < 0.35
        return term(_pick_word(rng, vocab, rare))

    def build(depth: int) -> tuple:
        if depth <= 0 or rng.random() < 0.35:
            return leaf()
        choice = rng.random()
        if choice < 0.35:
            n = rng.randint(2, 4)
            return and_q(*[build(depth - 1) for _ in range(n)])
        if choice < 0.70:
            n = rng.randint(2, 4)
            return or_q(*[build(depth - 1) for _ in range(n)])
        return not_q(build(depth - 1))

    for i in range(count):
        q = build(max_depth)
        k = rng.choice([1, 3, 5, 10, 25, 100])
        queries.append((q, k))
    return queries


def make_edge_queries(vocab: Sequence[str]) -> List[Tuple[tuple, int]]:
    """Hand-built boundary cases that random generation would rarely hit."""
    common = vocab[0]
    second = vocab[1]
    absent = "definitely_not_in_corpus_xyz"
    return [
        # Empty results: missing term, impossible conjunction, impossible phrase.
        (term(absent), 10),
        (and_q(term(common), term(absent)), 10),
        (phrase(absent, common), 10),
        (and_q(term(absent), term("also_missing_abc")), 10),
        # Pure-exclusion queries over the whole corpus.
        (not_q(term(common)), 10),
        (not_q(term(absent)), 10),  # excludes nothing -> every document
        (not_q(phrase(common, second)), 5),
        (not_q(and_q(term(common), term(second))), 20),
        # Double negation cancels out.
        (not_q(not_q(term(common))), 10),
        # Nested not inside and/or flips polarity of the subtree.
        (and_q(term(common), not_q(term(second))), 10),
        (or_q(not_q(term(common)), term(absent)), 10),
        # Phrases with a repeated word.
        (phrase(common, common), 10),
        (phrase(common, common, second), 10),
        # Single-word phrase is a term.
        (phrase(common), 10),
        # k larger than the number of matching documents.
        (term(common), 10_000),
        (not_q(term(absent)), 10_000),
        # k == 1 exercises the heap top-1 path.
        (term(common), 1),
    ]
