// 2-D cross-section geometry: loops, holes, slits, material regions.
//
// Conventions
// -----------
// * All coordinates are in a single consistent length unit (e.g. metre or mm).
// * The material occupies  inside(outer) \ union(holes, slit notches).
// * outer is normalised to counter-clockwise (CCW), holes to clockwise (CW).
// * A slit is a poly-line path with an optional finite width.  With width > 0
//   the slit is a physical notch: the material inside the swept rectangle is
//   removed.  The notch is always extended past both path ends so that it
//   crosses the boundary it opens from / into.
// * Material regions are arbitrary closed loops.  A point belongs to the first
//   region (in input order) that contains it; otherwise the default G is used.
//   Region loops may extend outside the section: the parts outside simply do
//   not contain any kept triangle.
#ifndef TORSION_GEOMETRY_HPP
#define TORSION_GEOMETRY_HPP

#include <array>
#include <cmath>
#include <cstddef>
#include <limits>
#include <string>
#include <vector>

namespace torsion {

struct Vec2 {
    double x = 0.0;
    double y = 0.0;

    Vec2() = default;
    Vec2(double xx, double yy) : x(xx), y(yy) {}

    Vec2 operator+(const Vec2& o) const { return {x + o.x, y + o.y}; }
    Vec2 operator-(const Vec2& o) const { return {x - o.x, y - o.y}; }
    Vec2 operator*(double s) const { return {x * s, y * s}; }
    Vec2 operator/(double s) const { return {x / s, y / s}; }
    Vec2& operator+=(const Vec2& o) { x += o.x; y += o.y; return *this; }
    Vec2& operator-=(const Vec2& o) { x -= o.x; y -= o.y; return *this; }
    Vec2& operator*=(double s) { x *= s; y *= s; return *this; }
};

inline double dot(const Vec2& a, const Vec2& b) { return a.x * b.x + a.y * b.y; }
inline double cross(const Vec2& a, const Vec2& b) { return a.x * b.y - a.y * b.x; }
inline double norm(const Vec2& a) { return std::hypot(a.x, a.y); }
inline Vec2 normalized(const Vec2& a) {
    const double n = norm(a);
    return n > 0.0 ? a / n : Vec2(0.0, 0.0);
}
inline Vec2 perpLeft(const Vec2& a) { return {-a.y, a.x}; }

using Loop = std::vector<Vec2>;
using Polyline = std::vector<Vec2>;

struct BBox {
    double minx = std::numeric_limits<double>::infinity();
    double miny = std::numeric_limits<double>::infinity();
    double maxx = -std::numeric_limits<double>::infinity();
    double maxy = -std::numeric_limits<double>::infinity();

    void expand(const Vec2& p) {
        minx = std::min(minx, p.x);
        miny = std::min(miny, p.y);
        maxx = std::max(maxx, p.x);
        maxy = std::max(maxy, p.y);
    }
    void expand(const BBox& b) {
        minx = std::min(minx, b.minx);
        miny = std::min(miny, b.miny);
        maxx = std::max(maxx, b.maxx);
        maxy = std::max(maxy, b.maxy);
    }
    bool empty() const { return !(minx <= maxx && miny <= maxy); }
    double diagonal() const { return empty() ? 0.0 : std::hypot(maxx - minx, maxy - miny); }
    Vec2 center() const { return {(minx + maxx) * 0.5, (miny + maxy) * 0.5}; }
};

// Signed area of a closed polygon (positive for CCW).
double signedArea(const Loop& loop);
Vec2 polygonCentroid(const Loop& loop);

// Reverse in place if the orientation is not the requested one.
void orientLoop(Loop& loop, bool ccw);
// Remove consecutive duplicates (and a duplicated closing point).
Loop cleanedLoop(const Loop& loop, double tol = 0.0);

// Even-odd point-in-polygon test.  Points exactly on the boundary are
// classified by `onBoundary` (optional output).
bool pointInLoop(const Loop& loop, const Vec2& p, bool* onBoundary = nullptr,
                 double tol = 0.0);
bool pointOnLoop(const Loop& loop, const Vec2& p, double tol);

double distancePointSegment(const Vec2& p, const Vec2& a, const Vec2& b);
double distancePointPolyline(const Polyline& line, const Vec2& p);
bool segmentIntersection(const Vec2& a, const Vec2& b, const Vec2& c,
                         const Vec2& d, Vec2* out, double eps = 0.0);

// Uniformly resample a closed loop so that no segment is longer than `h`.
Loop resampleLoop(const Loop& loop, double h, std::size_t maxPoints = 200000);
// Uniformly resample an open poly-line.
Polyline resamplePolyline(const Polyline& line, double h,
                          std::size_t maxPoints = 200000);

// Offset a poly-line by `dist` to its left using miter joins (clamped).
Polyline offsetPolyline(const Polyline& line, double dist, double miterLimit = 8.0);

struct Slit {
    // Path from the boundary the slit opens from to the boundary it opens to
    // (typically from a hole to the outside).  At least two points.
    Polyline path;
    // Finite width of the removed material.  Must be > 0 for notch mode.
    double width = 0.0;
    // Extend both ends by this much before offsetting (defaults to
    // max(2*width, 1e-3 * bbox diagonal)).
    double extension = -1.0;
    std::string name;
};

struct MaterialRegion {
    std::string name;
    double G = 1.0;
    // loops[0] is the outer boundary of the region, the rest are holes.
    std::vector<Loop> loops;
};

struct SectionSpec {
    Loop outer;
    std::vector<Loop> holes;
    std::vector<Slit> slits;
    std::vector<MaterialRegion> materials;
    double defaultG = 1.0;
};

// Slit notch polygon (closed loop) in the section frame.  The path is
// extended by `extension` at both ends before offsetting by +/- width/2.
Loop buildNotchPolygon(const Slit& slit, double extension);

struct FeatureSegment {
    Vec2 a;
    Vec2 b;
    int kind = 0;  // see BoundaryKind
    int group = -1;
};

enum class BoundaryKind { Outer = 0, Hole = 1, SlitWall = 2, Other = 3 };
const char* boundaryKindName(BoundaryKind kind);

// Fully prepared geometry: orientation normalised, notches built, feature
// segments collected for boundary classification.
class SectionGeometry {
public:
    explicit SectionGeometry(const SectionSpec& spec);

