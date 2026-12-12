#include "config.hpp"
#include "batch.hpp"
#include "selftest.hpp"
#include "eigen.hpp"

#include <filesystem>
#include <iostream>
#include <string>
#include <vector>

namespace {

void printUsage(std::ostream& out) {
  out <<
      "membrane-solver — rectangular-tile thin-membrane harmonic response (C++17)\n\n"
      "Usage:\n"
      "  membrane-solver solve <config.json> [--out DIR] [--strict]\n"
      "      Run the sweep batch; writes results.csv, pair_motion.csv,\n"
      "      summary.json into the output directory.\n"
      "      --strict : exit code 3 if any frequency is marked failed.\n"
      "  membrane-solver selftest\n"
      "      Built-in checks: JSON, Navier analytic reference,\n"
      "      reciprocity, phase scaling, failed-frequency isolation.\n"
      "  membrane-solver eigen <config.json> [--modes K]\n"
      "      List the lowest K eigenfrequencies of the clamped shape.\n"
      "  membrane-solver version\n"
      "      Print version.\n\n"
      "The JSON schema is documented in README.md (section 3).\n";
}

std::string defaultOutDir(const std::string& configPath) {
  std::filesystem::path p(configPath);
  std::string stem = p.stem().string();
  if (stem.empty()) stem = "case";
  return (std::filesystem::path("membrane_output") / stem).string();
}

int cmdSolve(int argc, char** argv) {
  std::string configPath;
  std::string outDir;
  bool strict = false;

  for (int i = 0; i < argc; ++i) {
    std::string a = argv[i];
    if (a == "--out" || a == "-o") {
      if (i + 1 >= argc) { std::cerr << "ERROR: " << a << " needs a directory\n"; return 2; }
      outDir = argv[++i];
    } else if (a.rfind("--out=", 0) == 0) {
      outDir = a.substr(6);
    } else if (a == "--strict") {
      strict = true;
    } else if (a == "--help" || a == "-h") {
      printUsage(std::cout);
      return 0;
    } else if (!a.empty() && a[0] == '-') {
      std::cerr << "ERROR: unknown option '" << a << "'\n";
      printUsage(std::cerr);
      return 2;
    } else if (configPath.empty()) {
      configPath = a;
    } else {
      std::cerr << "ERROR: unexpected positional argument '" << a << "'\n";
      return 2;
    }
  }

  if (configPath.empty()) {
    std::cerr << "ERROR: missing config file path\n\n";
    printUsage(std::cerr);
    return 2;
  }

  mem::Config cfg;
  try {
    cfg = mem::loadConfigFile(configPath);
  } catch (const std::exception& e) {
    std::cerr << "CONFIG ERROR: " << e.what() << "\n";
    return 1;
  }

  if (!outDir.empty()) cfg.outDir = outDir;
  if (strict) cfg.strict = true;
  std::string target = cfg.outDir.empty() ? defaultOutDir(configPath) : cfg.outDir;

  std::cout << "membrane-solver: " << cfg.name << "\n"
            << "  config   : " << configPath << "\n"
            << "  patches  : " << cfg.patches.size() << "\n"
            << "  freqs    : " << cfg.entries.size() << "\n"
            << "  probes   : " << cfg.probes.size() << "\n"
            << "  pairs    : " << cfg.pairs.size() << "\n"
            << "  target h : " << cfg.targetH << " m\n"
            << "  output   : " << target << "\n";

  mem::BatchReport rep;
  try {
    rep = mem::runBatch(cfg, target);
  } catch (const std::exception& e) {
    std::cerr << "SOLVE ERROR: " << e.what() << "\n";
    return 1;
  }

  if (rep.nFailed > 0) {
    std::cerr << "WARNING: " << rep.nFailed << " of " << rep.nFrequencies
              << " frequencies could not be solved and are marked in summary.json\n";
    if (cfg.strict) return 3;
  }
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    printUsage(std::cout);
    return 2;
  }
  std::string cmd = argv[1];
  if (cmd == "solve") {
    return cmdSolve(argc - 2, argv + 2);
  }
  if (cmd == "selftest") {
    return mem::runSelftest();
  }
  if (cmd == "eigen") {
    std::string path;
    int modes = 8;
    for (int i = 2; i < argc; ++i) {
      std::string a = argv[i];
      if (a == "--modes" && i + 1 < argc) modes = std::stoi(argv[++i]);
      else if (a.rfind("--modes=", 0) == 0) modes = std::stoi(a.substr(8));
      else if (!a.empty() && a[0] != '-') path = a;
      else { std::cerr << "ERROR: unknown eigen option '" << a << "'\n"; return 2; }
    }
    if (path.empty()) {
      std::cerr << "usage: membrane-solver eigen <config.json> [--modes K]\n";
      return 2;
    }
    try {
      return mem::runEigen(path, modes);
    } catch (const std::exception& e) {
      std::cerr << "EIGEN ERROR: " << e.what() << "\n";
      return 1;
    }
  }
  if (cmd == "version" || cmd == "--version" || cmd == "-v") {
    std::cout << "membrane-solver 1.0.0 (C++17, Q4 FEM + complex sparse LU)\n";
    return 0;
  }
  if (cmd == "help" || cmd == "--help" || cmd == "-h") {
    printUsage(std::cout);
    return 0;
  }
  std::cerr << "ERROR: unknown command '" << cmd << "'\n\n";
  printUsage(std::cerr);
  return 2;
}
