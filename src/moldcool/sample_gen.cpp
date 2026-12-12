#include "moldcool/sample_gen.hpp"

#include "moldcool/geom.hpp"
#include "moldcool/json.hpp"

#include <array>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <set>
#include <sstream>
#include <string>
#include <vector>

namespace moldcool {
namespace {

constexpr double D2R = kPi / 180.0;

Json jvec2(double x, double y) {
    Json a = Json::makeArray();
    a.push(Json(x));
    a.push(Json(y));
    return a;
}

Json arcEdge(const std::string& id, double cx, double cy, double a, double b,
             double a0deg, double a1deg) {
    Json e = Json::makeObject();
    e.set("id", id);
    e.set("type", "arc");
    e.set("center", jvec2(cx, cy));
    Json axes = Json::makeArray();
    axes.push(Json(a));
    axes.push(Json(b));
    e.set("axes", axes);
    e.set("angle_start", a0deg);
    e.set("angle_end", a1deg);
    e.set("angle_unit", "deg");
    return e;
}

Json lineEdge(const std::string& id, double x0, double y0, double x1, double y1) {
    Json e = Json::makeObject();
    e.set("id", id);
    e.set("type", "line");
    e.set("a", jvec2(x0, y0));
    e.set("b", jvec2(x1, y1));
    return e;
}

Json refEdge(const std::string& id, bool reverse = false) {
    if (!reverse) return Json(id);
    Json r = Json::makeObject();
    r.set("edge", id);
    r.set("reverse", true);
    return r;
}

Json materialJson(const std::string& id, double k, double rho, double cp) {
    Json m = Json::makeObject();
    m.set("id", id);
    m.set("k", k);
    m.set("rho", rho);
    m.set("cp", cp);
    return m;
}

struct P {
    std::string id, group;
    double x, y;
};

// Geometry constants (millimetres).
constexpr double AO = 120.0, BO = 85.0;   // outer ellipse
constexpr double AC = 62.0, BC = 38.0;    // central cavity ellipse
constexpr double AIO = 104.0, BIO = 72.0; // insert-band outer ellipse
constexpr double AII = 80.0, BII = 52.0;  // insert-band inner ellipse
constexpr double ASO = 116.0, BSO = 81.0; // thin strip outer ellipse
constexpr double ASI = 111.0, BSI = 76.5; // thin strip inner ellipse
constexpr double RH = 6.0;
const std::array<double, 2> H1 = {58.0, 28.0};
const std::array<double, 2> H2 = {-58.0, -28.0};

std::pair<double, double> ellPoint(double a, double b, double deg) {
    double t = deg * D2R;
    return {a * std::cos(t), b * std::sin(t)};
}

bool solidPoint(double x, double y) {
    double eo = (x * x) / (AO * AO) + (y * y) / (BO * BO);
    double ec = (x * x) / (AC * AC) + (y * y) / (BC * BC);
    double d1 = std::hypot(x - H1[0], y - H1[1]);
    double d2 = std::hypot(x - H2[0], y - H2[1]);
    return eo <= 1.0 && ec >= 1.0 && d1 >= RH && d2 >= RH;
}

Json buildSampleJson(bool uniformVariant) {
    Json root = Json::makeObject();
    root.set("format", "moldcool-case/1");
    root.set("name", uniformVariant ? "sample_mold_uniform" : "sample_mold");
    root.set("description",
             "Elliptical mold ring: 12 inserts of differing conductivity, 3 holes "
             "(central elliptical cavity + 2 cooling channels), 96 outer-wall "
             "condition changes, 200 output times and 2000 probes. Coordinates in mm.");
    root.set("coordinate_unit", "mm");
    root.set("initial_temperature", 190.0);

    // ---- materials ----
    Json mats = Json::makeArray();
    if (uniformVariant) {
        mats.push(materialJson("steel", 45.0, 7800.0, 480.0));
    } else {
        mats.push(materialJson("steel", 45.0, 7800.0, 480.0));   // mold body
        mats.push(materialJson("cu", 165.0, 8900.0, 385.0));     // copper alloy
        mats.push(materialJson("al", 120.0, 2700.0, 900.0));     // aluminium
        mats.push(materialJson("brass", 95.0, 8500.0, 380.0));   // brass
        mats.push(materialJson("tool", 42.0, 7850.0, 460.0));    // tool steel insert
        mats.push(materialJson("ss", 16.0, 7900.0, 500.0));       // stainless
        mats.push(materialJson("low", 10.0, 7600.0, 520.0));     // low-conductivity alloy
        mats.push(materialJson("ceramic", 3.2, 3200.0, 900.0));  // ceramic-like insert
        mats.push(materialJson("thinlow", 2.5, 7200.0, 560.0));  // thin low-k edge A
    }
    root.set("materials", mats);

    // ---- edges ----
    Json edges = Json::makeArray();
    // Outer wall: 24 x 15-degree arcs.
    for (int k = 0; k < 24; ++k)
        edges.push(arcEdge("out_e" + std::to_string(k), 0, 0, AO, BO,
                          15.0 * k, 15.0 * (k + 1)));
    // Central cavity: 12 x 30-degree arcs.
    for (int k = 0; k < 12; ++k)
        edges.push(arcEdge("cav_e" + std::to_string(k), 0, 0, AC, BC,
                          30.0 * k, 30.0 * (k + 1)));
    // Two circular cooling-channel holes.
    edges.push(arcEdge("h1_circle", H1[0], H1[1], RH, RH, 0.0, 360.0));
    edges.push(arcEdge("h2_circle", H2[0], H2[1], RH, RH, 0.0, 360.0));

    // Sector cuts at beta_k = 30k - 15 degrees, k = 0..11.
    for (int k = 0; k < 12; ++k) {
        double beta = 30.0 * k - 15.0;
        auto [xi, yi] = ellPoint(AII, BII, beta);
        auto [xo, yo] = ellPoint(AIO, BIO, beta);
        std::ostringstream id;
        id << "cut_" << (k < 10 ? "0" : "") << k;
        edges.push(lineEdge(id.str(), xi, yi, xo, yo));
    }

    const std::set<int> normalSectors = {0, 1, 2, 4, 5, 6, 7, 8, 10, 11};
    // Normal arc-sector inserts: outer/inner band arcs.
    for (int k : normalSectors) {
        double b0 = 30.0 * k - 15.0;
        double b1 = b0 + 30.0;
        std::ostringstream ka;
        ka << (k < 10 ? "0" : "") << k;
        edges.push(arcEdge("ins_o_" + ka.str(), 0, 0, AIO, BIO, b0, b1));
        edges.push(arcEdge("ins_i_" + ka.str(), 0, 0, AII, BII, b0, b1));
    }
    // Two thin low-conductivity strips in the outer rim (the "thin edges").
    edges.push(arcEdge("stripA_o", 0, 0, ASO, BSO, 79.0, 101.0));
    edges.push(arcEdge("stripA_i", 0, 0, ASI, BSI, 79.0, 101.0));
    {
        auto [xi, yi] = ellPoint(ASI, BSI, 79.0);
        auto [xo, yo] = ellPoint(ASO, BSO, 79.0);
        edges.push(lineEdge("stripA_l", xi, yi, xo, yo));
        auto [xj, yj] = ellPoint(ASI, BSI, 101.0);
        auto [xk, yk] = ellPoint(ASO, BSO, 101.0);
        edges.push(lineEdge("stripA_r", xj, yj, xk, yk));
    }
    edges.push(arcEdge("stripB_o", 0, 0, ASO, BSO, 259.0, 281.0));
    edges.push(arcEdge("stripB_i", 0, 0, ASI, BSI, 259.0, 281.0));
    {
        auto [xi, yi] = ellPoint(ASI, BSI, 259.0);
        auto [xo, yo] = ellPoint(ASO, BSO, 259.0);
        edges.push(lineEdge("stripB_l", xi, yi, xo, yo));
        auto [xj, yj] = ellPoint(ASI, BSI, 281.0);
        auto [xk, yk] = ellPoint(ASO, BSO, 281.0);
        edges.push(lineEdge("stripB_r", xj, yj, xk, yk));
    }

    Json geometry = Json::makeObject();
    geometry.set("edges", edges);

    // ---- loops ----
    Json loops = Json::makeArray();
    {
        Json lp = Json::makeObject();
        lp.set("id", "outer");
        lp.set("role", "outer");
        Json rs = Json::makeArray();
        for (int k = 0; k < 24; ++k) rs.push(refEdge("out_e" + std::to_string(k)));
        lp.set("edges", rs);
        loops.push(lp);
    }
    {
        Json lp = Json::makeObject();
        lp.set("id", "cavity");
        lp.set("role", "hole");
        Json rs = Json::makeArray();
        for (int k = 0; k < 12; ++k) rs.push(refEdge("cav_e" + std::to_string(k)));
        lp.set("edges", rs);
        loops.push(lp);
    }
    {
        Json lp = Json::makeObject();
        lp.set("id", "hole1");
        lp.set("role", "hole");
        Json rs = Json::makeArray();
        rs.push(refEdge("h1_circle"));
        lp.set("edges", rs);
        loops.push(lp);
    }
    {
        Json lp = Json::makeObject();
        lp.set("id", "hole2");
        lp.set("role", "hole");
        Json rs = Json::makeArray();
        rs.push(refEdge("h2_circle"));
        lp.set("edges", rs);
        loops.push(lp);
    }

    auto cutId = [](int k) {
        std::ostringstream id;
        id << "cut_" << (k < 10 ? "0" : "") << k;
        return id.str();
    };
    // 10 normal insert loops.
    for (int k : normalSectors) {
        std::ostringstream ka;
        ka << (k < 10 ? "0" : "") << k;
        Json lp = Json::makeObject();
        lp.set("id", "ins_" + ka.str());
        lp.set("role", "material_piece");
        Json rs = Json::makeArray();
        rs.push(refEdge("ins_o_" + ka.str()));
        int endCut = (k + 1 <= 11) ? k + 1 : 0; // sector 11 closes via cut_00 at 345==-15
        rs.push(refEdge(cutId(endCut), true));
        rs.push(refEdge("ins_i_" + ka.str(), true));
        rs.push(refEdge(cutId(k), false));
        lp.set("edges", rs);
        loops.push(lp);
    }
    // Two thin-strip insert loops.
    auto addStripLoop = [&](const std::string& id, const std::string& op,
                            const std::string& ip, const std::string& l, const std::string& r) {
        Json lp = Json::makeObject();
        lp.set("id", id);
        lp.set("role", "material_piece");
        Json rs = Json::makeArray();
        rs.push(refEdge(op));
        rs.push(refEdge(r, true));
        rs.push(refEdge(ip, true));
        rs.push(refEdge(l, false));
        lp.set("edges", rs);
        loops.push(lp);
    };
    addStripLoop("ins_03_thinA", "stripA_o", "stripA_i", "stripA_l", "stripA_r");
    addStripLoop("ins_09_thinB", "stripB_o", "stripB_i", "stripB_l", "stripB_r");
    geometry.set("loops", loops);
    root.set("geometry", geometry);

    root.set("outer_loop", "outer");
    Json holes = Json::makeArray();
    auto addHole = [&](const std::string& loop, double sx, double sy) {
        Json h = Json::makeObject();
        h.set("loop", loop);
        h.set("seed", jvec2(sx, sy));
        holes.push(h);
    };
    addHole("cavity", 0.0, 0.0);
    addHole("hole1", H1[0], H1[1]);
    addHole("hole2", H2[0], H2[1]);
    root.set("holes", holes);

    // ---- boundary conditions: 96 outer-wall changes ----
    Json groups = Json::makeArray();
    {
        Json g = Json::makeObject();
        g.set("id", "outer_wall");
        Json ge = Json::makeArray();
        for (int k = 0; k < 24; ++k) ge.push(Json("out_e" + std::to_string(k)));
        g.set("edges", ge);
        Json cond = Json::makeObject();
        Json base = Json::makeObject();
        base.set("type", "fixed_temperature");
        base.set("temperature", 120.0);
        cond.set("baseline", base);
        Json evs = Json::makeArray();
        for (int k = 0; k < 96; ++k) {
            double t = 20.0 + k * (1740.0 / 95.0);
            // Controlled outer cooling curve: 120 C at t=0 down to ~33 C at
            // the last event; always stays below the cooling mold so the outer
            // wall is the dominant heat-removal path.
            double tw = 30.0 + 90.0 * std::exp(-t / 500.0);
            tw = std::round(tw * 2.0) / 2.0;
            Json ev = Json::makeObject();
            ev.set("time", t);
            ev.set("type", "fixed_temperature");
            ev.set("temperature", tw);
            evs.push(ev);
        }
        cond.set("events", evs);
        g.set("condition", cond);
        groups.push(g);
    }
    auto addConstRobin = [&](const std::string& id, const std::string& edge,
                             double h, double amb) {
        Json g = Json::makeObject();
        g.set("id", id);
        Json ge = Json::makeArray();
        ge.push(Json(edge));
        g.set("edges", ge);
        Json cond = Json::makeObject();
        Json bc = Json::makeObject();
        bc.set("type", "convection");
        bc.set("h", h);
        bc.set("ambient", amb);
        cond.set("baseline", bc);
        g.set("condition", cond);
        groups.push(g);
    };
    {
        Json g = Json::makeObject();
        g.set("id", "cavity_wall");
        Json ge = Json::makeArray();
        for (int k = 0; k < 12; ++k) ge.push(Json("cav_e" + std::to_string(k)));
        g.set("edges", ge);
        Json cond = Json::makeObject();
        Json bc = Json::makeObject();
        bc.set("type", "convection");
        bc.set("h", 25.0);
        bc.set("ambient", 40.0);
        cond.set("baseline", bc);
        g.set("condition", cond);
        groups.push(g);
    }
    addConstRobin("channel_1", "h1_circle", 600.0, 35.0);
    addConstRobin("channel_2", "h2_circle", 600.0, 35.0);
    root.set("bc_groups", groups);

    // ---- material pieces with region seeds (12 inserts + steel background) ----
    const std::array<std::string, 12> matAssign = {
        "cu", "al", "brass", "thinlow", "tool", "ss",
        "cu", "al", "brass", "ceramic", "ss", "low"};
    Json pieces = Json::makeArray();
    for (int k : normalSectors) {
        double phi = 30.0 * k;
        auto [sx, sy] = ellPoint(92.0, 62.0, phi);
        Json p = Json::makeObject();
        std::ostringstream pid;
        pid << "ins_" << (k < 10 ? "0" : "") << k;
        p.set("id", pid.str());
        p.set("material", uniformVariant ? "steel" : matAssign[k]);
        p.set("seed", jvec2(sx, sy));
        p.set("role", "insert");
        pieces.push(p);
    }
    {
        Json p = Json::makeObject();
        p.set("id", "ins_03_thinA");
        p.set("material", uniformVariant ? "steel" : "thinlow");
        p.set("seed", jvec2(0.0, 78.75));
        p.set("role", "insert");
        pieces.push(p);
    }
    {
        Json p = Json::makeObject();
        p.set("id", "ins_09_thinB");
        p.set("material", uniformVariant ? "steel" : "ceramic");
        p.set("seed", jvec2(0.0, -78.75));
        p.set("role", "insert");
        pieces.push(p);
    }
    {
        Json p = Json::makeObject();
        p.set("id", "bg_steel");
        p.set("material", "steel");
        p.set("seed", jvec2(112.0, 0.0));
        p.set("role", "background");
        pieces.push(p);
    }
    root.set("pieces", pieces);

    // ---- probes: feature points first, then deterministic interior lattice ----
    std::vector<P> probes;
    std::set<std::pair<long long, long long>> usedKeys;
    auto keyOf = [](double x, double y) {
        return std::make_pair(std::llround(x * 20.0), std::llround(y * 20.0));
    };
    auto addProbe = [&](const std::string& id, const std::string& group, double x, double y) {
        probes.push_back({id, group, x, y});
        usedKeys.insert(keyOf(x, y));
    };

    for (int j = 0; j < 120; ++j) {
        double t = 3.0 * j;
        auto [x, y] = ellPoint(AO, BO, t);
        addProbe("outer_" + std::to_string(j), "outer_wall", x, y);
    }
    for (int j = 0; j < 48; ++j) {
        double t = 7.5 * j;
        auto [x, y] = ellPoint(AC, BC, t);
        addProbe("cav_" + std::to_string(j), "cavity_edge", x, y);
    }
    for (int j = 0; j < 24; ++j) {
        double t = 15.0 * j * D2R;
        addProbe("ch1_" + std::to_string(j), "channel_edge",
                 H1[0] + RH * std::cos(t), H1[1] + RH * std::sin(t));
        addProbe("ch2_" + std::to_string(j), "channel_edge",
                 H2[0] + RH * std::cos(t), H2[1] + RH * std::sin(t));
    }
    // 12 insert centres.
    for (int k = 0; k < 12; ++k) {
        if (k == 3) addProbe("ins_03_center", "insert_center", 0.0, 78.75);
        else if (k == 9) addProbe("ins_09_center", "insert_center", 0.0, -78.75);
        else {
            auto [x, y] = ellPoint(92.0, 62.0, 30.0 * k);
            std::ostringstream id; id << "ins_" << (k < 10 ? "0" : "") << k << "_center";
            addProbe(id.str(), "insert_center", x, y);
        }
    }
    // The two thin-edge instrumentation spots and strip edge points.
    addProbe("thin_A", "thin_edge_A", 0.0, 76.5);
    addProbe("thin_A_outer", "thin_edge_A", 0.0, 81.0);
    {
        auto [x1, y1] = ellPoint(ASI, BSI, 84.0);
        auto [x2, y2] = ellPoint(ASI, BSI, 96.0);
        auto [x3, y3] = ellPoint(ASO, BSO, 84.0);
        auto [x4, y4] = ellPoint(ASO, BSO, 96.0);
        addProbe("thin_A_iL", "thin_edge_A", x1, y1);
        addProbe("thin_A_iR", "thin_edge_A", x2, y2);
        addProbe("thin_A_oL", "thin_edge_A", x3, y3);
        addProbe("thin_A_oR", "thin_edge_A", x4, y4);
    }
    addProbe("thin_B", "thin_edge_B", 0.0, -76.5);
    addProbe("thin_B_outer", "thin_edge_B", 0.0, -81.0);
    {
        auto [x1, y1] = ellPoint(ASI, BSI, 264.0);
        auto [x2, y2] = ellPoint(ASI, BSI, 276.0);
        auto [x3, y3] = ellPoint(ASO, BSO, 264.0);
        auto [x4, y4] = ellPoint(ASO, BSO, 276.0);
        addProbe("thin_B_iL", "thin_edge_B", x1, y1);
        addProbe("thin_B_iR", "thin_edge_B", x2, y2);
        addProbe("thin_B_oL", "thin_edge_B", x3, y3);
        addProbe("thin_B_oR", "thin_edge_B", x4, y4);
    }
    // Thick-edge reference spots in pure steel.
    addProbe("thick_R", "thick_edge", 112.0, 0.0);
    addProbe("thick_L", "thick_edge", -112.0, 0.0);
    addProbe("thick_NE", "thick_edge", 112.0 * std::cos(45 * D2R), 78.5 * std::sin(45 * D2R));
    addProbe("thick_SW", "thick_edge", 112.0 * std::cos(225 * D2R), 78.5 * std::sin(225 * D2R));
    // Cut-line midpoints and inner-band interface points.
    for (int beta : {15, 45, 135, 195, 225, 315}) {
        auto [xi, yi] = ellPoint(AII, BII, beta);
        auto [xo, yo] = ellPoint(AIO, BIO, beta);
        std::ostringstream id; id << "cutmid_" << beta;
        addProbe(id.str(), "material_interface", 0.5 * (xi + xo), 0.5 * (yi + yo));
    }
    for (int k : {1, 2, 4, 5, 7, 10}) {
        auto [x, y] = ellPoint(AII, BII, 30.0 * k);
        std::ostringstream id; id << "iface_i_" << (k < 10 ? "0" : "") << k;
        addProbe(id.str(), "material_interface", x, y);
    }

    // Fill the remaining probes with a deterministic interior lattice.
    int interiorIdx = 0;
    const double dsLevels[] = {2.6, 1.3, 0.65};
    for (double ds : dsLevels) {
        int need = 2000 - static_cast<int>(probes.size());
        if (need <= 0) break;
        for (double y = -83.0; y <= 83.0 + 1e-9 && need > 0; y += ds) {
            for (double x = -118.0; x <= 118.0 + 1e-9 && need > 0; x += ds) {
                if (!solidPoint(x, y)) continue;
                auto key = keyOf(x, y);
                if (usedKeys.count(key)) continue;
                bool tooClose = false;
                for (const P& fp : probes) {
                    if (std::hypot(fp.x - x, fp.y - y) < 0.6) { tooClose = true; break; }
                }
                if (tooClose) continue;
                std::string grp = (interiorIdx % 37 == 0) ? "accuracy" : "interior";
                addProbe("int_" + std::to_string(interiorIdx), grp, x, y);
                ++interiorIdx;
                --need;
            }
        }
    }
    if (probes.size() != 2000)
        throw std::runtime_error("sample generator produced " + std::to_string(probes.size()) +
                                 " probes, expected 2000");

    Json pjs = Json::makeArray();
    for (const P& p : probes) {
        Json pj = Json::makeObject();
        pj.set("id", p.id);
        pj.set("group", p.group);
        pj.set("position", jvec2(p.x, p.y));
        pjs.push(pj);
    }
    root.set("probes", pjs);

    // ---- 200 output times over [0, 1800] s ----
    Json out = Json::makeObject();
    Json ts = Json::makeArray();
    for (int i = 0; i < 200; ++i) ts.push(Json(1800.0 * i / 199.0));
    out.set("times", ts);
    root.set("output", out);

    // ---- solver/mesh settings (lengths in mm because coordinate_unit=mm) ----
    // Shipped representative run: ~1.2 mm target edge, 0.4 s CN step; the
    // verification driver compares against a finer 0.85 mm / 0.4 s reference.
    Json mesh = Json::makeObject();
    mesh.set("max_edge", 1.2);
    mesh.set("sag", 0.02);
    mesh.set("dt_max", 0.4);
    mesh.set("theta", 0.5);
    mesh.set("cg_tol", 1e-11);
    mesh.set("cg_max_iter", 4000);
    root.set("mesh", mesh);

    return root;
}

} // namespace

void writeSampleCase(const std::string& path, bool uniformVariant) {
    Json root = buildSampleJson(uniformVariant);
    root.writeFile(path, 1);
    std::cout << "sample case '" << path << "' written ("
              << (uniformVariant ? "uniform variant" : "multi-material") << ")\n";
}

} // namespace moldcool
