#pragma once

#include <cmath>
#include <map>
#include <string>
#include <vector>

namespace moldcool {

inline constexpr double kPi = 3.141592653589793238462643383279502884;

struct Vec2 {
    double x = 0.0;
    double y = 0.0;

    Vec2() = default;
    Vec2(double x_, double y_) : x(x_), y(y_) {}

    Vec2 operator+(const Vec2& o) const { return {x + o.x, y + o.y}; }
    Vec2 operator-(const Vec2& o) const { return {x - o.x, y - o.y}; }
    Vec2 operator*(double s) const { return {x * s, y * s}; }
    Vec2 operator/(double s) const { return {x / s, y / s}; }
    Vec2& operator+=(const Vec2& o) { x += o.x; y += o.y; return *this; }
    Vec2& operator-=(const Vec2& o) { x -= o.x; y -= o.y; return *this; }

    double dot(const Vec2& o) const { return x * o.x + y * o.y; }
    double cross(const Vec2& o) const { return x * o.y - y * o.x; }
    double norm2() const { return x * x + y * y; }
    double norm() const { return std::sqrt(norm2()); }
};

inline double dist(const Vec2& a, const Vec2& b) { return (a - b).norm(); }

// Elliptical arc: p(theta) = c + (a*cos(theta), b*sin(theta)), theta in [t0,t1]
// (radians, t1 > t0, sweep <= 2*pi).
struct Arc {
    Vec2 c{0.0, 0.0};
    double a = 1.0;
    double b = 1.0;
    double t0 = 0.0;
    double t1 = 2.0 * kPi;

    Vec2 point(double theta) const {
        return {c.x + a * std::cos(theta), c.y + b * std::sin(theta)};
    }
    Vec2 pointAtU(double u) const { return point(t0 + u * (t1 - t0)); }
    double sweep() const { return t1 - t0; }
    double length() const;
};

struct Edge {
    std::string id;
    bool isArc = false;
    Vec2 p0; // line start, or arc start
    Vec2 p1; // line end, or arc end
    Arc arc;

    Vec2 pointAt(double u) const {
        if (isArc) return arc.pointAtU(u);
        return p0 + (p1 - p0) * u;
    }
    double length() const { return isArc ? arc.length() : dist(p0, p1); }
    // Polyline approximation whose chords satisfy max segment length and sag.
    std::vector<Vec2> tessellate(double maxSegLen, double maxSag) const;
};

struct EdgeRef {
    std::string edge;
    bool reverse = false;
};

struct Loop {
    std::string id;
    std::string role; // "outer" | "hole" | "chain" (informational)
    std::vector<EdgeRef> refs;

    void reverse();
    // Signed area of the loop as tessellated at fine resolution (positive = CCW).
    double signedArea(const std::map<std::string, std::vector<Vec2>>& tess) const;
    bool isClosed(const std::map<std::string, Edge>& edges) const;
};

struct Polyline {
    std::string edgeId;
    std::vector<Vec2> p;
    std::vector<double> cum; // cum[0]=0, cum[i] length up to p[i]
    double length = 0.0;

    double lengthAtU(double u) const;
    Vec2 pointAtLength(double s) const;
};

struct ConstraintSeg {
    Vec2 p0, p1;       // geometry (canonical polyline direction)
    std::string edgeId;
    double len = 0.0;
};

// Ordered boundary segment with the outward-from-solid normal already oriented
// (caller guarantees loops are oriented solid-on-left: outer CCW, holes CW).
struct BoundarySeg {
    Vec2 p0, p1;       // in loop traversal direction
    Vec2 nOut;
    double len = 0.0;
    std::string edgeId;
    std::string loopId;
};

struct Geometry {
    std::map<std::string, Edge> edges;
    std::vector<Loop> loops;

    const Edge* edge(const std::string& id) const;
    Loop* loop(const std::string& id);
    const Loop* loop(const std::string& id) const;

    // Tessellate every edge (cached-free: returns one polyline per edge id).
    std::map<std::string, std::vector<Vec2>> tessellateEdges(double maxSegLen, double maxSag) const;

    // Build oriented boundary segments for the named outer + hole loops.
    std::vector<BoundarySeg> buildBoundarySegs(
        const std::string& outerLoopId,
        const std::vector<std::string>& holeLoopIds,
        double maxSegLen, double maxSag,
        std::map<std::string, std::vector<Vec2>>* tessOut = nullptr) const;

    // Ray-casting point-in-polygon on a closed polyline.
    static bool pointInPolygon(const Vec2& p, const std::vector<Vec2>& poly);

    // Distance from point to segment and projection parameter in [0,1].
    static double pointSegmentDistance(const Vec2& p, const Vec2& a, const Vec2& b, double* uOut = nullptr);
};

// Distance from p to a polyline; returns distance and fills nearest segment index
// and projection parameter along that segment.
double distanceToPolyline(const Vec2& p, const std::vector<Vec2>& poly,
                          int* segIndexOut = nullptr, double* uOut = nullptr);

} // namespace moldcool
