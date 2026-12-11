// tests/oracle_test.cpp — correctness check against an independent oracle.
//
// Phase A (this program): generate a small adversarial sample, compute the
//   report, and write BOTH the rows and its own report to JSON.
// Phase B (oracle.py): compute reference values with exact Fractions.
// Phase C (this program with "check"): read reference + own report, compare.
//
// The shell wrapper tests/oracle_test.sh orchestrates the three phases.
#include "et/engine.hpp"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <random>
#include <sstream>
#include <string>
#include <vector>

using namespace et;

static std::vector<Record> make_sample() {
    // Deliberately nasty but exactly representable values.
    std::vector<Record> rows;
    const std::uint64_t t0 = 1700000000ull;
    // 1) a clean linear trend with dyadic values and mixed weights
    for (int i = 0; i < 40; ++i) {
        Record r;
        r.t = t0 + static_cast<std::uint64_t>(i) * 7ull;
        r.y = 0.5 + 0.25 * static_cast<double>(i);
        r.w = 1.0 + static_cast<double>(i % 5); // 1..5
        rows.push_back(r);
    }
    // 2) some missing values
    for (int i = 0; i < 6; ++i) {
        Record r;
        r.t = t0 + 200ull + static_cast<std::uint64_t>(i);
        r.y = std::numeric_limits<double>::quiet_NaN();
        rows.push_back(r);
    }
    // 3) some large-magnitude values (like a real energy reading in Joules)
    for (int i = 0; i < 20; ++i) {
        Record r;
        r.t = t0 + 300ull + static_cast<std::uint64_t>(i) * 3ull;
        r.y = 1.7e9 + 125.5 * static_cast<double>(i);
        r.w = 0.25;
        rows.push_back(r);
    }
    // 4) rows whose timestamps are far from the first one (origin sensitivity)
    for (int i = 0; i < 10; ++i) {
        Record r;
        r.t = t0 + 86400ull * 5ull + static_cast<std::uint64_t>(i);
        r.y = -3.0 + 0.125 * static_cast<double>(i);
        rows.push_back(r);
    }
    return rows;
}

static void write_rows_json(const char* path) {
    auto rows = make_sample();
    std::ofstream f(path);
    f << "{\"rows\":[";
    f << std::setprecision(17);
    for (size_t i = 0; i < rows.size(); ++i) {
        if (i) f << ",";
        f << "[" << rows[i].t << ",";
        if (rows[i].y != rows[i].y) f << "null";
        else f << rows[i].y;
        f << "," << rows[i].w << "]";
    }
    f << "]}\n";
}

static bool nearly(double a, double b, double rel, double abs_tol = 0.0) {
    if (std::isnan(a) || std::isnan(b)) return false;
    double d = std::fabs(a - b);
    double m = std::fmax(std::fabs(a), std::fabs(b));
    return d <= rel * m + abs_tol;
}

int main(int argc, char** argv) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: %s write <rows.json> | check <ref.json>\n", argv[0]);
        return 2;
    }
    std::string mode = argv[1];

    if (mode == "write") {
        write_rows_json(argv[2]);
        // Also compute our own report and append it to the same file's sibling.
        Engine e;
        for (auto& r : make_sample()) e.add(r);
        Report rep = e.report();
        std::string out = std::string(argv[2]) + ".ours";
        std::ofstream f(out);
        f << std::setprecision(17);
        f << "{\"status\":" << static_cast<int>(rep.whole.status)
          << ",\"slope\":" << rep.whole.slope
          << ",\"slope_err\":" << rep.whole.slope_err
          << ",\"total_weighted\":" << rep.whole.total_weighted
          << ",\"total_unweighted\":" << rep.whole.total_unweighted
          << ",\"weight\":" << rep.whole.weight
          << ",\"n_usable\":" << rep.whole.n_usable
          << ",\"n_missing\":" << rep.whole.n_missing << "}\n";
        std::printf("wrote %s and %s\n", argv[2], out.c_str());
        return 0;
    }

    if (mode == "check") {
        // Read reference and ours; compare the numeric fields.
        std::ifstream rf(argv[2]);
        std::ifstream of(std::string(argv[2]).substr(0, std::string(argv[2]).find_last_of('.')) + ".ours");
        // The wrapper passes the ref path; our report path is ref-with-.ours
        // (oracle writes <rows.json>.ref, ours writes <rows.json>.ours).
        std::string ref_text((std::istreambuf_iterator<char>(rf)), std::istreambuf_iterator<char>());
        std::string our_path = argv[2];
        if (our_path.size() > 4 && our_path.substr(our_path.size() - 4) == ".ref")
            our_path = our_path.substr(0, our_path.size() - 4) + ".ours";
        std::ifstream of2(our_path);
        if (!of2) { std::fprintf(stderr, "cannot open %s\n", our_path.c_str()); return 2; }
        std::string our_text((std::istreambuf_iterator<char>(of2)), std::istreambuf_iterator<char>());

        // Tiny JSON field lookup (both files are flat).
        auto get = [](const std::string& s, const std::string& key, double& v) -> bool {
            std::string pat = "\"" + key + "\":";
            size_t p = s.find(pat);
            if (p == std::string::npos) return false;
            p += pat.size();
            while (p < s.size() && (s[p] == ' ' || s[p] == '\n')) ++p;
            std::string num;
            while (p < s.size() && (std::isdigit(s[p]) || s[p] == '.' || s[p] == '-' ||
                                    s[p] == 'e' || s[p] == 'E' || s[p] == '+'))
                num += s[p++];
            if (num == "nan" ) { v = NAN; return true; }
            v = std::strtod(num.c_str(), nullptr);
            return !num.empty();
        };
        auto getstr = [](const std::string& s, const std::string& key) -> std::string {
            std::string pat = "\"" + key + "\":\"";
            size_t p = s.find(pat);
            if (p == std::string::npos) return "";
            p += pat.size();
            size_t e = s.find('"', p);
            return s.substr(p, e - p);
        };

        int fails = 0;
        auto cmp = [&](const char* key, double rel) {
            double a, b;
            if (!get(ref_text, key, a) || !get(our_text, key, b)) {
                std::fprintf(stderr, "missing field %s\n", key);
                ++fails; return;
            }
            if (!nearly(a, b, rel)) {
                std::fprintf(stderr, "MISMATCH %s: oracle=%.17g ours=%.17g rel=%.3g\n",
                             key, a, b, std::fabs(a - b) / std::fmax(std::fabs(a), std::fabs(b)));
                ++fails;
            }
        };
        // Slope must agree to ~1e-12 (oracle's sqrt/float boundary only).
        cmp("slope", 1e-12);
        cmp("slope_err", 1e-10);
        cmp("total_weighted", 1e-12);
        cmp("total_unweighted", 1e-12);
        cmp("weight", 1e-12);

        std::string ostatus = getstr(ref_text, "status");
        double ourstat;
        get(our_text, "status", ourstat);
        // reference status -> our enum: trend=4, coincident=3, no_usable varies
        if (ostatus == "trend" && static_cast<int>(ourstat) != static_cast<int>(TrendStatus::Trend)) {
            std::fprintf(stderr, "STATUS mismatch: oracle=trend ours=%d\n", (int)ourstat);
            ++fails;
        }

        if (fails) { std::fprintf(stderr, "%d ORACLE CHECKS FAILED\n", fails); return 1; }
        std::printf("oracle checks passed\n");
        return 0;
    }
    std::fprintf(stderr, "unknown mode\n");
    return 2;
}
