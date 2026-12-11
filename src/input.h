#pragma once
#include "types.h"
#include <string>

namespace heat1d {

// 解析文本输入文件；失败时抛出 std::runtime_error 并附带行号
Case parse_input(const std::string& path);

} // namespace heat1d
