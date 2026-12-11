#include "plate_core.hpp"

#include <filesystem>
#include <iostream>
#include <string>
#include <stdexcept>

namespace {

void print_usage() {
  std::cout <<
      "Composite plate static bending solver (C++17, DKT Kirchhoff triangle)\n\n"
      "Usage:\n"
      "  plate-solver solve <input.json> [--out DIR]\n"
      "  plate-solver reciprocity <input.json> [--out DIR]\n"
      "  plate-solver selftest\n\n"
      "The JSON schema is documented in README.md and examples/.\n";
}

std::string option_value(int argc, char **argv, const std::string &name) {
  std::string prefix = name + "=";
  for (int i = 2; i < argc; ++i) {
    if (name == argv[i] && i + 1 < argc) return argv[i + 1];
    if (prefix.size() <= std::string(argv[i]).size() &&
        std::string(argv[i]).compare(0, prefix.size(), prefix) == 0)
      return std::string(argv[i]).substr(prefix.size());
  }
  return "";
}

bool has_option(int argc, char **argv, const std::string &name) {
  for (int i = 2; i < argc; ++i)
    if (name == argv[i]) return true;
  return false;
}

} // namespace

int main(int argc, char **argv) {
  if (argc < 2 || std::string(argv[1]) == "--help" || std::string(argv[1]) == "-h" ||
      has_option(argc, argv, "--help") || has_option(argc, argv, "-h")) {
    print_usage();
    return argc < 2 ? 1 : 0;
  }

  std::string command = argv[1];
  try {
    if (command == "selftest") {
      return plate::run_selftest();
    }

    if (command == "solve" || command == "reciprocity") {
      if (argc < 3) {
        std::cerr << "missing input JSON path\n";
        print_usage();
        return 2;
      }
      std::string input = argv[2];
      std::string out = option_value(argc, argv, "--out");
      plate::SolveOptions options;
      options.output_dir = out;
      if (command == "solve") {
        plate::solve_model_file(input, options);
      } else {
        plate::run_reciprocity_file(input, out.empty() ? "plate_reciprocity" : out);
      }
      return 0;
    }

    std::cerr << "unknown command: " << command << "\n";
    print_usage();
    return 2;
  } catch (const std::exception &e) {
    std::string what = e.what();
    std::cerr << "ERROR: " << what << "\n";
    if (what.rfind("NO_STATIC_SOLUTION", 0) == 0) return 3;
    return 2;
  }
}
