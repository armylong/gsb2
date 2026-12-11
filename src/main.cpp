// vaporflow - 2D steady Darcy vapor transport through multi-material porous
// samples. Usage:
//   vaporflow run <case.case> [--out DIR] [--nx N] [--ny M]
//   vaporflow --version
//   vaporflow --help
#include "output.h"

#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace vf;

static void printUsage() {
  std::cout
      << "vaporflow 1.0.0 - 2D multi-material porous-media Darcy flow\n\n"
      << "Usage:\n"
      << "  vaporflow run <case.case> [--out DIR] [--nx N] [--ny M]\n"
      << "  vaporflow --version\n"
      << "  vaporflow --help\n\n"
      << "Outputs (in the output directory):\n"
      << "  pressure.csv   cell-centered pressure and coordinates\n"
      << "  flux.csv        every face: geometry, transmissibility, flow\n"
      << "  velocity.csv   cell-centered Darcy velocity (local + lab frame)\n"
      << "  summary.json    machine-readable balances / interfaces / zones\n"
      << "  summary.txt     human-readable report\n"
      << "  result.vtk      VTK unstructured grid for ParaView\n";
}

int main(int argc, char** argv) {
  std::vector<std::string> args(argv + 1, argv + argc);
  if (args.empty()) {
    printUsage();
    return 0;
  }
  for (const auto& a : args) {
    if (a == "--help" || a == "-h") { printUsage(); return 0; }
    if (a == "--version" || a == "-V") {
      std::cout << "vaporflow 1.0.0\n";
      return 0;
    }
  }

  std::string casePath, outDir;
  int nxOverride = 0, nyOverride = 0;
  size_t i = 0;
  if (args[i] == "run") ++i;
  try {
    for (; i < args.size(); ++i) {
      const std::string& a = args[i];
      auto need = [&](const std::string& flag) -> std::string {
        if (i + 1 >= args.size())
          throw std::runtime_error("flag " + flag + " requires a value");
        return args[++i];
      };
      if (a == "--out" || a == "-o") outDir = need(a);
      else if (a == "--nx") nxOverride = std::stoi(need(a));
      else if (a == "--ny") nyOverride = std::stoi(need(a));
      else if (a.rfind("--", 0) == 0)
        throw std::runtime_error("unknown option '" + a + "'");
      else if (casePath.empty()) casePath = a;
      else throw std::runtime_error("unexpected argument '" + a + "'");
    }
    if (casePath.empty()) {
      std::cerr << "error: no case file given\n\n";
      printUsage();
      return 2;
    }

    Case c = parseCaseFile(casePath);
    if (nxOverride > 0) c.nx = nxOverride;
    if (nyOverride > 0) c.ny = nyOverride;
    if (!outDir.empty()) c.outDir = outDir;

    std::cout << "vaporflow: solving '" << c.title << "' (" << c.nx << "x"
              << c.ny << " cells, " << c.mats.size() << " materials)\n";
    Solution sol = runSimulation(c);
    writeOutputs(sol);

    const Metrics& m = sol.m;
    std::cout << std::scientific << std::setprecision(6)
              << "  Q_in  = " << m.qIn << " m^3/s\n"
              << "  Q_out = " << m.qOut << " m^3/s\n"
              << "  imbalance/Q_in = " << m.imbRel << "\n"
              << "  pressure range = [" << m.pmin << ", " << m.pmax
              << "] Pa (BC range [" << m.pLo << ", " << m.pHi
              << "], rel violation " << m.boundViolRel << ")\n";
    for (const auto& r : m.interfaces)
      std::cout << "  interface " << r.nameA << "->" << r.nameB
                << ": Q_net = " << r.qNet << " m^3/s\n";
    std::cout << "  outputs written to " << c.outDir << "\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "vaporflow: error: " << e.what() << "\n";
    return 1;
  }
}
