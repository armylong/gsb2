"""graphcore -- native graph analysis core for large directed weighted graphs.

All heavy work happens in C++ (``src/graphcore.hpp``); Python only hands edge
data in and receives results. The graph is stored once in compressed sparse
row (CSR) form and every query reuses the same buffers, so nothing is
reallocated between queries.

Quick start::

    import graphcore

    g = graphcore.Graph(4, [(0, 1, 2.0), (1, 2, 1.0), (0, 2, 5.0)])
    g.shortest_paths(0)        # [0.0, 2.0, 3.0, inf]
    g.sccs()                   # [[0], [1], [2], [3]]
    g.critical_path()          # (5.0, [0, 2])

Semantics (identical to ``graphcore.reference``, the pure-Python oracle):

* distances of unreachable vertices are ``float('inf')``
* ``shortest_paths(sources)`` is a super-source query: every source starts at
  distance 0 and duplicate sources are harmless
* negative weights switch the kernel to Bellman-Ford; a negative cycle
  reachable from the queried sources raises ``ValueError``
* ``sccs()`` returns canonical components: ordered by their smallest member,
  members ascending
* ``critical_path()`` returns ``(length, path)`` for the longest weighted path
  of the graph and raises ``ValueError`` when the graph has a directed cycle
  (a self loop counts as a cycle)
* self loops, parallel edges and isolated vertices are preserved

Construction accepts an iterable of ``(u, v, w)`` triples. For bulk loading of
million-edge graphs, ``graphcore._native.build(n, u, v, w)`` takes three
parallel sequences (lists, tuples, ``array.array``, ...) and skips the per-edge
tuple creation entirely.
"""

from __future__ import annotations

import os
import sys

from ._graphcore import Graph
from . import _graphcore as _native
from .reference import ReferenceGraph, INF

__all__ = [
    "Graph",
    "ReferenceGraph",
    "analyze",
    "analyze_graph",
    "INF",
    "NEGATIVE_CYCLE_MSG",
    "NOT_ACYCLIC_MSG",
    "__version__",
]

__version__ = getattr(_native, "__version__", "1.0.0")

NEGATIVE_CYCLE_MSG = "graph contains a reachable negative cycle"
NOT_ACYCLIC_MSG = "critical path requires an acyclic graph"


def analyze(n, edges, sources):
    """Run the complete analysis on a graph in one call.

    ``edges`` is an iterable of ``(u, v, w)`` triples and ``sources`` an int or
    an iterable of ints. Returns::

        {
            "shortest_paths": [float, ...],   # super-source distances, inf if unreachable
            "components": [[int, ...], ...],  # canonical SCC list
            "critical_path": (float, [int, ...]) or None,  # None when the graph is cyclic
        }

    Raises ``ValueError`` for a reachable negative cycle or a malformed graph
    (out-of-range vertex, non-finite weight).
    """
    graph = Graph(n, edges)
    return analyze_graph(graph, sources)


def analyze_graph(graph, sources):
    """Same as :func:`analyze`, reusing an already built :class:`Graph`."""
    result = {"shortest_paths": graph.shortest_paths(sources)}
    result["components"] = graph.sccs()
    result["critical_path"] = graph.critical_path() if graph.is_dag() else None
    return result
