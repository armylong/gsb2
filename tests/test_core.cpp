// Core unit tests: geometry math, JSON round-trip, and a machine-precision
// steady multi-material slab solved through the public simulation API.

#include "moldcool/case.hpp"
#include "moldcool/geom.hpp"
#include "moldcool/json.hpp"
#include "moldcool/simulation.hpp"

#include <cmath>
#include <fstream>
#include <iostream>
#include <limits>
#include <string>

using namespace moldcool;

static int g_failures = 0;

static void checkTrue(bool cond, const char* expr, const char* file, int line) {
    if (!cond) {
        std::cerr << "CHECK failed: " << expr << " at " << file << ":" << line << "\n";
        ++g_failures;
    }
}

static void checkNear(double a, double b, double tol, const char* exprA,
                      const char* exprB, const char* file, int line) {
    if (std::abs(a - b) > tol) {
        std::cerr << "NEAR failed: " << exprA << "=" << a << " vs " << exprB << "=" << b
                  << " tol=" << tol << " at " << file << ":" << line << "\n";
        ++g_failures;
    }
}

#define CHECK(cond) checkTrue(static_cast<bool>(cond), #cond, __FILE__, __LINE__)
#define CHECK_NEAR(a, b, tol) checkNear((a), (b), (tol), #a, #b, __FILE__, __LINE__)

static void testJson() {
    Json j = Json::parse(R"({"a":[1,2.5,"x"],"b":true,"c":null,"d":{"e":-3}})");
    CHECK(j.at("a").asArray().size() == 3);
    CHECK_NEAR(j.at("a").atIndex(1).asNumber(), 2.5, 1e-15);
    CHECK(j.at("b").asBool() == true);
    CHECK(j.at("c").isNull());
    CHECK_NEAR(j.at("d").at("e").asNumber(), -3.0, 1e-15);
    Json rt = Json::parse(j.dump(0));
    CHECK(rt.at("a").atIndex(2).asString() == "x");
    std::cout << "  json ok\n";
}

static void testArc() {
    Arc a;
    a.c = {0, 0}; a.a = 100; a.b = 50; a.t0 = 0; a.t1 = kPi / 2;
    Vec2 p0 = a.point(0), p1 = a.point(kPi / 2);
    CHECK_NEAR(p0.x, 100.0, 1e-12); CHECK_NEAR(p0.y, 0.0, 1e-12);
    CHECK_NEAR(p1.x, 0.0, 1e-12); CHECK_NEAR(p1.y, 50.0, 1e-12);
    double L = a.length();
    CHECK(L > 120.0 && L < 122.0);
    Edge e;
    e.id = "q"; e.isArc = true; e.arc = a;
    auto poly = e.tessellate(1.0, 0.01);
    CHECK(poly.size() > 20);
    double maxChord = 0;
    for (size_t i = 1; i < poly.size(); ++i)
        maxChord = std::max(maxChord, dist(poly[i - 1], poly[i]));
    CHECK(maxChord <= 1.0 + 1e-9);
    std::cout << "  arc ok (quarter length=" << L << ", segs=" << poly.size() << ")\n";
}

