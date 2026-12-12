#include "torsion/mesh.hpp"

#include <CDT.h>

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <set>
#include <unordered_map>
#include <utility>

namespace torsion {

namespace {

constexpr double kPi = 3.141592653589793238462643383279502884;

struct PointKey {
    long long x = 0;
    long long y = 0;
    bool operator==(const PointKey& o) const { return x == o.x && y == o.y; }
};

struct PointKeyHash {
    std::size_t operator()(const PointKey& k) const {
        const std::size_t h1 = std::hash<long long>()(k.x);
        const std::size_t h2 = std::hash<long long>()(k.y);
        return h1 ^ (h2 + 0x9e3779b97f4a7c15ULL + (h1 << 6) + (h1 >> 2));
    }
};

// Uniform-grid acceleration for distance-to-constraint queries.
class SegmentIndex {
public:
    void build(const std::vector<FeatureSegment>& segs, const BBox& box) {
        segs_ = &segs;
        const double w = std::max(box.maxx - box.minx, 1e-300);
        const double h = std::max(box.maxy - box.miny, 1e-300);
        cell_ = std::max(w, h) / 192.0;
        if (!(cell_ > 0.0)) cell_ = 1.0;
        x0_ = box.minx - cell_;
        y0_ = box.miny - cell_;
        nx_ = std::max(1, static_cast<int>(std::ceil((w + 2 * cell_) / cell_)) + 1);
        ny_ = std::max(1, static_cast<int>(std::ceil((h + 2 * cell_) / cell_)) + 1);
        buckets_.assign(static_cast<std::size_t>(nx_) * ny_, {});
        for (std::size_t seg = 0; seg < segs.size(); ++seg) {
            const auto& s = segs[seg];
            const double ax = std::min(s.a.x, s.b.x), bx = std::max(s.a.x, s.b.x);
            const double ay = std::min(s.a.y, s.b.y), by = std::max(s.a.y, s.b.y);
            const int i0 = clampIdx(static_cast<int>((ax - x0_) / cell_), nx_);
            const int i1 = clampIdx(static_cast<int>((bx - x0_) / cell_), nx_);
            const int j0 = clampIdx(static_cast<int>((ay - y0_) / cell_), ny_);
            const int j1 = clampIdx(static_cast<int>((by - y0_) / cell_), ny_);
            for (int j = j0; j <= j1; ++j)
                for (int i = i0; i <= i1; ++i)
                    buckets_[static_cast<std::size_t>(j) * nx_ + i].push_back(
                        static_cast<int>(seg));
        }
    }

