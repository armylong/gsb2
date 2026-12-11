// probe-calib: local C++ review tool for re-calibrating a 3D probe against a
// multi-plane reference artifact.
//
//   probe_calib analyze <job.json> [reading files ...]
//                        [--json-out report.json] [--text-out report.txt]
//                        [--format text|json] [--quiet]
//   probe_calib selftest [--runs N] [--seed S]
//   probe_calib help

#include "engine.hpp"
#include "report.hpp"
#include "selftest.hpp"

#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace fs = std::filesystem;
using namespace pcal;

static void printUsage() {
    std::cout <<
        "probe-calib — 三维测头标准件复核工具\n"
        "\n"
        "用法:\n"
        "  probe_calib analyze <job.json> [读数文件 ...] [选项]\n"
        "  probe_calib selftest [--runs N] [--seed S]\n"
        "  probe_calib help\n"
        "\n"
        "analyze 选项:\n"
        "  --json-out <path>   写出 JSON 完整报告\n"
        "  --text-out <path>   写出文本报告\n"
        "  --format <text|json>  stdout 输出格式 (默认 text)\n"
        "  --quiet             不在 stdout 打印文本报告\n"
        "\n"
        "读数文件为 JSONL/NDJSON (每行一条记录) 或小型 JSON 数组文件;\n"
        "job.json 内 standard.planes / initial_pose / coordinates / directions\n"
        "及 reading_files 的字段格式见 README.md。\n";
}

static std::string joinPath(const std::string& baseDir, const std::string& rel) {
    if (rel.empty()) return rel;
    if (rel[0] == '/' || (rel.size() >= 2 && rel[1] == ':')) return rel;
    fs::path p = fs::path(baseDir) / rel;
    return p.string();
}

static int cmdAnalyze(int argc, char** argv) {
    if (argc < 2) {
        printUsage();
        return 2;
    }
    std::string jobPath = argv[1];
    std::vector<std::string> readingArgs;
    std::string jsonOut, textOut, format = "text";
    bool quiet = false;
    for (int i = 2; i < argc; ++i) {
        std::string a = argv[i];
        auto need = [&](const char* flag) -> std::string {
            if (i + 1 >= argc) throw std::runtime_error(std::string("missing value for ") + flag);
            return argv[++i];
        };
        if (a == "--json-out") jsonOut = need("--json-out");
        else if (a == "--text-out") textOut = need("--text-out");
        else if (a == "--format") format = need("--format");
        else if (a == "--quiet") quiet = true;
        else if (a == "-h" || a == "--help" || a == "help") { printUsage(); return 0; }
        else readingArgs.push_back(a);
    }

    JobConfig cfg = loadJobConfig(jobPath);

    std::vector<std::string> files;
    for (const auto& rf : cfg.readingFiles) files.push_back(joinPath(cfg.baseDir, rf));
    for (const auto& rf : readingArgs) files.push_back(rf);
    if (files.empty())
        throw std::runtime_error("no reading files: pass them on the command line or "
                                 "list reading_files in job.json");

    Dataset ds;
    for (const auto& f : files) {
        if (!fs::exists(f)) throw std::runtime_error("reading file not found: " + f);
        int n = ingestReadingFile(f, cfg, ds);
        std::cerr << "[ingest] " << f << " : " << n << " records\n";
    }
    std::cerr << "[ingest] total normalized records: " << ds.totalRecords << "\n";
    if (ds.totalRecords == 0)
        throw std::runtime_error("no readable readings found in " +
                                 std::to_string(files.size()) + " file(s)");

    JobResult result = calibrateAll(cfg, ds);

    Json report = buildReportJson(cfg, result);
    std::string text = renderTextReport(cfg, result);

    if (!jsonOut.empty()) {
        std::ofstream out(jsonOut, std::ios::binary);
        if (!out) throw std::runtime_error("cannot write " + jsonOut);
        std::string s = report.dump(2);
        out.write(s.data(), static_cast<std::streamsize>(s.size()));
        std::cerr << "[report] JSON -> " << jsonOut << "\n";
    }
    if (!textOut.empty()) {
        std::ofstream out(textOut, std::ios::binary);
        if (!out) throw std::runtime_error("cannot write " + textOut);
        out << text;
        std::cerr << "[report] text -> " << textOut << "\n";
    }
    if (format == "json") {
        std::cout << report.dump(2);
    } else if (!quiet) {
        std::cout << text;
    }

    // Exit non-zero only on hard failure; partial-geometry results are valid
    // reports and are signalled inside the JSON (status == partial).
    bool anyInsufficient = false;
    for (const auto& fx : result.fixtures)
        if (fx.status == "insufficient") anyInsufficient = true;
    return anyInsufficient ? 3 : 0;
}

static int cmdSelfTest(int argc, char** argv) {
    int runs = 300;
    uint64_t seed = 20261211ULL;
    for (int i = 2; i < argc; ++i) {
        std::string a = argv[i];
        if (a == "--runs" && i + 1 < argc) runs = std::atoi(argv[++i]);
        else if (a == "--seed" && i + 1 < argc) seed = static_cast<uint64_t>(std::strtoull(argv[++i], nullptr, 10));
        else if (a == "-h" || a == "--help") {
            std::cout << "probe_calib selftest [--runs N] [--seed S]\n";
            return 0;
        }
    }
    return runSelfTests(runs, seed);
}

int main(int argc, char** argv) {
    try {
        if (argc < 2) {
            printUsage();
            return 2;
        }
        std::string cmd = argv[1];
        if (cmd == "analyze") {
            // Shift argv so cmdAnalyze sees argv[1] as the job path.
            return cmdAnalyze(argc - 1, argv + 1);
        }
        if (cmd == "selftest") return cmdSelfTest(argc, argv);
        if (cmd == "help" || cmd == "-h" || cmd == "--help") {
            printUsage();
            return 0;
        }
        std::cerr << "unknown command: " << cmd << "\n\n";
        printUsage();
        return 2;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << "\n";
        return 1;
    }
}