// Two materials in series along x: exact steady profile is piecewise linear.
static void testSteadyTwoMaterialSlab() {
    const std::string path = "/tmp/moldcool_test_slab.json";
    const std::string doc = R"JSON(
{
  "format": "moldcool-case/1",
  "name": "test_slab_series",
  "coordinate_unit": "m",
  "initial_temperature": 50.0,
  "materials": [
    {"id": "k1", "k": 10.0, "rho": 1.0, "cp": 1.0},
    {"id": "k2", "k": 40.0, "rho": 1.0, "cp": 1.0}
  ],
  "geometry": {
    "edges": [
      {"id": "L", "type": "line", "a": [0,0], "b": [0,0.1]},
      {"id": "top1", "type": "line", "a": [0,0.1], "b": [0.04,0.1]},
      {"id": "top2", "type": "line", "a": [0.04,0.1], "b": [0.1,0.1]},
      {"id": "R", "type": "line", "a": [0.1,0.1], "b": [0.1,0]},
      {"id": "bot2", "type": "line", "a": [0.1,0], "b": [0.04,0]},
      {"id": "bot1", "type": "line", "a": [0.04,0], "b": [0,0]},
      {"id": "iface", "type": "line", "a": [0.04,0], "b": [0.04,0.1]}
    ],
    "loops": [
      {"id": "outer", "role": "outer", "edges": [
        {"edge":"L"}, {"edge":"top1"}, {"edge":"top2"}, {"edge":"R"},
        {"edge":"bot2"}, {"edge":"bot1"}]},
      {"id": "piece1", "role": "piece", "edges": [
        {"edge":"L"}, {"edge":"top1"}, {"edge":"iface", "reverse": true}, {"edge":"bot1", "reverse": true}]},
      {"id": "piece2", "role": "piece", "edges": [
        {"edge":"iface"}, {"edge":"top2"}, {"edge":"R"}, {"edge":"bot2", "reverse": true}]}
    ]
  },
  "outer_loop": "outer",
  "holes": [],
  "bc_groups": [
    {"id": "hot_left", "edges": ["L"],
     "condition": {"baseline": {"type": "fixed_temperature", "temperature": 100.0}}},
    {"id": "cold_right", "edges": ["R"],
     "condition": {"baseline": {"type": "fixed_temperature", "temperature": 0.0}}},
    {"id": "top_ins", "edges": ["top1","top2"],
     "condition": {"baseline": {"type": "insulated"}}},
    {"id": "bot_ins", "edges": ["bot1","bot2"],
     "condition": {"baseline": {"type": "insulated"}}}
  ],
  "pieces": [
    {"id": "p1", "material": "k1", "seed": [0.02,0.05]},
    {"id": "p2", "material": "k2", "seed": [0.07,0.05]}
  ],
  "probes": [
    {"id": "x02", "position": [0.02,0.05]},
    {"id": "iface", "position": [0.04,0.05]},
    {"id": "x07", "position": [0.07,0.05]},
    {"id": "x09", "position": [0.09,0.05]}
  ],
  "output": {"times": [0, 200000]},
  "mesh": {"max_edge": 0.004, "sag": 1e-6, "dt_max": 5000.0, "theta": 1.0,
           "cg_tol": 1e-13, "cg_max_iter": 2000}
}
)JSON";
    {
        std::ofstream f(path);
        f << doc;
    }
    Case c = loadCase(path);
    RunOptions opt;
    Result r = runSimulation(c, opt);
    double qExact = 100.0 / (0.04 / 10.0 + 0.06 / 40.0);
    double Tiface = 100.0 - qExact * 0.04 / 10.0;
    double T02 = 100.0 - qExact * 0.02 / 10.0;
    double T07 = Tiface - qExact * 0.03 / 40.0;
    double T09 = qExact * 0.01 / 40.0;
    int last = (int)r.times.size() - 1;
    auto T = [&](const std::string& id) {
        for (size_t i = 0; i < r.probeIds.size(); ++i)
            if (r.probeIds[i] == id) return r.temperatures[last][i];
        return std::numeric_limits<double>::quiet_NaN();
    };
    CHECK_NEAR(T("x02"), T02, 1e-6);
    CHECK_NEAR(T("iface"), Tiface, 1e-6);
    CHECK_NEAR(T("x07"), T07, 1e-6);
    CHECK_NEAR(T("x09"), T09, 1e-6);
    double qRight = 0.0, qLeft = 0.0;
    for (const auto& g : r.groups) {
        if (g.id == "cold_right") qRight = g.rate[last];
        if (g.id == "hot_left") qLeft = g.rate[last];
        if (g.id == "top_ins" || g.id == "bot_ins")
            for (double v : g.rate) CHECK(v == 0.0);
    }
    CHECK_NEAR(qRight, qExact * 0.1, 1e-4);
    CHECK_NEAR(qLeft, -qExact * 0.1, 1e-4);
    std::remove(path.c_str());
    std::cout << "  slab series ok (qRight=" << qRight << " W/m, Tiface=" << T("iface") << ")\n";
}

int main() {
    std::cout << "test_core:\n";
    testJson();
    testArc();
    testSteadyTwoMaterialSlab();
    if (g_failures == 0) { std::cout << "ALL CORE TESTS PASSED\n"; return 0; }
    std::cerr << g_failures << " core test(s) failed\n";
    return 1;
}
