// Minimal dependency-free test framework used by the TBC test suite.
// A test file declares cases with TBT_TEST(name) { ... CHECK(...); }.
// CHECK records a failure and continues; REQUIRE returns from the case.
#pragma once

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <functional>
#include <initializer_list>
#include <string>
#include <typeinfo>
#include <vector>

#include "tbc/tbc.hpp"

namespace tbtest {

struct Case {
  std::string name;
  std::function<void()> fn;
};

inline std::vector<Case>& registry() {
  static std::vector<Case> r;
  return r;
}

inline int& failure_count() {
  static int n = 0;
  return n;
}

inline int& check_count() {
  static int n = 0;
  return n;
}

inline void register_case(const char* name, void (*fn)()) {
  registry().push_back({name, [fn] { fn(); }});
}

inline void fail_check(const char* expr, const char* file, int line) {
  ++failure_count();
  std::fprintf(stderr, "  CHECK FAILED: %s (%s:%d)\n", expr, file, line);
}

inline int run_all(int argc, char** argv) {
  std::string filter = (argc > 1) ? argv[1] : "";
  int passed = 0;
  int skipped = 0;
  const int total = static_cast<int>(registry().size());

  for (const Case& c : registry()) {
    if (!filter.empty() && c.name.find(filter) == std::string::npos) {
      ++skipped;
      continue;
    }
    const int before = failure_count();
    std::printf("[ RUN  ] %s\n", c.name.c_str());
    try {
      c.fn();
    } catch (const std::exception& e) {
      ++failure_count();
      std::fprintf(stderr, "  TEST THREW: %s: %s\n", typeid(e).name(), e.what());
    } catch (...) {
      ++failure_count();
      std::fprintf(stderr, "  TEST THREW unknown exception\n");
    }
    if (failure_count() == before) {
      std::printf("[  OK  ] %s\n", c.name.c_str());
      ++passed;
    } else {
      std::printf("[ FAIL ] %s\n", c.name.c_str());
    }
  }

  std::printf("\n========================================\n");
  std::printf("cases: %d passed, %d failed, %d skipped; checks: %d, failures: %d\n",
              passed, total - passed - skipped, skipped, check_count(),
              failure_count());
  return failure_count() == 0 ? 0 : 1;
}

// Deterministic PRNG for fragmentation / mutation tests.
inline uint64_t splitmix64(uint64_t& state) {
  uint64_t z = (state += 0x9E3779B97F4A7C15ULL);
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
  return z ^ (z >> 31);
}

inline std::vector<uint8_t> bytes(std::initializer_list<unsigned> xs) {
  std::vector<uint8_t> out;
  out.reserve(xs.size());
  for (unsigned x : xs) out.push_back(static_cast<uint8_t>(x));
  return out;
}

}  // namespace tbtest

#define TBT_TEST(name)                                                         \
  static void tbt_test_##name();                                               \
  namespace {                                                                  \
  struct TbtReg_##name {                                                       \
    TbtReg_##name() { ::tbtest::register_case(#name, tbt_test_##name); }       \
  } tbt_reg_##name;                                                            \
  }                                                                            \
  static void tbt_test_##name()

#define CHECK(cond)                                                            \
  do {                                                                         \
    ++::tbtest::check_count();                                                 \
    if (!(cond)) ::tbtest::fail_check(#cond, __FILE__, __LINE__);              \
  } while (0)

#define CHECK_MSG(cond, msg)                                                   \
  do {                                                                         \
    ++::tbtest::check_count();                                                 \
    if (!(cond)) {                                                             \
      std::fprintf(stderr, "  CHECK FAILED: %s (%s:%d) :: %s\n", #cond,       \
                    __FILE__, __LINE__, (msg));                                \
      ::tbtest::fail_check(#cond, __FILE__, __LINE__);                        \
    }                                                                          \
  } while (0)

#define CHECK_EQ(a, b)                                                         \
  do {                                                                         \
    auto _tbt_va = (a);                                                       \
    auto _tbt_vb = (b);                                                       \
    ++::tbtest::check_count();                                                 \
    if (!(_tbt_va == _tbt_vb)) {                                              \
      std::fprintf(stderr, "  CHECK_EQ FAILED: %s == %s (%s:%d)\n", #a, #b,  \
                    __FILE__, __LINE__);                                       \
      ::tbtest::fail_check("eq", __FILE__, __LINE__);                          \
    }                                                                          \
  } while (0)

// NOTE: evaluate `cond` exactly once. The previous form layered CHECK()
// (which evaluates its argument) followed by `if (!(cond)) return`, which
// re-evaluated side-effectful expressions such as decode_model() and made
// vectors accumulate twice / cursors advance twice.
#define REQUIRE(cond)                                                         \
  do {                                                                         \
    ++::tbtest::check_count();                                                 \
    if (!(cond)) {                                                             \
      ::tbtest::fail_check(#cond, __FILE__, __LINE__);                         \
      return;                                                                  \
    }                                                                          \
  } while (0)

#define EXPECT_ERR(err, expected_code)                                         \
  do {                                                                         \
    ++::tbtest::check_count();                                                 \
    if ((err).code != tbc::ErrorCode::expected_code) {                         \
      std::fprintf(stderr,                                                     \
                  "  expected error " #expected_code " but got %s: %s\n",      \
                  tbc::error_code_name((err).code), (err).describe().c_str()); \
      ::tbtest::fail_check("err.code==" #expected_code, __FILE__, __LINE__);   \
    }                                                                          \
  } while (0)

#define EXPECT_OK(err)                                                         \
  do {                                                                         \
    ++::tbtest::check_count();                                                 \
    if (!(err).ok()) {                                                         \
      std::fprintf(stderr, "  expected OK but got: %s\n",                      \
                    (err).describe().c_str());                                 \
      ::tbtest::fail_check("err.ok", __FILE__, __LINE__);                      \
    }                                                                          \
  } while (0)
