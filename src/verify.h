#pragma once
//
// 内置验证套件：解析解比对、网格收敛阶、层间通量连续、
// 脉冲能量收支、薄层物理范围与运行时间
//
#include "types.h"
#include <string>

namespace heat1d {

struct VerifyReport {
    bool all_pass = true;
    std::string text;
};

// 运行全部验证。out_dir 非空时把各收敛表同时写入该目录。
VerifyReport run_verification(const std::string& out_dir = "");

// 用固定本地输入文件做千分之一薄层核对（要求 5）
VerifyReport run_thin_input_check(const std::string& input_path,
                                  const std::string& out_dir = "");

} // namespace heat1d
