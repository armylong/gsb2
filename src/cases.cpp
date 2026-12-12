#include "torsion/cases.hpp"


#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace torsion {

namespace {

constexpr double kPi = 3.141592653589793238462643383279502884;

Loop makeCircle(double r, int segments, const Vec2& center = Vec2(0, 0)) {
    Loop l;
    l.reserve(static_cast<std::size_t>(segments));
    for (int i = 0; i < segments; ++i) {
        const double a = 2.0 * kPi * static_cast<double>(i) / segments;
        l.push_back({center.x + r * std::cos(a), center.y + r * std::sin(a)});
    }
    return l;
}

Loop parseLoopJson(const nlohmann::json& j) {
    Loop l;
    if (j.is_array()) {
        if (!j.empty() && j[0].is_array()) {
            for (const auto& p : j) l.push_back({p[0].get<double>(), p[1].get<double>()});
        } else if (!j.empty() && j[0].is_object()) {
            for (const auto& p : j) l.push_back({p["x"].get<double>(), p["y"].get<double>()});
        } else {
            for (std::size_t i = 0; i + 1 < j.size(); i += 2)
                l.push_back({j[i].get<double>(), j[i + 1].get<double>()});
        }
        return l;
    }
    if (j.is_object()) {
        const std::string type = j.value("type", "circle");
        if (type == "circle") {
            const double r = j.at("r").get<double>();
            const int n = j.value("segments", 256);
            Vec2 c{0, 0};
            if (j.contains("center")) c = {j["center"][0].get<double>(), j["center"][1].get<double>()};
            return makeCircle(r, n, c);
        }
        if (type == "polygon") return parseLoopJson(j.at("points"));
    }
    throw std::runtime_error("unrecognised loop description");
}

double circleJ(double r) { return 0.5 * kPi * std::pow(r, 4.0); }
double annulusJ(double a, double b) { return 0.5 * kPi * (std::pow(b, 4.0) - std::pow(a, 4.0)); }

}  // namespace

CaseGeometry parseCase(const nlohmann::json& j) {
    CaseGeometry c;
    c.name = j.value("name", std::string("case"));
    c.kind = j.value("kind", std::string(""));
    if (j.contains("outer")) c.outer = parseLoopJson(j.at("outer"));
    if (j.contains("holes"))
        for (const auto& h : j.at("holes")) c.holes.push_back(parseLoopJson(h));
    if (j.contains("slits")) {
        for (const auto& s : j.at("slits")) {
            Slit slit;
            slit.name = s.value("name", std::string(""));
            slit.width = s.value("width", 0.0);
            for (const auto& p : s.at("path"))
                slit.path.push_back({p[0].get<double>(), p[1].get<double>()});
            c.slits.push_back(std::move(slit));
        }
    }
    if (j.contains("materials")) {
        for (const auto& m : j.at("materials")) {
            MaterialRegion r;
            r.name = m.value("name", std::string("material"));
            r.G = m.at("G").get<double>();
            if (m.contains("loops"))
                for (const auto& l : m.at("loops")) r.loops.push_back(parseLoopJson(l));
            c.materials.push_back(std::move(r));
        }
    }
    c.defaultG = j.value("defaultG", 1.0);
    c.jReference = j.value("jReference", 0.0);
    c.jReferenceFormula = j.value("jReferenceFormula", std::string(""));
    return c;
}

SectionGeometry buildGeometry(const CaseGeometry& c) {
    SectionSpec spec;
    spec.outer = c.outer;
    spec.holes = c.holes;
    spec.slits = c.slits;
    spec.materials = c.materials;
    spec.defaultG = c.defaultG;
    if (spec.outer.size() < 3) throw std::runtime_error("case has no valid outer loop");
    return SectionGeometry(spec);
}

CaseRun runCase(const CaseGeometry& c, const MeshOptions& options, const std::string& levelName,
                const SolveOptions& solveOptions) {
    CaseRun run;
    run.caseName = c.name;
    run.levelName = levelName;
    run.jReference = c.jReference;
    try {
        const SectionGeometry geom = buildGeometry(c);
        if (!buildMesh(geom, options, run.mesh, &run.meshReport)) {
            run.message = run.meshReport.message;
            return run;
        }
        SolveOptions so = solveOptions;
        so.jReference = c.jReference;
        run.solve = solveTorsion(geom, run.mesh, so);
        run.ok = run.solve.ok;
        run.message = run.solve.message;
        if (run.ok && c.jReference != 0.0) run.jError = (run.solve.j - c.jReference) / c.jReference;
    } catch (const std::exception& e) {
        run.message = e.what();
        run.ok = false;
    }
    return run;
}

