#include "moldcool/sample_gen.hpp"
#include "moldcool/simulation.hpp"

#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace moldcool;

namespace {

void printUsage() {
    std::cout <<
        "moldcool - offline 2D transient heat-conduction calculator for mold sections\n\n"
        "Usage:\n"
        "  moldcool run <case.json> [options]\n"
        "      --out <result.json>        Output result document (default: <case>.result.json)\n"
        "      --times <t0,t1,...>       Override output times (seconds, comma separated)\n"
        "      --mesh-max-edge-mm <v>    Override maximum mesh edge length (mm)\n"
        "      --dt <s>                  Override maximum internal time step (s)\n"
        "      --theta <0..1>             Time scheme (0.5 = Crank-Nicolson, 1 = backward Euler)\n"
        "      --cg-tol <v>              CG residual tolerance (default from case)\n"
        "      --cg-max-iter <n>         CG iteration cap\n"
        "      --quiet                    Suppress the one-line run summary\n\n"
        "  moldcool gen-sample [sample.json] [uniform.json]\n"
        "      Generate the representative 12-insert / 3-hole / 96-event sample case\n"
        "      and a uniform-material variant (defaults: cases/sample_mold.json and\n"
        "      cases/sample_uniform.json under the current directory).\n\n"
        "  moldcool help\n";
}

std::vector<double> parseCsvDoubles(const std::string& s) {
    std::vector<double> out;
    std::stringstream ss(s);
    std::string tok;
    while (std::getline(ss, tok, ',')) {
        if (!tok.empty()) out.push_back(std::stod(tok));
    }
    return out;
}

int cmdRun(int argc, char** argv) {
    if (argc < 3) { printUsage(); return 2; }
    std::string casePath = argv[2];
    std::string outPath;
    RunOptions opt;
    bool quiet = false;

    for (int i = 3; i < argc; ++i) {
        std::string a = argv[i];
        auto need = [&](const std::string& name) -> std::string {
            if (i + 1 >= argc) throw std::runtime_error("missing value for " + name);
            return argv[++i];
        };
        if (a == "--out") outPath = need(a);
        else if (a == "--times") opt.times = parseCsvDoubles(need(a));
        else if (a == "--mesh-max-edge-mm") opt.meshMaxEdge = std::stod(need(a)) * 0.001;
        else if (a == "--dt") opt.dtMax = std::stod(need(a));
        else if (a == "--theta") opt.theta = std::stod(need(a));
        else if (a == "--cg-tol") opt.cgTol = std::stod(need(a));
        else if (a == "--cg-max-iter") opt.cgMaxIter = std::stoi(need(a));
        else if (a == "--quiet") quiet = true;
        else throw std::runtime_error("unknown option '" + a + "'");
    }

    Case c = loadCase(casePath);
    if (outPath.empty()) {
        outPath = casePath;
        auto dot = outPath.rfind('.');
        if (dot != std::string::npos) outPath.resize(dot);
        outPath += ".result.json";
    }

    Result r = runSimulation(c, opt);
    writeResultJson(outPath, c, r);

    if (!quiet) {
        std::cout << "case=" << r.name << " nodes=" << r.diag.nodes
                  << " triangles=" << r.diag.triangles
                  << " boundary_edges=" << r.diag.boundaryEdges
                  << " times=" << r.times.size() << " probes=" << r.probeIds.size()
                  << " steps=" << r.diag.steps
                  << " cg_avg=" << (r.diag.steps ? r.diag.cgIterations / r.diag.steps : 0)
                  << " solve_s=" << r.diag.solveSeconds
                  << " peak_rss_kib=" << r.diag.peakRssKiB
                  << " -> " << outPath << "\n";
        std::cout << "energy relative residual=" << r.energy.relativeResidual << "\n";
    }
    return 0;
}

int cmdGenSample(int argc, char** argv) {
    std::string samplePath = argc > 2 ? argv[2] : "cases/sample_mold.json";
    std::string uniformPath = argc > 3 ? argv[3] : "cases/sample_uniform.json";
    moldcool::writeSampleCase(samplePath, /*uniform=*/false);
    moldcool::writeSampleCase(uniformPath, /*uniform=*/true);
    std::cout << "wrote " << samplePath << "\n";
    std::cout << "wrote " << uniformPath << "\n";
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    try {
        if (argc < 2) { printUsage(); return 2; }
        std::string cmd = argv[1];
        if (cmd == "run") return cmdRun(argc, argv);
        if (cmd == "gen-sample") return cmdGenSample(argc, argv);
        if (cmd == "help" || cmd == "--help" || cmd == "-h") { printUsage(); return 0; }
        std::cerr << "moldcool: unknown command '" << cmd << "'\n\n";
        printUsage();
        return 2;
    } catch (const std::exception& e) {
        std::cerr << "moldcool: error: " << e.what() << "\n";
        return 1;
    }
}
