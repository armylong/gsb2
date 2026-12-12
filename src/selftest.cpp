#include "selftest.hpp"
#include "config.hpp"
#include "mesh.hpp"
#include "fem.hpp"
#include "batch.hpp"
#include "json.hpp"

#include <chrono>
#include <cmath>
#include <filesystem>
#include <iostream>
#include <string>
#include <unistd.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846264338327950288
#endif

namespace mem {

namespace fs = std::filesystem;

namespace {

int g_failures = 0;
int g_checks = 0;

void check(bool cond, const std::string& name, const std::string& detail = "") {
  ++g_checks;
  if (cond) {
    std::cout << "  [PASS] " << name << (detail.empty() ? "" : "  (" + detail + ")") << "\n";
  } else {
    ++g_failures;
    std::cout << "  [FAIL] " << name << (detail.empty() ? "" : "  -- " + detail) << "\n";
  }
}

SweepEntry makePointEntry(double fHz, double x, double y,
                          double phaseDeg = 0.0, double amplitude = 1.0,
                          const std::string& caseId = "L") {
  SweepEntry e;
  e.fHz = fHz;
  LoadCase c;
  c.id = caseId;
  Load L;
  L.kind = LoadKind::Point;
  L.x = x;
  L.y = y;
  L.amplitude = amplitude;
  L.phaseDeg = phaseDeg;
  c.loads.push_back(L);
  e.cases.push_back(std::move(c));
  return e;
}

const char* kUniformJson = R"JSON(
{
  "name": "selftest-uniform",
  "patches": [
    {"id": "W", "rect": [0.0, 0.0, 0.6, 0.4],
     "tension": 900.0, "mass": 1.1, "loss_factor": 0.03}
  ],
  "boundary": {"default": "outer_clamped"},
  "mesh": {"target_size": 0.01},
  "sweep": {
    "frequencies_hz": [47.0],
    "load_cases": [{"id": "U", "loads": [
      {"kind": "rect", "rect": [0.0, 0.0, 0.6, 0.4], "pressure": 100.0}
    ]}]
  },
  "probe_points": [
    {"id": "center", "x": 0.3, "y": 0.2},
    {"id": "q1", "x": 0.15, "y": 0.1},
    {"id": "q2", "x": 0.45, "y": 0.3}
  ]
}
)JSON";

void testJson() {
  std::cout << "[selftest] JSON parser\n";
  const char* src = R"({"a":1,"b":[1.5,-2,true,false,null,"xé\n"],"c":{"d":[1,2]}})";
  Json j = Json::parse(src);
  check(j.find("a")->number == 1.0, "json number");
  check(j.at("b").arr.size() == 6, "json array size");
  check(std::abs(j.at("b").arr[0].number - 1.5) < 1e-15, "json float");
  check(j.at("b").arr[2].boolean == true, "json true");
  check(j.at("b").arr[5].str == "x\xc3\xa9\n", "json unicode/escape");
  check(j.at("c").at("d").arr[1].number == 2.0, "json nested");
  Json reparsed = Json::parse(j.dump(2));
  check(reparsed.has("c") && reparsed.at("c").at("d").arr.size() == 2,
        "json dump/parse roundtrip");
  bool threw = false;
  try { Json::parse("{\"a\":}"); } catch (const JsonParseError&) { threw = true; }
  check(threw, "json error location on bad input");
}

void testNavier() {
  std::cout << "[selftest] Navier analytic reference (uniform clamped window)\n";
  Config cfg = parseConfigText(kUniformJson, "selftest-uniform");
  cfg.targetH = 0.008;
  cfg.entries[0].fHz = 30.0;  // replaced per frequency below
  Mesh mesh = buildMesh(cfg);
  auto elems = buildCellElems(cfg, mesh);
  FrequencySolver solver(cfg, mesh, std::move(elems));

  const double freqs[] = {25.0, 33.0, 55.0, 68.0};
  const double px[] = {0.3, 0.15, 0.45};
  const double py[] = {0.2, 0.1, 0.3};
  double worst = 0.0;
  for (double f : freqs) {
    SweepEntry e;
    e.fHz = f;
    LoadCase c;
    c.id = "U";
    Load L;
    L.kind = LoadKind::Rect;
    L.rect = cfg.patches[0].rect;
    L.amplitude = 100.0;
    c.loads.push_back(L);
    e.cases.push_back(c);
    SolveOutcome out = solver.solveEntry(e);
    check(out.ok, "navier solve f=" + std::to_string(f), out.message);
    if (!out.ok) continue;

    double scale = 0.0;
    std::vector<Cplx> ref(3);
    for (int k = 0; k < 3; ++k) {
      ref[k] = navierUniform(0.6, 0.4, 900.0, 900.0, 1.1, 0.03, 0.0, 100.0,
                             f, px[k], py[k], 81);
      scale = std::max(scale, std::abs(ref[k]));
    }
    double errMax = 0.0;
    for (int k = 0; k < 3; ++k) {
      Cplx wf = mesh.interpolate(out.X.data(), px[k], py[k]);
      double err = std::abs(wf - ref[k]) / scale;
      errMax = std::max(errMax, err);
    }
    worst = std::max(worst, errMax);
    std::cout << "    f=" << f << " Hz  max normalized FEM-vs-Navier error = "
              << errMax << "\n";
  }
  check(worst < 5e-3, "navier agreement < 0.5% (selftest mesh)",
        "worst=" + std::to_string(worst));
}

void testReciprocityAndPhase() {
  std::cout << "[selftest] reciprocity and global phase scaling\n";
  Config cfg = parseConfigText(kUniformJson, "selftest-uniform");
  Mesh mesh = buildMesh(cfg);
  auto elems = buildCellElems(cfg, mesh);
  FrequencySolver solver(cfg, mesh, std::move(elems));

  const double f = 47.0;
  const double px = 0.13, py = 0.09;   // force point
  const double qx = 0.47, qy = 0.31;   // observation point

  SolveOutcome oPQ = solver.solveEntry(makePointEntry(f, px, py, 0.0, 1.0, "at_p"));
  SolveOutcome oQP = solver.solveEntry(makePointEntry(f, qx, qy, 0.0, 1.0, "at_q"));
  check(oPQ.ok && oQP.ok, "reciprocity solves",
        oPQ.message + " | " + oQP.message);
  if (oPQ.ok && oQP.ok) {
    Cplx wQfromP = mesh.interpolate(oPQ.X.data(), qx, qy);
    Cplx wPfromQ = mesh.interpolate(oQP.X.data(), px, py);
    double rel = std::abs(wQfromP - wPfromQ) / std::max(std::abs(wQfromP), 1e-300);
    std::cout << "    H(p->q)=" << wQfromP << "  H(q->p)=" << wPfromQ
              << "  rel diff=" << rel << "\n";
    check(rel < 1e-8, "reciprocity H(p,q)==H(q,p)", "rel=" + std::to_string(rel));
  }

  SolveOutcome o0 = solver.solveEntry(makePointEntry(f, px, py, 0.0, 1.0));
  SolveOutcome o37 = solver.solveEntry(makePointEntry(f, px, py, 37.0, 1.0));
  SolveOutcome o2 = solver.solveEntry(makePointEntry(f, px, py, 0.0, 2.0));
  check(o0.ok && o37.ok && o2.ok, "phase/amplitude solves");
  if (o0.ok && o37.ok && o2.ok) {
    Cplx w0 = mesh.interpolate(o0.X.data(), qx, qy);
    Cplx w37 = mesh.interpolate(o37.X.data(), qx, qy);
    Cplx w2 = mesh.interpolate(o2.X.data(), qx, qy);
    Cplx expect37 = w0 * phaseMultiplier(37.0);
    double phaseErr = std::abs(w37 - expect37) / std::max(std::abs(expect37), 1e-300);
    double ampErr = std::abs(w2 - 2.0 * w0) / std::max(std::abs(2.0 * w0), 1e-300);
    double phaseOut = std::arg(w37 / w0) * 180.0 / M_PI;
    std::cout << "    phase ratio error=" << phaseErr
              << "  measured phase shift=" << phaseOut << " deg"
              << "  amplitude scaling error=" << ampErr << "\n";
    check(phaseErr < 1e-10, "force phase rotates response by exactly +37 deg",
          "err=" + std::to_string(phaseErr));
    check(ampErr < 1e-10, "force amplitude scales response linearly",
          "err=" + std::to_string(ampErr));
  }
}

void testSingularBatchIsolation() {
  std::cout << "[selftest] unsolvable frequency marking + batch continuation\n";
  const char* src = R"JSON(
{
  "name": "selftest-zero-material",
  "patches": [
    {"id": "Z", "rect": [0.0, 0.0, 0.4, 0.3],
     "tension": 0.0, "mass": 0.0, "loss_factor": 0.0}
  ],
  "mesh": {"target_size": 0.05},
  "sweep": {
    "frequencies_hz": [50.0, 100.0],
    "load_cases": [{"id": "A", "loads": [
      {"kind": "point", "x": 0.2, "y": 0.15, "amplitude": 1.0}
    ]}]
  },
  "probe_points": [{"id": "c", "x": 0.2, "y": 0.15}]
}
)JSON";
  Config cfg = parseConfigText(src, "selftest-zero-material");
  fs::path dir = fs::temp_directory_path() /
                 ("membrane_selftest_" + std::to_string(::getpid()));
  std::error_code ec;
  fs::remove_all(dir, ec);
  BatchReport rep = runBatch(cfg, dir.string());
  check(rep.nFrequencies == 2, "both frequencies attempted",
        "n=" + std::to_string(rep.nFrequencies));
  check(rep.nFailed == 2 && rep.nOk == 0, "both zero-material frequencies marked failed",
        "ok=" + std::to_string(rep.nOk) + " failed=" + std::to_string(rep.nFailed));
  bool allMarked = !rep.freqs.empty() &&
                   std::all_of(rep.freqs.begin(), rep.freqs.end(),
                               [](const FreqReport& f) { return f.status != "ok"; });
  check(allMarked, "every failed frequency carries a non-ok status");
  check(fs::exists(dir / "summary.json"), "summary.json written for failed batch");
  fs::remove_all(dir, ec);
}

}  // namespace

int runSelftest() {
  std::cout << "=== membrane-solver selftest ===\n";
  auto t0 = std::chrono::steady_clock::now();
  try {
    testJson();
    testNavier();
    testReciprocityAndPhase();
    testSingularBatchIsolation();
  } catch (const std::exception& e) {
    std::cout << "[FATAL] selftest threw: " << e.what() << "\n";
    return 2;
  }
  auto t1 = std::chrono::steady_clock::now();
  double sec = std::chrono::duration<double>(t1 - t0).count();
  std::cout << "=== selftest: " << g_checks - g_failures << "/" << g_checks
            << " checks passed in " << sec << " s ===\n";
  if (g_failures > 0) {
    std::cout << "SELFTEST FAIL\n";
    return 1;
  }
  std::cout << "SELFTEST PASS\n";
  return 0;
}

}  // namespace mem
