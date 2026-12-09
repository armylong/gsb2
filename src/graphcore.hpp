// graphcore.hpp -- native graph analysis core
//
// Primitives over a directed weighted graph stored in compressed sparse row
// (CSR) form:
//   1. shortest paths (Dijkstra / Bellman-Ford, single or multi source)
//   2. strongly connected components (iterative Tarjan)
//   3. critical path (longest weighted path) on an acyclic graph (Kahn + DP)
//
// The semantics mirror graphcore/reference.py (pure Python), which is the
// correctness oracle:
//   * unreachable vertices have distance +inf
//   * multi-source queries use super-source semantics (every source starts at
//     0); duplicate sources are harmless
//   * negative weights switch the shortest-path kernel to Bellman-Ford; a
//     negative cycle reachable from the sources raises ValueError
//   * SCCs are canonical: ordered by their smallest member, members ascending
//   * critical path raises ValueError when the graph contains a directed cycle
//     (a self loop counts as a cycle)
//   * zero-weight edges are preserved; parallel edges are all kept
//
// All query state is owned by GraphData so repeated queries reuse allocations
// and never retain pointers into caller-owned buffers.
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <functional>
#include <limits>
#include <queue>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace gc {

constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr uint32_t kNil = std::numeric_limits<uint32_t>::max();

struct Edge {
    uint32_t u;
    uint32_t v;
    double w;
};

// Compressed sparse row adjacency. off has n+1 entries, dst/w have m entries.
// Within one source vertex, edges keep their input order, which the Bellman-
// Ford kernel relies on for bitwise-identical floating-point results.
struct CSR {
    uint32_t n = 0;
    uint64_t m = 0;
    std::vector<uint64_t> off;   // n + 1
    std::vector<uint32_t> dst;   // m
    std::vector<double> w;       // m

    // Build from an Edge vector by splitting into the three parallel views.
    // Every caller already holds a flat vector, so this is only a convenience
    // overload (it does not allocate a second copy of the edges).
    void build(uint32_t nodes, const std::vector<Edge> &edges) {
        std::vector<uint32_t> us(edges.size());
        std::vector<uint32_t> vs(edges.size());
        std::vector<double> ws(edges.size());
        for (size_t i = 0; i < edges.size(); ++i) {
            us[i] = edges[i].u;
            vs[i] = edges[i].v;
            ws[i] = edges[i].w;
        }
        build(nodes, us.data(), vs.data(), ws.data(), edges.size());
    }

    // Bulk construction straight from parallel arrays.
    void build(uint32_t nodes, const uint32_t *us, const uint32_t *vs,
               const double *ws, uint64_t count) {
        n = nodes;
        m = count;
        off.assign(static_cast<size_t>(n) + 1, 0);
        dst.resize(m);
        w.resize(m);
        std::vector<uint32_t> deg(n, 0);
        for (uint64_t i = 0; i < count; ++i) ++deg[us[i]];
        uint64_t acc = 0;
        for (uint32_t v = 0; v < n; ++v) {
            off[v] = acc;
            acc += deg[v];
        }
        off[n] = acc;
        std::vector<uint64_t> cursor(off.begin(), off.end() - 1);
        for (uint64_t i = 0; i < count; ++i) {
            const uint64_t p = cursor[us[i]]++;
            dst[p] = vs[i];
            w[p] = ws[i];
        }
    }

};

// Deterministic binary min-heap. Each entry freezes its distance at push time:
// the heap property must not depend on a live array, otherwise decreasing a
// key of an entry already inside the heap would silently break the ordering.
// Ties are broken by ascending vertex id, reproducing the (distance, vertex)
// ordering of Python's heapq.
class MinHeap {
public:
    struct Entry {
        double key;
        uint32_t v;
    };

    void clear() { items_.clear(); }
    bool empty() const { return items_.empty(); }
    size_t size() const { return items_.size(); }
    void reserve(size_t cap) { items_.reserve(cap); }

    struct Greater {
        bool operator()(const Entry &a, const Entry &b) const {
            if (a.key != b.key) return a.key > b.key;
            return a.v > b.v;
        }
    };

    void push(double key, uint32_t v) {
        items_.push_back(Entry{key, v});
        std::push_heap(items_.begin(), items_.end(), Greater{});
    }
    Entry pop() {
        std::pop_heap(items_.begin(), items_.end(), Greater{});
        const Entry e{items_.back()};
        items_.pop_back();
        return e;
    }

private:
    std::vector<Entry> items_;
};

// Per-thread workspace for repeated shortest-path queries. A run tag per
// vertex avoids clearing the n-sized distance array between runs; only the
// vertices touched by a run carry tag == run.
struct DijkstraScratch {
    std::vector<double> dist;    // n
    std::vector<uint32_t> tag;   // n; settled entries carry the top bit
    MinHeap heap;
    uint32_t run = 0;