    const SectionSpec& spec() const { return spec_; }
    const Loop& outer() const { return outer_; }
    const std::vector<Loop>& holes() const { return holes_; }
    const std::vector<Loop>& notches() const { return notches_; }
    const BBox& bbox() const { return bbox_; }

    // Material occupancy.  `region` receives the material region index or -1
    // for the default material.  The point is material when it lies inside the
    // outer loop and outside every hole and every slit notch.
    bool contains(const Vec2& p, int* region = nullptr) const;
    bool isMaterial(const Vec2& p) const { return contains(p, nullptr); }
    // Domain tests that ignore the material partition.
    bool insideOuter(const Vec2& p) const;
    bool insideHole(const Vec2& p) const;
    bool insideNotch(const Vec2& p) const;
    // Material domain ignoring slit notches (used to decide whether a notch
    // wall piece lies in the remaining material).
    bool insideDomainIgnoringNotches(const Vec2& p) const;
    // Region membership (independent of the outer/hole occupancy).
    int regionAt(const Vec2& p) const;
    double shearModulus(const Vec2& p) const;
    double shearModulusRegion(int region) const;
    std::size_t regionCount() const { return regions_.size(); }
    const std::vector<Loop>& regionLoops(std::size_t i) const { return regions_[i].loops; }

    // All constraint segments: domain boundary, holes, slit walls and
    // material-region boundaries.  Used to build the constrained triangulation.
    const std::vector<FeatureSegment>& constraintSegments() const { return constraints_; }
    const std::vector<FeatureSegment>& boundarySegments() const { return boundary_; }
    // Material region loops exactly as supplied (before orientation fixes).
    const std::vector<MaterialRegion>& inputRegions() const { return inputRegions_; }

    // Area of the material and its polar moment about its centroid (unit
    // density, no G).  Both are invariant under translation and rotation of
    // the section as a rigid body.
    double area() const;
    Vec2 centroid() const;
    double polarMoment() const;
    // Second moment of area about the origin axes (for diagnostics).
    double polarMomentAboutOrigin() const;

    // True if p lies on any *domain* boundary (outer/hole/slit wall).
    bool onDomainBoundary(const Vec2& p, double tol) const;
    int boundaryKindAt(const Vec2& p, double tol) const;
    int boundaryGroupAt(const Vec2& p, double tol) const;

    // Closest distance from p to the domain boundary.
    double distanceToBoundary(const Vec2& p) const;

private:
    SectionSpec spec_;
    Loop outer_;
    std::vector<Loop> holes_;
    std::vector<Loop> notches_;
    std::vector<MaterialRegion> regions_;
    // Snapshot of the *input* material region loops (before orientation
    // normalisation), used by the mesher to build interface constraints.
    std::vector<MaterialRegion> inputRegions_;
    double defaultG_ = 1.0;
    BBox bbox_;
    std::vector<FeatureSegment> boundary_;
    std::vector<FeatureSegment> constraints_;
};

// Rigid placement applied to a section before meshing.  Stresses reported by
// the solver are rotated back to the original frame.
struct Placement {
    Vec2 translation{0.0, 0.0};
    double rotationDeg = 0.0;

    Vec2 apply(const Vec2& p) const;
    Vec2 applyInverse(const Vec2& p) const;
    Vec2 rotateVector(const Vec2& v) const;
    Vec2 rotateVectorInverse(const Vec2& v) const;
};

SectionSpec transformSection(const SectionSpec& spec, const Placement& placement);

}  // namespace torsion

#endif