nlohmann::json runToJson(const CaseRun& run, bool includeStressSamples) {
    using nlohmann::json;
    json o;
    o["case"] = run.caseName;
    o["level"] = run.levelName;
    o["ok"] = run.ok;
    o["message"] = run.message;
    if (!run.ok) return o;
    const SolveResult& r = run.solve;
    o["nodes"] = run.mesh.nodes.size();
    o["triangles"] = run.mesh.tris.size();
    o["minAngleDeg"] = run.meshReport.minAngleDeg;
    o["areaError"] = run.meshReport.areaError;
    o["momentError"] = run.meshReport.momentError;
    o["j"] = r.j;
    o["twist"] = r.twist;
    o["jReference"] = run.jReference;
    o["jError"] = run.jError;
    o["torqueSpread"] = r.torqueSpread;
    o["surfaceForceResidual"] = r.surfaceForceResidual;
    o["interfaceTractionJump"] = r.interfaceTractionJump;
    json a;
    a["polarMoment"] = r.audit.polarMoment;
    a["strainEnergy2U"] = r.audit.strainEnergy2U;
    a["jEnergy"] = r.audit.jEnergy;
    a["tArea"] = r.audit.tArea;
    a["tBoundary"] = r.audit.tBoundary;
    a["fluxOuter"] = r.audit.fluxOuter;
    a["fluxHoles"] = r.audit.fluxHoles;
    a["fluxSlits"] = r.audit.fluxSlits;
    o["audit"] = a;
    json groups = json::array();
    for (const auto& g : r.boundaryGroups) {
        groups.push_back({{"kind", boundaryKindName(static_cast<BoundaryKind>(g.kind))},
                          {"group", g.group},
                          {"openCurve", g.openCurve},
                          {"normalForce", g.normalForce},
                          {"normalTractionRms", g.normalTractionRms},
                          {"normalTractionMax", g.normalTractionMax},
                          {"normalTractionRelative", g.normalTractionRelative},
                          {"length", g.surfaceLength}});
    }
    o["boundaryGroups"] = groups;
    if (includeStressSamples) {
        json samples = json::array();
        for (const auto& s : r.samples) {
            samples.push_back({{"x", s.position.x},
                               {"y", s.position.y},
                               {"tauXZ", s.tauXZ},
                               {"tauYZ", s.tauYZ},
                               {"tauMag", s.tauMag},
                               {"distanceToBoundary", s.distanceToBoundary},
                               {"conditionProxy", s.conditionProxy},
                               {"boundaryKind", s.boundaryKind}});
        }
        o["stressSamples"] = samples;
    }
    return o;
}

