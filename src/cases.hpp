// =============================================================================
// cases.hpp — 内置标准工况
//
//  收敛测试(带解析精确解 + 制造源项):
//    mms_periodic : 全周期; 变剪切流速 + 非均匀各向异性 D(含交叉项) + 线性反应
//    mms_mixed    : 左固定值 / 右零通量 / 上下周期; 混合边界 MMS
//    mms_diff     : 全周期; 强各向异性非均匀扩散主导(时间步 ∝ h^2)
//
//  稳健性测试(陡间断初值):
//    sharp_rotation: 周期域刚体旋转 + 方形顶帽间断 + 极小各向异性扩散
//    sharp_translate: 周期域斜向匀速平移 + 方形顶帽
//
//  工程演示:
//    mixed_inlet  : 左恒定入口浓度 / 右零通量出口 / 上下周期, 剪切流速
// =============================================================================
#pragma once

#include "problem.hpp"

#include <memory>
#include <string>
#include <vector>

namespace pde {

/// 按名称构造内置工况; 未知名称抛 ConfigError
std::unique_ptr<Problem> makeCase(const std::string& name);

/// 全部内置工况名
std::vector<std::string> allCaseNames();

/// 是否为带精确解的收敛工况
bool isMmsCase(const std::string& name);

} // namespace pde
