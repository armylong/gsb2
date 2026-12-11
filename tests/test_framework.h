// 极简自研测试框架：LB_TEST 注册用例，CHECK/CHECK_EQ 抛错中断当前用例。
#pragma once

#include <cstdio>
#include <cstdlib>
#include <functional>
#include <sstream>
#include <string>
#include <vector>

namespace lbtest {

struct CheckFail {
  std::string message;
};

struct TestCase {
  std::string name;
  std::function<void()> fn;
};

std::vector<TestCase>& registry();

struct Registrar {
  Registrar(const std::string& name, std::function<void()> fn) {
    registry().push_back({name, std::move(fn)});
  }
};

inline int run_all(int argc, char** argv) {
  std::string filter;
  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    if (a == "--filter" && i + 1 < argc) filter = argv[++i];
    else if (a.rfind("--filter=", 0) == 0) filter = a.substr(9);
  }
  int passed = 0, failed = 0;
  std::vector<std::string> failures;
  for (const auto& tc : registry()) {
    if (!filter.empty() && tc.name.find(filter) == std::string::npos) continue;
    std::printf("[ RUN  ] %s\n", tc.name.c_str());
    std::fflush(stdout);
    try {
      tc.fn();
      ++passed;
      std::printf("[  OK  ] %s\n", tc.name.c_str());
    } catch (const CheckFail& e) {
      ++failed;
      failures.push_back(tc.name + ": " + e.message);
      std::printf("[ FAIL ] %s -> %s\n", tc.name.c_str(), e.message.c_str());
    } catch (const std::exception& e) {
      ++failed;
      failures.push_back(tc.name + ": std::exception: " + e.what());
      std::printf("[ FAIL ] %s -> exception: %s\n", tc.name.c_str(), e.what());
    } catch (...) {
      ++failed;
      failures.push_back(tc.name + ": unknown exception");
      std::printf("[ FAIL ] %s -> unknown exception\n", tc.name.c_str());
    }
    std::fflush(stdout);
  }
  std::printf("\n==== %d passed, %d failed, %zu total ====\n", passed, failed,
              static_cast<size_t>(passed + failed));
  for (const auto& f : failures) std::printf("FAILED: %s\n", f.c_str());
  return failed == 0 ? 0 : 1;
}

}  // namespace lbtest

#define LB_TEST(name)                                                                             \
  static void name();                                                                             \
  static ::lbtest::Registrar lb_reg_##name(#name, &name);                                          \
  static void name()

#define LB_CHECK(cond)                                                                            \
  do {                                                                                            \
    if (!(cond)) {                                                                                \
      std::ostringstream _lb_os;                                                                  \
      _lb_os << "LB_CHECK(" #cond ") failed at " << __FILE__ << ":" << __LINE__;                  \
      throw ::lbtest::CheckFail{_lb_os.str()};                                                    \
    }                                                                                             \
  } while (0)

#define LB_CHECK_EQ(a, b)                                                                         \
  do {                                                                                            \
    auto _lb_va = (a);                                                                            \
    auto _lb_vb = (b);                                                                            \
    if (!(_lb_va == _lb_vb)) {                                                                    \
      std::ostringstream _lb_os;                                                                  \
      _lb_os << "LB_CHECK_EQ(" #a ", " #b ") failed at " << __FILE__ << ":" << __LINE__           \
             << " : " << _lb_va << " != " << _lb_vb;                                              \
      throw ::lbtest::CheckFail{_lb_os.str()};                                                    \
    }                                                                                             \
  } while (0)

#define LB_CHECK_THROWS(expr, code_enum)                                                          \
  do {                                                                                            \
    bool _lb_threw = false;                                                                      \
    ::lathebatch::ErrorCode _lb_code{};                                                           \
    try {                                                                                         \
      (void)(expr);                                                                               \
    } catch (const ::lathebatch::StoreError& e) {                                                 \
      _lb_threw = true;                                                                          \
      _lb_code = e.code();                                                                        \
    }                                                                                             \
    if (!_lb_threw) {                                                                             \
      std::ostringstream _lb_os;                                                                  \
      _lb_os << "expected StoreError at " << __FILE__ << ":" << __LINE__;                         \
      throw ::lbtest::CheckFail{_lb_os.str()};                                                    \
    }                                                                                             \
    if (_lb_code != (code_enum)) {                                                                \
      std::ostringstream _lb_os;                                                                  \
      _lb_os << "error code mismatch at " << __FILE__ << ":" << __LINE__;                         \
      throw ::lbtest::CheckFail{_lb_os.str()};                                                    \
    }                                                                                             \
  } while (0)
