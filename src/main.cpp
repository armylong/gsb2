#include "thermal/config.hpp"
#include "thermal/report.hpp"
#include "thermal/reference.hpp"
#include "thermal/solver.hpp"
#include "thermal/verify.hpp"

#include <algorithm>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

namespace {

void printUsage(const char* exe) {
    std::cout <<
        "thermal-table  --  C++ rotary ceramic-table heat-balance / peak-angle checker\n\n"
        "Usage:\n"
        "  " << exe << " run --config <cfg> [--out <dir>] [--tag <name>]\n"
        "  " << exe << " run --preset <uniform|seam-origin|acceptance|two-material|cooldown>\n"
        "                 [--level coarse|medium|fine] [--out <dir>] [--tag <name>]\n"
        "  " << exe << " verify [--quick] [--out <dir>]\n"
        "  " << exe << " reference [--level coarse|medium|fine] [--cycles N]\n"
        "                 [--max-peak-err-deg X] [--out <dir>]\n"
        "  " << exe << " equivalent --config-a <cfg> --config-b <cfg> [--out <dir>]\n"
        "  " << exe << " help\n\n"
        "Outputs per run: ledger_<tag>.csv (per-revolution heat accounts),\n"
        "traces_<tag>.csv (probe temperature sequences vs angle) and\n"
        "summary_<tag>.json (stable peak angles and balance metrics).\n";
}

std::string getArg(int argc, char** argv, const std::string& key,
                   const std::string& def = "") {
    for (int i = 1; i + 1 < argc; ++i)
        if (key == argv[i]) return argv[i + 1];
    return def;
}

bool hasFlag(int argc, char** argv, const std::string& key) {
    for (int i = 1; i < argc; ++i)
        if (key == argv[i]) return true;
    return false;
}

int cmdRun(int argc, char** argv) {
    const std::string configPath = getArg(argc, argv, "--config");
    const std::string presetName = getArg(argc, argv, "--preset");
    const std::string level = getArg(argc, argv, "--level", "coarse");
    const std::string outDir = getArg(argc, argv, "--out", "output");
    std::string tag = getArg(argc, argv, "--tag");

    thermal::SimConfig cfg;
    if (!configPath.empty()) {
        cfg = thermal::loadConfig(configPath);
        if (tag.empty()) tag = cfg.name;
    } else if (!presetName.empty()) {
        auto p = thermal::parsePresetName(presetName);
        if (!p) {
            std::cerr << "unknown preset: " << presetName << "\n";
            return 2;
        }
        cfg = thermal::makePreset(*p, level);
        if (tag.empty()) tag = cfg.name;
    } else {
        std::cerr << "run requires --config <file> or --preset <name>\n";
        return 2;
    }
    if (tag.empty()) tag = "run";

    std::cout << "==> running case '" << cfg.name << "'  N=" << cfg.theta_cells
              << " M=" << cfg.steps_per_cycle << " cycles=" << cfg.cycles
              << (cfg.cooldown_cycles ? (" + cooldown " + std::to_string(cfg.cooldown_cycles)) : "")
              << "\n";
    thermal::RunResult res = thermal::runSimulation(cfg);
    std::string summary = thermal::writeRunOutputs(res, outDir, tag);
    (void)summary;

    // Console digest.
    const auto& led = res.ledger;
    const int heated = cfg.cycles;
    const auto& last = led[heated - 1];
    double maxImb = 0.0;
    for (int i = std::max(0, heated - 6); i < heated; ++i)
        maxImb = std::max(maxImb, led[i].imbalance_rel);
    std::cout << "==> last heated cycle: Qin=" << last.Q_in_J << " J  Qout="
              << last.Q_out_J << " J  dU=" << last.dU_J << " J\n";
    std::cout << "    closure residual=" << last.closure_J << " J"
              << "  max rel imbalance last 6 cycles=" << maxImb << "\n";
    double overallTmax = 0.0;
    for (double t : res.cycle_Tmax_K) overallTmax = std::max(overallTmax, t);
    std::cout << "    Tmax(last heated cycle)=" << last.Tmax_K << " K"
              << "  overall Tmax=" << overallTmax << " K\n";
    for (const auto& p : cfg.probes) {
        auto pk = thermal::stablePeak(res, p, cfg.seam, cfg.mount_deg);
        std::cout << "    peak " << p.name << " [" << p.group << "]"
                  << " sweep=" << pk.peak_sweep_deg << " deg"
                  << " eventLab=" << pk.peak_event_lab_deg << " deg"
                  << " T=" << pk.T_peak_K << " K"
                  << " seam-offset=" << pk.peak_offset_from_seam_deg << " deg\n";
    }
    std::cout << "==> outputs written to " << outDir << "/{ledger,traces,summary}_"
              << tag << ".*\n";
    return 0;
}

// Independent cross-check for the uniform-material case: time-marching FV
// versus the stationary Fourier-series solution of the lab-frame equation.
int cmdReference(int argc, char** argv) {
    const std::string level = getArg(argc, argv, "--level", "coarse");
    const std::string outDir = getArg(argc, argv, "--out", "output/reference");
    thermal::SimConfig cfg = thermal::makePreset(thermal::Preset::Uniform, level);
    const std::string cyclesArg = getArg(argc, argv, "--cycles", "");
    if (!cyclesArg.empty()) cfg.cycles = std::stoi(cyclesArg);
    const std::string maxErrArg = getArg(argc, argv, "--max-peak-err-deg", "");
    const double maxErr = maxErrArg.empty() ? -1.0 : std::stod(maxErrArg);

    std::cout << "==> uniform-material independent reference  level=" << level
              << "  N=" << cfg.theta_cells << " M=" << cfg.steps_per_cycle
              << " cycles=" << cfg.cycles << "\n";
    thermal::RunResult res = thermal::runSimulation(cfg);
    thermal::FourierProfile ref = thermal::solveFourierUniform(cfg);
    thermal::ProfileCompare cmp = thermal::compareUniformProfiles(res, ref);
    thermal::FieldPeak sp = thermal::solverLabFieldPeak(res);

    std::cout << std::fixed << std::setprecision(4);
    std::cout << "    Fourier analytic peak : angle=" << ref.peak_angle_deg
              << " deg  T=" << ref.peak_T_K << " K\n";
    std::cout << "    FV solver peak        : angle=" << sp.angle_deg
              << " deg  T=" << sp.T_K << " K\n";
    std::cout << "    peak angle error      : " << cmp.peak_angle_err_deg << " deg\n";
    std::cout << "    peak T relative error : " << cmp.peak_T_rel_err << "\n";
    std::cout << "    profile RMS / max |dT|: " << cmp.rms_T_K << " / "
              << cmp.max_abs_T_K << " K\n";

    std::filesystem::create_directories(outDir);
    std::ofstream f(outDir + "/reference_" + level + ".json");
    f << "{\n"
      << "  \"level\": \"" << level << "\",\n"
      << "  \"theta_cells\": " << cfg.theta_cells << ",\n"
      << "  \"steps_per_cycle\": " << cfg.steps_per_cycle << ",\n"
      << "  \"cycles\": " << cfg.cycles << ",\n"
      << "  \"fourier_peak_angle_deg\": " << ref.peak_angle_deg << ",\n"
      << "  \"fourier_peak_T_K\": " << ref.peak_T_K << ",\n"
      << "  \"fv_peak_angle_deg\": " << sp.angle_deg << ",\n"
      << "  \"fv_peak_T_K\": " << sp.T_K << ",\n"
      << "  \"peak_angle_err_deg\": " << cmp.peak_angle_err_deg << ",\n"
      << "  \"peak_T_rel_err\": " << cmp.peak_T_rel_err << ",\n"
      << "  \"profile_rms_T_K\": " << cmp.rms_T_K << ",\n"
      << "  \"profile_max_abs_T_K\": " << cmp.max_abs_T_K << "\n"
      << "}\n";
    std::cout << "==> wrote " << outDir << "/reference_" << level << ".json\n";
    if (maxErr >= 0.0 && cmp.peak_angle_err_deg > maxErr) {
        std::cerr << "REFERENCE GATE FAILED: peak angle error "
                  << cmp.peak_angle_err_deg << " > " << maxErr << " deg\n";
        return 1;
    }
    std::cout << "REFERENCE RESULT: OK"
              << (maxErr >= 0.0 ? " (gate " + maxErrArg + " deg)" : "") << "\n";
    return 0;
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 2 || hasFlag(argc, argv, "--help") || hasFlag(argc, argv, "-h") ||
        std::string(argv[1]) == "help") {
        printUsage(argv[0]);
        return (argc >= 2 && std::string(argv[1]) == "help") ? 0 : 0;
    }
    const std::string cmd = argv[1];
    try {
        if (cmd == "run") return cmdRun(argc, argv);
        if (cmd == "reference") return cmdReference(argc, argv);
        if (cmd == "verify") {
            thermal::VerifyOptions opt;
            opt.quick = hasFlag(argc, argv, "--quick");
            opt.out_dir = getArg(argc, argv, "--out", "output/verify");
            opt.config_dir = getArg(argc, argv, "--config-dir", "");
            return thermal::runVerify(opt);
        }
        if (cmd == "equivalent") {
            const std::string a = getArg(argc, argv, "--config-a");
            const std::string b = getArg(argc, argv, "--config-b");
            const std::string out = getArg(argc, argv, "--out", "output/equiv");
            if (a.empty() || b.empty()) {
                std::cerr << "equivalent requires --config-a and --config-b\n";
                return 2;
            }
            return thermal::runEquivalence(a, b, out);
        }
        std::cerr << "unknown command: " << cmd << "\n";
        printUsage(argv[0]);
        return 2;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << "\n";
        return 1;
    }
}
