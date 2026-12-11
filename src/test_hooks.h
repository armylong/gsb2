// 崩溃测试钩子：仅由测试/崩溃 worker 置位；正常路径恒为 None，零影响。
#pragma once

#include <atomic>

namespace lathebatch::test {

enum class CrashPoint : int {
  None = 0,
  // 新段已 rename 到位、MANIFEST 尚未替换。
  AfterSegmentRename = 1,
  // 新 MANIFEST 已原子替换并 fsync 目录、WAL 尚未截断。
  AfterManifestCommit = 2,
};

inline std::atomic<int>& crash_hook() {
  static std::atomic<int> hook{static_cast<int>(CrashPoint::None)};
  return hook;
}

inline void set_crash_hook(CrashPoint p) { crash_hook().store(static_cast<int>(p)); }

}  // namespace lathebatch::test
