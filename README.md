# graphcore

Native graph analysis core for log-attribution call-graph analysis. It answers
three questions on a large directed weighted graph — multi-source shortest
paths, strongly connected components, and the critical (longest) path of the
acyclic graph — with results bit-for-bit identical to a pure-Python reference
and 30x+ faster end to end.

```python
import graphcore

g = graphcore.Graph(4, [(0, 1, 2.0), (1, 2, 1.0), (0, 2, 5.0)])
g.shortest_paths(0)      # [0.0, 2.0, 3.0, inf]
g.sccs()                 # [[0], [1], [2], [3]]
g.critical_path()        # (5.0, [0, 2])
```

## Build

No third-party dependency is needed. With a C++17 compiler:

```bash
python3 build.py          # in-place build of the extension
pip install .             # or install as a package (needs setuptools)
```

`graphcore/_graphcore*.so` is produced in place and imported by `graphcore`.

## API

| Call | Result |
| --- | --- |
| `Graph(n, edges)` | Build from an iterable of `(u, v, w)` triples |
| `graphcore._native.build(n, u, v, w)` | Bulk build from three parallel sequences (fastest for 1M edges) |
| `g.shortest_paths(sources)` | Super-source distances; every source starts at 0; `inf` if unreachable |
| `g.single_source_shortest_paths(s)` | Same kernel for one source |
| `g.batch_shortest_paths(sources)` | One distance list per source, computed in parallel |
| `g.sccs()` | Canonical components: ordered by smallest member, members ascending |
| `g.scc_count()`, `g.is_dag()` | Cheap cached predicates |
| `g.critical_path()` | `(length, path)` of the longest weighted path; `ValueError` if cyclic |
| `graphcore.analyze(n, edges, sources)` | All three analyses in one call |

Properties: `n`, `m`, `num_nodes`, `num_edges`, `has_negative_weights`,
`min_weight`.

### Semantics (shared with `graphcore.reference`)

* unreachable distance is `float('inf')`
* multi-source = super-source (all sources at distance 0, duplicates harmless)
* non-negative weights use Dijkstra; negative weights use Bellman-Ford and a
  negative cycle reachable from the queried sources raises `ValueError`
  (an unreachable negative cycle is not an error)
* self loops, parallel edges and isolated vertices are preserved
* `critical_path()` uses unit start values (longest path length ≥ 0, empty
  path when there are no vertices) and requires an acyclic graph; a self loop
  counts as a cycle
* out-of-range vertices and non-finite (NaN/inf) weights are rejected with
  `ValueError`; malformed triples with `TypeError`

## Equivalence and performance

`graphcore/reference.py` is the pure-Python oracle. The native kernels mirror
its exact operation order — same relaxation order, same heap tie-breaking,
same Bellman-Ford round count — so distance values are bitwise equal, not
merely close. `tests/test_equivalence.py` checks the two against each other
over hand-written edge cases (self loops, parallel edges, zero weights,
negative cycles, unreachable cycle components, long chains, disconnected
parts) and randomized graphs.

Measured on this machine (Apple M4, CPython 3.12) with a 100k-vertex /
~1M-edge layered graph (8 sources, full analysis = SSSP + SCC + critical path):

| | reference | native | speed-up |
| --- | --- | --- | --- |
| acyclic, total | ≈1.6 s | ≈0.02 s | ≈70x |
| cyclic, total | ≈2.8 s | ≈0.065 s | ≈42x |

Peak Python-visible memory drops by roughly an order of magnitude (the graph
lives in C++ vectors instead of per-vertex Python lists of tuples).

Reproduce:

```bash
python3 bench/bench_end_to_end.py            # default 100k / 1M
python3 bench/bench_end_to_end.py --quick    # 5k / 20k sanity run
```

## Tests

```bash
python3 -m unittest discover -s tests -v
```

`tests/test_equivalence.py` covers correctness/edge cases against the
reference, `tests/test_stress.py` covers repeated loading and querying
(no RSS growth), concurrent queries, in-place rebuilds, and a run under the
debug allocator (`PYTHONMALLOC=debug -X dev`) to catch buffer overruns.

## Layout

```
src/graphcore.hpp     CSR storage + kernels (Dijkstra, Bellman-Ford, Tarjan, Kahn/DP)
src/_graphcore.cpp    CPython module: parsing, marshalling, exception safety
graphcore/            Python package (Graph facade, pure-Python reference)
bench/                deterministic generators + end-to-end benchmark
tests/                equivalence and stress suites
```
