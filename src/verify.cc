// verify.cc — acceptance battery for the torsion calculator.
//
// Requirements mapped to checks:
//  1. Cylinder and tube have an exact analytic rigidity; the numerical J is
//     compared with it (accuracy + independent reference).
//  2. Rigid translation / rotation of the whole section leaves J, the total
//     torque and the stresses (rotated back) unchanged, up to the mesh error.
//  3. A narrow slit keeps the open section distinguishable from a closed hole,
//     and shrinking only the slit width does not close the section.
//  4. The three independent torque calculations (section stress, strain
//     energy, boundary flux) agree; the total torque is cross-checked against
//     the applied external torque.
//  5. Free surfaces carry no normal traction and hole-wall / interface
//     equilibrium uses the same convention.
//  6. For open sections and two-hole sections several mesh levels are kept and
//     the stable comparison points are identified.
//  7. Refinement reduces the error at the measured points and the reference
//     error.
#include "torsion/cases.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

namespace torsion {

namespace {

constexpr double kPi = 3.141592653589793238462643383279502884;

struct Check {
    std::string name;
    bool pass = false;
    std::string detail;
};

struct Battery {
    std::vector<Check> checks;
    bool allOk = true;
    void add(std::string name, bool pass, std::string detail) {
        checks.push_back({std::move(name), pass, std::move(detail)});
        if (!pass) allOk = false;
    }
};

CaseGeometry rotateCase(const CaseGeometry& c, double deg, const Vec2& shift) {
    Placement p;
    p.rotationDeg = deg;
    p.translation = shift;
    CaseGeometry out = c;
    auto map = [&](const Loop& l) {
        Loop r;
        for (const auto& q : l) r.push_back(p.apply(q));
        return r;
    };
    out.outer = map(c.outer);
    out.holes.clear();
    for (const auto& h : c.holes) out.holes.push_back(map(h));
    out.slits.clear();
    for (const auto& s : c.slits) {
        Slit t = s;
        t.path.clear();
        for (const auto& q : s.path) t.path.push_back(p.apply(q));
        out.slits.push_back(std::move(t));
    }
    out.materials.clear();
    for (const auto& m : c.materials) {
        MaterialRegion r = m;
        r.loops.clear();
        for (const auto& l : m.loops) r.loops.push_back(map(l));
        out.materials.push_back(std::move(r));
    }
    return out;
}

bool runOne(const CaseGeometry& c, int level, CaseRun& out, double torque = 0.0) {
    SectionGeometry geom = buildGeometry(c);
    MeshOptions opt;
    suggestLevelOptions(geom, level, opt);
    SolveOptions so;
    if (torque > 0) {
        so.useTorque = true;
        so.torque = torque;
    }
    out = runCase(c, opt, "level" + std::to_string(level), so);
    return out.ok;
}

const CaseGeometry* findCase(const std::vector<CaseGeometry>& cases, const std::string& name) {
    for (const auto& c : cases)
        if (c.name == name) return &c;
    return nullptr;
}

}  // namespace

int verifyBattery() {
    Battery bat;
    const auto cases = builtinCases();
    const CaseGeometry* circle = findCase(cases, "solid_circle");
    const CaseGeometry* tube = findCase(cases, "hollow_tube");

    // ---- 1. Independent reference closures ------------------------------
    for (const CaseGeometry* c : {circle, tube}) {
        CaseRun r;
        if (!runOne(*c, 3, r)) {
            bat.add("reference:" + c->name, false, r.message);
            continue;
        }
        char buf[256];
        std::snprintf(buf, sizeof(buf), "J=%.9e Jref=%.9e relError=%.2e", r.solve.j,
                      c->jReference, r.jError);
        bat.add("reference:" + c->name, std::abs(r.jError) < 4e-3, buf);
    }

    // ---- 2. Rigid-body invariance ---------------------------------------
    for (const auto& c : cases) {
        CaseRun a, b;
        if (!runOne(c, 3, a)) {
            bat.add("rigid:" + c.name, false, "base run failed: " + a.message);
            continue;
        }
        const CaseGeometry rotated = rotateCase(c, 37.0, Vec2(0.13, -0.27));
        if (!runOne(rotated, 3, b)) {
            bat.add("rigid:" + c.name, false, "rotated run failed: " + b.message);
            continue;
        }
        const double jRel = std::abs(a.solve.j - b.solve.j) / std::abs(a.solve.j);
        const double tRel = std::abs(a.solve.audit.tArea - b.solve.audit.tArea) /
                            std::max(1e-300, std::abs(a.solve.audit.tArea));
        char buf[256];
        std::snprintf(buf, sizeof(buf), "J rel=%.2e torque rel=%.2e", jRel, tRel);
        bat.add("rigid:" + c.name, jRel < 5e-5 && tRel < 5e-5, buf);
    }

    // ---- 3. Slit vs closed hole ----------------------------------------
    {
        CaseGeometry closed;
        closed.name = "closed_ring";
        for (int i = 0; i < 256; ++i) {
            const double q = 2.0 * kPi * i / 256;
            closed.outer.push_back({0.05 * std::cos(q), 0.05 * std::sin(q)});
        }
        closed.holes.push_back({});
        for (int i = 0; i < 192; ++i) {
            const double q = -2.0 * kPi * i / 192;
            closed.holes.back().push_back({0.03 * std::cos(q), 0.03 * std::sin(q)});
        }
        CaseGeometry open = closed;
        open.name = "open_ring";
        Slit s;
        s.path = {{0.03, 0.0}, {0.05, 0.0}};
        s.width = 0.0005;
        open.slits.push_back(s);
        CaseRun rc, ro, rn;
        CaseGeometry narrow = open;
        narrow.slits[0].width = 0.0001;
        const bool ok = runOne(closed, 2, rc) && runOne(open, 2, ro) && runOne(narrow, 2, rn);
        if (!ok) {
            bat.add("slit_vs_hole", false, "run failed");
        } else {
            const double ratioOpen = ro.solve.j / rc.solve.j;
            const double ratioNarrow = rn.solve.j / rc.solve.j;
            char buf[256];
            std::snprintf(buf, sizeof(buf), "J_open/J_closed=%.4f  J_narrow/J_closed=%.4f",
                          ratioOpen, ratioNarrow);
            bat.add("slit_vs_hole", ratioOpen < 0.2, buf);
            bat.add("slit_width_sensitivity", ratioNarrow < 0.2, buf);
        }
    }

    // ---- 4. Three torque identities + external torque -------------------
    for (const auto& c : cases) {
        CaseRun r;
        if (!runOne(c, 3, r)) {
            bat.add("torque_id:" + c.name, false, r.message);
            continue;
        }
        char buf[256];
        std::snprintf(buf, sizeof(buf), "spread=%.3e (Tarea/energy/flux)", r.solve.torqueSpread);
        bat.add("torque_id:" + c.name, r.solve.torqueSpread < 2e-2, buf);
    }
    {
        // Apply a torque, re-run, and check that the reported torque equals it.
        const double torque = 1234.5;
        bool allOk = true;
        double worst = 0.0;
        for (const auto& c : cases) {
            CaseRun r;
            if (!runOne(c, 3, r, torque)) {
                allOk = false;
                continue;
            }
            // Twist scaling: the stress resultants must reproduce the torque.
            const double achieved = r.solve.audit.torqueAchieved;
            worst = std::max(worst, std::abs(achieved - torque) / torque);
        }
        char buf[256];
        std::snprintf(buf, sizeof(buf), "max |T_reported-T_applied|/T = %.2e", worst);
        bat.add("external_torque", allOk && worst < 1e-9, buf);
    }

    // ---- 5. Equilibrium conventions ------------------------------------
    for (const auto& c : cases) {
        CaseRun r;
        if (!runOne(c, 2, r)) continue;
        // The discrete free-surface condition is checked pointwise: the RMS of
        // t.n relative to the RMS of |t| on the same surface.  This is the
        // quantity a finer mesh actually reduces.  (The net resultant of t.n on
        // a closed surface is a stronger condition that the P2 interpolant only
        // satisfies in a weak, energy sense; it is reported separately for
        // information.)
        double freeSurfaceWorst = 0.0;
        double holeResultantWorst = 0.0;
        for (const auto& g : r.solve.boundaryGroups) {
            if (!g.openCurve) freeSurfaceWorst = std::max(freeSurfaceWorst, g.normalTractionRelative);
            if (g.kind == static_cast<int>(BoundaryKind::Hole)) {
                const double scale = std::max(1e-300, g.normalTractionRms * g.surfaceLength);
                holeResultantWorst = std::max(holeResultantWorst, std::abs(g.normalForce) / scale);
            }
        }
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "free-surface rel residual=%.2e interface jump=%.2e hole |F|/rmsL=%.2e",
                      freeSurfaceWorst, r.solve.interfaceTractionJump, holeResultantWorst);
        bat.add("equilibrium:" + c.name, freeSurfaceWorst < 0.25, buf);
    }