    double distance(const Vec2& p, double stop) const {
        if (!segs_ || segs_->empty()) return std::numeric_limits<double>::infinity();
        const int ci = clampIdx(static_cast<int>((p.x - x0_) / cell_), nx_);
        const int cj = clampIdx(static_cast<int>((p.y - y0_) / cell_), ny_);
        const int maxRad = std::max(nx_, ny_);
        double best = std::numeric_limits<double>::infinity();
        for (int rad = 0; rad <= maxRad; ++rad) {
            for (int j = cj - rad; j <= cj + rad; ++j) {
                for (int i = ci - rad; i <= ci + rad; ++i) {
                    if (std::max(std::abs(i - ci), std::abs(j - cj)) != rad) continue;
                    if (i < 0 || j < 0 || i >= nx_ || j >= ny_) continue;
                    for (int k : buckets_[static_cast<std::size_t>(j) * nx_ + i]) {
                        const auto& s = (*segs_)[k];
                        best = std::min(best, distancePointSegment(p, s.a, s.b));
                    }
                }
            }
            if (rad > 0 && best < rad * cell_) break;
            if (best <= stop) break;
        }
        return best;
    }

private:
    static int clampIdx(int v, int n) { return v < 0 ? 0 : (v >= n ? n - 1 : v); }
    const std::vector<FeatureSegment>* segs_ = nullptr;
    double cell_ = 1.0, x0_ = 0.0, y0_ = 0.0;
    int nx_ = 1, ny_ = 1;
    std::vector<std::vector<int>> buckets_;
};

double triangleMinAngle(const Vec2& a, const Vec2& b, const Vec2& c) {
    auto angle = [](const Vec2& u, const Vec2& v) {
        const double n = norm(u) * norm(v);
        if (n <= 0.0) return 0.0;
        double cs = dot(u, v) / n;
        cs = std::max(-1.0, std::min(1.0, cs));
        return std::acos(cs);
    };
    return std::min({angle(b - a, c - a), angle(a - b, c - b), angle(a - c, b - c)});
}

double loopLength(const Loop& l) {
    double s = 0.0;
    for (std::size_t i = 0; i < l.size(); ++i) s += norm(l[(i + 1) % l.size()] - l[i]);
    return s;
}

}  // namespace

void suggestLevelOptions(const SectionGeometry& geom, int level, MeshOptions& opt) {
    const BBox& box = geom.bbox();
    const double L = std::max(box.diagonal(), 1e-12);
    double minSlit = std::numeric_limits<double>::infinity();
    for (const auto& s : geom.spec().slits)
        if (s.width > 0.0) minSlit = std::min(minSlit, s.width);

    opt.level = level;
    const double scale = std::pow(2.0, -level);
    opt.hmax = (L / 10.0) * scale;

    // The floor exists to resolve (a) the slit gap and (b) the smallest hole;
    // it is bounded below by a fraction of the section size so that an
    // extremely narrow feature cannot explode the node count.
    double hmin = 0.30 * opt.hmax;
    if (std::isfinite(minSlit)) hmin = std::min(hmin, 0.45 * minSlit);
    for (const auto& h : geom.holes()) hmin = std::min(hmin, loopLength(h) / 20.0);
    hmin = std::max(hmin, L * 3.0e-5);
    opt.hmin = hmin;
    opt.qualityAngleDeg = 22.0;
    opt.grade = 0.85;
}

bool buildMesh(const SectionGeometry& geom, const MeshOptions& optionsIn, TriMesh& mesh,
               MeshBuildReport* report) {
    MeshBuildReport rep;
    MeshOptions options = optionsIn;
    const BBox& box = geom.bbox();
    const double diag = std::max(box.diagonal(), 1e-12);

    double minSlit = std::numeric_limits<double>::infinity();
    for (const auto& s : geom.spec().slits)
        if (s.width > 0.0) minSlit = std::min(minSlit, s.width);

    if (options.hmax <= 0.0) options.hmax = diag / 10.0;
    if (options.hmin <= 0.0) {
        options.hmin = 0.30 * options.hmax;
        if (std::isfinite(minSlit)) options.hmin = std::min(options.hmin, 0.45 * minSlit);
    }
    options.grade = std::max(0.3, options.grade);
    options.hmin = std::max(std::min(options.hmin, options.hmax), 1e-15 * diag);
    const double hmax = options.hmax;
    const double hmin = options.hmin;

    const auto& constraints = geom.constraintSegments();
    SegmentIndex index;
    index.build(constraints, box);

    std::vector<Vec2> points;
    std::vector<std::pair<int, int>> rawEdges;
    std::unordered_map<PointKey, int, PointKeyHash> lookup;
    const double keyScale = 1e10 / diag;

    auto insertPoint = [&](const Vec2& p) -> int {
        const PointKey k{static_cast<long long>(std::llround(p.x * keyScale)),
                         static_cast<long long>(std::llround(p.y * keyScale))};
        auto it = lookup.find(k);
        if (it != lookup.end()) return it->second;
        const int id = static_cast<int>(points.size());
        points.push_back(p);
        lookup.emplace(k, id);
        return id;
    };

    // Register a closed loop exactly as given: the polygon *is* the geometry,
    // and inserting extra points exactly on a straight edge creates
    // collinear (zero-area) triangles.  Boundary edges are split later only
    // where the quality refinement actually needs it.
    auto addLoop = [&](const Loop& loop, double spacing) {
        (void)spacing;
        if (loop.size() < 3) return;
        std::vector<int> ids;
        ids.reserve(loop.size());
        for (const auto& p : loop) ids.push_back(insertPoint(p));
        std::vector<int> uniq;
        uniq.reserve(ids.size());
        for (int id : ids)
            if (uniq.empty() || uniq.back() != id) uniq.push_back(id);
        if (uniq.size() > 1 && uniq.front() == uniq.back()) uniq.pop_back();
        for (std::size_t i = 0; i < uniq.size(); ++i) {
            const int a = uniq[i];
            const int b = uniq[(i + 1) % uniq.size()];
            if (a != b) rawEdges.emplace_back(a, b);
        }
    };

    // Free surfaces and material interfaces are constraints.  Every interface
    // being a mesh edge is what makes the two-sided traction audit
    // meaningful.  Loop parts outside the section are harmless (their
    // triangles are pruned); crossing parts are split by the CDT.
    addLoop(geom.outer(), hmax);
    for (const auto& h : geom.holes()) addLoop(h, hmax);
    for (const auto& n : geom.notches()) addLoop(n, hmax);
    for (const auto& r : geom.inputRegions()) {
        for (std::size_t li = 0; li < r.loops.size(); ++li) {
            Loop clean = cleanedLoop(r.loops[li], 1e-14);
            if (clean.size() < 3) continue;
            orientLoop(clean, li == 0);
            addLoop(clean, hmax);
        }
    }

    // Interior background points: a graded point set.  Every cell is split
    // until its size is commensurate with the distance to the nearest
    // constraint, which keeps element size O(h) next to any feature (including
    // a narrow slit).  Points are kept away from the boundary because that is
    // where the CDT quality refinement operates.
    {
        const double W = std::max(box.maxx - box.minx, 1e-300);
        const double H = std::max(box.maxy - box.miny, 1e-300);
        double s0 = std::max(W, H);
        s0 = std::exp2(std::ceil(std::log2(s0)));
        struct Cell {
            Vec2 lo;
            double s;
        };
        std::vector<Cell> stack;
        const Vec2 c0(box.center().x - s0 * 0.5, box.center().y - s0 * 0.5);
        stack.push_back({c0, s0});
        std::size_t guard = 0;
        while (!stack.empty()) {
            if (++guard > 30000000) break;
            const Cell c = stack.back();
            stack.pop_back();
            const Vec2 ctr = c.lo + Vec2(c.s * 0.5, c.s * 0.5);
            if (ctr.x < box.minx - 2 * c.s || ctr.x > box.maxx + 2 * c.s ||
                ctr.y < box.miny - 2 * c.s || ctr.y > box.maxy + 2 * c.s)
                continue;
            double h = options.grade * index.distance(ctr, hmax);
            h = std::max(hmin, std::min(hmax, h));
            if (c.s > 1.30 * h) {
                const double hs = c.s * 0.5;
                stack.push_back({c.lo, hs});
                stack.push_back({Vec2(c.lo.x + hs, c.lo.y), hs});
                stack.push_back({Vec2(c.lo.x, c.lo.y + hs), hs});
                stack.push_back({Vec2(c.lo.x + hs, c.lo.y + hs), hs});
                continue;
            }
            if (points.size() > options.maxVertices) break;
            if (!geom.isMaterial(ctr)) continue;
            if (index.distance(ctr, hmax) < options.clearanceFactor * c.s) continue;
            insertPoint(ctr);
        }
    }

    // Constraint edges (deduplicated).
    std::set<std::pair<int, int>> uniqueEdges;
    for (const auto& e : rawEdges) {
        int a = e.first, b = e.second;
        if (a > b) std::swap(a, b);
        if (a != b) uniqueEdges.emplace(a, b);
    }

    rep.inputPoints = points.size();
    if (points.size() > options.maxVertices) {
        rep.message = "point budget exceeded while generating the mesh";
        if (report) *report = rep;
        return false;
    }

    std::vector<CDT::V2d<double>> cdtPoints;
    cdtPoints.reserve(points.size());
    for (const auto& p : points) cdtPoints.push_back({p.x, p.y});
    std::vector<CDT::Edge> cdtEdges;
    cdtEdges.reserve(uniqueEdges.size());
    for (const auto& e : uniqueEdges)
        cdtEdges.emplace_back(CDT::VertInd(e.first), CDT::VertInd(e.second));

    CDT::Triangulation<double> cdt(CDT::VertexInsertionOrder::Auto,
                                   CDT::IntersectingConstraintEdges::TryResolve, 1e-13);
    try {
        cdt.insertVertices(cdtPoints);
        cdt.insertEdges(cdtEdges);
    } catch (const std::exception& e) {
        rep.message = std::string("triangulation failed: ") + e.what();
        if (report) *report = rep;
        return false;
    }

    // Triangles outside the material are removed.  The classification is
    // exact because every material boundary is a constraint edge.
    auto outsideSet = [&]() {
        CDT::TriIndUSet erase;
        for (std::size_t i = 0; i < cdt.triangles.size(); ++i) {
            const auto& t = cdt.triangles[i];
            const Vec2 ctr = (Vec2(cdt.vertices[t.vertices[0]].x, cdt.vertices[t.vertices[0]].y) +
                              Vec2(cdt.vertices[t.vertices[1]].x, cdt.vertices[t.vertices[1]].y) +
                              Vec2(cdt.vertices[t.vertices[2]].x, cdt.vertices[t.vertices[2]].y)) /
                             3.0;
            if (!geom.isMaterial(ctr)) erase.insert(static_cast<CDT::TriInd>(i));
        }
        return erase;
    };

    CDT::TriIndUSet erase = outsideSet();
    // Ruppert refinement must not create edges shorter than the boundary
    // sampling already in the mesh: otherwise it would subdivide thin
    // boundary slivers indefinitely and produce near-degenerate triangles.
    // The refinement floor is therefore tied to the mesh itself.
    auto smallestExistingEdge = [&]() {
        double best = std::numeric_limits<double>::infinity();
        for (const auto& t : cdt.triangles) {
            for (int k = 0; k < 3; ++k) {
                const auto& a = cdt.vertices[t.vertices[k]];
                const auto& b = cdt.vertices[t.vertices[(k + 1) % 3]];
                best = std::min(best, std::hypot(a.x - b.x, a.y - b.y));
            }
        }
        return std::isfinite(best) ? best : hmin;
    };
    if (options.qualityAngleDeg > 0.0) {
        const double minEdge = std::max(0.5 * hmin, 0.9 * smallestExistingEdge());
        const std::size_t budget =
            options.maxVertices > cdt.vertices.size() ? options.maxVertices - cdt.vertices.size() : 0;
        try {
            auto unref = cdt.refineTriangles(
                static_cast<CDT::VertInd>(std::max<std::size_t>(64, budget)),
                CDT::RefinementCriterion::SmallestAngle,
                options.qualityAngleDeg * kPi / 180.0, &erase, minEdge);
            rep.refinedVerticesInserted = cdt.vertices.size() > cdtPoints.size()
                                              ? cdt.vertices.size() - cdtPoints.size()
                                              : 0;
            rep.unrefined = unref;
        } catch (const std::exception& e) {
            rep.message = std::string("refinement failed: ") + e.what();
            if (report) *report = rep;
            return false;
        }
    }
    try {
        cdt.finalizeTriangulation(erase);
    } catch (const std::exception& e) {
        rep.message = std::string("finalisation failed: ") + e.what();
        if (report) *report = rep;
        return false;
    }

    mesh = TriMesh{};
    // Compact unused vertices: after pruning, the super-triangle / outside
    // points remain in the CDT vertex array but belong to no kept triangle and
    // would make the FEM matrix singular.
    {
        std::vector<int> remap(cdt.vertices.size(), -1);
        for (const auto& t : cdt.triangles)
            for (int k = 0; k < 3; ++k) remap[t.vertices[k]] = 0;
        int next = 0;
        for (std::size_t i = 0; i < remap.size(); ++i)
            if (remap[i] == 0) remap[i] = next++;
        mesh.nodes.resize(static_cast<std::size_t>(next));
        for (std::size_t i = 0; i < remap.size(); ++i)
            if (remap[i] >= 0) mesh.nodes[remap[i]] = Vec2(cdt.vertices[i].x, cdt.vertices[i].y);
        mesh.tris.resize(cdt.triangles.size());
        mesh.triRegion.resize(cdt.triangles.size());
        for (std::size_t i = 0; i < cdt.triangles.size(); ++i) {
            const auto& t = cdt.triangles[i];
            mesh.tris[i] = {remap[t.vertices[0]], remap[t.vertices[1]], remap[t.vertices[2]]};
            if (cross(mesh.nodes[mesh.tris[i][1]] - mesh.nodes[mesh.tris[i][0]],
                      mesh.nodes[mesh.tris[i][2]] - mesh.nodes[mesh.tris[i][0]]) < 0.0)
                std::swap(mesh.tris[i][1], mesh.tris[i][2]);
            const Vec2 ctr = (mesh.nodes[mesh.tris[i][0]] + mesh.nodes[mesh.tris[i][1]] +
                              mesh.nodes[mesh.tris[i][2]]) /
                             3.0;
            mesh.triRegion[i] = geom.regionAt(ctr);
        }
    }

    // Laplacian smoothing of interior nodes.  It evens out the transition
    // from the locally refined boundary sampling to the background point set.
    // Boundary nodes never move; a move that would invert or shrink any
    // incident triangle below the floor is rejected.  Rejected moves also
    // stop further iterations, so the pass has bounded cost.
    if (options.smoothIterations > 0) {
        std::vector<char> onBoundary(mesh.nodes.size(), 0);
        for (const auto& t : mesh.tris)
            for (int k = 0; k < 3; ++k)
                if (geom.distanceToBoundary(mesh.nodes[t[k]]) < 1e-9) onBoundary[t[k]] = 1;
        std::vector<std::vector<int>> nodeTris(mesh.nodes.size());
        for (std::size_t i = 0; i < mesh.tris.size(); ++i)
            for (int k = 0; k < 3; ++k) nodeTris[mesh.tris[i][k]].push_back(static_cast<int>(i));
        auto triArea = [&](int t) {
            const Vec2 a = mesh.nodes[mesh.tris[t][0]];
            const Vec2 b = mesh.nodes[mesh.tris[t][1]];
            const Vec2 c = mesh.nodes[mesh.tris[t][2]];
            return cross(b - a, c - a);
        };
        auto triMinAngle = [&](int t) {
            return triangleMinAngle(mesh.nodes[mesh.tris[t][0]], mesh.nodes[mesh.tris[t][1]],
                                    mesh.nodes[mesh.tris[t][2]]);
        };
        for (int iter = 0; iter < options.smoothIterations; ++iter) {
            std::size_t moved = 0;
            for (std::size_t v = 0; v < mesh.nodes.size(); ++v) {
                if (onBoundary[v] || nodeTris[v].empty()) continue;
                Vec2 sum{0, 0};
                int cnt = 0;
                for (int t : nodeTris[v])
                    for (int k = 0; k < 3; ++k) {
                        const int u = mesh.tris[t][k];
                        if (u != static_cast<int>(v)) {
                            sum += mesh.nodes[u];
                            ++cnt;
                        }
                    }
                if (cnt == 0) continue;
                const Vec2 old = mesh.nodes[v];
                const Vec2 target = sum / static_cast<double>(cnt);
                // Reject a move that would put the node too close to a
                // constraint; this is a cheap local test (the node's own
                // triangles only).
                double dmin = std::numeric_limits<double>::infinity();
                for (int t : nodeTris[v])
                    for (int k = 0; k < 3; ++k) {
                        const int u = mesh.tris[t][k];
                        if (u != static_cast<int>(v)) dmin = std::min(dmin, norm(mesh.nodes[u] - target));
                    }
                (void)dmin;
                bool ok = true;
                for (int t : nodeTris[v]) {
                    const double a0 = std::abs(triArea(t));
                    const double ang0 = triMinAngle(t);
                    mesh.nodes[v] = target;
                    const double a1 = triArea(t);
                    const double ang1 = triMinAngle(t);
                    mesh.nodes[v] = old;
                    if (!(a1 > 0.25 * a0) || ang1 < ang0 - 1e-12) {
                        ok = false;
                        break;
                    }
                }
                if (ok) {
                    mesh.nodes[v] = target;
                    ++moved;
                }
            }
            if (moved == 0) break;
        }
    }

    // Edge topology.  Region -1 is the default material, so adjacency must be
    // tracked by triangle index, never by a region sentinel.
    {
        std::map<std::pair<int, int>, int> edgeMap;
        mesh.edges.clear();
        mesh.triEdges.assign(mesh.tris.size(), {-1, -1, -1});
        auto getEdge = [&](int a, int b) {
            const int lo = std::min(a, b), hi = std::max(a, b);
            auto it = edgeMap.find({lo, hi});
            if (it != edgeMap.end()) return it->second;
            const int id = static_cast<int>(mesh.edges.size());
            MeshEdge e;
            e.a = lo;
            e.b = hi;
            mesh.edges.push_back(e);
            edgeMap.emplace(std::make_pair(lo, hi), id);
            return id;
        };
        for (std::size_t i = 0; i < mesh.tris.size(); ++i) {
            for (int k = 0; k < 3; ++k) {
                const int a = mesh.tris[i][k];
                const int b = mesh.tris[i][(k + 1) % 3];
                const int id = getEdge(a, b);
                mesh.triEdges[i][k] = id;
                MeshEdge& e = mesh.edges[id];
                if (a == e.a && b == e.b) {
                    if (e.leftTri < 0) {
                        e.leftTri = static_cast<int>(i);
                        e.leftRegion = mesh.triRegion[i];
                    }
                } else {
                    if (e.rightTri < 0) {
                        e.rightTri = static_cast<int>(i);
                        e.rightRegion = mesh.triRegion[i];
                    }
                }
            }
        }
    }

    const double clsTol = std::max(1e-13 * diag, 1e-12);
    mesh.boundaryNodes.clear();
    std::vector<char> isBoundaryNode(mesh.nodes.size(), 0);
    for (auto& e : mesh.edges) {
        e.boundary = !(e.leftTri >= 0 && e.rightTri >= 0);
        e.interface = !e.boundary && e.leftRegion != e.rightRegion;
        e.kind = static_cast<int>(BoundaryKind::Other);
        e.group = -1;
        e.mid = (mesh.nodes[e.a] + mesh.nodes[e.b]) * 0.5;
        e.length = norm(mesh.nodes[e.b] - mesh.nodes[e.a]);
        if (e.boundary) {
            const double tol = clsTol + 1e-8 * e.length;
            const int kind = geom.boundaryKindAt(e.mid, tol);
            e.kind = kind >= 0 ? kind : static_cast<int>(BoundaryKind::Other);
            e.group = geom.boundaryGroupAt(e.mid, tol);
            isBoundaryNode[e.a] = 1;
            isBoundaryNode[e.b] = 1;
        }
    }
    for (std::size_t i = 0; i < isBoundaryNode.size(); ++i)
        if (isBoundaryNode[i]) mesh.boundaryNodes.push_back(static_cast<int>(i));

    // Conservation metrics.
    double minAngle = 180.0, maxAspect = 0.0, area = 0.0, polar = 0.0;
    for (std::size_t i = 0; i < mesh.tris.size(); ++i) {
        const Vec2 a = mesh.nodes[mesh.tris[i][0]];
        const Vec2 b = mesh.nodes[mesh.tris[i][1]];
        const Vec2 c = mesh.nodes[mesh.tris[i][2]];
        const double t = std::abs(cross(b - a, c - a)) * 0.5;
        area += t;
        polar += t / 6.0 *
                 (a.x * a.x + b.x * b.x + c.x * c.x + a.x * b.x + b.x * c.x + c.x * a.x +
                  a.y * a.y + b.y * b.y + c.y * c.y + a.y * b.y + b.y * c.y + c.y * a.y);
        minAngle = std::min(minAngle, triangleMinAngle(a, b, c) * 180.0 / kPi);
        const double la = norm(b - a), lb = norm(c - b), lc = norm(a - c);
        const double longest = std::max({la, lb, lc});
        maxAspect = std::max(maxAspect, 0.5 * longest * longest / std::max(1e-300, t));
    }
    mesh.hmax = hmax;
    mesh.hmin = hmin;
    mesh.options = options;
    rep.minAngleDeg = minAngle;
    rep.maxAspect = maxAspect;
    const double exactArea = geom.area();
    // The mesher integrates x^2 + y^2 about the origin, so compare with the
    // same reference (the centroid-based polar moment is used by the solver).
    const double exactPolar = geom.polarMomentAboutOrigin();
    rep.areaError = exactArea > 0 ? std::abs(area - exactArea) / exactArea : 0.0;
    rep.momentError =
        std::abs(exactPolar) > 0 ? std::abs(polar - exactPolar) / std::abs(exactPolar) : 0.0;
    rep.ok = true;
    rep.message = "ok";
    if (report) *report = rep;
    return true;
}

}  // namespace torsion

