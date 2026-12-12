#include "moldcool/case.hpp"

#include <algorithm>
#include <cmath>
#include <set>
#include <sstream>
#include <stdexcept>

namespace moldcool {

BcSpec Condition::at(double t) const {
    BcSpec cur = baseline;
    for (const auto& ev : events) {
        if (ev.time <= t + 1e-12) cur = ev.bc;
        else break;
    }
    return cur;
}

double Condition::lastEventTime() const {
    return events.empty() ? 0.0 : events.back().time;
}

int Case::materialIndexOf(const std::string& id) const {
    auto it = materialIndex.find(id);
    if (it == materialIndex.end())
        throw std::runtime_error("case '" + name + "': unknown material id '" + id + "'");
    return it->second;
}

const Material& Case::material(const std::string& id) const {
    return materials[materialIndexOf(id)];
}

static Vec2 parseVec2(const Json& j, const std::string& what) {
    const Json& a = j;
    if (!a.isArray() || a.asArray().size() != 2)
        throw std::runtime_error(what + " must be a [x, y] array");
    return {a.atIndex(0).asNumber(), a.atIndex(1).asNumber()};
}

BcSpec parseBcSpec(const Json& j) {
    BcSpec bc;
    std::string type = j.at("type").asString();
    if (type == "fixed_temperature" || type == "temperature" || type == "dirichlet") {
        bc.type = BcType::Dirichlet;
        bc.temperature = j.at("temperature").asNumber();
    } else if (type == "convection" || type == "robin" || type == "cooling") {
        bc.type = BcType::Robin;
        bc.h = j.at("h").asNumber();
        bc.ambient = j.has("ambient") ? j.at("ambient").asNumber()
                     : (j.has("ambient_temperature") ? j.at("ambient_temperature").asNumber() : 20.0);
    } else if (type == "flux" || type == "heat_flux") {
        bc.type = BcType::Flux;
        bc.flux = j.at("flux").asNumber();
    } else if (type == "insulated" || type == "adiabatic" || type == "none") {
        bc.type = BcType::Adiabatic;
    } else {
        throw std::runtime_error("unknown boundary condition type '" + type + "'");
    }
    return bc;
}

static Condition parseCondition(const Json& j) {
    Condition c;
    if (j.has("baseline")) c.baseline = parseBcSpec(j.at("baseline"));
    else c.baseline = parseBcSpec(j); // shorthand: the condition itself
    if (j.has("events")) {
        for (const Json& ej : j.at("events").asArray()) {
            BcEvent ev;
            ev.time = ej.at("time").asNumber();
            ev.bc = parseBcSpec(ej);
            c.events.push_back(ev);
        }
        std::sort(c.events.begin(), c.events.end(),
                  [](const BcEvent& a, const BcEvent& b) { return a.time < b.time; });
        for (size_t i = 1; i < c.events.size(); ++i) {
            if (c.events[i].time == c.events[i - 1].time)
                throw std::runtime_error("condition events must have distinct times");
        }
    }
    return c;
}

Case parseCase(const Json& root, const std::string& sourceName) {
    Case c;
    c.name = root.has("name") ? root.at("name").asString() : sourceName;
    if (root.has("format")) c.format = root.at("format").asString();

    std::string unit = root.has("coordinate_unit") ? root.at("coordinate_unit").asString() : "mm";
    if (unit == "mm" || unit == "millimeter" || unit == "millimetre") c.coordScale = 0.001;
    else if (unit == "m" || unit == "meter" || unit == "metre") c.coordScale = 1.0;
    else if (unit == "cm") c.coordScale = 0.01;
    else throw std::runtime_error("unsupported coordinate_unit '" + unit + "'");
    const double S = c.coordScale;

    if (root.has("initial_temperature")) c.tInitial = root.at("initial_temperature").asNumber();
    else if (root.has("T0")) c.tInitial = root.at("T0").asNumber();

    // ---- materials ----
    if (!root.has("materials") || !root.at("materials").isArray())
        throw std::runtime_error("case must contain a 'materials' array");
    std::set<std::string> matIds;
    for (const Json& mj : root.at("materials").asArray()) {
        Material m;
        m.id = mj.at("id").asString();
        m.k = mj.at("k").asNumber();
        m.rho = mj.has("rho") ? mj.at("rho").asNumber() : 7800.0;
        m.cp = mj.has("cp") ? mj.at("cp").asNumber() : 480.0;
        if (m.k <= 0 || m.rho <= 0 || m.cp <= 0)
            throw std::runtime_error("material '" + m.id + "' must have positive k, rho, cp");
        if (!matIds.insert(m.id).second) throw std::runtime_error("duplicate material id '" + m.id + "'");
        c.materialIndex[m.id] = static_cast<int>(c.materials.size());
        c.materials.push_back(m);
    }

    // ---- geometry edges ----
    const Json& geom = root.at("geometry");
    if (geom.has("edges")) {
        for (const Json& ej : geom.at("edges").asArray()) {
            Edge e;
            e.id = ej.at("id").asString();
            std::string type = ej.has("type") ? ej.at("type").asString() : "line";
            if (type == "line") {
                e.isArc = false;
                Vec2 a = parseVec2(ej.at("a"), "edge '" + e.id + "' a");
                Vec2 b = parseVec2(ej.at("b"), "edge '" + e.id + "' b");
                e.p0 = a * S; e.p1 = b * S;
            } else if (type == "arc" || type == "ellipse_arc") {
                e.isArc = true;
                Vec2 cen = parseVec2(ej.at("center"), "arc '" + e.id + "' center");
                const Json& axes = ej.at("axes");
                if (!axes.isArray() || axes.asArray().size() != 2)
                    throw std::runtime_error("arc '" + e.id + "' needs axes [a,b]");
                double aa = axes.atIndex(0).asNumber() * S;
                double bb = axes.atIndex(1).asNumber() * S;
                std::string au = ej.has("angle_unit") ? ej.at("angle_unit").asString() : "deg";
                double kAng = (au == "deg" || au == "degree" || au == "degrees") ? kPi / 180.0 : 1.0;
                double t0 = ej.at("angle_start").asNumber() * kAng;
                double t1 = ej.at("angle_end").asNumber() * kAng;
                while (t1 <= t0) t1 += 2.0 * kPi; // positive sweep
                if (t1 - t0 > 2.0 * kPi + 1e-9)
                    throw std::runtime_error("arc '" + e.id + "' sweep exceeds 2*pi; split it");
                e.arc = {cen * S, aa, bb, t0, t1};
                e.p0 = e.arc.point(t0);
                e.p1 = e.arc.point(t1);
            } else {
                throw std::runtime_error("edge '" + e.id + "' has unknown type '" + type + "'");
            }
            if (c.geometry.edges.count(e.id))
                throw std::runtime_error("duplicate edge id '" + e.id + "'");
            c.geometry.edges[e.id] = e;
        }
    }

    // ---- loops ----
    if (geom.has("loops")) {
        for (const Json& lj : geom.at("loops").asArray()) {
            Loop lp;
            lp.id = lj.at("id").asString();
            lp.role = lj.has("role") ? lj.at("role").asString() : "chain";
            for (const Json& refj : lj.at("edges").asArray()) {
                EdgeRef ref;
                if (refj.isString()) {
                    ref.edge = refj.asString();
                } else {
                    ref.edge = refj.at("edge").asString();
                    ref.reverse = refj.has("reverse") && refj.at("reverse").asBool();
                }
                if (!c.geometry.edges.count(ref.edge))
                    throw std::runtime_error("loop '" + lp.id + "' references unknown edge '" + ref.edge + "'");
                lp.refs.push_back(ref);
            }
            c.geometry.loops.push_back(std::move(lp));
        }
    }

    c.outerLoop = root.at("outer_loop").asString();
    if (!c.geometry.loop(c.outerLoop))
        throw std::runtime_error("outer_loop '" + c.outerLoop + "' not found in geometry.loops");

    if (root.has("holes")) {
        for (const Json& hj : root.at("holes").asArray()) {
            Case::Hole h;
            h.loop = hj.at("loop").asString();
            if (!c.geometry.loop(h.loop))
                throw std::runtime_error("hole loop '" + h.loop + "' not found");
            Vec2 seed = parseVec2(hj.at("seed"), "hole '" + h.loop + "' seed");
            h.seed = seed * S;
            c.holes.push_back(h);
        }
    }

    // ---- mesh / solve parameters ----
    if (root.has("mesh")) {
        const Json& mj = root.at("mesh");
        if (mj.has("max_edge")) c.meshMaxEdge = mj.at("max_edge").asNumber() * S;
        if (mj.has("sag")) c.meshSag = mj.at("sag").asNumber() * S;
        if (mj.has("area_cap")) c.areaCap = mj.at("area_cap").asNumber() * S * S;
        if (mj.has("dt_max")) c.dtMax = mj.at("dt_max").asNumber();
        if (mj.has("theta")) c.theta = mj.at("theta").asNumber();
        if (mj.has("cg_tol")) c.cgTol = mj.at("cg_tol").asNumber();
        if (mj.has("cg_max_iter")) c.cgMaxIter = mj.at("cg_max_iter").asInt();
    }
    if (!(c.theta > 0.0 && c.theta <= 1.0))
        throw std::runtime_error("mesh.theta must be in (0,1]");
    if (c.meshSag <= 0) c.meshSag = c.meshMaxEdge * 0.02;

    // ---- boundary groups ----
    std::map<std::string, std::string> edgeToLoop;
    for (const Loop& lp : c.geometry.loops)
        for (const EdgeRef& r : lp.refs) edgeToLoop[r.edge] = lp.id;

    std::set<std::string> boundaryEdges;
    for (const EdgeRef& r : c.geometry.loop(c.outerLoop)->refs) boundaryEdges.insert(r.edge);
    for (const auto& h : c.holes)
        for (const EdgeRef& r : c.geometry.loop(h.loop)->refs) boundaryEdges.insert(r.edge);

    std::set<std::string> coveredEdges;
    if (root.has("bc_groups")) {
        for (const Json& gj : root.at("bc_groups").asArray()) {
            BcGroup g;
            g.id = gj.at("id").asString();
            g.condition = parseCondition(gj.at("condition"));
            for (const Json& ej : gj.at("edges").asArray()) {
                std::string eid = ej.isString() ? ej.asString() : ej.at("edge").asString();
                if (!c.geometry.edges.count(eid))
                    throw std::runtime_error("bc group '" + g.id + "' references unknown edge '" + eid + "'");
                if (!boundaryEdges.count(eid))
                    throw std::runtime_error("bc group '" + g.id + "' assigns BC to interior edge '" + eid +
                                             "'; only outer/hole loop edges may carry boundary conditions");
                if (!coveredEdges.insert(eid).second)
                    throw std::runtime_error("edge '" + eid + "' is assigned to multiple bc groups");
                g.edges.push_back(eid);
            }
            bool allOuter = true;
            for (const auto& eid : g.edges)
                if (edgeToLoop[eid] != c.outerLoop) allOuter = false;
            g.outer = allOuter;
            c.groups.push_back(std::move(g));
        }
    }
    for (const auto& eid : boundaryEdges) {
        if (!coveredEdges.count(eid))
            throw std::runtime_error("boundary edge '" + eid + "' (loop '" + edgeToLoop[eid] +
                                     "') has no bc_group; every outer/hole edge needs a condition");
    }

    // ---- material pieces / region seeds ----
    if (root.has("pieces")) {
        for (const Json& pj : root.at("pieces").asArray()) {
            Piece p;
            p.id = pj.at("id").asString();
            p.material = pj.at("material").asString();
            (void)c.materialIndexOf(p.material); // validate
            Vec2 seed = parseVec2(pj.at("seed"), "piece '" + p.id + "' seed");
            p.seed = seed * S;
            p.isInsert = pj.has("role") && pj.at("role").asString() == "insert";
            if (pj.has("max_area")) p.maxArea = pj.at("max_area").asNumber() * S * S;
            c.pieces.push_back(std::move(p));
        }
    }

    // ---- probes ----
    if (root.has("probes")) {
        for (const Json& pj : root.at("probes").asArray()) {
            Probe pr;
            pr.id = pj.at("id").asString();
            pr.group = pj.has("group") ? pj.at("group").asString() : "";
            if (pj.has("position")) {
                pr.p = parseVec2(pj.at("position"), "probe '" + pr.id + "'") * S;
            } else if (pj.has("on_edge")) {
                std::string eid = pj.at("on_edge").asString();
                double u = pj.has("u") ? pj.at("u").asNumber() : 0.5;
                const Edge* e = c.geometry.edge(eid);
                if (!e) throw std::runtime_error("probe '" + pr.id + "' references unknown edge '" + eid + "'");
                pr.p = e->pointAt(u); // already in SI (edges scaled at load)
            } else {
                throw std::runtime_error("probe '" + pr.id + "' needs position or on_edge");
            }
            c.probes.push_back(std::move(pr));
        }
    }

    // ---- output times ----
    if (root.has("output") && root.at("output").has("times")) {
        for (const Json& tj : root.at("output").at("times").asArray())
            c.times.push_back(tj.asNumber());
    } else if (root.has("times")) {
        for (const Json& tj : root.at("times").asArray())
            c.times.push_back(tj.asNumber());
    }
    std::sort(c.times.begin(), c.times.end());
    c.times.erase(std::unique(c.times.begin(), c.times.end(),
                              [](double a, double b) { return std::abs(a - b) <= 1e-12; }),
                  c.times.end());
    for (double t : c.times)
        if (t < 0) throw std::runtime_error("output times must be non-negative");

    // ---- optional independent polar reference spec ----
    if (root.has("polar_reference")) {
        const Json& pr = root.at("polar_reference");
        c.polar.enabled = true;
        c.polar.R = pr.at("R").asNumber(); // already metres by convention
        c.polar.interfaceR = pr.has("interface_r") ? pr.at("interface_r").asNumber() : 0.0;
        c.polar.N = pr.has("N") ? pr.at("N").asInt() : 1600;
        c.polar.dtMax = pr.has("dt_max") ? pr.at("dt_max").asNumber() : 0.05;
        c.polar.theta = pr.has("theta") ? pr.at("theta").asNumber() : 0.5;
        if (pr.has("material")) c.polar.materialId = pr.at("material").asString();
        if (pr.has("inner_material")) c.polar.innerMaterial = pr.at("inner_material").asString();
        if (pr.has("outer_material")) c.polar.outerMaterial = pr.at("outer_material").asString();
        if (c.polar.interfaceR <= 0.0) (void)c.materialIndexOf(c.polar.materialId);
        else {
            (void)c.materialIndexOf(c.polar.innerMaterial);
            (void)c.materialIndexOf(c.polar.outerMaterial);
        }
    }

    // ---- orient boundary loops so the solid is on the left ----
    auto tess = c.geometry.tessellateEdges(c.meshMaxEdge, c.meshSag);
    Loop* outer = c.geometry.loop(c.outerLoop);
    if (outer->signedArea(tess) < 0) outer->reverse();
    for (const auto& h : c.holes) {
        Loop* hl = c.geometry.loop(h.loop);
        if (hl->signedArea(tess) > 0) hl->reverse(); // holes must be clockwise
    }

    return c;
}

Case loadCase(const std::string& path) {
    Json root = Json::parseFile(path);
    return parseCase(root, path);
}

} // namespace moldcool
