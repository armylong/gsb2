"""Pure-Python reference implementation -- the correctness oracle.

Every result produced by the native core must agree with this module exactly:

* unreachable distances are ``float('inf')``
* multi-source shortest paths use super-source semantics (all sources start at
  distance 0); a negative cycle reachable from the sources raises ``ValueError``
* non-negative weights use Dijkstra, otherwise Bellman-Ford
* components are canonical: ordered by their smallest member, members ascending
* the critical path is the longest weighted path of the acyclic graph; a
  directed cycle (a self loop included) raises ``ValueError``

Self loops, parallel edges and isolated vertices are preserved verbatim.

The algorithms below are written so that the native kernels can mirror their
exact operation order (same relaxation order, same heap tie-breaking, same
round count). That operation order, not just the mathematical result, is what
keeps floating-point distances bitwise equal.
"""

from __future__ import annotations

import heapq
import math
import numbers
import operator

INF = float("inf")

NEGATIVE_CYCLE_MSG = "graph contains a reachable negative cycle"
NOT_ACYCLIC_MSG = "critical path requires an acyclic graph"
BAD_VERTEX_MSG = "vertex index out of range for graph"
NON_FINITE_WEIGHT_MSG = "edge weight must be finite"
BAD_N_MSG = "n must be a non-negative integer"


def _as_vertex(value):
    if isinstance(value, bool):
        return int(value)
    try:
        return operator.index(value)
    except TypeError:
        raise TypeError(f"vertex index must be an integer, got {type(value).__name__}") from None


def _as_weight(value):
    if isinstance(value, bool):
        return float(value)
    if not isinstance(value, numbers.Real):
        raise TypeError(f"edge weight must be a real number, got {type(value).__name__}")
    w = float(value)
    if not math.isfinite(w):
        raise ValueError(NON_FINITE_WEIGHT_MSG)
    return w