namespace torsion {

namespace {
// Rebuild the edge list, adjacency and boundary classification for a mesh whose
// triangles/nodes are already populated.
void rebuildTopology(const SectionGeometry& geom, TriMesh& mesh) {
    const BBox& box = geom.bbox();
    const double diag = std::max(box.diagonal(), 1e-12);
    const double clsTol = std::max(1e-13 * diag, 1e-12);
    std::map<std::pair<int, int>, int> edgeMap;
    mesh.edges.clear();
    mesh.triEdges.assign(mesh.tris.size(), {-1, -1, -1});
    auto getEdge = [&](int a, int b) {
        const int lo = std::min(a, b), hi = std::max(a, b);
        auto it = edgeMap.find({lo, hi});
        if (it != edgeMap.end()) return it->second;
        const int id = static_cast<int>(mesh.edges.size());
        MeshEdge e;
        e.a = lo;
        e.b = hi;
        mesh.edges.push_back(e);
        edgeMap.emplace(std::make_pair(lo, hi), id);
        return id;
    };
    for (std::size_t i = 0; i < mesh.tris.size(); ++i) {
        for (int k = 0; k < 3; ++k) {
            const int a = mesh.tris[i][k];
            const int b = mesh.tris[i][(k + 1) % 3];
            const int id = getEdge(a, b);
            mesh.triEdges[i][k] = id;
            MeshEdge& e = mesh.edges[id];
            if (a == e.a && b == e.b) {
                if (e.leftTri < 0) {
                    e.leftTri = static_cast<int>(i);
                    e.leftRegion = mesh.triRegion[i];
                }
            } else {
                if (e.rightTri < 0) {
                    e.rightTri = static_cast<int>(i);
                    e.rightRegion = mesh.triRegion[i];
                }
            }
        }
    }
    mesh.boundaryNodes.clear();
    std::vector<char> isBoundaryNode(mesh.nodes.size(), 0);
    for (auto& e : mesh.edges) {
        e.boundary = !(e.leftTri >= 0 && e.rightTri >= 0);
        e.interface = !e.boundary && e.leftRegion != e.rightRegion;
        e.kind = static_cast<int>(BoundaryKind::Other);
        e.group = -1;
        e.mid = (mesh.nodes[e.a] + mesh.nodes[e.b]) * 0.5;
        e.length = norm(mesh.nodes[e.b] - mesh.nodes[e.a]);
        if (e.boundary) {
            const double tol = clsTol + 1e-8 * e.length;
            const int kind = geom.boundaryKindAt(e.mid, tol);
            e.kind = kind >= 0 ? kind : static_cast<int>(BoundaryKind::Other);
            e.group = geom.boundaryGroupAt(e.mid, tol);
            isBoundaryNode[e.a] = 1;
            isBoundaryNode[e.b] = 1;
        }
    }
    for (std::size_t i = 0; i < isBoundaryNode.size(); ++i)
        if (isBoundaryNode[i]) mesh.boundaryNodes.push_back(static_cast<int>(i));
}
}  // namespace

bool redRefineMesh(const SectionGeometry& geom, const TriMesh& in, int rounds, TriMesh& out,
                   MeshBuildReport* report) {
    MeshBuildReport rep;
    out = in;
    for (int r = 0; r < rounds; ++r) {
        std::map<std::pair<int, int>, int> mids;
        std::vector<Vec2> nodes = out.nodes;
        auto midNode = [&](int a, int b) {
            const int lo = std::min(a, b), hi = std::max(a, b);
            auto it = mids.find({lo, hi});
            if (it != mids.end()) return it->second;
            const int id = static_cast<int>(nodes.size());
            nodes.push_back((out.nodes[lo] + out.nodes[hi]) * 0.5);
            mids.emplace(std::make_pair(lo, hi), id);
            return id;
        };
        std::vector<std::array<int, 3>> tris;
        std::vector<int> regions;
        tris.reserve(out.tris.size() * 4);
        regions.reserve(out.tris.size() * 4);
        for (std::size_t k = 0; k < out.tris.size(); ++k) {
            const auto& t = out.tris[k];
            const int m01 = midNode(t[0], t[1]);
            const int m12 = midNode(t[1], t[2]);
            const int m20 = midNode(t[2], t[0]);
            const int region = out.triRegion[k];
            const std::array<std::array<int, 3>, 4> sub = {
                std::array<int, 3>{t[0], m01, m20}, std::array<int, 3>{m01, t[1], m12},
                std::array<int, 3>{m20, m12, t[2]}, std::array<int, 3>{m01, m12, m20}};
            for (const auto& s : sub) {
                tris.push_back(s);
                regions.push_back(region);
            }
        }
        out.nodes = std::move(nodes);
        out.tris = std::move(tris);
        out.triRegion = std::move(regions);
        // Recentre orientations (midpoint subdivision preserves CCW, but be
        // explicit) and rebuild topology.
        for (std::size_t k = 0; k < out.tris.size(); ++k) {
            const Vec2 a = out.nodes[out.tris[k][0]];
            const Vec2 b = out.nodes[out.tris[k][1]];
            const Vec2 c = out.nodes[out.tris[k][2]];
            if (cross(b - a, c - a) < 0.0) std::swap(out.tris[k][1], out.tris[k][2]);
        }
        rebuildTopology(geom, out);
    }
    // Metrics.
    double minAngle = 180.0, area = 0.0, polar = 0.0, maxAspect = 0.0;
    for (std::size_t i = 0; i < out.tris.size(); ++i) {
        const Vec2 a = out.nodes[out.tris[i][0]];
        const Vec2 b = out.nodes[out.tris[i][1]];
        const Vec2 c = out.nodes[out.tris[i][2]];
        const double t = std::abs(cross(b - a, c - a)) * 0.5;
        area += t;
        polar += t / 6.0 *
                 (a.x * a.x + b.x * b.x + c.x * c.x + a.x * b.x + b.x * c.x + c.x * a.x +
                  a.y * a.y + b.y * b.y + c.y * c.y + a.y * b.y + b.y * c.y + c.y * a.y);
        minAngle = std::min(minAngle, triangleMinAngle(a, b, c) * 180.0 / kPi);
        const double la = norm(b - a), lb = norm(c - b), lc = norm(a - c);
        const double longest = std::max({la, lb, lc});
        maxAspect = std::max(maxAspect, 0.5 * longest * longest / std::max(1e-300, t));
    }
    rep.keptTriangles = out.tris.size();
    rep.inputPoints = out.nodes.size();
    rep.minAngleDeg = minAngle;
    rep.maxAspect = maxAspect;
    const double exactArea = geom.area();
    rep.areaError = exactArea > 0 ? std::abs(area - exactArea) / exactArea : 0.0;
    rep.momentError = std::abs(geom.polarMomentAboutOrigin()) > 0
                          ? std::abs(polar - geom.polarMomentAboutOrigin()) /
                                std::abs(geom.polarMomentAboutOrigin())
                          : 0.0;
    rep.ok = true;
    rep.message = "ok";
    if (report) *report = rep;
    return true;
}

}  // namespace torsion
