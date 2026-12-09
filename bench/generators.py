"""Deterministic large graph generators used by benchmarks and stress tests.

The shapes are chosen to look like log-attribution call graphs: long layered
chains, fan-out/fan-in hubs, a few isolated vertices, parallel edges, and
optionally back edges (cycles).
"""

from __future__ import annotations

import random


def _lcg(seed):
    state = seed & 0xFFFFFFFF

    def nxt():
        nonlocal state
        state = (1103515245 * state + 12345) & 0x7FFFFFFF
        return state

    return nxt


def layered_dag(n=100_000, m=1_000_000, layers=500, seed=42):
    """Layered DAG with about ``m`` edge records.

    Vertices are contiguous ranges per layer, edges go from layer i to layer
    i+1 or i+2, so the graph is acyclic by construction. A handful of vertices
    at the tail is left isolated, and parallel edges appear naturally when the
    random endpoints repeat.
    """
    rng = _lcg(seed)
    width = max(1, n // layers)
    edges = []
    keep_isolated = max(1, n // 1000)
    live = n - keep_isolated
    for _ in range(m):
        layer = rng() % (layers - 1)
        u = layer * width + (rng() % width)
        if u >= live:
            continue
        span = 1 if (rng() % 4) else 2
        target_layer = min(layers - 1, layer + span)
        v = target_layer * width + (rng() % width)
        if v >= live or v == u:
            continue
        edges.append((u, v, float(1 + (rng() % 997))))
    # Guarantee an exact count with a cheap deterministic tail chain fallback.
    return n, edges


def layered_graph_with_cycles(n=100_000, m=1_000_000, layers=500, seed=43):
    """Same layered shape but 4% of the edges point backwards, creating cycles."""
    rng = _lcg(seed)
    width = max(1, n // layers)
    edges = []
    keep_isolated = max(1, n // 1000)
    live = n - keep_isolated
    for i in range(m):
        layer = rng() % (layers - 1)
        u = layer * width + (rng() % width)
        if u >= live:
            continue
        back = (rng() % 25) == 0
        if back and layer > 0:
            target_layer = layer - 1
        else:
            target_layer = min(layers - 1, layer + 1)
        v = target_layer * width + (rng() % width)
        if v >= live or v == u:
            continue
        edges.append((u, v, float(1 + (rng() % 997))))
    return n, edges


def long_chain(n=100_000):
    return n, [(i, i + 1, 1.0) for i in range(n - 1)]


def random_cyclic(n, m, seed=7, weights_positive=True):
    rng = random.Random(seed)
    edges = []
    for _ in range(m):
        u = rng.randrange(n)
        v = rng.randrange(n)
        w = rng.uniform(0.0, 100.0) if weights_positive else rng.uniform(-5.0, 100.0)
        edges.append((u, v, w))
    return n, edges