class ReferenceGraph:
    """Adjacency-list graph used as the correctness oracle."""

    def __init__(self, n, edges):
        if isinstance(n, bool) or not isinstance(n, int):
            raise TypeError("n must be an integer")
        if n < 0:
            raise ValueError(BAD_N_MSG)
        self.n = n
        self.adj = [[] for _ in range(n)]
        self._add_edges(edges)
        self.m = sum(len(a) for a in self.adj)
        self._min_weight = INF if self.m == 0 else min(w for a in self.adj for _, w in a)
        self._has_negative = any(w < 0.0 for a in self.adj for _, w in a)
        self._dag = self._compute_dag()

    # -- construction -----------------------------------------------------
    def _add_edges(self, edges):
        for item in edges:
            try:
                u, v, w = item
            except (TypeError, ValueError):
                raise TypeError("each edge must be a (u, v, w) triple") from None
            u = _as_vertex(u)
            v = _as_vertex(v)
            if not (0 <= u < self.n) or not (0 <= v < self.n):
                raise ValueError(BAD_VERTEX_MSG)
            w = _as_weight(w)
            self.adj[u].append((v, w))

    # -- helpers ----------------------------------------------------------
    @property
    def num_nodes(self):
        return self.n

    @property
    def num_edges(self):
        return self.m

    @property
    def has_negative_weights(self):
        return self._has_negative

    @property
    def min_weight(self):
        return self._min_weight

    def is_dag(self):
        return self._dag

    def scc_count(self):
        return len(self.strongly_connected_components())

    def _check_sources(self, sources):
        if isinstance(sources, (int, bool)):
            sources = [sources]
        srcs = []
        for s in sources:
            s = _as_vertex(s)
            if not (0 <= s < self.n):
                raise ValueError(BAD_VERTEX_MSG)
            srcs.append(s)
        return srcs

    def _topo_order(self):
        indeg = [0] * self.n
        for a in self.adj:
            for v, _ in a:
                indeg[v] += 1
        order = []
        ready = [v for v in range(self.n) if indeg[v] == 0]
        heapq.heapify(ready)
        while ready:
            v = heapq.heappop(ready)
            order.append(v)
            for to, _ in self.adj[v]:
                indeg[to] -= 1
                if indeg[to] == 0:
                    heapq.heappush(ready, to)
        return order

    def _compute_dag(self):
        return len(self._topo_order()) == self.n

    # -- shortest paths ---------------------------------------------------
    def shortest_paths(self, sources):
        """Super-source shortest paths from ``sources``."""
        srcs = self._check_sources(sources)
        if self._has_negative:
            return self._bellman_ford(srcs)
        return self._dijkstra(srcs)

    def single_source_shortest_paths(self, source):
        return self.shortest_paths([source])

    def batch_shortest_paths(self, sources):
        return [self.shortest_paths([s]) for s in sources]

    def _dijkstra(self, srcs):
        dist = [INF] * self.n
        heap = []
        for s in srcs:
            dist[s] = 0.0
            heapq.heappush(heap, (0.0, s))
        while heap:
            d, v = heapq.heappop(heap)
            if d != dist[v]:
                continue  # stale entry: distance improved after the push
            for to, w in self.adj[v]:
                nd = d + w
                if nd < dist[to]:
                    dist[to] = nd
                    heapq.heappush(heap, (nd, to))
        return dist

    def _bellman_ford(self, srcs):
        dist = [INF] * self.n
        for s in srcs:
            dist[s] = 0.0
        for _ in range(self.n - 1):
            changed = False
            for v in range(self.n):
                dv = dist[v]
                if dv == INF:
                    continue
                for to, w in self.adj[v]:
                    nd = dv + w
                    if nd < dist[to]:
                        dist[to] = nd
                        changed = True
            if not changed:
                break
        for v in range(self.n):
            dv = dist[v]
            if dv == INF:
                continue
            for to, w in self.adj[v]:
                if dv + w < dist[to]:
                    raise ValueError(NEGATIVE_CYCLE_MSG)
        return dist

    # -- strongly connected components -----------------------------------
    def strongly_connected_components(self):
        self._ensure_scc()
        return [list(comp) for comp in self._sccs]

    sccs = strongly_connected_components

    def _ensure_scc(self):
        if getattr(self, "_sccs", None) is not None:
            return
        n = self.n
        index = [None] * n
        low = [0] * n
        onstack = [False] * n
        stk = []
        comps = []
        timer = 0
        for root in range(n):
            if index[root] is not None:
                continue
            index[root] = low[root] = timer
            timer += 1
            onstack[root] = True
            stk.append(root)
            path = [root]
            cursors = [0]
            while path:
                v = path[-1]
                i = cursors[-1]
                if i < len(self.adj[v]):
                    cursors[-1] = i + 1
                    w = self.adj[v][i][0]
                    if index[w] is None:
                        index[w] = low[w] = timer
                        timer += 1
                        onstack[w] = True
                        stk.append(w)
                        path.append(w)
                        cursors.append(0)
                    elif onstack[w] and index[w] < low[v]:
                        low[v] = index[w]
                else:
                    if low[v] == index[v]:
                        comp = []
                        while True:
                            x = stk.pop()
                            onstack[x] = False
                            comp.append(x)
                            if x == v:
                                break
                        comps.append(comp)
                    path.pop()
                    cursors.pop()
                    if path:
                        p = path[-1]
                        if low[v] < low[p]:
                            low[p] = low[v]
        comps = [sorted(c) for c in comps]
        comps.sort(key=lambda c: c[0])
        self._sccs = comps

    # -- critical path ----------------------------------------------------
    def critical_path(self):
        if not self._dag:
            raise ValueError(NOT_ACYCLIC_MSG)
        n = self.n
        order = self._topo_order()
        dist = [0.0] * n
        pred = [None] * n
        for v in order:
            dv = dist[v]
            for to, w in self.adj[v]:
                nd = dv + w
                if nd > dist[to]:
                    dist[to] = nd
                    pred[to] = v
        best = 0.0
        sink = None
        for v in range(n):
            if dist[v] > best or sink is None:
                best = dist[v]
                sink = v
        if sink is None:
            return 0.0, []
        path = []
        cur = sink
        while cur is not None:
            path.append(cur)
            cur = pred[cur]
        path.reverse()
        return best, path


def analyze(n, edges, sources, *, reference_cls=ReferenceGraph):
    """Run the full analysis the way the native ``analyze`` helper does."""
    g = reference_cls(n, edges)
    return {
        "shortest_paths": g.shortest_paths(sources),
        "components": g.strongly_connected_components(),
        "critical_path": g.critical_path() if g.is_dag() else None,
    }
