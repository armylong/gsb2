// =============================================================================
// output.hpp — 纯标准库输出: 场 CSV / 指标 CSV /  Legacy VTK (ASCII)
// =============================================================================
#pragma once

#include "pde.hpp"

#include <string>
#include <vector>

namespace pde {

/// 确保目录存在(等价 mkdir -p); 失败返回 false
bool ensureDirectory(const std::string& path);

/// 写单元中心场为长表 CSV: x,y,c (nx*ny 行)
void writeFieldCsv(const std::string& path, const Grid& g,
                   const std::vector<double>& c, double t);

/// 写时间序列指标 CSV (t,mass,cmin,cmax,total_variation)
void writeMetricsCsv(const std::string& path,
                      const std::vector<Frame>& frames,
                      const Grid& g);

/// 写 Legacy ASCII VTK 结构化网格(单元数据 concentration), 可被 ParaView 打开
void writeVtk(const std::string& path, const Grid& g,
              const std::vector<double>& c, const std::string& scalarName = "concentration");

/// 收敛表一行
struct ConvergenceRow {
    std::string caseName;
    int nx = 0, ny = 0;
    double dx = 0.0, dt = 0.0, T = 0.0;
    double l1 = 0.0, l2 = 0.0, linf = 0.0;
    double rateL1 = 0.0, rateL2 = 0.0, rateLinf = 0.0;
};

/// 覆盖写收敛表 CSV(含表头)
void writeConvergenceCsv(const std::string& path,
                         const std::vector<ConvergenceRow>& rows);

} // namespace pde
