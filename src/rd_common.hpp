#pragma once
// rd_common.hpp — shared types, small utilities and the key=value config parser.
// Pure standard C++17. No external dependencies.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace rd {

inline constexpr double PI = 3.1415926535897932384626433832795;

using Vec = std::vector<double>;
using VecInt = std::vector<int>;

[[noreturn]] inline void fail(const std::string& msg) {
    std::cerr << "[rd_solver][FATAL] " << msg << "\n";
    std::exit(2);
}

inline void require(bool cond, const std::string& msg) {
    if (!cond) fail(msg);
}

inline bool isFiniteAll(const Vec& v) {
    for (double x : v)
        if (!std::isfinite(x)) return false;
    return true;
}

inline double maxAbs(const Vec& v) {
    double m = 0.0;
    for (double x : v) m = std::max(m, std::fabs(x));
    return m;
}

inline std::string trim(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

// Replace every occurrence of `from` with `to`.
inline std::string replaceAll(std::string s, const std::string& from,
                              const std::string& to) {
    if (from.empty()) return s;
    size_t pos = 0;
    while ((pos = s.find(from, pos)) != std::string::npos) {
        s.replace(pos, from.size(), to);
        pos += to.size();
    }
    return s;
}

// ---------------------------------------------------------------------------
// Config: simple `key = value` text file plus command-line `key=value` tokens.
// Lines starting with '#' or ';' are comments. Values may be quoted strings,
// numbers, or comma/whitespace separated numeric lists.
// ---------------------------------------------------------------------------
class Config {
public:
    std::map<std::string, std::string> kv;
    std::string source;

    void parseText(const std::string& text, const std::string& src = "<text>") {
        source = src;
        std::istringstream in(text);
        std::string line;
        int lineno = 0;
        while (std::getline(in, line)) {
            ++lineno;
            std::string t = trim(line);
            if (t.empty() || t[0] == '#' || t[0] == ';') continue;
            auto eq = t.find('=');
            if (eq == std::string::npos)
                fail(src + ":" + std::to_string(lineno) + ": expected 'key = value': " + t);
            std::string key = trim(t.substr(0, eq));
            std::string val = trim(t.substr(eq + 1));
            if (val.size() >= 2 && ((val.front() == '"' && val.back() == '"') ||
                                    (val.front() == '\'' && val.back() == '\'')))
                val = val.substr(1, val.size() - 2);
            kv[key] = val;
        }
    }

    void parseFile(const std::string& path) {
        std::ifstream f(path);
        if (!f) fail("cannot open config file: " + path);
        std::ostringstream ss;
        ss << f.rdbuf();
        parseText(ss.str(), path);
    }

    void parseToken(const std::string& tok) {
        auto eq = tok.find('=');
        if (eq == std::string::npos) fail("bad override (want key=value): " + tok);
        kv[trim(tok.substr(0, eq))] = trim(tok.substr(eq + 1));
    }

    bool has(const std::string& key) const { return kv.count(key) != 0; }

    std::string getStr(const std::string& key, const std::string& def = "") const {
        auto it = kv.find(key);
        return it == kv.end() ? def : it->second;
    }

    double getDouble(const std::string& key, double def) const {
        auto it = kv.find(key);
        if (it == kv.end()) return def;
        try {
            size_t used = 0;
            double v = std::stod(it->second, &used);
            if (trim(it->second).empty()) throw std::exception();
            return v;
        } catch (...) {
            fail("config key '" + key + "' is not a number: '" + it->second + "'");
        }
    }

    int getInt(const std::string& key, int def) const {
        return static_cast<int>(getDouble(key, static_cast<double>(def)));
    }

    bool getBool(const std::string& key, bool def) const {
        auto it = kv.find(key);
        if (it == kv.end()) return def;
        std::string v = trim(it->second);
        std::transform(v.begin(), v.end(), v.begin(),
                       [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return v == "1" || v == "true" || v == "yes" || v == "on";
    }

    std::vector<double> getVec(const std::string& key,
                               const std::vector<double>& def = {}) const {
        auto it = kv.find(key);
        if (it == kv.end()) return def;
        std::string s = replaceAll(it->second, ",", " ");
        std::istringstream in(s);
        std::vector<double> out;
        double x;
        while (in >> x) out.push_back(x);
        return out;
    }
};

// ---------------------------------------------------------------------------
// Wall-clock timer.
// ---------------------------------------------------------------------------
class Timer {
public:
    using Clock = std::chrono::steady_clock;
    Timer() : t0_(Clock::now()) {}
    double elapsedSec() const {
        return std::chrono::duration<double>(Clock::now() - t0_).count();
    }
    void reset() { t0_ = Clock::now(); }
private:
    Clock::time_point t0_;
};

inline std::string fmtDouble(double x, int prec = 6) {
    std::ostringstream ss;
    ss << std::fixed << std::setprecision(prec) << x;
    return ss.str();
}

inline void ensureDir(const std::string& path) {
    if (path.empty()) return;
    std::string cmd = "mkdir -p \"" + path + "\"";
    int rc = std::system(cmd.c_str());
    if (rc != 0) fail("cannot create output directory: " + path);
}

// A tiny progress/logger helper.
struct Logger {
    bool verbose = true;
    void info(const std::string& msg) const {
        if (verbose) std::cout << "[rd] " << msg << "\n" << std::flush;
    }
    void warn(const std::string& msg) const {
        std::cerr << "[rd][warn] " << msg << "\n" << std::flush;
    }
};

} // namespace rd
