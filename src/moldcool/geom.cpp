#include "moldcool/geom.hpp"

#include <algorithm>
#include <array>
#include <functional>
#include <limits>

namespace moldcool {

namespace {

// Adaptive Simpson for the elliptical arc speed integral.
double simpsonIntegral(const Arc& arc, double t0, double t1, double f0, double f1, double fm) {
    auto speed = [&](double t) {
        double st = std::sin(t), ct = std::cos(t);
        double v = arc.a * arc.a * st * st + arc.b * arc.b * ct * ct;
        return std::sqrt(std::max(0.0, v));
    };
    double tm = 0.5 * (t0 + t1);
    double fmid = speed(tm);
    double whole = (t1 - t0) / 6.0 * (f0 + 4.0 * fm + f1);
    double tlm = 0.5 * (t0 + tm), trm = 0.5 * (tm + t1);
    double flm = speed(tlm), frm = speed(trm);
    double left = (tm - t0) / 6.0 * (f0 + 4.0 * flm + fmid);
    double right = (t1 - tm) / 6.0 * (fmid + 4.0 * frm + f1);
    if (std::abs(left + right - whole) <= 1e-13 * (left + right + 1.0))
        return left + right;
    // Recursive adaptive Simpson (depth bounded by callers via tolerance).
    return simpsonIntegral(arc, t0, tm, f0, fmid, flm) +
           simpsonIntegral(arc, tm, t1, fmid, f1, frm);
}

} // namespace

double Arc::length() const {
    auto speed = [&](double t) {
        double st = std::sin(t), ct = std::cos(t);
        return std::sqrt(a * a * st * st + b * b * ct * ct);
    };
    double f0 = speed(t0), f1 = speed(t1), fm = speed(0.5 * (t0 + t1));
    return simpsonIntegral(*this, t0, t1, f0, f1, fm);
}

std::vector<Vec2> Edge::tessellate(double maxSegLen, double maxSag) const {
    std::vector<Vec2> out;
    if (!isArc) {
        double L = dist(p0, p1);
        int n = std::max(1, static_cast<int>(std::ceil(L / std::max(1e-12, maxSegLen))));
        out.reserve(n + 1);
        for (int i = 0; i <= n; ++i) out.push_back(pointAt(static_cast<double>(i) / n));
        return out;
    }

    // Recursive arc subdivision driven by chord length and chord sagitta.
    std::function<void(double, double, int)> rec = [&](double t0, double t1, int depth) {
        Vec2 q0 = arc.point(t0), q1 = arc.point(t1);
        Vec2 qm = arc.point(0.5 * (t0 + t1));
        double chordLen = dist(q0, q1);
        double u;
        double sag = Geometry::pointSegmentDistance(qm, q0, q1, &u);
        bool split = depth < 24 && (chordLen > maxSegLen || sag > maxSag);
        if (!split) {
            out.push_back(q1);
            return;
        }
        double tm = 0.5 * (t0 + t1);
        rec(t0, tm, depth + 1);
        rec(tm, t1, depth + 1);
    };
    out.push_back(arc.point(arc.t0));
    rec(arc.t0, arc.t1, 0);
    // Remove accidental consecutive duplicates.
    std::vector<Vec2> cleaned;
    cleaned.reserve(out.size());
    for (const auto& q : out) {
        if (cleaned.empty() || dist(cleaned.back(), q) > 1e-12) cleaned.push_back(q);
    }
    return cleaned;
}

void Loop::reverse() {
    std::reverse(refs.begin(), refs.end());
    for (auto& r : refs) r.reverse = !r.reverse;
}

double Loop::signedArea(const std::map<std::string, std::vector<Vec2>>& tess) const {
    double a2 = 0.0;
    for (const auto& ref : refs) {
        auto it = tess.find(ref.edge);
        if (it == tess.end()) continue;
        const auto& poly = it->second;
        if (poly.empty()) continue;
        size_t n = poly.size();
        for (size_t i = 0; i + 1 < n; ++i) {
            Vec2 p = poly[i], q = poly[i + 1];
            if (ref.reverse) { std::swap(p, q); }
            a2 += p.x * q.y - q.x * p.y;
        }
        // Close from last point of this edge to first of next is handled by
        // loop-level closure below only when edges are single segments; for
        // chained polylines the junction coincides geometrically.
    }
    return 0.5 * a2;
}

bool Loop::isClosed(const std::map<std::string, Edge>& edges) const {
    if (refs.empty()) return false;
    Vec2 firstStart, lastEnd;
    for (size_t i = 0; i < refs.size(); ++i) {
        const Edge* e = nullptr;
        auto it = edges.find(refs[i].edge);
        if (it == edges.end()) return false;
        e = &it->second;
        Vec2 s = refs[i].reverse ? e->p1 : e->p0;
        Vec2 en = refs[i].reverse ? e->p0 : e->p1;
        if (i == 0) firstStart = s;
        if (i + 1 == refs.size()) lastEnd = en;
        if (i > 0) {
            const Edge* pe = &edges.find(refs[i - 1].edge)->second;
            Vec2 peEnd = refs[i - 1].reverse ? pe->p0 : pe->p1;
            if (dist(peEnd, s) > 1e-7) return false;
        }
    }
    return dist(lastEnd, firstStart) <= 1e-7;
}

double Polyline::lengthAtU(double u) const {
    if (p.size() < 2) return 0.0;
    double target = std::max(0.0, std::min(1.0, u)) * length;
    auto it = std::upper_bound(cum.begin(), cum.end(), target);
    size_t i = std::min<size_t>(it - cum.begin(), p.size() - 1);
    if (i == 0) return 0.0;
    double segLen = cum[i] - cum[i - 1];
    double f = segLen > 1e-18 ? (target - cum[i - 1]) / segLen : 0.0;
    return f;
}

Vec2 Polyline::pointAtLength(double s) const {
    if (p.empty()) return {0, 0};
    if (p.size() == 1) return p[0];
    s = std::max(0.0, std::min(length, s));
    auto it = std::upper_bound(cum.begin(), cum.end(), s);
    size_t i = std::min<size_t>(it - cum.begin(), p.size() - 1);
    if (i == 0) return p[0];
    double segLen = cum[i] - cum[i - 1];
    double f = segLen > 1e-18 ? (s - cum[i - 1]) / segLen : 0.0;
    return p[i - 1] + (p[i] - p[i - 1]) * f;
}

const Edge* Geometry::edge(const std::string& id) const {
    auto it = edges.find(id);
    return it == edges.end() ? nullptr : &it->second;
}

Loop* Geometry::loop(const std::string& id) {
    for (auto& l : loops) if (l.id == id) return &l;
    return nullptr;
}

const Loop* Geometry::loop(const std::string& id) const {
    for (const auto& l : loops) if (l.id == id) return &l;
    return nullptr;
}

std::map<std::string, std::vector<Vec2>> Geometry::tessellateEdges(double maxSegLen, double maxSag) const {
    std::map<std::string, std::vector<Vec2>> out;
    for (const auto& kv : edges)
        out[kv.first] = kv.second.tessellate(maxSegLen, maxSag);
    return out;
}

double Geometry::pointSegmentDistance(const Vec2& p, const Vec2& a, const Vec2& b, double* uOut) {
    Vec2 ab = b - a;
    double L2 = ab.dot(ab);
    double u = 0.0;
    if (L2 > 1e-24) u = ((p - a).dot(ab)) / L2;
    u = std::max(0.0, std::min(1.0, u));
    Vec2 q = a + ab * u;
    if (uOut) *uOut = u;
    return dist(p, q);
}

bool Geometry::pointInPolygon(const Vec2& p, const std::vector<Vec2>& poly) {
    if (poly.size() < 3) return false;
    bool inside = false;
    size_t n = poly.size();
    for (size_t i = 0, j = n - 1; i < n; j = i++) {
        const Vec2& a = poly[j];
        const Vec2& b = poly[i];
        bool intersect = ((a.y > p.y) != (b.y > p.y));
        if (intersect) {
            double xcross = a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y);
            if (p.x < xcross) inside = !inside;
        }
    }
    return inside;
}

