// =============================================================================
// config.cpp — 配置解析实现
// =============================================================================
#include "config.hpp"

#include <fstream>
#include <sstream>

namespace pde {

namespace {
double parseDouble(const std::string& v, const std::string& key) {
    try {
        std::size_t used = 0;
        double d = std::stod(v, &used);
        while (used < v.size() && std::isspace(static_cast<unsigned char>(v[used])))
            ++used;
        if (used != v.size()) throw std::exception();
        return d;
    } catch (...) {
        throw ConfigError("配置项 " + key + " 需要数值, 实际为 '" + v + "'");
    }
}

int parseInt(const std::string& v, const std::string& key) {
    try {
        std::size_t used = 0;
        long n = std::stol(v, &used);
        while (used < v.size() && std::isspace(static_cast<unsigned char>(v[used])))
            ++used;
        if (used != v.size()) throw std::exception();
        return static_cast<int>(n);
    } catch (...) {
        throw ConfigError("配置项 " + key + " 需要整数, 实际为 '" + v + "'");
    }
}

bool parseBool(const std::string& v, const std::string& key) {
    std::string t = toLower(v);
    if (t == "true" || t == "1" || t == "yes" || t == "on") return true;
    if (t == "false" || t == "0" || t == "no" || t == "off") return false;
    throw ConfigError("配置项 " + key + " 需要布尔值(true/false), 实际为 '" + v + "'");
}
} // namespace

Config parseConfigFile(const std::string& path) {
    std::ifstream in(path);
    if (!in) throw ConfigError("无法打开配置文件: " + path);

    Config cfg;
    std::string line;
    int lineno = 0;
    while (std::getline(in, line)) {
        ++lineno;
        // 去掉行内注释
        std::size_t hash = line.find('#');
        if (hash != std::string::npos) line.resize(hash);
        std::string s = trim(line);
        if (s.empty()) continue;

        std::size_t eq = s.find('=');
        if (eq == std::string::npos)
            throw ConfigError("配置文件 " + path + " 第 " + std::to_string(lineno) +
                              " 行缺少 '=': '" + s + "'");
        std::string key = toLower(trim(s.substr(0, eq)));
        std::string val = trim(s.substr(eq + 1));
        if (val.empty())
            throw ConfigError("配置文件 " + path + " 第 " + std::to_string(lineno) +
                              " 行键 '" + key + "' 缺少值");

        if (key == "case") cfg.caseName = val;
        else if (key == "nx") cfg.nx = parseInt(val, key);
        else if (key == "ny") cfg.ny = parseInt(val, key);
        else if (key == "t" || key == "tend" || key == "time") cfg.T = parseDouble(val, key);
        else if (key == "dt") cfg.dt = (toLower(val) == "auto") ? -1.0
                                                                  : parseDouble(val, key);
        else if (key == "cfl") cfg.cfl = parseDouble(val, key);
        else if (key == "recon" || key == "scheme") cfg.recon = parseRecon(val);
        else if (key == "dt_policy" || key == "dtpolicy")
            cfg.dtPolicy = parseDtPolicy(val);
        else if (key == "snapshot_dt" || key == "snapshottime")
            cfg.snapshotDt = parseDouble(val, key);
        else if (key == "output_dir" || key == "output" || key == "dir")
            cfg.outputDir = val;
        else if (key == "write_vtk" || key == "vtk") cfg.writeVtk = parseBool(val, key);
        else if (key == "write_field_csv" || key == "csv")
            cfg.writeFieldCsv = parseBool(val, key);
        else
            throw ConfigError("配置文件 " + path + " 第 " + std::to_string(lineno) +
                              " 行存在未知键 '" + key + "'");
    }

    if (cfg.nx < 4 || cfg.nyEffective() < 4)
        throw ConfigError("配置 nx/ny 必须 >= 4");
    return cfg;
}

} // namespace pde
