// main.cpp — command line front end for rd_solver.
#include "experiments.hpp"

#include <iostream>
#include <string>
#include <vector>

namespace {

void printHelp() {
    std::cout <<
        "rd_solver — 2D stiff reaction-diffusion / phase-field solver\n"
        "(pure standard C++17, no external math libraries)\n\n"
        "Usage:\n"
        "  rd_solver selftest [--quick]   Run linear-algebra oracle tests,\n"
        "                                 convergence orders, conservation and\n"
        "                                 energy checks (exit code = failures)\n"
        "  rd_solver convergence [--quick]\n"
        "                                 Manufactured-solution order study\n"
        "                                 (spatial 4th-order + BDF4 temporal,\n"
        "                                  stiffness sweep K = 1..1e6)\n"
        "  rd_solver bench                Explicit RK4 vs stiff split/ADI\n"
        "                                 timing and accuracy comparison\n"
        "  rd_solver patterns [--quick]   Gray-Scott / Brusselator /\n"
        "                                 Schnakenberg / FHN pattern gallery\n"
        "  rd_solver phasefield [--quick]\n"
        "                                 Cahn-Hilliard interface evolution\n"
        "                                 (mass conservation + energy decay)\n"
        "  rd_solver stress               Oversized explicit step on K=1e6\n"
        "                                 showing clean blow-up detection\n"
        "  rd_solver run <config.cfg> [key=value ...] [--out DIR]\n"
        "                                 Run a user configuration\n"
        "  rd_solver help                 Show this help\n\n"
        "Build:  make            (or) cmake -B build && cmake --build build\n"
        "Outputs (CSV/VTK/PNG) are written under results/ by default.\n";
}

} // namespace

int main(int argc, char** argv) {
    using namespace rd;
    if (argc < 2) {
        printHelp();
        return 0;
    }
    std::string cmd = argv[1];
    std::vector<std::string> args(argv + 2, argv + argc);

    bool quick = false;
    for (const auto& a : args)
        if (a == "--quick" || a == "-q") quick = true;

    if (cmd == "help" || cmd == "-h" || cmd == "--help") {
        printHelp();
        return 0;
    }
    if (cmd == "selftest") return cmdSelftest(quick);
    if (cmd == "convergence") return cmdConvergence(quick);
    if (cmd == "bench") return cmdBench();
    if (cmd == "patterns") return cmdPatterns(quick);
    if (cmd == "phasefield") return cmdPhaseField(quick);
    if (cmd == "stress") return cmdStress();
    if (cmd == "run") {
        if (args.empty()) {
            std::cerr << "error: `run` requires a config file path\n";
            printHelp();
            return 2;
        }
        std::string configPath = args[0];
        std::string outDir;
        std::vector<std::string> overrides;
        for (size_t i = 1; i < args.size(); ++i) {
            if (args[i] == "--out" && i + 1 < args.size()) {
                outDir = args[++i];
            } else if (args[i].rfind("--out=", 0) == 0) {
                outDir = args[i].substr(6);
            } else if (args[i] == "--quick") {
                // accepted but ignored for generic runs
            } else {
                overrides.push_back(args[i]);
            }
        }
        return cmdRun(configPath, overrides, outDir);
    }
    std::cerr << "unknown command: " << cmd << "\n\n";
    printHelp();
    return 2;
}
