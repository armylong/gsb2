#include "torsion/geometry.hpp"

#include <algorithm>
#include <cassert>
#include <numeric>

namespace torsion {

namespace {
constexpr double kPi = 3.141592653589793238462643383279502884;
}

double signedArea(const Loop& loop) {
    if (loop.size() < 3) return 0.0;
    double a = 0.0;
    for (std::size_t i = 0, n = loop.size(); i < n; ++i) {
        const Vec2& p = loop[i];
        const Vec2& q = loop[(i + 1) % n];
        a += p.x * q.y - q.x * p.y;
    }
    return 0.5 * a;
}

Vec2 polygonCentroid(const Loop& loop) {
    const double a = signedArea(loop);
    if (std::abs(a) < 1e-300 || loop.size() < 3) {
        Vec2 c{0, 0};
        for (const auto& p : loop) c += p;
        if (!loop.empty()) c = c / static_cast<double>(loop.size());
        return c;
    }
    Vec2 c{0, 0};
    for (std::size_t i = 0, n = loop.size(); i < n; ++i) {
        const Vec2& p = loop[i];
        const Vec2& q = loop[(i + 1) % n];
        const double w = p.x * q.y - q.x * p.y;
        c += Vec2(p.x + q.x, p.y + q.y) * w;
    }
    return c / (6.0 * a);
}

void orientLoop(Loop& loop, bool ccw) {
    const double a = signedArea(loop);
    if ((ccw && a < 0.0) || (!ccw && a > 0.0)) std::reverse(loop.begin(), loop.end());
}

Loop cleanedLoop(const Loop& loop, double tol) {
    Loop out;
    out.reserve(loop.size());
    const double tol2 = tol * tol;
    for (const auto& p : loop) {
        if (!out.empty()) {
            const Vec2 d = p - out.back();
            if (dot(d, d) <= tol2) continue;
        }
        out.push_back(p);
    }
    while (out.size() > 1) {
        const Vec2 d = out.front() - out.back();
        if (dot(d, d) <= tol2)
            out.pop_back();
        else
            break;
    }
    if (out.size() > 2 && dot(out.front() - out.back(), out.front() - out.back()) <= tol2)
        out.pop_back();
    return out;
}

bool pointOnLoop(const Loop& loop, const Vec2& p, double tol) {
    const std::size_t n = loop.size();
    for (std::size_t i = 0; i < n; ++i) {
        if (distancePointSegment(p, loop[i], loop[(i + 1) % n]) <= tol) return true;
    }
    return false;
}

bool pointInLoop(const Loop& loop, const Vec2& p, bool* onBoundary, double tol) {
    if (onBoundary) *onBoundary = pointOnLoop(loop, p, tol);
    bool inside = false;
    const std::size_t n = loop.size();
    for (std::size_t i = 0, j = n - 1; i < n; j = i++) {
        const Vec2& a = loop[i];
        const Vec2& b = loop[j];
        if ((a.y > p.y) != (b.y > p.y)) {
            const double x = (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x;
            if (p.x < x) inside = !inside;
        }
    }
    return inside;
}

double distancePointSegment(const Vec2& p, const Vec2& a, const Vec2& b) {
    const Vec2 ab = b - a;
    const double l2 = dot(ab, ab);
    if (l2 <= 0.0) return norm(p - a);
    double t = dot(p - a, ab) / l2;
    t = std::max(0.0, std::min(1.0, t));
    return norm(p - (a + ab * t));
}

double distancePointPolyline(const Polyline& line, const Vec2& p) {
    if (line.empty()) return std::numeric_limits<double>::infinity();
    if (line.size() == 1) return norm(p - line.front());
    double best = std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i + 1 < line.size(); ++i)
        best = std::min(best, distancePointSegment(p, line[i], line[i + 1]));
    return best;
}

bool segmentIntersection(const Vec2& a, const Vec2& b, const Vec2& c, const Vec2& d,
                         Vec2* out, double eps) {
    const Vec2 r = b - a;
    const Vec2 s = d - c;
    const double denom = cross(r, s);
    const Vec2 ac = c - a;
    if (std::abs(denom) <= eps) return false;
    const double t = cross(ac, s) / denom;
    const double u = cross(ac, r) / denom;
    const double lo = -eps, hi = 1.0 + eps;
    if (t < lo || t > hi || u < lo || u > hi) return false;
    if (out) *out = a + r * t;
    return true;
}

Loop resampleLoop(const Loop& loop, double h, std::size_t maxPoints) {
    Loop out;
    if (loop.empty()) return out;
    if (loop.size() == 1 || h <= 0.0) return loop;
    const std::size_t n = loop.size();
    // total length to guard against pathological counts
    double total = 0.0;
    for (std::size_t i = 0; i < n; ++i) total += norm(loop[(i + 1) % n] - loop[i]);
    if (total <= 0.0) return loop;
    std::size_t budget = maxPoints;
    for (std::size_t i = 0; i < n; ++i) {
        const Vec2& a = loop[i];
        const Vec2& b = loop[(i + 1) % n];
        const double len = norm(b - a);
        std::size_t m = static_cast<std::size_t>(std::max(1.0, std::ceil(len / h)));
        if (m > budget) m = std::max<std::size_t>(1, budget);
        budget = budget > m ? budget - m : 0;
        for (std::size_t k = 0; k < m; ++k) {
            const double t = static_cast<double>(k) / static_cast<double>(m);
            out.push_back(a + (b - a) * t);
        }
        if (budget == 0) break;
    }
    return out;
}

Polyline resamplePolyline(const Polyline& line, double h, std::size_t maxPoints) {
    Polyline out;
    if (line.size() < 2 || h <= 0.0) return line;
    std::size_t budget = maxPoints;
    for (std::size_t i = 0; i + 1 < line.size(); ++i) {
        const Vec2& a = line[i];
        const Vec2& b = line[i + 1];
        const double len = norm(b - a);
        std::size_t m = static_cast<std::size_t>(std::max(1.0, std::ceil(len / h)));
        if (m > budget) m = std::max<std::size_t>(1, budget);
        budget = budget > m ? budget - m : 0;
        for (std::size_t k = 0; k < m; ++k)
            out.push_back(a + (b - a) * (static_cast<double>(k) / static_cast<double>(m)));
        if (i + 2 == line.size()) out.push_back(b);
        if (budget == 0) break;
    }
    return out;
}

Polyline offsetPolyline(const Polyline& line, double dist, double miterLimit) {
    // Compute a unit normal per segment; each vertex is displaced along the
    // miter direction of its adjacent segments.
    Polyline out;
    if (line.size() < 2) return out;
    const std::size_t n = line.size();
    std::vector<Vec2> segNorm(n - 1);
    for (std::size_t i = 0; i + 1 < n; ++i)
        segNorm[i] = perpLeft(normalized(line[i + 1] - line[i]));
    out.reserve(n);
    for (std::size_t i = 0; i < n; ++i) {
        Vec2 n0 = (i > 0) ? segNorm[i - 1] : segNorm[0];
        Vec2 n1 = (i + 1 < n) ? segNorm[i] : segNorm.back();
        Vec2 m = normalized(n0 + n1);
        if (dot(m, m) <= 1e-24) m = n1;  // 180 degree turn
        const double c = std::max(0.25, dot(m, n1));
        double scale = 1.0 / c;
        scale = std::min(scale, miterLimit);
        out.push_back(line[i] + m * (dist * scale));
    }
    return out;
}

Loop buildNotchPolygon(const Slit& slit, double extension) {
    Loop poly;
    if (slit.path.size() < 2 || slit.width <= 0.0) return poly;
    Polyline path = slit.path;
    // Extend both ends along the terminal tangent so the notch cuts through
    // whatever boundary the slit is supposed to open.
    {
        double ext = extension;
        if (ext < 0.0) ext = std::max(2.0 * slit.width, 0.0);
        if (ext > 0.0) {
            const Vec2 d0 = normalized(path.front() - path[1]);
            const Vec2 d1 = normalized(path.back() - path[path.size() - 2]);
            if (dot(d0, d0) > 0.0) path.insert(path.begin(), path.front() + d0 * ext);
            if (dot(d1, d1) > 0.0) path.push_back(path.back() + d1 * ext);
        }
    }
    Polyline left = offsetPolyline(path, 0.5 * slit.width);
    Polyline right = offsetPolyline(path, -0.5 * slit.width);
    if (left.size() < 2 || right.size() < 2) return poly;
    // One continuous loop: left forward, then right backward.  The two
    // open ends are closed by the offset caps.
    poly.reserve(left.size() + right.size());
    for (const auto& p : left) poly.push_back(p);
    for (std::size_t i = right.size(); i-- > 0;) poly.push_back(right[i]);
    return poly;
}

const char* boundaryKindName(BoundaryKind kind) {
    switch (kind) {
        case BoundaryKind::Outer: return "outer";
        case BoundaryKind::Hole: return "hole";
        case BoundaryKind::SlitWall: return "slit_wall";
        case BoundaryKind::Other: return "other";
    }
    return "other";
}

SectionGeometry::SectionGeometry(const SectionSpec& spec) : spec_(spec) {
    const double tol = 1e-14;
    outer_ = cleanedLoop(spec.outer, tol);
    orientLoop(outer_, true);
    for (const auto& h : spec.holes) {
        Loop l = cleanedLoop(h, tol);
        orientLoop(l, false);
        if (l.size() >= 3) holes_.push_back(std::move(l));
    }
    const BBox outerBox = [&] {
        BBox b;
        for (const auto& p : outer_) b.expand(p);
        for (const auto& h : holes_)
            for (const auto& p : h) b.expand(p);
        return b;
    }();
    for (const auto& s : spec.slits) {
        double ext = s.extension;
        if (ext < 0.0) ext = std::max(2.0 * s.width, 1e-3 * outerBox.diagonal());
        Loop n = cleanedLoop(buildNotchPolygon(s, ext), tol);
        if (n.size() >= 3) notches_.push_back(std::move(n));
    }
    inputRegions_ = spec.materials;
    // Material regions: normalise each loop, keep outer CCW / holes CW.
    for (const auto& r : spec.materials) {
        MaterialRegion outRegion;
        outRegion.name = r.name;
        outRegion.G = r.G;
        for (std::size_t i = 0; i < r.loops.size(); ++i) {
            Loop l = cleanedLoop(r.loops[i], tol);
            if (l.size() < 3) continue;
            orientLoop(l, i == 0);
            outRegion.loops.push_back(std::move(l));
        }
        if (!outRegion.loops.empty()) regions_.push_back(std::move(outRegion));
    }
    defaultG_ = spec.defaultG;

    for (const auto& p : outer_) bbox_.expand(p);
    for (const auto& h : holes_)
        for (const auto& p : h) bbox_.expand(p);
    for (const auto& n : notches_)
        for (const auto& p : n) bbox_.expand(p);
    for (const auto& r : regions_)
        for (const auto& l : r.loops)
            for (const auto& p : l) bbox_.expand(p);

    auto addLoop = [&](const Loop& l, BoundaryKind kind, int group,
                       std::vector<FeatureSegment>& target) {
        const std::size_t n = l.size();
        for (std::size_t i = 0; i < n; ++i) {
            FeatureSegment fs{l[i], l[(i + 1) % n], static_cast<int>(kind), group};
            target.push_back(fs);
        }
    };
    addLoop(outer_, BoundaryKind::Outer, 0, boundary_);
    for (std::size_t hi = 0; hi < holes_.size(); ++hi)
        addLoop(holes_[hi], BoundaryKind::Hole, static_cast<int>(hi), boundary_);
    for (std::size_t ni = 0; ni < notches_.size(); ++ni)
        addLoop(notches_[ni], BoundaryKind::SlitWall, static_cast<int>(ni), boundary_);
    constraints_ = boundary_;
    // Material region boundaries are constraints too, but with kind Other.
    int group = static_cast<int>(holes_.size() + notches_.size());
    for (const auto& r : regions_) {
        for (std::size_t li = 0; li < r.loops.size(); ++li) {
            const Loop& l = r.loops[li];
            const std::size_t n = l.size();
            for (std::size_t i = 0; i < n; ++i) {
                FeatureSegment fs{l[i], l[(i + 1) % n], static_cast<int>(BoundaryKind::Other),
                                  group + static_cast<int>(li)};
                constraints_.push_back(fs);
            }
        }
        group += static_cast<int>(r.loops.size());
    }
}

bool SectionGeometry::contains(const Vec2& p, int* region) const {
    bool onb = false;
    if (!pointInLoop(outer_, p, &onb, 0.0)) {
        if (region) *region = -1;
        return false;
    }
    if (onb) {
        // boundary points count as material for classification purposes
    }
    for (const auto& h : holes_) {
        bool onh = false;
        if (pointInLoop(h, p, &onh, 0.0) && !onh) {
            if (region) *region = -1;
            return false;
        }
    }
    for (const auto& n : notches_) {
        bool onn = false;
        if (pointInLoop(n, p, &onn, 0.0) && !onn) {
            if (region) *region = -1;
            return false;
        }
    }
    if (region) {
        *region = -1;
        for (std::size_t ri = 0; ri < regions_.size(); ++ri) {
            const auto& r = regions_[ri];
            bool in = pointInLoop(r.loops[0], p, nullptr, 0.0);
            if (in) {
                for (std::size_t li = 1; li < r.loops.size() && in; ++li)
                    if (pointInLoop(r.loops[li], p, nullptr, 0.0)) in = false;
            }
            if (in) {
                *region = static_cast<int>(ri);
                break;
            }
        }
    }
    return true;
}

bool SectionGeometry::insideOuter(const Vec2& p) const {
    return pointInLoop(outer_, p, nullptr, 0.0);
}

bool SectionGeometry::insideHole(const Vec2& p) const {
    for (const auto& h : holes_)
        if (pointInLoop(h, p, nullptr, 0.0)) return true;
    return false;
}

bool SectionGeometry::insideNotch(const Vec2& p) const {
    for (const auto& n : notches_)
        if (pointInLoop(n, p, nullptr, 0.0)) return true;
    return false;
}

bool SectionGeometry::insideDomainIgnoringNotches(const Vec2& p) const {
    return insideOuter(p) && !insideHole(p);
}

int SectionGeometry::regionAt(const Vec2& p) const {
    for (std::size_t ri = 0; ri < regions_.size(); ++ri) {
        const auto& r = regions_[ri];
        bool in = pointInLoop(r.loops[0], p, nullptr, 0.0);
        if (in) {
            for (std::size_t li = 1; li < r.loops.size() && in; ++li)
                if (pointInLoop(r.loops[li], p, nullptr, 0.0)) in = false;
        }
        if (in) return static_cast<int>(ri);
    }
    return -1;
}

double SectionGeometry::shearModulusRegion(int region) const {
    if (region >= 0 && static_cast<std::size_t>(region) < regions_.size())
        return regions_[region].G;
    return defaultG_;
}

double SectionGeometry::shearModulus(const Vec2& p) const {
    int r = -1;
    contains(p, &r);
    return shearModulusRegion(r);
}

double SectionGeometry::area() const {
    double a = std::abs(signedArea(outer_));
    for (const auto& h : holes_) a -= std::abs(signedArea(h));
    for (const auto& n : notches_) a -= std::abs(signedArea(n));
    return a;
}

Vec2 SectionGeometry::centroid() const {
    // Area-weighted centroid of the material (outer minus holes and notches).
    auto firstMoment = [](const Loop& l, Vec2& m, double& a) {
        const double area = signedArea(l);  // signed: outer +, holes -
        m += polygonCentroid(l) * area;
        a += area;
    };
    Vec2 m{0, 0};
    double a = 0.0;
    firstMoment(outer_, m, a);
    for (const auto& h : holes_) firstMoment(h, m, a);
    for (const auto& n : notches_) firstMoment(n, m, a);
    if (std::abs(a) < 1e-300) return {0, 0};
    return m / a;
}

double SectionGeometry::polarMomentAboutOrigin() const {
    auto secondMoment = [](const Loop& l) {
        double s = 0.0;
        const std::size_t n = l.size();
        for (std::size_t i = 0; i < n; ++i) {
            const Vec2& p = l[i];
            const Vec2& q = l[(i + 1) % n];
            const double cr = p.x * q.y - q.x * p.y;
            s += cr * (p.x * p.x + p.x * q.x + q.x * q.x + p.y * p.y + p.y * q.y + q.y * q.y);
        }
        return s / 12.0;
    };
    // The loop orientations are already normalised (outer CCW, holes and
    // notches CW), so their signed second moments add up with the correct
    // sign: outer positive, holes and notches negative.
    double m = secondMoment(outer_);
    for (const auto& h : holes_) m += secondMoment(h);
    for (const auto& n : notches_) m += secondMoment(n);
    return m;
}

double SectionGeometry::polarMoment() const {
    // Polar moment about the centroid: I_o - A |c|^2, with I_o the polar
    // moment about the origin.  This makes J independent of where the user put
    // the coordinate origin.
    const Vec2 c = centroid();
    return polarMomentAboutOrigin() - area() * dot(c, c);
}

bool SectionGeometry::onDomainBoundary(const Vec2& p, double tol) const {
    for (const auto& fs : boundary_)
        if (distancePointSegment(p, fs.a, fs.b) <= tol) return true;
    return false;
}

int SectionGeometry::boundaryKindAt(const Vec2& p, double tol) const {
    double best = tol;
    int kind = -1;
    for (const auto& fs : boundary_) {
        const double d = distancePointSegment(p, fs.a, fs.b);
        if (d <= best) {
            best = d;
            kind = fs.kind;
        }
    }
    return kind;
}

int SectionGeometry::boundaryGroupAt(const Vec2& p, double tol) const {
    double best = tol;
    int group = -1;
    for (const auto& fs : boundary_) {
        const double d = distancePointSegment(p, fs.a, fs.b);
        if (d <= best) {
            best = d;
            group = fs.group;
        }
    }
    return group;
}

double SectionGeometry::distanceToBoundary(const Vec2& p) const {
    double best = std::numeric_limits<double>::infinity();
    for (const auto& fs : boundary_)
        best = std::min(best, distancePointSegment(p, fs.a, fs.b));
    return best;
}

Vec2 Placement::apply(const Vec2& p) const {
    const double a = rotationDeg * kPi / 180.0;
    const double c = std::cos(a), s = std::sin(a);
    return {c * p.x - s * p.y + translation.x, s * p.x + c * p.y + translation.y};
}

Vec2 Placement::applyInverse(const Vec2& p) const {
    const double a = rotationDeg * kPi / 180.0;
    const double c = std::cos(a), s = std::sin(a);
    const Vec2 q{p.x - translation.x, p.y - translation.y};
    return {c * q.x + s * q.y, -s * q.x + c * q.y};
}

Vec2 Placement::rotateVector(const Vec2& v) const {
    const double a = rotationDeg * kPi / 180.0;
    const double c = std::cos(a), s = std::sin(a);
    return {c * v.x - s * v.y, s * v.x + c * v.y};
}

Vec2 Placement::rotateVectorInverse(const Vec2& v) const {
    const double a = rotationDeg * kPi / 180.0;
    const double c = std::cos(a), s = std::sin(a);
    return {c * v.x + s * v.y, -s * v.x + c * v.y};
}

SectionSpec transformSection(const SectionSpec& spec, const Placement& placement) {
    SectionSpec out;
    auto mapLoop = [&](const Loop& l) {
        Loop r;
        r.reserve(l.size());
        for (const auto& p : l) r.push_back(placement.apply(p));
        return r;
    };
    auto mapLine = [&](const Polyline& l) {
        Polyline r;
        r.reserve(l.size());
        for (const auto& p : l) r.push_back(placement.apply(p));
        return r;
    };
    out.outer = mapLoop(spec.outer);
    for (const auto& h : spec.holes) out.holes.push_back(mapLoop(h));
    for (const auto& s : spec.slits) {
        Slit t = s;
        t.path = mapLine(s.path);
        out.slits.push_back(std::move(t));
    }
    for (const auto& m : spec.materials) {
        MaterialRegion r = m;
        r.loops.clear();
        for (const auto& l : m.loops) r.loops.push_back(mapLoop(l));
        out.materials.push_back(std::move(r));
    }
    out.defaultG = spec.defaultG;
    return out;
}

}  // namespace torsion
