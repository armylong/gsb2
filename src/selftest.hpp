// 内建自测：跨界、抵消、极端权重、单位/平移、顺序无关合并、滚动复核。
#pragma once

namespace windstat {

// 全部通过返回 0，否则返回失败项数。
int run_selftests();

}  // namespace windstat
