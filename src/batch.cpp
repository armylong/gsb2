#include "batch.hpp"
#include "fem.hpp"
#include "mesh.hpp"
#include "json.hpp"

#include <Eigen/Dense>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <iomanip>
#include <cstdio>
#include <cstring>

#if defined(__APPLE__) || defined(__linux__)
#include <sys/resource.h>
#endif

#ifndef M_PI
#define M_PI 3.14159265358979323846264338327950288
#endif

namespace mem {

namespace fs = std::filesystem;

namespace {

std::string fmtNum(double v) {
  if (!std::isfinite(v)) return "nan";
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%.17g", v);
  return std::string(buf);
}

double phaseDegOf(const Cplx& w) {
  return std::atan2(w.imag(), w.real()) * 180.0 / M_PI;
}

long long currentMaxRss() {
#if defined(__APPLE__) || defined(__linux__)
  struct rusage ru;
  if (getrusage(RUSAGE_SELF, &ru) == 0) return static_cast<long long>(ru.ru_maxrss);
#endif
  return 0;
}

}  // namespace

long long peakRssBytesApprox() {
  long long raw = currentMaxRss();
#if defined(__APPLE__)
  return raw;  // macOS ru_maxrss is in bytes
#else
  return raw * 1024LL;  // Linux ru_maxrss is in KiB
#endif
}

BatchReport runBatch(const Config& cfg, const std::string& outDir) {
  auto t0 = std::chrono::steady_clock::now();

  BatchReport rep;
  rep.name = cfg.name;
  rep.outDir = outDir;
  rep.nFrequencies = static_cast<int>(cfg.entries.size());
  rep.nProbes = static_cast<int>(cfg.probes.size());
  rep.nPairs = static_cast<int>(cfg.pairs.size());
  for (const auto& e : cfg.entries)
    rep.nCases = std::max(rep.nCases, static_cast<int>(e.cases.size()));

  fs::path outPath(outDir);
  std::error_code ec;
  fs::create_directories(outPath, ec);
  if (ec) throw std::runtime_error("cannot create output directory '" + outDir + "': " + ec.message());

  // Global points must lie on the membrane; validate once up front.
  Mesh mesh = buildMesh(cfg);
  rep.nDof = mesh.nDof;
  rep.nCells = mesh.nActiveCells;
  rep.nUsedNodes = mesh.nUsedNodes;
  rep.nClampedNodes = mesh.nClampedNodes;
  rep.hMin = mesh.hMin;
  rep.hMax = mesh.hMax;
  for (const Probe& p : cfg.probes) {
    int ci, cj;
    if (!mesh.locate(p.x, p.y, ci, cj))
      throw ConfigError("probe '" + p.id + "' at (" + fmtNum(p.x) + "," +
                        fmtNum(p.y) + ") is outside the membrane");
  }
  for (const PairReading& pr : cfg.pairs) {
    int ci, cj;
    if (!mesh.locate(pr.a.x, pr.a.y, ci, cj) ||
        !mesh.locate(pr.b.x, pr.b.y, ci, cj))
      throw ConfigError("pair '" + pr.id + "' has a point outside the membrane");
  }

  std::vector<CellElem> elems = buildCellElems(cfg, mesh);
  FrequencySolver solver(cfg, mesh, std::move(elems));

  std::string resultsPath = (outPath / "results.csv").string();
  std::string pairPath = (outPath / "pair_motion.csv").string();
  std::ofstream rout(resultsPath, std::ios::binary | std::ios::trunc);
  if (!rout) throw std::runtime_error("cannot write " + resultsPath);
  rout << "freq_hz,case_id,probe_id,x,y,re,im,amp,phase_deg\n";

  std::ofstream rpair;
  if (!cfg.pairs.empty()) {
    rpair.open(pairPath, std::ios::binary | std::ios::trunc);
    if (!rpair) throw std::runtime_error("cannot write " + pairPath);
    rpair << "freq_hz,case_id,pair_id,"
             "p1_re,p1_im,p2_re,p2_im,d_re,d_im,d_amp,d_phase_deg,amp_ratio_p1_over_p2\n";
  }

  std::string fieldMaxPath = (outPath / "field_max.csv").string();
  std::ofstream rfmax(fieldMaxPath, std::ios::binary | std::ios::trunc);
  if (!rfmax) throw std::runtime_error("cannot write " + fieldMaxPath);
  rfmax << "freq_hz,case_id,max_dof_amp\n";

  rep.files.push_back("results.csv");
  rep.files.push_back("field_max.csv");
  if (!cfg.pairs.empty()) rep.files.push_back("pair_motion.csv");

  for (size_t k = 0; k < cfg.entries.size(); ++k) {
    const SweepEntry& entry = cfg.entries[k];
    FreqReport fr;
    fr.index = static_cast<int>(k);
    fr.fHz = entry.fHz;

    SolveOutcome out;
    try {
      out = solver.solveEntry(entry);
    } catch (const std::exception& e) {
      fr.status = "exception";
      fr.message = std::string("exception: ") + e.what();
      rep.freqs.push_back(fr);
      ++rep.nFailed;
      std::cout << "[" << (k + 1) << "/" << cfg.entries.size() << "] f="
                << fmtNum(entry.fHz) << " Hz  FAIL: " << fr.message << "\n"
                << std::flush;
      continue;
    }

    if (!out.ok) {
      fr.status = out.status;
      fr.message = out.message;
      fr.relResidual = out.relResidual;
      rep.freqs.push_back(fr);
      ++rep.nFailed;
      std::cout << "[" << (k + 1) << "/" << cfg.entries.size() << "] f="
                << fmtNum(entry.fHz) << " Hz  FAIL (" << fr.status << "): "
                << fr.message << "\n"
                << std::flush;
      continue;
    }

    fr.status = "ok";
    fr.relResidual = out.relResidual;
    double maxAmp = out.X.cwiseAbs().maxCoeff();
    fr.maxDofAmp = maxAmp;

    int nc = static_cast<int>(entry.cases.size());
    for (int c = 0; c < nc; ++c) {
      const Cplx* u = out.X.data() + static_cast<Eigen::Index>(c) * mesh.nDof;
      const std::string& caseId = entry.cases[c].id;

      double caseMax = 0.0;
      for (int d = 0; d < mesh.nDof; ++d) caseMax = std::max(caseMax, std::abs(u[d]));
      rfmax << fmtNum(entry.fHz) << ',' << caseId << ',' << fmtNum(caseMax) << '\n';

      for (const Probe& p : cfg.probes) {
        Cplx w = mesh.interpolate(u, p.x, p.y);
        double amp = std::abs(w);
        double ph = phaseDegOf(w);
        rout << fmtNum(entry.fHz) << ',' << caseId << ',' << p.id << ','
             << fmtNum(p.x) << ',' << fmtNum(p.y) << ','
             << fmtNum(w.real()) << ',' << fmtNum(w.imag()) << ','
             << fmtNum(amp) << ',' << fmtNum(ph) << '\n';
        ++fr.resultRows;
        ++rep.resultRows;
      }

      for (const PairReading& pr : cfg.pairs) {
        Cplx w1 = mesh.interpolate(u, pr.a.x, pr.a.y);
        Cplx w2 = mesh.interpolate(u, pr.b.x, pr.b.y);
        Cplx d = w1 - w2;
        double ratio = std::abs(w2) > 1e-300 ? std::abs(w1) / std::abs(w2)
                                             : std::numeric_limits<double>::infinity();
        rpair << fmtNum(entry.fHz) << ',' << caseId << ',' << pr.id << ','
              << fmtNum(w1.real()) << ',' << fmtNum(w1.imag()) << ','
              << fmtNum(w2.real()) << ',' << fmtNum(w2.imag()) << ','
              << fmtNum(d.real()) << ',' << fmtNum(d.imag()) << ','
              << fmtNum(std::abs(d)) << ',' << fmtNum(phaseDegOf(d)) << ','
              << fmtNum(ratio) << '\n';
        ++rep.pairRows;
      }
    }

    rout.flush();
    if (rpair) rpair.flush();

    rep.nOk++;
    rep.freqs.push_back(fr);
    std::cout << "[" << (k + 1) << "/" << cfg.entries.size() << "] f="
              << fmtNum(entry.fHz) << " Hz  OK  cases=" << nc
              << " probe_rows=" << fr.resultRows
              << " max|W|=" << fmtNum(maxAmp)
              << " resid=" << std::scientific << std::setprecision(2)
              << out.relResidual << std::defaultfloat << "\n"
              << std::flush;
  }

  rout.close();
  rfmax.close();
  if (rpair) rpair.close();

  auto t1 = std::chrono::steady_clock::now();
  rep.elapsedSec = std::chrono::duration<double>(t1 - t0).count();

  long long raw = currentMaxRss();
  rep.peakRssRaw = raw;
#if defined(__APPLE__)
  rep.rssUnits = "bytes";
  rep.peakRssMib = raw / (1024.0 * 1024.0);
#else
  rep.rssUnits = "kilobytes";
  rep.peakRssMib = raw / 1024.0 / 1024.0;
#endif

  // ---- summary.json ----
  Json summary = Json::makeObject();
  summary.set("schema", Json("membrane-batch/summary-v1"));
  summary.set("name", Json(rep.name));
  summary.set("config", Json(cfg.path));
  summary.set("convention", Json("w(x,y,t)=Re{W(x,y) exp(-i*omega*t)}; "
                                 "T_eff=T*(1-i*eta), A=K-i*eta*K-omega^2*M-i*omega*C"));
  summary.set("elapsed_sec", Json(rep.elapsedSec));
  summary.set("peak_rss_raw", Json(static_cast<double>(rep.peakRssRaw)));
  summary.set("rss_units", Json(rep.rssUnits));
  summary.set("peak_rss_mib", Json(rep.peakRssMib));
  summary.set("n_frequencies", Json(rep.nFrequencies));
  summary.set("n_ok", Json(rep.nOk));
  summary.set("n_failed", Json(rep.nFailed));
  summary.set("n_cases_max", Json(rep.nCases));
  summary.set("n_probes", Json(rep.nProbes));
  summary.set("n_pairs", Json(rep.nPairs));
  summary.set("result_rows", Json(static_cast<long long>(rep.resultRows)));
  summary.set("pair_rows", Json(static_cast<long long>(rep.pairRows)));

  Json meshJ = Json::makeObject();
  meshJ.set("n_dof", Json(rep.nDof));
  meshJ.set("n_active_cells", Json(rep.nCells));
  meshJ.set("n_used_nodes", Json(rep.nUsedNodes));
  meshJ.set("n_clamped_nodes", Json(rep.nClampedNodes));
  meshJ.set("h_min", Json(rep.hMin));
  meshJ.set("h_max", Json(rep.hMax));
  summary.set("mesh", meshJ);

  Json freqArr = Json::makeArray();
  for (const FreqReport& fr : rep.freqs) {
    Json fj = Json::makeObject();
    fj.set("index", Json(fr.index));
    fj.set("f_hz", Json(fr.fHz));
    fj.set("status", Json(fr.status));
    if (!fr.message.empty()) fj.set("message", Json(fr.message));
    fj.set("relative_residual", Json(fr.relResidual));
    fj.set("result_rows", Json(static_cast<long long>(fr.resultRows)));
    fj.set("max_dof_amp", Json(fr.maxDofAmp));
    freqArr.push(std::move(fj));
  }
  summary.set("frequencies", std::move(freqArr));

  Json filesArr = Json::makeArray();
  for (const auto& f : rep.files) filesArr.push(Json(f));
  summary.set("files", std::move(filesArr));

  std::string summaryPath = (outPath / "summary.json").string();
  std::ofstream js(summaryPath, std::ios::binary | std::ios::trunc);
  if (!js) throw std::runtime_error("cannot write " + summaryPath);
  js << summary.dump(2);
  js.close();
  rep.files.push_back("summary.json");

  std::cout << "Batch '" << rep.name << "' finished: " << rep.nOk << "/"
            << rep.nFrequencies << " frequencies ok, " << rep.nFailed
            << " failed; " << rep.resultRows << " result rows; peak RSS "
            << std::fixed << std::setprecision(1) << rep.peakRssMib << " MiB; "
            << std::defaultfloat << rep.elapsedSec << " s\n";
  std::cout << "Outputs in " << outDir << "\n";
  return rep;
}

}  // namespace mem
