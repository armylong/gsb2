#pragma once
// Minimal test harness: check macros that report and count failures, plus a
// main-like runner.  Kept dependency-free so the tests build anywhere.
#include <cmath>
#include <cstdio>
#include <string>

namespace ewt {

inline int& failures() {
  static int n = 0;
  return n;
}

inline void checkImpl(bool ok, const char* expr, const char* file, int line, const char* note) {
  if (!ok) {
    ++failures();
    std::printf("  FAIL: %s\n        at %s:%d%s%s\n", expr, file, line, note ? "  -- " : "",
                note ? note : "");
  }
}

inline int finish(const char* name) {
  if (failures() == 0) {
    std::printf("PASS: %s\n", name);
    return 0;
  }
  std::printf("FAILED: %s (%d check(s) failed)\n", name, failures());
  return 1;
}

}  // namespace ewt

#define CHECK(cond) ::ewt::checkImpl((cond), #cond, __FILE__, __LINE__, nullptr)
#define CHECK_MSG(cond, msg) ::ewt::checkImpl((cond), #cond, __FILE__, __LINE__, (msg))
#define CHECK_NEAR(got, want, tol)                                            \
  ::ewt::checkImpl(std::abs((got) - (want)) <= (tol), #got " ~= " #want, __FILE__, \
                   __LINE__,                                                    \
                   (std::string("tol=") + std::to_string(tol) + " got=" + std::to_string(got) + \
                    " want=" + std::to_string(want))                                         \
                       .c_str())
