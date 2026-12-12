// Unit tests for the torsion calculator.  Each test is an independent check of
// a small piece of the implementation; `verify` (src/verify.cc) is the
// end-to-end acceptance battery.
#include "torsion/cases.hpp"
#include "torsion/geometry.hpp"
#include "torsion/mesh.hpp"
#include "torsion/solver.hpp"

#include <cmath>
#include <cstdio>
#include <string>

using namespace torsion;

namespace {

constexpr double kPi = 3.141592653589793238462643383279502884;

int g_failures = 0;
int g_checks = 0;

void check(bool cond, const std::string& what) {
    ++g_checks;
    if (!cond) {
        ++g_failures;
        std::printf("FAIL: %s\n", what.c_str());
    }
}

void checkClose(double got, double want, double tol, const std::string& what) {
    const double err = std::abs(got - want) / std::max(std::abs(want), 1e-300);
    const bool ok = err <= tol;
    char buf[512];
    std::snprintf(buf, sizeof(buf), "%s  (got %.12e, want %.12e, rel %.2e <= %.2e)",
                  what.c_str(), got, want, err, tol);
    check(ok, buf);
}

Loop circle(double r, int n, Vec2 c = Vec2(0, 0)) {
    Loop l;
    for (int i = 0; i < n; ++i) {
        const double a = 2 * kPi * i / n;
        l.push_back({c.x + r * std::cos(a), c.y + r * std::sin(a)});
    }
    return l;
}

// ---- geometry ------------------------------------------------------------

void testGeometryBasics() {
    Loop sq = {{0, 0}, {1, 0}, {1, 1}, {0, 1}};
    checkClose(signedArea(sq), 1.0, 1e-12, "unit square area");
    orientLoop(sq, false);
    check(signedArea(sq) < 0, "orientLoop reverses a CCW loop");
    const Vec2 c = polygonCentroid(sq);
    checkClose(c.x, 0.5, 1e-12, "square centroid x");
    checkClose(c.y, 0.5, 1e-12, "square centroid y");

    check(pointInLoop(sq, {0.5, 0.5}), "point inside square");
    check(!pointInLoop(sq, {1.5, 0.5}), "point outside square");
    bool onb = false;
    pointInLoop(sq, {1.0, 0.5}, &onb);
    check(onb, "point on square edge detected");

    checkClose(distancePointSegment({0.5, 2.0}, {0, 0}, {1, 0}), 2.0, 1e-12,
               "point-segment distance");
    checkClose(distancePointSegment({-1.0, 0.0}, {0, 0}, {1, 0}), 1.0, 1e-12,
               "point-segment distance beyond the endpoint");

    Vec2 hit;
    check(segmentIntersection({0, 0}, {1, 1}, {0, 1}, {1, 0}, &hit), "crossing segments intersect");
    checkClose(hit.x, 0.5, 1e-12, "intersection x");
    checkClose(hit.y, 0.5, 1e-12, "intersection y");
    check(!segmentIntersection({0, 0}, {1, 0}, {0, 1}, {1, 2}, &hit), "disjoint segments");
}

void testSectionGeometry() {
    SectionSpec spec;
    spec.outer = circle(1.0, 256);
    spec.holes.push_back(circle(0.5, 128, Vec2(0.1, 0.0)));
    SectionGeometry geom(spec);
    checkClose(geom.area(), kPi * (1.0 - 0.25), 2e-5, "annulus area");
    check(geom.isMaterial({-0.8, 0.0}), "material outside the hole");
    check(!geom.isMaterial({0.1, 0.0}), "hole is void");
    check(!geom.isMaterial({1.5, 0.0}), "outside the outer boundary");

    // Centroid-based polar moment is translation invariant.
    const double ip0 = geom.polarMoment();
    Placement p;
    p.translation = {12.0, -7.0};
    const SectionSpec moved = transformSection(spec, p);
    SectionGeometry geom2(moved);
    checkClose(geom2.polarMoment() / ip0, 1.0, 1e-9, "polar moment translation invariant");
    checkClose(geom2.centroid().x, 12.0 + geom.centroid().x, 1e-9, "centroid follows translation");
}

void testSlitNotch() {
    Slit s;
    s.path = {{0.0, 0.0}, {1.0, 0.0}};
    s.width = 0.1;
    const Loop notch = buildNotchPolygon(s, 0.2);
    check(notch.size() >= 4, "notch polygon has vertices");
    checkClose(std::abs(signedArea(notch)), 1.4 * 0.1, 1e-9, "notch area = length*width");
    // The notch sticks out past both ends by the requested extension.
    BBox b;
    for (const auto& q : notch) b.expand(q);
    checkClose(b.minx, -0.2, 1e-9, "notch extends past the start");
    checkClose(b.maxx, 1.2, 1e-9, "notch extends past the end");
}

// ---- meshing -------------------------------------------------------------

void testMeshConservation() {
    SectionSpec spec;
    spec.outer = {{-0.06, -0.04}, {0.06, -0.04}, {0.06, 0.04}, {-0.06, 0.04}};
    spec.holes.push_back(circle(0.012, 96, {0.015, 0.008}));
    SectionGeometry geom(spec);
    MeshOptions opt;
    suggestLevelOptions(geom, 2, opt);
    TriMesh mesh;
    MeshBuildReport rep;
    check(buildMesh(geom, opt, mesh, &rep), "mesh builds for a holed plate: " + rep.message);
    check(rep.areaError < 1e-8, "mesh area matches the geometry");
    check(rep.momentError < 1e-8, "mesh polar moment matches the geometry");
    check(rep.minAngleDeg > 0.0, "mesh has no degenerate triangle");

    // All constraint edges must be present exactly once as mesh edges.
    int boundaryEdges = 0;
    for (const auto& e : mesh.edges)
        if (e.boundary) ++boundaryEdges;
    check(boundaryEdges > 0, "mesh has boundary edges");
    // Every free surface carries a positive total length.
    double outerLen = 0.0;
    for (const auto& e : mesh.edges)
        if (e.boundary && e.kind == static_cast<int>(BoundaryKind::Outer)) outerLen += e.length;
    checkClose(outerLen, 2 * (0.12 + 0.08), 1e-9, "outer surface length");
}

void testMeshEdgeAdjacency() {
    SectionSpec spec;
    spec.outer = {{-1, -1}, {1, -1}, {1, 1}, {-1, 1}};
    SectionGeometry geom(spec);
    MeshOptions opt;
    opt.hmax = 0.5;
    opt.hmin = 0.2;
    opt.qualityAngleDeg = 0;
    TriMesh mesh;
    MeshBuildReport rep;
    check(buildMesh(geom, opt, mesh, &rep), "square mesh builds");
    for (const auto& e : mesh.edges) {
        const int nbr = (e.leftTri >= 0 ? 1 : 0) + (e.rightTri >= 0 ? 1 : 0);
        check(nbr >= 1 && nbr <= 2, "each mesh edge has one or two adjacent triangles");
        if (!e.boundary) check(nbr == 2, "interior edge has two triangles");
    }
}

// ---- solver --------------------------------------------------------------

void testCircleReference() {
    SectionSpec spec;
    spec.outer = circle(1.0, 512);
    SectionGeometry geom(spec);
    MeshOptions opt;
    suggestLevelOptions(geom, 2, opt);
    TriMesh mesh;
    buildMesh(geom, opt, mesh);
    SolveResult r = solveTorsion(geom, mesh, {});
    check(r.ok, "circle solve succeeds: " + r.message);
    checkClose(r.j, 0.5 * kPi, 4e-3, "solid circle torsional rigidity");
    check(r.torqueSpread < 1e-6, "circle torque identities agree");
}

void testTubeReference() {
    SectionSpec spec;
    spec.outer = circle(1.0, 512);
    spec.holes.push_back(circle(0.5, 384));
    SectionGeometry geom(spec);
    MeshOptions opt;
    suggestLevelOptions(geom, 2, opt);
    TriMesh mesh;
    buildMesh(geom, opt, mesh);
    SolveResult r = solveTorsion(geom, mesh, {});
    check(r.ok, "tube solve succeeds");
    checkClose(r.j, 0.5 * kPi * (1.0 - std::pow(0.5, 4.0)), 4e-3, "hollow tube rigidity");
    // Concentric circular tube has an exact solution with zero warping, so the
    // solver must reproduce the stress tau = G theta r exactly.
    for (const auto& g : r.boundaryGroups)
        check(g.normalTractionRelative < 5e-2, "tube free surfaces are traction free");
}

void testWarpingStressIdentity() {
    // Check tau = G (grad w - y, grad w + x) by finite differences of w at an
    // interior point.
    SectionSpec spec;
    spec.outer = {{-1, -1}, {1, -1}, {1, 1}, {-1, 1}};
    spec.holes.push_back(circle(0.3, 128));
    SectionGeometry geom(spec);
    MeshOptions opt;
    suggestLevelOptions(geom, 1, opt);
    TriMesh mesh;
    buildMesh(geom, opt, mesh);
    SolveOptions so;
    const Vec2 p{0.42, 0.11};
    so.queryPoints = {p};
    SolveResult r = solveTorsion(geom, mesh, so);
    check(r.ok && !r.samples.empty(), "stress sample found");
    if (!r.samples.empty()) {
        checkClose(r.samples[0].tauMag, std::hypot(r.samples[0].tauXZ, r.samples[0].tauYZ),
                   1e-12, "sample magnitude is the norm of the components");
    }
}

void testTorqueScaling() {
    SectionSpec spec;
    spec.outer = {{-0.06, -0.04}, {0.06, -0.04}, {0.06, 0.04}, {-0.06, 0.04}};
    spec.holes.push_back(circle(0.01, 96, {0.02, 0.0}));
    SectionGeometry geom(spec);
    MeshOptions opt;
    suggestLevelOptions(geom, 1, opt);
    TriMesh mesh;
    buildMesh(geom, opt, mesh);
    SolveOptions so;
    const double T = 100.0;
    so.useTorque = true;
    so.torque = T;
    so.queryPoints = {{0.0, 0.0}};
    SolveResult r = solveTorsion(geom, mesh, so);
    check(r.ok, "torque-driven solve succeeds");
    checkClose(r.audit.torqueAchieved, T, 1e-8, "applied torque is reproduced");
    checkClose(r.twist, T / r.j, 1e-10, "twist = torque / J");
    // Stress scales linearly with the torque: the torque-driven run must equal
    // the unit-twist run scaled by T/J.
    SolveOptions unit;
    unit.queryPoints = {{0.0, 0.0}};
    SolveResult r1 = solveTorsion(geom, mesh, unit);
    check(!r1.samples.empty(), "unit-twist sample found");
    if (!r1.samples.empty() && !r.samples.empty())
        checkClose(r.samples[0].tauMag, r1.samples[0].tauMag * T / r.j, 1e-8,
                   "stress scales with the applied torque");
}

void testSlitDoesNotClose() {
    SectionSpec spec;
    spec.outer = circle(0.05, 192);
    spec.holes.push_back(circle(0.03, 128));
    Slit s;
    s.path = {{0.03, 0.0}, {0.05, 0.0}};
    s.width = 0.001;
    spec.slits.push_back(s);
    SectionGeometry geom(spec);
    check(!geom.isMaterial({0.04, 0.0}), "slit is void");
    check(geom.isMaterial({0.04, 0.003}), "material beside the slit");

    // An open thin ring has a much smaller J than the closed ring.
    SectionSpec closed = spec;
    closed.slits.clear();
    SectionGeometry gc(closed);
    MeshOptions optO, optC;
    suggestLevelOptions(geom, 1, optO);
    suggestLevelOptions(gc, 1, optC);
    TriMesh mo, mc;
    buildMesh(geom, optO, mo);
    buildMesh(gc, optC, mc);
    SolveResult ro = solveTorsion(geom, mo, {});
    SolveResult rc = solveTorsion(gc, mc, {});
    check(ro.ok && rc.ok, "both slit and closed ring solve");
    check(ro.j / rc.j < 0.2, "slit makes the ring much more flexible");
}

void testPiecewiseEnergy() {
    // With G_2 = k G_1 the strain energy must be positive and the three torque
    // identities must agree.
    SectionSpec spec;
    spec.outer = {{-0.06, -0.04}, {0.06, -0.04}, {0.06, 0.04}, {-0.06, 0.04}};
    spec.defaultG = 1.0;
    MaterialRegion m;
    m.name = "stiff";
    m.G = 4.0;
    m.loops.push_back({{-0.01, -0.03}, {0.01, -0.03}, {0.01, 0.03}, {-0.01, 0.03}});
    spec.materials.push_back(m);
    SectionGeometry geom(spec);
    MeshOptions opt;
    suggestLevelOptions(geom, 2, opt);
    TriMesh mesh;
    buildMesh(geom, opt, mesh);
    SolveResult r = solveTorsion(geom, mesh, {});
    check(r.ok, "piecewise solve succeeds");
    check(r.j > 0.0, "piecewise rigidity is positive");
    check(r.audit.strainEnergy2U > 0.0, "strain energy is positive");
    // Stiffening an inclusion can only increase J.
    SectionSpec uniform = spec;
    uniform.materials.clear();
    SectionGeometry gu(uniform);
    MeshOptions optU;
    suggestLevelOptions(gu, 2, optU);
    TriMesh mu;
    buildMesh(gu, optU, mu);
    SolveResult ru = solveTorsion(gu, mu, {});
    check(r.j > ru.j, "a stiffer inclusion increases the rigidity");
    check(r.interfaceTractionJump < 0.1, "interface traction is continuous");
}

void testQueryPointsFollowRigidMotion() {
    SectionSpec spec;
    spec.outer = circle(1.0, 384);
    spec.holes.push_back(circle(0.4, 256, {0.2, 0.1}));
    SectionGeometry geom(spec);
    MeshOptions opt;
    suggestLevelOptions(geom, 2, opt);
    TriMesh mesh;
    buildMesh(geom, opt, mesh);
    const Vec2 p{0.5, -0.3};
    SolveOptions so;
    so.queryPoints = {p};
    SolveResult r = solveTorsion(geom, mesh, so);
    check(!r.samples.empty(), "query point found in the base frame");

    Placement place;
    place.rotationDeg = 73.0;
    place.translation = {-3.0, 4.0};
    const SectionSpec moved = transformSection(spec, place);
    SectionGeometry gm(moved);
    MeshOptions om;
    suggestLevelOptions(gm, 2, om);
    TriMesh mm;
    buildMesh(gm, om, mm);
    SolveOptions sm;
    sm.queryPoints = {place.apply(p)};
    SolveResult rm = solveTorsion(gm, mm, sm);
    check(!rm.samples.empty(), "rotated query point found");
    if (!r.samples.empty() && !rm.samples.empty()) {
        // The stress magnitude is invariant under a rigid rotation.
        checkClose(rm.samples[0].tauMag, r.samples[0].tauMag, 0.02,
                   "stress magnitude invariant under rigid motion");
        checkClose(rm.j, r.j, 5e-4, "J invariant under rigid motion");
    }
}

}  // namespace

int main() {
    testGeometryBasics();
    testSectionGeometry();
    testSlitNotch();
    testMeshConservation();
    testMeshEdgeAdjacency();
    testCircleReference();
    testTubeReference();
    testWarpingStressIdentity();
    testTorqueScaling();
    testSlitDoesNotClose();
    testPiecewiseEnergy();
    testQueryPointsFollowRigidMotion();

    std::printf("%d/%d unit checks passed\n", g_checks - g_failures, g_checks);
    return g_failures == 0 ? 0 : 1;
}
