#include "moldcool/mesh.hpp"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <map>
#include <set>
#include <unordered_map>
#include <sys/resource.h>

// triangle.h expects REAL, VOID and ANSI_DECLARATORS to be defined by the
// includer; triangle.c sets compatible defaults itself when compiled by CMake.
#define REAL double
#define VOID void
#ifndef ANSI_DECLARATORS
#define ANSI_DECLARATORS
#endif
extern "C" {
#include "triangle.h"
}
#undef REAL
#undef VOID

namespace moldcool {

long long peakRssKiB() {
    struct rusage ru;
    if (getrusage(RUSAGE_SELF, &ru) == 0) {
#if defined(__APPLE__)
        return static_cast<long long>(ru.ru_maxrss / 1024); // bytes -> KiB
#else
        return static_cast<long long>(ru.ru_maxrss);          // already KiB
#endif
    }
    return -1;
}

namespace {

uint64_t edgeKey(int a, int b) {
    if (a > b) std::swap(a, b);
    return (static_cast<uint64_t>(static_cast<uint32_t>(a)) << 32) |
           static_cast<uint32_t>(b);
}

} // namespace

Mesh buildMesh(const Case& c) {
    Mesh m;
    m.snapTol = std::max(2.0 * c.meshSag, 1.0e-4);

    // ---- Tessellate every named edge (deterministic) ----
    auto tess = c.geometry.tessellateEdges(c.meshMaxEdge, c.meshSag);

    // ---- Weld polyline vertices into the Triangle point list ----
    std::vector<Vec2> pts;
    std::map<std::pair<long long, long long>, int> weld;
    auto weldPoint = [&](const Vec2& p) -> int {
        long long kx = std::llround(p.x * 1.0e10);
        long long ky = std::llround(p.y * 1.0e10);
        auto key = std::make_pair(kx, ky);
        auto it = weld.find(key);
        if (it != weld.end()) return it->second;
        int id = static_cast<int>(pts.size());
        weld[key] = id;
        pts.push_back(p);
        return id;
    };

    std::vector<double> pointXY;
    pointXY.reserve(pts.size() * 2); // placeholder; filled after welding below
    std::vector<int> segments;
    std::vector<std::string> segEdge;
    for (const auto& [eid, poly] : tess) {
        if (poly.size() < 2) continue;
        std::vector<int> ids;
        ids.resize(poly.size());
        for (size_t i = 0; i < poly.size(); ++i) ids[i] = weldPoint(poly[i]);
        for (size_t i = 0; i + 1 < poly.size(); ++i) {
            segments.push_back(ids[i]);
            segments.push_back(ids[i + 1]);
            segEdge.push_back(eid);
        }
    }
    pointXY.resize(pts.size() * 2);
    for (size_t i = 0; i < pts.size(); ++i) {
        pointXY[2 * i] = pts[i].x;
        pointXY[2 * i + 1] = pts[i].y;
    }

    // ---- Holes ----
    std::vector<double> holeXY;
    holeXY.reserve(c.holes.size() * 2);
    for (const auto& h : c.holes) {
        holeXY.push_back(h.seed.x);
        holeXY.push_back(h.seed.y);
    }

    // ---- Region seeds with material attributes and area caps ----
    double areaCap = c.areaCap > 0.0 ? c.areaCap
                                     : 0.4330127018922193 * c.meshMaxEdge * c.meshMaxEdge;
    std::vector<double> regionXY;
    regionXY.reserve(c.pieces.size() * 4);
    for (const Piece& p : c.pieces) {
        int mat = c.materialIndexOf(p.material);
        double cap = p.maxArea > 0.0 ? p.maxArea : areaCap;
        regionXY.push_back(p.seed.x);
        regionXY.push_back(p.seed.y);
        regionXY.push_back(static_cast<double>(mat));
        regionXY.push_back(cap);
    }

    triangulateio in;
    std::memset(&in, 0, sizeof(in));
    in.pointlist = pointXY.data();
    in.numberofpoints = static_cast<int>(pts.size());
    in.numberofpointattributes = 0;
    in.pointmarkerlist = nullptr;
    in.segmentlist = segments.data();
    in.numberofsegments = static_cast<int>(segments.size() / 2);
    in.segmentmarkerlist = nullptr;
    in.holelist = holeXY.data();
    in.numberofholes = static_cast<int>(c.holes.size());
    in.regionlist = regionXY.data();
    in.numberofregions = static_cast<int>(c.pieces.size());

    triangulateio out;
    std::memset(&out, 0, sizeof(out));
    triangulateio vor;
    std::memset(&vor, 0, sizeof(vor));

    // p=PSLG, q=quality mesh (min 22 deg), a=per-region area caps,
    // A=triangle region attributes, z=zero-based output indices, Q=quiet.
    char switches[] = "pq22aAQz";
    triangulate(switches, &in, &out, &vor);

    if (out.numberoftriangles <= 0 || out.numberofpoints <= 0)
        throw std::runtime_error("mesher produced an empty mesh for case '" + c.name + "'");
    if (out.numberofcorners != 3)
        throw std::runtime_error("mesher returned non-triangular elements");

    m.nNodes = out.numberofpoints;
    m.pos.resize(m.nNodes);
    for (int i = 0; i < m.nNodes; ++i)
        m.pos[i] = {out.pointlist[2 * i], out.pointlist[2 * i + 1]};

    m.tri.resize(out.numberoftriangles);
    m.triMat.resize(out.numberoftriangles);
    m.triArea.resize(out.numberoftriangles);
    m.dNdx.resize(out.numberoftriangles);
    m.dNdy.resize(out.numberoftriangles);

    bool hasAttr = out.triangleattributelist != nullptr;
    for (int t = 0; t < out.numberoftriangles; ++t) {
        int i = out.trianglelist[3 * t + 0];
        int j = out.trianglelist[3 * t + 1];
        int k = out.trianglelist[3 * t + 2];
        m.tri[t] = {i, j, k};
        if (hasAttr) {
            int attr = static_cast<int>(std::lround(out.triangleattributelist[t]));
            if (attr < 0 || attr >= static_cast<int>(c.materials.size()))
                throw std::runtime_error("mesher region attribute " + std::to_string(attr) +
                                         " is not a known material");
            m.triMat[t] = attr;
        } else {
            throw std::runtime_error("mesher did not return triangle region attributes (A switch)");
        }
        Vec2 pi = m.pos[i], pj = m.pos[j], pk = m.pos[k];
        double A2 = (pj - pi).cross(pk - pi);
        if (std::abs(A2) < 1e-24)
            throw std::runtime_error("degenerate triangle in mesh for case '" + c.name + "'");
        m.triArea[t] = 0.5 * std::abs(A2);
        double inv = 1.0 / A2;
        // Gradients of the three P1 shape functions (signed-area formula).
        m.dNdx[t] = {(pj.y - pk.y) * inv, (pk.y - pi.y) * inv, (pi.y - pj.y) * inv};
        m.dNdy[t] = {(pk.x - pj.x) * inv, (pi.x - pk.x) * inv, (pj.x - pi.x) * inv};
    }

    // ---- Find boundary edges (edges used by exactly one triangle) ----
    struct EdgeUse { uint64_t key; int tri, a, b, la, lb; };
    std::vector<EdgeUse> uses;
    uses.reserve(m.tri.size() * 3);
    for (int t = 0; t < (int)m.tri.size(); ++t) {
        const auto& nd = m.tri[t];
        for (int e = 0; e < 3; ++e) {
            int a = nd[e], b = nd[(e + 1) % 3];
            uses.push_back({edgeKey(a, b), t, a, b, e, (e + 1) % 3});
        }
    }
    std::sort(uses.begin(), uses.end(), [](const EdgeUse& x, const EdgeUse& y) {
        return x.key < y.key;
    });

    // Oriented boundary segments from the case loops (solid-on-left convention).
    std::vector<std::string> holeLoopIds;
    for (const auto& h : c.holes) holeLoopIds.push_back(h.loop);
    std::vector<BoundarySeg> bsegs =
        c.geometry.buildBoundarySegs(c.outerLoop, holeLoopIds, c.meshMaxEdge, c.meshSag);

    std::map<std::string, int> groupOfEdge;
    for (int g = 0; g < (int)c.groups.size(); ++g)
        for (const auto& eid : c.groups[g].edges) groupOfEdge[eid] = g;
    std::map<std::string, int> loopIndex;
    loopIndex[c.outerLoop] = 0;
    for (int i = 0; i < (int)c.holes.size(); ++i) loopIndex[c.holes[i].loop] = i + 1;

    std::set<uint64_t> classifiedKeys;
    for (size_t u = 0; u < uses.size();) {
        size_t v = u;
        while (v < uses.size() && uses[v].key == uses[u].key) ++v;
        if (v - u != 1) { u = v; continue; } // interior edge (2+ tris)
        const EdgeUse& eu = uses[u];
        classifiedKeys.insert(eu.key);

        Vec2 mid = (m.pos[eu.a] + m.pos[eu.b]) * 0.5;
        int best = -1;
        double bestD = std::numeric_limits<double>::infinity();
        double bestU = 0.0;
        for (int s = 0; s < (int)bsegs.size(); ++s) {
            double uu;
            double d = Geometry::pointSegmentDistance(mid, bsegs[s].p0, bsegs[s].p1, &uu);
            if (d < bestD) { bestD = d; best = s; bestU = uu; }
        }
        if (best < 0 || bestD > std::max(c.meshMaxEdge * 0.75, 1e-6)) {
            throw std::runtime_error("mesh boundary edge at (" + std::to_string(mid.x) + "," +
                                     std::to_string(mid.y) + ") does not match any case boundary arc");
        }
        const BoundarySeg& bs = bsegs[best];
        auto git = groupOfEdge.find(bs.edgeId);
        if (git == groupOfEdge.end())
            throw std::runtime_error("boundary edge '" + bs.edgeId + "' has no bc group");
        auto lit = loopIndex.find(bs.loopId);
        if (lit == loopIndex.end())
            throw std::runtime_error("boundary loop '" + bs.loopId + "' not classified");

        Mesh::BEdge be;
        be.a = eu.a; be.b = eu.b;
        be.group = git->second;
        be.loop = lit->second;
        be.tri = eu.tri;
        // Local corner indices must correspond to eu.a/eu.b as stored.
        be.la = eu.la; be.lb = eu.lb;
        be.len = dist(m.pos[eu.a], m.pos[eu.b]);
        be.nOut = bs.nOut;
        (void)bestU;
        m.bedge.push_back(be);
        u = v;
    }

    if (m.bedge.empty())
        throw std::runtime_error("mesh has no boundary edges; check outer_loop/holes");

    // Every case boundary segment chain should be represented; sanity count.
    int boundaryNodeCount = 0;
    {
        std::set<int> bnodes;
        for (const auto& be : m.bedge) { bnodes.insert(be.a); bnodes.insert(be.b); }
        boundaryNodeCount = (int)bnodes.size();
    }
    (void)boundaryNodeCount;
    (void)classifiedKeys;

    // ---- Uniform grid spatial index ----
    double minx = 1e300, miny = 1e300, maxx = -1e300, maxy = -1e300;
    for (const Vec2& p : m.pos) {
        minx = std::min(minx, p.x); maxx = std::max(maxx, p.x);
        miny = std::min(miny, p.y); maxy = std::max(maxy, p.y);
    }
    double totalArea = 0.0;
    for (double a : m.triArea) totalArea += a;
    m.gridCell = std::sqrt(totalArea / std::max(1, (int)m.tri.size())) * 1.5;
    m.gridOrigin = {minx - m.gridCell, miny - m.gridCell};
    m.gridNx = std::max(1, (int)std::ceil((maxx - minx) / m.gridCell) + 2);
    m.gridNy = std::max(1, (int)std::ceil((maxy - miny) / m.gridCell) + 2);
    m.gridCells.assign(m.gridNx * m.gridNy, {});
    auto cellOf = [&](double x, double y) {
        int ix = (int)std::floor((x - m.gridOrigin.x) / m.gridCell);
        int iy = (int)std::floor((y - m.gridOrigin.y) / m.gridCell);
        return std::make_pair(ix, iy);
    };
    for (int t = 0; t < (int)m.tri.size(); ++t) {
        double tminx = 1e300, tminy = 1e300, tmaxx = -1e300, tmaxy = -1e300;
        for (int k = 0; k < 3; ++k) {
            const Vec2& p = m.pos[m.tri[t][k]];
            tminx = std::min(tminx, p.x); tmaxx = std::max(tmaxx, p.x);
            tminy = std::min(tminy, p.y); tmaxy = std::max(tmaxy, p.y);
        }
        auto [ix0, iy0] = cellOf(tminx, tminy);
        auto [ix1, iy1] = cellOf(tmaxx, tmaxy);
        ix0 = std::max(0, ix0); iy0 = std::max(0, iy0);
        ix1 = std::min(m.gridNx - 1, ix1); iy1 = std::min(m.gridNy - 1, iy1);
        for (int iy = iy0; iy <= iy1; ++iy)
            for (int ix = ix0; ix <= ix1; ++ix)
                m.gridCells[iy * m.gridNx + ix].push_back(t);
    }

    // ---- Free Triangle-allocated arrays (input vectors own their memory) ----
    std::free(out.pointlist);
    std::free(out.pointattributelist);
    std::free(out.pointmarkerlist);
    std::free(out.trianglelist);
    std::free(out.triangleattributelist);
    std::free(out.trianglearealist);
    std::free(out.neighborlist);
    std::free(out.segmentlist);
    std::free(out.segmentmarkerlist);
    std::free(out.edgelist);
    std::free(out.edgemarkerlist);
    std::free(out.normlist);
    // out.holelist / out.regionlist alias our std::vector data: do not free.
    std::free(vor.pointlist);
    std::free(vor.pointattributelist);
    std::free(vor.pointmarkerlist);
    std::free(vor.edgelist);
    std::free(vor.edgemarkerlist);
    std::free(vor.normlist);

    return m;
}

Mesh::Location Mesh::locate(const Vec2& p) const {
    Location loc;

    // 1) Boundary-edge snap (arc probes may sit a sagitta outside chords).
    int bestBE = -1;
    double bestD = std::numeric_limits<double>::infinity();
    double bestU = 0.0;
    for (int i = 0; i < (int)bedge.size(); ++i) {
        double u;
        double d = Geometry::pointSegmentDistance(p, pos[bedge[i].a], pos[bedge[i].b], &u);
        if (d < bestD) { bestD = d; bestBE = i; bestU = u; }
    }
    if (bestBE >= 0 && bestD <= snapTol) {
        loc.kind = Location::Boundary;
        loc.bedge = bestBE;
        loc.wa = 1.0 - bestU;
        loc.wb = bestU;
        return loc;
    }

    // 2) Grid-accelerated triangle containment.
    auto bary = [&](int t, std::array<double, 3>& w) -> bool {
        const auto& nd = tri[t];
        Vec2 a = pos[nd[0]], b = pos[nd[1]], cc = pos[nd[2]];
        double den = (b - a).cross(cc - a);
        if (std::abs(den) < 1e-24) return false;
        w[0] = (b - p).cross(cc - p) / den;
        w[1] = (cc - p).cross(a - p) / den;
        w[2] = 1.0 - w[0] - w[1];
        const double eps = 1e-8;
        return w[0] >= -eps && w[1] >= -eps && w[2] >= -eps;
    };

    int ix = (int)std::floor((p.x - gridOrigin.x) / gridCell);
    int iy = (int)std::floor((p.y - gridOrigin.y) / gridCell);
    if (ix >= 0 && iy >= 0 && ix < gridNx && iy < gridNy) {
        for (int t : gridCells[iy * gridNx + ix]) {
            std::array<double, 3> w;
            if (bary(t, w)) {
                loc.kind = Location::Triangle;
                loc.tri = t;
                loc.w = w;
                return loc;
            }
        }
    }
    // 3) Brute-force fallback.
    for (int t = 0; t < (int)tri.size(); ++t) {
        std::array<double, 3> w;
        if (bary(t, w)) {
            loc.kind = Location::Triangle;
            loc.tri = t;
            loc.w = w;
            return loc;
        }
    }
    return loc; // Void
}

double Mesh::eval(const std::vector<double>& T, const Location& loc) const {
    if (loc.kind == Location::Triangle) {
        const auto& nd = tri[loc.tri];
        return loc.w[0] * T[nd[0]] + loc.w[1] * T[nd[1]] + loc.w[2] * T[nd[2]];
    }
    if (loc.kind == Location::Boundary) {
        const BEdge& be = bedge[loc.bedge];
        return loc.wa * T[be.a] + loc.wb * T[be.b];
    }
    return std::numeric_limits<double>::quiet_NaN();
}

} // namespace moldcool