    void init(uint32_t n) {
        if (dist.size() != n) {
            dist.assign(n, kInf);
            tag.assign(n, 0);
            run = 0;
        }
    }
};

// Dijkstra with multiple sources (super-source). Requires weight >= 0.
// `out` receives n distances; unreachable vertices get +inf.
inline void dijkstra_multi(const CSR &g, const uint32_t *srcs, size_t nsrcs,
                           double *out, DijkstraScratch &sc) {
    sc.run += 1;
    if (sc.run == 0x7fffffffu) {
        std::fill(sc.tag.begin(), sc.tag.end(), 0u);
        sc.run = 1;
    }
    const uint32_t run = sc.run;
    constexpr uint32_t kSettled = 0x80000000u;
    double *dist = sc.dist.data();
    uint32_t *tag = sc.tag.data();
    sc.heap.clear();
    for (size_t i = 0; i < nsrcs; ++i) {
        const uint32_t s = srcs[i];
        if (tag[s] == run) continue;  // duplicate source
        dist[s] = 0.0;
        tag[s] = run;
        sc.heap.push(0.0, s);
    }
    while (!sc.heap.empty()) {
        const MinHeap::Entry top = sc.heap.pop();
        const uint32_t v = top.v;
        if (tag[v] != run) continue;  // stale entry (settled or improved)
        tag[v] = run | kSettled;
        const double dv = dist[v];
        const uint64_t end = g.off[v + 1];
        for (uint64_t e = g.off[v]; e < end; ++e) {
            const uint32_t to = g.dst[e];
            if (tag[to] == (run | kSettled)) continue;
            const double nd = dv + g.w[e];
            if (tag[to] == run && nd >= dist[to]) continue;
            dist[to] = nd;
            tag[to] = run;
            sc.heap.push(nd, to);
        }
    }
    for (uint32_t v = 0; v < g.n; ++v) {
        out[v] = (tag[v] == (run | kSettled)) ? dist[v] : kInf;
    }
}

// Bellman-Ford with super-source semantics, scheduled exactly like the
// reference: n-1 in-place passes, vertices in ascending id order, adjacency in
// input order. Returns false when a negative cycle is reachable (the caller
// converts that into ValueError).
inline bool bellman_ford_multi(const CSR &g, const uint32_t *srcs, size_t nsrcs,
                               double *out) {
    const uint32_t n = g.n;
    for (uint32_t v = 0; v < n; ++v) out[v] = kInf;
    for (size_t i = 0; i < nsrcs; ++i) out[srcs[i]] = 0.0;
    bool changed = true;
    for (uint32_t round = 1; round < n && changed; ++round) {
        changed = false;
        for (uint32_t v = 0; v < n; ++v) {
            const double dv = out[v];
            if (dv == kInf) continue;
            const uint64_t end = g.off[v + 1];
            for (uint64_t e = g.off[v]; e < end; ++e) {
                const uint32_t to = g.dst[e];
                const double nd = dv + g.w[e];
                if (nd < out[to]) {
                    out[to] = nd;
                    changed = true;
                }
            }
        }
    }
    for (uint32_t v = 0; v < n; ++v) {
        const double dv = out[v];
        if (dv == kInf) continue;
        const uint64_t end = g.off[v + 1];
        for (uint64_t e = g.off[v]; e < end; ++e) {
            if (dv + g.w[e] < out[g.dst[e]]) return false;
        }
    }
    return true;
}

// Single topological pass for shortest paths on a DAG (negative weights are
// fine here; a DAG has no negative cycle). Computes the same path-sum minima
// as Bellman-Ford, in O(n + m).
inline void dag_shortest_multi(const CSR &g, const std::vector<uint32_t> &topo,
                               const uint32_t *srcs, size_t nsrcs, double *out) {
    for (uint32_t v = 0; v < g.n; ++v) out[v] = kInf;
    for (size_t i = 0; i < nsrcs; ++i) out[srcs[i]] = 0.0;
    for (size_t idx = 0; idx < topo.size(); ++idx) {
        const uint32_t v = topo[idx];
        const double dv = out[v];
        if (dv == kInf) continue;
        const uint64_t end = g.off[v + 1];
        for (uint64_t e = g.off[v]; e < end; ++e) {
            const uint32_t to = g.dst[e];
            const double nd = dv + g.w[e];
            if (nd < out[to]) out[to] = nd;
        }
    }
}

// Iterative Tarjan SCC. Explicit DFS stack: no recursion depth risk on
// 100k-long chains.
struct Tarjan {
    std::vector<uint32_t> index;    // kNil = unvisited
    std::vector<uint32_t> low;
    std::vector<uint8_t> onstack;
    std::vector<uint32_t> stk;      // Tarjan stack
    std::vector<uint32_t> comp;