double distanceToPolyline(const Vec2& p, const std::vector<Vec2>& poly,
                          int* segIndexOut, double* uOut) {
    double best = std::numeric_limits<double>::infinity();
    int bestSeg = -1;
    double bestU = 0.0;
    for (size_t i = 0; i + 1 < poly.size(); ++i) {
        double u;
        double d = Geometry::pointSegmentDistance(p, poly[i], poly[i + 1], &u);
        if (d < best) { best = d; bestSeg = static_cast<int>(i); bestU = u; }
    }
    if (segIndexOut) *segIndexOut = bestSeg;
    if (uOut) *uOut = bestU;
    return best;
}

std::vector<BoundarySeg> Geometry::buildBoundarySegs(
    const std::string& outerLoopId,
    const std::vector<std::string>& holeLoopIds,
    double maxSegLen, double maxSag,
    std::map<std::string, std::vector<Vec2>>* tessOut) const {

    auto tess = tessellateEdges(maxSegLen, maxSag);
    if (tessOut) *tessOut = tess;

    auto orientedLoopPolys = [&](const Loop& loop) {
        // Returns tessellated polyline pieces in traversal order with per-piece
        // points oriented along the traversal.
        std::vector<std::pair<std::string, std::vector<Vec2>>> pieces;
        for (const EdgeRef& ref : loop.refs) {
            const auto& poly = tess.at(ref.edge);
            std::vector<Vec2> q = poly;
            if (ref.reverse) std::reverse(q.begin(), q.end());
            pieces.emplace_back(ref.edge, std::move(q));
        }
        return pieces;
    };

    std::vector<BoundarySeg> segs;
    auto emitLoop = [&](const std::string& loopId, bool isOuter) {
        const Loop* lp = loop(loopId);
        if (!lp) throw std::runtime_error("geometry: boundary loop not found: " + loopId);
        auto pieces = orientedLoopPolys(*lp);
        for (const auto& [edgeId, poly] : pieces) {
            for (size_t i = 0; i + 1 < poly.size(); ++i) {
                Vec2 a = poly[i], b = poly[i + 1];
                Vec2 t = (b - a);
                double L = t.norm();
                if (L < 1e-12) continue;
                t = t / L;
                // Convention after auto-orientation: solid is on the LEFT of the
                // traversal (outer CCW, holes CW), so outward normal is the
                // right-hand normal (ty, -tx).
                Vec2 nOut{t.y, -t.x};
                BoundarySeg bs;
                bs.p0 = a; bs.p1 = b; bs.nOut = nOut; bs.len = L;
                bs.edgeId = edgeId; bs.loopId = loopId;
                segs.push_back(bs);
            }
        }
        (void)isOuter;
    };

    emitLoop(outerLoopId, true);
    for (const auto& hid : holeLoopIds) emitLoop(hid, false);
    return segs;
}

} // namespace moldcool
