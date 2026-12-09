// =============================================================================
// cli.hpp — 命令行子命令的实验驱动
// =============================================================================
#pragma once

#include "pde.hpp"

#include <string>
#include <vector>

namespace pde::cli {

/// 完整演示: 收敛表 + 时间收敛 + 间断守恒/保界 + 混合边界 + 参数保护测试
/// 返回进程退出码(0=全部指标达标)
int runDemo(const std::string& outDir);

/// 空间网格收敛研究; caseName 为 "all" 时跑全部 MMS 工况
int runConvergence(const std::string& caseName,
                   const std::vector<int>& levels,
                   const std::string& csvPath,
                   bool checkThresholds);

/// 时间步长收敛研究(固定网格, 与极细时间参考解比较)
int runTemporalConvergence(const std::string& csvPath);

/// 强对流间断工况: 质量守恒 / 保界 / 过冲诊断 + 快照输出
int runSharp(const std::string& caseName, int nx, double T,
             const std::string& outDir);

/// 混合边界工程工况 + 质量收支闭合
int runMixed(const std::string& outDir);

/// 非法参数/失稳步长的拒绝与保护行为测试
int runValidation();

/// 按配置文件运行单个工况
int runConfigFile(const std::string& path);

void printHelp();

} // namespace pde::cli
