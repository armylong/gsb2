#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace av {

// Streaming SHA-256 (FIPS 180-4), dependency-free.
class Sha256 {
public:
  Sha256();
  void update(const void* data, size_t len);
  void update(const std::string& s) { update(s.data(), s.size()); }
  std::string finalHex();  // one-shot finalization; object becomes reset-ish
  static std::string hex(const void* data, size_t len);
  static std::string hex(const std::string& data) { return hex(data.data(), data.size()); }
  static std::string fileHex(const std::string& path);  // streaming, empty on error? throws
private:
  void transform(const uint8_t block[64]);
  uint32_t state_[8];
  uint64_t bitLen_ = 0;
  uint8_t buffer_[64];
  size_t bufLen_ = 0;
  bool finalized_ = false;
};

}  // namespace av
