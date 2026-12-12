// torsion-cli: local torsion calculator for slender shafts with arbitrary
// (possibly multiply connected) cross-sections.
//
//   torsion-cli list
//   torsion-cli case <name> --level 2 --torque 1000 [--json out.json]
//   torsion-cli run <case.json> --level 2
//   torsion-cli verify            (built-in acceptance battery)
//   torsion-cli export <dir>      (write the built-in case definitions)
#include "torsion/cases.hpp"

#include "json.hpp"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

using namespace torsion;
using nlohmann::json;

namespace {

void usage() {
    std::cout <<
        "usage:\n"
        "  torsion-cli list\n"
        "  torsion-cli case <name> [--level N] [--hmax X] [--hmin Y] [--torque T]\n"
        "                          [--angle DEG] [--grid] [--json FILE] [--samples]\n"
        "  torsion-cli run <case.json> [--level N] [--torque T] [--json FILE]\n"
        "  torsion-cli export <dir>\n"
        "  torsion-cli verify\n";
}

CaseGeometry findCase(const std::string& name) {
    for (const auto& c : builtinCases())
        if (c.name == name) return c;
    throw std::runtime_error("unknown case: " + name);
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        usage();
        return 2;
    }
    const std::string cmd = argv[1];
    try {
        if (cmd == "list") {
            for (const auto& c : builtinCases()) {
                std::cout << c.name;
                if (!c.kind.empty()) std::cout << "  (" << c.kind << ")";
                if (c.jReference != 0.0) std::cout << "  Jref=" << c.jReference;
                std::cout << "\n";
            }
            return 0;
        }
        if (cmd == "export") {
            if (argc < 3) {
                usage();
                return 2;
            }
            const std::string dir = argv[2];
            for (const auto& c : builtinCases()) {
                const std::string path = dir + "/" + c.name + ".json";
                std::ofstream f(path);
                if (!f) {
                    std::cerr << "cannot write " << path << "\n";
                    return 1;
                }
                f << caseToJson(c).dump(2) << "\n";
            }
            return 0;
        }
        if (cmd == "verify") {
            return verifyBattery();
        }
        if (cmd == "case" || cmd == "run") {
            if (argc < 3) {
                usage();
                return 2;
            }
            CaseGeometry c;
            if (cmd == "case") {
                c = findCase(argv[2]);
            } else {
                std::ifstream f(argv[2]);
                if (!f) {
                    std::cerr << "cannot read " << argv[2] << "\n";
                    return 1;
                }
                json j;
                f >> j;
                c = parseCase(j);
            }
            int level = 1;
            double hmax = -1, hmin = -1, torque = -1, angle = -1;
            bool grid = false, samples = false;
            std::string jsonOut;
            for (int i = 3; i < argc; ++i) {
                const std::string a = argv[i];
                auto next = [&](double& dst) {
                    if (i + 1 >= argc) throw std::runtime_error("missing value for " + a);
                    dst = std::atof(argv[++i]);
                };
                if (a == "--level") {
                    if (i + 1 >= argc) throw std::runtime_error("missing level");
                    level = std::atoi(argv[++i]);
                } else if (a == "--hmax") {
                    next(hmax);
                } else if (a == "--hmin") {
                    next(hmin);
                } else if (a == "--torque") {
                    next(torque);
                } else if (a == "--angle") {
                    next(angle);
                } else if (a == "--grid") {
                    grid = true;
                } else if (a == "--samples") {
                    samples = true;
                } else if (a == "--json") {
                    if (i + 1 >= argc) throw std::runtime_error("missing json path");
                    jsonOut = argv[++i];
                } else {
                    throw std::runtime_error("unknown option " + a);
                }
            }
            const SectionGeometry geom = buildGeometry(c);
            MeshOptions opt;
            suggestLevelOptions(geom, level, opt);
            if (hmax > 0) opt.hmax = hmax;
            if (hmin > 0) opt.hmin = hmin;
            if (angle >= 0) opt.qualityAngleDeg = angle;
            if (grid) {
                // A grid-independent family: fix hmax/hmin explicitly.
                if (hmax <= 0) opt.hmax = geom.bbox().diagonal() / (8.0 * std::pow(2.0, level));
                if (hmin <= 0) opt.hmin = opt.hmax * 0.25;
                opt.smoothIterations = 4;
            }
            SolveOptions so;
            if (torque > 0) {
                so.useTorque = true;
                so.torque = torque;
            }
            if (samples) {
                // Sample the stress on a coarse grid restricted to the material
                // and clear of the free surface, so the numbers are meaningful.
                const SectionGeometry& g = geom;
                const BBox& box = g.bbox();
                const int nx = 21, ny = 21;
                const double hx = (box.maxx - box.minx) / (nx - 1);
                const double hy = (box.maxy - box.miny) / (ny - 1);
                const double minClear = 0.06 * std::max(box.diagonal(), 1e-12);
                for (int j = 0; j < ny; ++j)
                    for (int i = 0; i < nx; ++i) {
                        const Vec2 p{box.minx + i * hx, box.miny + j * hy};
                        if (!g.isMaterial(p)) continue;
                        if (g.distanceToBoundary(p) < minClear) continue;
                        so.queryPoints.push_back(p);
                    }
            }
            CaseRun run = runCase(c, opt, "level" + std::to_string(level), so);
            if (!run.ok) {
                std::cerr << "failed: " << run.message << "\n";
                return 1;
            }
            json out = runToJson(run, samples);
            if (!jsonOut.empty()) {
                std::ofstream f(jsonOut);
                f << out.dump(2) << "\n";
            }
            std::printf("case=%s level=%d nodes=%zu tris=%zu J=%.12e twist=%.6e\n",
                        run.caseName.c_str(), level, run.mesh.nodes.size(), run.mesh.tris.size(),
                        run.solve.j, run.solve.twist);
            if (run.jReference != 0.0)
                std::printf("  Jref=%.12e relError=%.3e\n", run.jReference, run.jError);
            std::printf("  torqueSpread=%.3e surfaceResidual=%.3e interfaceJump=%.3e\n",
                        run.solve.torqueSpread, run.solve.surfaceForceResidual,
                        run.solve.interfaceTractionJump);
            std::printf("  T_area=%.9e T_energy=%.9e T_boundary=%.9e\n",
                        run.solve.audit.tArea, run.solve.audit.jEnergy,
                        run.solve.audit.tBoundary);
            if (!jsonOut.empty()) std::printf("  wrote %s\n", jsonOut.c_str());
            return 0;
        }
        usage();
        return 2;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << "\n";
        return 1;
    }
}