    void run(const CSR &g) {
        const uint32_t n = g.n;
        index.assign(n, kNil);
        low.assign(n, 0);
        onstack.assign(n, 0);
        comp.assign(n, 0);
        stk.clear();
        std::vector<uint32_t> path;
        std::vector<uint64_t> cursors;
        stk.reserve(n);
        path.reserve(n);
        cursors.reserve(n);
        uint32_t timer = 0;
        uint32_t ncomp = 0;
        for (uint32_t root = 0; root < n; ++root) {
            if (index[root] != kNil) continue;
            index[root] = low[root] = timer++;
            onstack[root] = 1;
            stk.push_back(root);
            path.push_back(root);
            cursors.push_back(g.off[root]);
            while (!path.empty()) {
                const uint32_t v = path.back();
                uint64_t &e = cursors.back();
                if (e < g.off[v + 1]) {
                    const uint32_t w = g.dst[e++];
                    if (index[w] == kNil) {
                        index[w] = low[w] = timer++;
                        onstack[w] = 1;
                        stk.push_back(w);
                        path.push_back(w);
                        cursors.push_back(g.off[w]);
                    } else if (onstack[w] && index[w] < low[v]) {
                        low[v] = index[w];
                    }
                } else {
                    if (low[v] == index[v]) {
                        while (true) {
                            const uint32_t x = stk.back();
                            stk.pop_back();
                            onstack[x] = 0;
                            comp[x] = ncomp;
                            if (x == v) break;
                        }
                        ++ncomp;
                    }
                    path.pop_back();
                    cursors.pop_back();
                    if (!path.empty()) {
                        const uint32_t p = path.back();
                        if (low[v] < low[p]) low[p] = low[v];
                    }
                }
            }
        }
        ncomp_ = ncomp;
        // Release traversal scratch; only comp ids are observable.
        index.clear();
        low.clear();
        onstack.clear();
        stk.clear();
        std::vector<uint32_t>().swap(path);
        std::vector<uint64_t>().swap(cursors);
    }

    uint32_t ncomp() const { return ncomp_; }

private:
    uint32_t ncomp_ = 0;
};

// Kahn topological order with a min-heap on ready vertices (ties by ascending
// id), mirroring heapq-based Kahn in reference.py.
// Returns false when the graph contains a directed cycle; `order` then holds
// the acyclic prefix only.
inline bool topo_order(const CSR &g, std::vector<uint32_t> &order) {
    const uint32_t n = g.n;
    std::vector<uint32_t> indeg(n, 0);
    for (uint32_t v = 0; v < n; ++v) {
        const uint64_t end = g.off[v + 1];
        for (uint64_t e = g.off[v]; e < end; ++e) ++indeg[g.dst[e]];
    }
    order.clear();
    order.reserve(n);
    std::priority_queue<uint32_t, std::vector<uint32_t>, std::greater<uint32_t>> ready;
    for (uint32_t v = 0; v < n; ++v) {
        if (indeg[v] == 0) ready.push(v);
    }
    while (!ready.empty()) {
        const uint32_t v = ready.top();
        ready.pop();
        order.push_back(v);
        const uint64_t end = g.off[v + 1];
        for (uint64_t e = g.off[v]; e < end; ++e) {
            const uint32_t to = g.dst[e];
            if (--indeg[to] == 0) ready.push(to);
        }
    }
    return order.size() == n;
}

// Everything owned by one Graph object. Heavy arrays live here so repeated
// queries reuse them and no per-query allocation occurs.
struct GraphData {
    uint32_t n = 0;
    uint64_t m = 0;
    CSR g;
    std::vector<uint32_t> topo;
    bool acyclic = true;
    bool has_negative = false;
    double min_weight = kInf;

    // Lazily computed SCC layout (canonicalized).
    bool scc_ready = false;
    uint32_t ncomp = 0;
    std::vector<uint32_t> scc_of;
    std::vector<uint32_t> scc_start;    // ncomp + 1 into scc_members
    std::vector<uint32_t> scc_members;

    // Reusable query scratch, one slot per worker thread.
    std::vector<DijkstraScratch> scratch;
    std::vector<double> out_dist;       // single-source result buffer
    std::vector<double> cp_dist;
    std::vector<uint32_t> cp_pred;

    void build(uint32_t nodes, const std::vector<Edge> &edges) {
        const size_t cnt = edges.size();
        std::vector<uint32_t> us(cnt), vs(cnt);
        std::vector<double> ws(cnt);
        for (size_t i = 0; i < cnt; ++i) {
            us[i] = edges[i].u;
            vs[i] = edges[i].v;
            ws[i] = edges[i].w;
        }
        build(nodes, us.data(), vs.data(), ws.data(), cnt);
    }