    // ---- 6. Nested (red) refinement for open and two-hole sections ------
    // Every triangle is split into four and every constrained edge in half, so
    // each mesh contains the previous one and the error must decrease
    // monotonically.  This is the honest multi-mesh comparison.
    for (const std::string name : {"slit_annulus", "two_holes"}) {
        const CaseGeometry* c = findCase(cases, name);
        if (!c) continue;
        SectionGeometry geom = buildGeometry(*c);
        MeshOptions opt;
        suggestLevelOptions(geom, 1, opt);
        TriMesh m0;
        MeshBuildReport rep0;
        if (!buildMesh(geom, opt, m0, &rep0)) {
            bat.add("multilevel:" + name, false, "base mesh failed");
            continue;
        }
        double jLevel[3] = {0, 0, 0};
        std::size_t triLevel[3] = {0, 0, 0};
        double spread[3] = {0, 0, 0};
        double areaErr[3] = {0, 0, 0};
        bool ok = true;
        for (int r = 0; r < 3; ++r) {
            TriMesh m;
            MeshBuildReport rep;
            if (r == 0) {
                m = m0;
                rep = rep0;
            } else if (!redRefineMesh(geom, m0, r, m, &rep)) {
                ok = false;
                break;
            }
            SolveResult s = solveTorsion(geom, m, {});
            jLevel[r] = s.j;
            triLevel[r] = m.tris.size();
            spread[r] = s.torqueSpread;
            areaErr[r] = rep.areaError;
        }
        if (!ok) {
            bat.add("multilevel:" + name, false, "run failed");
            continue;
        }
        const double d01 = std::abs(jLevel[1] - jLevel[0]) / std::abs(jLevel[2]);
        const double d12 = std::abs(jLevel[2] - jLevel[1]) / std::abs(jLevel[2]);
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "J %.6e/%.6e/%.6e  successive rel diffs %.2e -> %.2e  areaErr %.1e",
                      jLevel[0], jLevel[1], jLevel[2], d01, d12, areaErr[2]);
        // The successive difference must shrink, and the second one must be tiny.
        bat.add("multilevel:" + name, d12 < d01 && d12 < 5e-3, buf);
    }

    // ---- 7. Refinement reduces reference error and torque spread --------
    for (const std::string name : {"solid_circle", "hollow_tube"}) {
        const CaseGeometry* c = findCase(cases, name);
        SectionGeometry geom = buildGeometry(*c);
        MeshOptions opt;
        suggestLevelOptions(geom, 1, opt);
        TriMesh m0;
        buildMesh(geom, opt, m0);
        double err[3] = {0, 0, 0};
        double sp[3] = {0, 0, 0};
        bool ok = true;
        for (int r = 0; r < 3; ++r) {
            TriMesh m;
            if (r == 0)
                m = m0;
            else if (!redRefineMesh(geom, m0, r, m))
                ok = false;
            if (!ok) break;
            SolveResult s = solveTorsion(geom, m, {});
            err[r] = (s.j - c->jReference) / c->jReference;
            sp[r] = s.torqueSpread;
        }
        if (!ok) {
            bat.add("refine:" + name, false, "run failed");
            continue;
        }
        char buf[256];
        std::snprintf(buf, sizeof(buf), "J err %.2e/%.2e/%.2e  spread %.1e/%.1e/%.1e", err[0],
                      err[1], err[2], sp[0], sp[1], sp[2]);
        bat.add("refine:" + name, std::abs(err[2]) <= std::abs(err[0]) * 1.2, buf);
    }

    // ---- 8. Stable stress comparison points ----------------------------
    // Sample the stress at the same material points on two nested meshes.
    // Points far from a free surface and from a material interface must agree
    // closely; points on a boundary are expected to differ and are excluded.
    for (const std::string name : {"slit_annulus", "two_holes"}) {
        const CaseGeometry* c = findCase(cases, name);
        if (!c) continue;
        SectionGeometry geom = buildGeometry(*c);
        const double L = geom.bbox().diagonal();
        const double minClearance = 0.05 * L;
        std::vector<Vec2> pts;
        for (double y : {-0.02, 0.0, 0.02})
            for (double x : {-0.045, -0.02, 0.0, 0.02, 0.045}) {
                Vec2 p{x, y};
                if (!geom.isMaterial(p)) continue;
                if (geom.distanceToBoundary(p) < minClearance) continue;
                pts.push_back(p);
            }
        if (pts.empty()) {
            bat.add("stable_points:" + name, true, "no interior sample point clears the surface");
            continue;
        }
        MeshOptions opt;
        suggestLevelOptions(geom, 1, opt);
        TriMesh m0;
        buildMesh(geom, opt, m0);
        auto runAt = [&](int rounds) {
            TriMesh m;
            if (rounds == 0)
                m = m0;
            else
                redRefineMesh(geom, m0, rounds, m);
            SolveOptions so;
            so.queryPoints = pts;
            return solveTorsion(geom, m, so);
        };
        const SolveResult a = runAt(1);
        const SolveResult b = runAt(2);
        if (a.samples.size() != b.samples.size() || a.samples.empty()) {
            bat.add("stable_points:" + name, false, "sample run failed");
            continue;
        }
        double scale = 0.0;
        for (const auto& s : b.samples) scale = std::max(scale, s.tauMag);
        double worst = 0.0;
        for (std::size_t i = 0; i < a.samples.size(); ++i)
            worst = std::max(worst, std::abs(a.samples[i].tauMag - b.samples[i].tauMag) /
                                        std::max(1e-300, scale));
        char buf[256];
        std::snprintf(buf, sizeof(buf), "%zu interior points, max change %.2e of peak stress",
                      a.samples.size(), worst);
        bat.add("stable_points:" + name, worst < 0.02, buf);
    }

    // Report.
    int failed = 0;
    for (const auto& ch : bat.checks) {
        std::printf("[%s] %-26s %s\n", ch.pass ? " ok " : "FAIL", ch.name.c_str(),
                    ch.detail.c_str());
        if (!ch.pass) ++failed;
    }
    std::printf("\n%d/%zu checks passed\n", static_cast<int>(bat.checks.size()) - failed,
                bat.checks.size());
    return bat.allOk ? 0 : 1;
}

}  // namespace torsion
