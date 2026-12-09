// =============================================================================
// config.hpp — 简单 key = value 文本配置(无外部依赖)
// =============================================================================
#pragma once

#include "pde.hpp"

#include <string>

namespace pde {

struct Config {
    std::string caseName = "mms_periodic";
    int nx = 128;
    int ny = 0; // 0 表示与 nx 相同
    double T = 1.0;
    double dt = -1.0;          // <=0 自动
    double cfl = 0.45;
    ReconType recon = ReconType::MC;
    DtPolicy dtPolicy = DtPolicy::Clamp;
    double snapshotDt = 0.0;   // >0 时按时间间隔记录帧
    std::string outputDir = "results/run";
    bool writeVtk = true;
    bool writeFieldCsv = true;

    int nyEffective() const { return ny > 0 ? ny : nx; }

    SolverOptions toOptions() const {
        SolverOptions o;
        o.T = T;
        o.dt = dt;
        o.cfl = cfl;
        o.recon = recon;
        o.dtPolicy = dtPolicy;
        o.snapshotDt = snapshotDt;
        return o;
    }
};

/// 解析配置文件; 语法: 每行 key = value, # 开头为注释
Config parseConfigFile(const std::string& path);

} // namespace pde
