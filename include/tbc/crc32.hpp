// tbc::crc32 - IEEE 802.3 CRC-32 (same polynomial/reflection as zlib/PNG).
// Used by the optional frame trailer so noise-corrupted links are detected
// before/while decoding. Table is built once per process.
#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

namespace tbc {

namespace detail {

inline const uint32_t* crc32_table() {
  // Function-local static initialized once; the C++11 magic statics guarantee
  // thread-safe one-time initialization.
  static const std::array<uint32_t, 256> table = [] {
    std::array<uint32_t, 256> t{};
    for (uint32_t i = 0; i < 256; ++i) {
      uint32_t c = i;
      for (int k = 0; k < 8; ++k) {
        c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
      }
      t[i] = c;
    }
    return t;
  }();
  return table.data();
}

}  // namespace detail

// Incremental CRC. Start with crc=0xFFFFFFFF for a fresh message; the final
// stored value is crc32_ieee(...) which already applies the final xor.
inline uint32_t crc32_update(uint32_t crc, const uint8_t* p, size_t n) noexcept {
  const uint32_t* table = detail::crc32_table();
  for (size_t i = 0; i < n; ++i) {
    crc = table[(crc ^ p[i]) & 0xFFu] ^ (crc >> 8);
  }
  return crc;
}

inline uint32_t crc32_ieee(const uint8_t* p, size_t n) noexcept {
  return crc32_update(0xFFFFFFFFu, p, n) ^ 0xFFFFFFFFu;
}

}  // namespace tbc
