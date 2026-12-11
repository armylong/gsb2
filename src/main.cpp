// CLI: muffler <command> <config.json> [output.json]
//   run        solve frequencies, write per-frequency port + probe results
//   scatter    write full normalized scattering matrices (reciprocity tests)
//   prescan    coarse sweep, write total transmitted power per frequency
#include "muffler.hpp"
#include "json.hpp"
#include <fstream>
#include <sstream>
#include <iostream>
#include <iomanip>
#include <cstdlib>

static std::string readFile(const std::string& path) {
    std::ifstream in(path);
    if (!in) throw std::runtime_error("cannot open " + path);
    std::stringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

static SolverConfig loadConfig(const std::string& path) {
    auto j = mjson::parse(readFile(path));
    SolverConfig cfg;
    if (j->has("c")) cfg.c = j->at("c")->asNum();
    if (j->has("rho")) cfg.rho = j->at("rho")->asNum();
    if (j->has("nEvanescent")) cfg.nEvanescent = (int)j->at("nEvanescent")->asNum();
    for (auto& sj : j->at("segments")->asArr()) {
        Segment s;
        s.xL = sj->at("xL")->asNum();
        s.xR = sj->at("xR")->asNum();
        s.y0 = sj->at("y0")->asNum();
        s.h = sj->at("h")->asNum();
        cfg.segs.push_back(s);
    }
    if (j->has("probes"))
        for (auto& pj : j->at("probes")->asArr()) {
            Probe p;
            p.x = pj->at("x")->asNum();
            p.y = pj->at("y")->asNum();
            cfg.probes.push_back(p);
        }
    return cfg;
}

static std::vector<double> loadFreqs(const std::string& path) {
    auto j = mjson::parse(readFile(path));
    std::vector<double> fs;
    for (auto& v : j->at("frequencies")->asArr()) fs.push_back(v->asNum());
    return fs;
}

static std::string cplx(Cplx z) {
    std::ostringstream os;
    os << std::setprecision(10) << std::scientific;
    os << "[" << z.real() << "," << z.imag() << "]";
    return os.str();
}

static void writeMode(std::ostream& os, const ModeInfo& m, bool last) {
    os << "{\"n\":" << m.n
       << ",\"amp\":" << cplx(m.amp)
       << ",\"phase\":" << std::setprecision(10) << std::scientific << m.phase
       << ",\"power\":" << m.power
       << ",\"kx\":" << m.kx << ",\"ky\":" << m.ky
       << ",\"propagating\":true}" << (last ? "" : ",");
}

static int cmdRun(const SolverConfig& cfg, const std::vector<double>& freqs,
                  const std::string& outPath) {
    MufflerSolver solver(cfg);
    std::ofstream out(outPath);
    out << "{\"c\":" << cfg.c << ",\"rho\":" << cfg.rho
        << ",\"nEvanescent\":" << cfg.nEvanescent
        << ",\"unit\":\"SI; time convention exp(j*w*t); amplitudes normalized "
           "to 1 W incident power; phase reference at port section\","
        << "\"results\":[";
    double worstBal = 0;
    for (size_t fi = 0; fi < freqs.size(); ++fi) {
        FreqResult r = solver.solve(freqs[fi]);
        worstBal = std::max(worstBal, r.powerBalance);
        out << "{\"f\":" << std::setprecision(12) << std::scientific << r.f
            << ",\"nPropLeft\":" << r.nPropLeft
            << ",\"nPropRight\":" << r.nPropRight
            << ",\"powerBalance\":" << std::setprecision(6) << r.powerBalance
            << ",\"left\":{\"totalPower\":" << r.left.totalPower << ",\"modes\":[";
        for (size_t i = 0; i < r.left.modes.size(); ++i)
            writeMode(out, r.left.modes[i], i + 1 == r.left.modes.size());
        out << "]},\"right\":{\"totalPower\":" << r.right.totalPower << ",\"modes\":[";
        for (size_t i = 0; i < r.right.modes.size(); ++i)
            writeMode(out, r.right.modes[i], i + 1 == r.right.modes.size());
        out << "]},\"probes\":[";
        for (size_t k = 0; k < r.probes.size(); ++k) {
            const auto& p = r.probes[k];
            out << "{\"x\":" << p.x << ",\"y\":" << p.y
                << ",\"pL\":" << cplx(p.pL) << ",\"pR\":" << cplx(p.pR)
                << ",\"phaseL\":" << std::arg(p.pL)
                << ",\"phaseR\":" << std::arg(p.pR) << "}"
                << (k + 1 == r.probes.size() ? "" : ",");
        }
        out << "]}" << (fi + 1 == freqs.size() ? "" : ",");
    }
    out << "],\"worstPowerBalance\":" << std::setprecision(6) << worstBal << "}\n";
    std::cerr << "worst power balance error: " << worstBal << "\n";
    return 0;
}

static int cmdScatter(const SolverConfig& cfg, const std::vector<double>& freqs,
                      const std::string& outPath) {
    MufflerSolver solver(cfg);
    std::ofstream out(outPath);
    out << "{\"results\":[";
    double worstSym = 0;
    for (size_t fi = 0; fi < freqs.size(); ++fi) {
        double f = freqs[fi];
        auto S = solver.scattering(f);
        // reciprocity: S should be symmetric; check S_LR vs S_RL transpose
        double sym = 0;
        for (int i = 0; i < S.mL; ++i)
            for (int m = 0; m < S.mR; ++m)
                sym = std::max(sym, std::abs(S.SLR[(size_t)i * S.mR + m]
                                             - S.SRL[(size_t)m * S.mL + i]));
        worstSym = std::max(worstSym, sym);
        auto dump = [&](const std::vector<Cplx>& M, int rows, int cols) {
            out << "[";
            for (int i = 0; i < rows; ++i) {
                out << "[";
                for (int j = 0; j < cols; ++j)
                    out << cplx(M[(size_t)i * cols + j]) << (j + 1 == cols ? "" : ",");
                out << "]" << (i + 1 == rows ? "" : ",");
            }
            out << "]";
        };
        out << "{\"f\":" << std::setprecision(12) << std::scientific << f
            << ",\"mL\":" << S.mL << ",\"mR\":" << S.mR
            << ",\"reciprocityErr\":" << std::setprecision(6) << sym
            << ",\"SLL\":"; dump(S.SLL, S.mL, S.mL);
        out << ",\"SLR\":"; dump(S.SLR, S.mL, S.mR);
        out << ",\"SRL\":"; dump(S.SRL, S.mR, S.mL);
        out << ",\"SRR\":"; dump(S.SRR, S.mR, S.mR);
        out << "}" << (fi + 1 == freqs.size() ? "" : ",");
    }
    out << "],\"worstReciprocityErr\":" << std::setprecision(6) << worstSym << "}\n";
    std::cerr << "worst reciprocity error: " << worstSym << "\n";
    return 0;
}

static int cmdPrescan(const SolverConfig& cfg, const std::vector<double>& freqs,
                      const std::string& outPath) {
    MufflerSolver solver(cfg);
    std::ofstream out(outPath);
    out << "{\"sweep\":[";
    for (size_t fi = 0; fi < freqs.size(); ++fi) {
        FreqResult r = solver.solve(freqs[fi]);
        out << "{\"f\":" << std::setprecision(12) << std::scientific << r.f
            << ",\"tPower\":" << std::setprecision(8) << r.right.totalPower
            << ",\"rPower\":" << r.left.totalPower
            << ",\"nPropL\":" << r.nPropLeft
            << ",\"nPropR\":" << r.nPropRight << "}"
            << (fi + 1 == freqs.size() ? "" : ",");
    }
    out << "]}\n";
    return 0;
}

int main(int argc, char** argv) {
    if (argc < 4) {
        std::cerr << "usage: " << argv[0]
                  << " run|scatter|prescan <config.json> <output.json> [freqs.json]\n";
        return 2;
    }
    std::string cmd = argv[1], cfgPath = argv[2], outPath = argv[3];
    SolverConfig cfg = loadConfig(cfgPath);
    auto root = mjson::parse(readFile(cfgPath));
    std::vector<double> freqs;
    if (argc >= 5) freqs = loadFreqs(argv[4]);
    else for (auto& v : root->at("frequencies")->asArr())
        freqs.push_back(v->asNum());
    try {
        if (cmd == "run") return cmdRun(cfg, freqs, outPath);
        if (cmd == "scatter") return cmdScatter(cfg, freqs, outPath);
        if (cmd == "prescan") return cmdPrescan(cfg, freqs, outPath);
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << "\n";
        return 1;
    }
    std::cerr << "unknown command: " << cmd << "\n";
    return 2;
}
