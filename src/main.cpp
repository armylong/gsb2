#include <cstdio>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

#include "io.hpp"

namespace {

std::string readAll(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw std::runtime_error("cannot open input file: " + path);
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

void usage() {
  std::fprintf(stderr,
               "usage:\n"
               "  beam_solver solve <problem.json> [--out result.json] [--mesh h]\n"
               "  beam_solver normalize <problem.json>\n");
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 3) { usage(); return 2; }
  const std::string cmd = argv[1];
  const std::string path = argv[2];
  std::string outPath;
  double meshOverride = -1.0;
  for (int i = 3; i < argc; ++i) {
    const std::string a = argv[i];
    if (a == "--out" && i + 1 < argc) outPath = argv[++i];
    else if (a == "--mesh" && i + 1 < argc) meshOverride = std::stod(argv[++i]);
    else { usage(); return 2; }
  }

  std::string text;
  try {
    text = readAll(path);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "%s\n", e.what());
    return 2;
  }

  beam::Problem pb;
  std::string err;
  if (!beam::problemFromJson(text, pb, err)) {
    std::fprintf(stderr, "input error: %s\n", err.c_str());
    return 2;
  }

  if (meshOverride > 0.0) pb.meshSize = meshOverride;

  if (cmd == "normalize") {
    std::cout << beam::problemToJson(pb) << "\n";
    return 0;
  }
  if (cmd != "solve") { usage(); return 2; }

  beam::Solution sol = beam::solve(pb);
  const std::string out = beam::solutionToJson(pb, sol);
  if (!outPath.empty()) {
    std::ofstream f(outPath, std::ios::binary);
    if (!f) { std::fprintf(stderr, "cannot write %s\n", outPath.c_str()); return 2; }
    f << out << "\n";
  } else {
    std::cout << out << "\n";
  }
  if (!sol.ok) {
    std::fprintf(stderr, "solve failed: %s\n", sol.message.c_str());
    return 1;
  }
  return 0;
}