std::vector<CaseGeometry> builtinCases() {
    std::vector<CaseGeometry> cases;

    {
        CaseGeometry c;
        c.name = "solid_circle";
        c.kind = "circle";
        c.outer = makeCircle(1.0, 256);
        c.jReference = circleJ(1.0);
        c.jReferenceFormula = "pi R^4 / 2";
        cases.push_back(std::move(c));
    }
    {
        CaseGeometry c;
        c.name = "hollow_tube";
        c.kind = "annulus";
        c.outer = makeCircle(1.0, 256);
        c.holes.push_back(makeCircle(0.4, 192));
        c.jReference = annulusJ(0.4, 1.0);
        c.jReferenceFormula = "pi (R^4 - r^4) / 2";
        cases.push_back(std::move(c));
    }
    {
        CaseGeometry c;
        c.name = "round_hole_plate";
        c.kind = "polygon";
        c.outer = {{-0.06, -0.04}, {0.06, -0.04}, {0.06, 0.04}, {-0.06, 0.04}};
        c.holes.push_back(makeCircle(0.012, 128, Vec2(0.015, 0.008)));
        cases.push_back(std::move(c));
    }
    {
        CaseGeometry c;
        c.name = "slit_annulus";
        c.kind = "slit_annulus";
        c.outer = makeCircle(0.05, 256);
        c.holes.push_back(makeCircle(0.03, 192));
        Slit s;
        s.name = "radial_slit";
        s.path = {{0.03, 0.0}, {0.05, 0.0}};
        s.width = 0.001;
        c.slits.push_back(std::move(s));
        cases.push_back(std::move(c));
    }
    {
        CaseGeometry c;
        c.name = "two_holes";
        c.kind = "polygon";
        c.outer = {{-0.06, -0.04}, {0.06, -0.04}, {0.06, 0.04}, {-0.06, 0.04}};
        c.holes.push_back(makeCircle(0.010, 128, Vec2(-0.028, 0.0)));
        c.holes.push_back(makeCircle(0.010, 128, Vec2(0.028, 0.0)));
        cases.push_back(std::move(c));
    }
    {
        CaseGeometry c;
        c.name = "piecewise_inclusion";
        c.kind = "polygon";
        c.outer = {{-0.06, -0.04}, {0.06, -0.04}, {0.06, 0.04}, {-0.06, 0.04}};
        c.defaultG = 1.0;
        MaterialRegion r;
        r.name = "stiff";
        r.G = 3.0;
        // Strictly interior, smoothly curved inclusion.  A rectangular one
        // would put four corner singularities on the interface; a circular one
        // has a smooth interface and is the cleaner demonstration that the
        // two-sided traction audit converges.
        r.loops.push_back(makeCircle(0.015, 192, Vec2(0.0, 0.0)));
        c.materials.push_back(std::move(r));
        cases.push_back(std::move(c));
    }
    return cases;
}

nlohmann::json caseToJson(const CaseGeometry& c) {
    using nlohmann::json;
    // A loop that is a regular polygon on a circle is written back as a circle
    // descriptor so the exported case stays compact and round-trippable.
    auto circleDesc = [](const Loop& l, json& out) {
        if (l.size() < 12) return false;
        Vec2 ctr{0, 0};
        for (const auto& p : l) ctr += p;
        ctr = ctr / static_cast<double>(l.size());
        double r = 0.0;
        for (const auto& p : l) r += norm(p - ctr);
        r /= static_cast<double>(l.size());
        if (r <= 0.0) return false;
        for (const auto& p : l) {
            if (std::abs(norm(p - ctr) - r) > 2e-3 * r) return false;
        }
        // Chord check: consecutive points must be equal angular steps.
        const double step = 2.0 * kPi / static_cast<double>(l.size());
        for (std::size_t i = 0; i < l.size(); ++i) {
            const Vec2 a = l[i] - ctr, b = l[(i + 1) % l.size()] - ctr;
            double ang = std::atan2(cross(a, b), dot(a, b));
            if (std::abs(std::abs(ang) - step) > 0.3 * step) return false;
        }
        out = {{"type", "circle"}, {"r", r}, {"segments", l.size()}};
        if (norm(ctr) > 1e-12 * std::max(1.0, r)) out["center"] = {ctr.x, ctr.y};
        return true;
    };
    auto loopJson = [&](const Loop& l) {
        json desc;
        if (circleDesc(l, desc)) return desc;
        json a = json::array();
        for (const auto& p : l) a.push_back({p.x, p.y});
        return a;
    };
    json o;
    o["name"] = c.name;
    if (!c.kind.empty()) o["kind"] = c.kind;
    o["outer"] = loopJson(c.outer);
    if (!c.holes.empty()) {
        o["holes"] = json::array();
        for (const auto& h : c.holes) o["holes"].push_back(loopJson(h));
    }
    if (!c.slits.empty()) {
        o["slits"] = json::array();
        for (const auto& s : c.slits) {
            json pj = json::array();
            for (const auto& p : s.path) pj.push_back({p.x, p.y});
            o["slits"].push_back({{"name", s.name}, {"path", pj}, {"width", s.width}});
        }
    }
    if (!c.materials.empty()) {
        o["materials"] = json::array();
        for (const auto& m : c.materials) {
            json mj;
            mj["name"] = m.name;
            mj["G"] = m.G;
            mj["loops"] = json::array();
            for (const auto& l : m.loops) mj["loops"].push_back(loopJson(l));
            o["materials"].push_back(mj);
        }
    }
    o["defaultG"] = c.defaultG;
    if (c.jReference != 0.0) {
        o["jReference"] = c.jReference;
        o["jReferenceFormula"] = c.jReferenceFormula;
    }
    return o;
}

}  // namespace torsion