    // Bulk construction straight from parallel arrays (no Edge materialization
    // copies on the caller side).
    void build(uint32_t nodes, const uint32_t *us, const uint32_t *vs,
               const double *ws, uint64_t count) {
        n = nodes;
        m = count;
        g.build(n, us, vs, ws, count);
        min_weight = kInf;
        has_negative = false;
        for (uint64_t i = 0; i < count; ++i) {
            if (ws[i] < min_weight) min_weight = ws[i];
            if (ws[i] < 0.0) has_negative = true;
        }
        acyclic = topo_order(g, topo);
        if (!acyclic) {
            std::vector<uint32_t>().swap(topo);
        }
        scc_ready = false;
        ncomp = 0;
        scratch.clear();
    }

    DijkstraScratch &scratch_for(size_t slot) {
        if (scratch.size() <= slot) scratch.resize(slot + 1);
        scratch[slot].init(n);
        return scratch[slot];
    }

    void ensure_scc() {
        if (scc_ready) return;
        Tarjan t;
        t.run(g);
        ncomp = t.ncomp();
        scc_of = std::move(t.comp);
        scc_start.assign(static_cast<size_t>(ncomp) + 1, 0);
        for (uint32_t v = 0; v < n; ++v) ++scc_start[static_cast<size_t>(scc_of[v]) + 1];
        for (uint32_t c = 0; c < ncomp; ++c) scc_start[c + 1] += scc_start[c];
        scc_members.resize(n);
        std::vector<uint32_t> cursor(scc_start.begin(), scc_start.end() - 1);
        for (uint32_t v = 0; v < n; ++v) scc_members[cursor[scc_of[v]]++] = v;
        // Members are contiguous and ascending per component; ids follow the
        // Tarjan discovery order. Canonicalize: order components by smallest
        // member so ids are stable regardless of traversal internals.
        std::vector<uint32_t> by_min(ncomp);
        for (uint32_t c = 0; c < ncomp; ++c) by_min[c] = c;
        std::sort(by_min.begin(), by_min.end(), [&](uint32_t a, uint32_t b) {
            return scc_members[scc_start[a]] < scc_members[scc_start[b]];
        });
        std::vector<uint32_t> newid(ncomp);
        std::vector<uint32_t> members(n);
        std::vector<uint32_t> start(static_cast<size_t>(ncomp) + 1, 0);
        uint32_t acc = 0;
        for (uint32_t k = 0; k < ncomp; ++k) {
            const uint32_t old = by_min[k];
            newid[old] = k;
            start[k] = acc;
            for (uint32_t i = scc_start[old]; i < scc_start[old + 1]; ++i) {
                members[acc++] = scc_members[i];
            }
        }
        start[ncomp] = acc;
        std::vector<uint32_t>().swap(scc_members);
        std::vector<uint32_t>().swap(scc_start);
        scc_members = std::move(members);
        scc_start = std::move(start);
        for (uint32_t v = 0; v < n; ++v) scc_of[v] = newid[scc_of[v]];
        scc_ready = true;
    }

    // Multi-source shortest paths into `out` (length n). Returns false when a
    // reachable negative cycle exists (no weights copied out in that case).
    bool shortest_paths(const std::vector<uint32_t> &srcs, double *out,
                        DijkstraScratch &sc) {
        if (srcs.empty()) {
            for (uint32_t v = 0; v < n; ++v) out[v] = kInf;
            return true;
        }
        if (!has_negative) {
            dijkstra_multi(g, srcs.data(), srcs.size(), out, sc);
            return true;
        }
        if (acyclic) {
            dag_shortest_multi(g, topo, srcs.data(), srcs.size(), out);
            return true;
        }
        return bellman_ford_multi(g, srcs.data(), srcs.size(), out);
    }

    // Longest weighted path on the DAG. Fills dist/pred, and returns the
    // optimum length and canonical sink vertex (kNil when n == 0).
    double critical_path(std::vector<double> &dist, std::vector<uint32_t> &pred,
                         uint32_t &sink) {
        const uint32_t nv = n;
        dist.assign(nv, 0.0);
        pred.assign(nv, kNil);
        for (uint32_t idx = 0; idx < nv; ++idx) {
            const uint32_t v = topo[idx];
            const double dv = dist[v];
            const uint64_t end = g.off[v + 1];
            for (uint64_t e = g.off[v]; e < end; ++e) {
                const uint32_t to = g.dst[e];
                const double nd = dv + g.w[e];
                if (nd > dist[to]) {
                    dist[to] = nd;
                    pred[to] = v;
                }
            }
        }
        double best = 0.0;
        sink = kNil;
        for (uint32_t v = 0; v < nv; ++v) {
            if (dist[v] > best || sink == kNil) {
                best = dist[v];
                sink = v;
            }
        }
        return nv == 0 ? 0.0 : best;
    }
};

}  // namespace gc
