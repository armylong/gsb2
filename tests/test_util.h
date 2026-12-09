// test_util.h -- minimal self-contained test harness (no external deps).
#pragma once

#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace testutil {

inline int& failures() {
  static int f = 0;
  return f;
}
inline int& checks() {
  static int c = 0;
  return c;
}

inline void report(bool ok, const char* expr, const char* file, int line,
                   const std::string& extra) {
  ++checks();
  if (!ok) {
    ++failures();
    std::printf("FAIL %s:%d: %s %s\n", file, line, expr, extra.c_str());
  }
}

// Deterministic xorshift128+ style generator; independent of libstdc++.
class Rng {
 public:
  explicit Rng(uint64_t seed = 0x9E3779B97F4A7C15ull) { reseed(seed); }
  void reseed(uint64_t seed) {
    s0_ = seed | 1u;
    s1_ = seed ^ 0xDEADBEEFCAFEBABEull;
    for (int i = 0; i < 8; ++i) next();
  }
  uint64_t next() {
    uint64_t x = s0_;
    const uint64_t y = s1_;
    s0_ = y;
    x ^= x << 23;
    s1_ = x ^ y ^ (x >> 17) ^ (y >> 26);
    return s1_ + y;
  }
  // Uniform in [0,1).
  double uniform() { return (next() >> 11) * 0x1.0p-53; }
  // Uniform in [a,b).
  double uniform(double a, double b) { return a + (b - a) * uniform(); }
  // Standard normal via Box-Muller (deterministic).
  double normal() {
    if (have_spare_) {
      have_spare_ = false;
      return spare_;
    }
    double u, v;
    do { u = uniform(); } while (u <= 1e-300);
    v = uniform();
    double r = std::sqrt(-2.0 * std::log(u));
    double t = 2.0 * 3.14159265358979323846 * v;
    spare_ = r * std::sin(t);
    have_spare_ = true;
    return r * std::cos(t);
  }
  std::size_t index(std::size_t n) {
    return static_cast<std::size_t>(next() % n);
  }

 private:
  uint64_t s0_, s1_;
  bool have_spare_ = false;
  double spare_ = 0.0;
};

inline bool same_bits(double a, double b) {
  // Treat +0.0 and -0.0 as different here: the library normalises to +0.0.
  return std::memcmp(&a, &b, sizeof(double)) == 0;
}

}  // namespace testutil

#define CHECK(cond)                                                       \
  ::testutil::report(static_cast<bool>(cond), #cond, __FILE__, __LINE__, "")

#define CHECK_MSG(cond, msg)                                              \
  ::testutil::report(static_cast<bool>(cond), #cond, __FILE__, __LINE__, \
                     (msg))

#define CHECK_NEAR(actual, expected, tol)                                 \
  ::testutil::report(std::fabs((actual) - (expected)) <= (tol),            \
                     #actual " ~= " #expected, __FILE__, __LINE__,        \
                     "actual=" + std::to_string(actual) +                  \
                         " expected=" + std::to_string(expected) +         \
                         " tol=" + std::to_string(tol))

#define CHECK_FINITE(x)                                                   \
  ::testutil::report(std::isfinite(x), #x " finite", __FILE__, __LINE__, "value=" + std::to_string(x))

#define CHECK_SAME_BITS(a, b)                                             \
  ::testutil::report(::testutil::same_bits((a), (b)), #a " ==bits " #b,   \
                     __FILE__, __LINE__,                                   \
                     "a=" + std::to_string(a) + " b=" + std::to_string(b))

#define TEST_CASE(name) void name()

#define RUN_TEST(name)                                                    \
  do {                                                                    \
    std::printf("[ RUN ] %s\n", #name);                                    \
    name();                                                               \
  } while (0)

#define TEST_SUMMARY()                                                    \
  do {                                                                    \
    std::printf("[SUMMARY] %d checks, %d failures\n",                      \
                ::testutil::checks(), ::testutil::failures());            \
    return ::testutil::failures() == 0 ? 0 : 1;                           \
  } while (0)
