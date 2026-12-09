// =============================================================================
// main.cpp — pde_solver 命令行入口
// =============================================================================
#include "cli.hpp"
#include "pde.hpp"

#include <iostream>
#include <string>
#include <vector>

using namespace pde;

namespace {

std::string getArg(int argc, char** argv, const std::string& key,
                   const std::string& def = "") {
    std::string k = "--" + key;
    for (int i = 1; i < argc; ++i) {
        if (k == argv[i] && i + 1 < argc) return argv[i + 1];
    }
    return def;
}

bool hasFlag(int argc, char** argv, const std::string& key) {
    std::string k = "--" + key;
    for (int i = 1; i < argc; ++i)
        if (k == argv[i]) return true;
    return false;
}

std::vector<int> parseLevels(const std::string& s) {
    std::vector<int> out;
    std::string cur;
    for (char ch : s) {
        if (ch == ',') {
            if (!cur.empty()) { out.push_back(std::stoi(cur)); cur.clear(); }
        } else if (std::isdigit(static_cast<unsigned char>(ch))) {
            cur.push_back(ch);
        } else if (!std::isspace(static_cast<unsigned char>(ch))) {
            throw ConfigError("levels 只能是逗号分隔的整数, 遇到非法字符");
        }
    }
    if (!cur.empty()) out.push_back(std::stoi(cur));
    if (out.empty()) throw ConfigError("levels 为空");
    return out;
}

} // namespace

int main(int argc, char** argv) {
    try {
        std::string cmd = (argc >= 2) ? argv[1] : "demo";

        if (cmd == "help" || cmd == "--help" || cmd == "-h" || cmd == "-?") {
            cli::printHelp();
            return 0;
        }

        if (cmd == "demo" || cmd == "all") {
            std::string out = getArg(argc, argv, "out", "results/demo");
            return cli::runDemo(out);
        }

        if (cmd == "convergence" || cmd == "conv") {
            std::string caseName = getArg(argc, argv, "case", "all");
            std::string levelsStr = getArg(argc, argv, "levels", "");
            std::string out = getArg(argc, argv, "out",
                                    "results/demo/convergence_spatial.csv");
            bool check = hasFlag(argc, argv, "check") ||
                         !hasFlag(argc, argv, "no-check");
            std::vector<int> levels;
            if (!levelsStr.empty()) levels = parseLevels(levelsStr);
            return cli::runConvergence(caseName, levels, out, check);
        }

        if (cmd == "temporal" || cmd == "time-conv") {
            std::string out = getArg(argc, argv, "out",
                                    "results/demo/convergence_temporal.csv");
            return cli::runTemporalConvergence(out);
        }

        if (cmd == "sharp") {
            std::string caseName = getArg(argc, argv, "case", "sharp_rotation");
            int nx = std::stoi(getArg(argc, argv, "nx", "128"));
            double T = std::stod(getArg(argc, argv, "T", "4.0"));
            std::string out = getArg(argc, argv, "out",
                                    "results/sharp_" + caseName);
            return cli::runSharp(caseName, nx, T, out);
        }

        if (cmd == "mixed") {
            std::string out = getArg(argc, argv, "out", "results/mixed_inlet");
            return cli::runMixed(out);
        }

        if (cmd == "validate" || cmd == "check-params") {
            return cli::runValidation();
        }

        if (cmd == "run") {
            std::string cfg = getArg(argc, argv, "config", "");
            if (cfg.empty()) {
                std::cerr << "错误: run 子命令需要 --config FILE.conf\n";
                cli::printHelp();
                return 2;
            }
            return cli::runConfigFile(cfg);
        }

        std::cerr << "未知子命令: " << cmd << "\n\n";
        cli::printHelp();
        return 2;
    } catch (const PdeError& e) {
        std::cerr << "\n[错误] " << e.what() << "\n";
        return 2;
    } catch (const std::exception& e) {
        std::cerr << "\n[未预期异常] " << e.what() << "\n";
        return 3;
    }
}
