#pragma once
// Common shared definitions: error type, constants, a printf-style formatter.
#include <cmath>
#include <cstdarg>
#include <cstddef>
#include <cstdio>
#include <stdexcept>
#include <string>
#include <vector>

namespace ew {

// Exception thrown for any user-facing / configuration / runtime error.
class Error : public std::runtime_error {
 public:
  explicit Error(const std::string& what) : std::runtime_error(what) {}
};

inline void require(bool cond, const std::string& msg) {
  if (!cond) throw Error(msg);
}

constexpr double kPi = 3.14159265358979323846264338327950288;

inline bool isFinite(double v) { return std::isfinite(v); }

// printf-style formatting into std::string.
inline std::string fmt(const char* f, ...) {
  char buf[512];
  va_list ap;
  va_start(ap, f);
  vsnprintf(buf, sizeof(buf), f, ap);
  va_end(ap);
  return std::string(buf);
}

// Dense storage index for (i,j) on an nx*ny grid with ny fastest.
inline std::size_t gidx(int i, int j, int ny) {
  return static_cast<std::size_t>(i) * static_cast<std::size_t>(ny) +
         static_cast<std::size_t>(j);
}

}  // namespace ew
