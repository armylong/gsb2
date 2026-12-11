#include "util.h"

namespace kv {
namespace internal {

namespace {

constexpr uint32_t kPoly = 0x82F63B78u;

struct Tables {
  uint32_t t[4][256];
  Tables() {
    for (uint32_t i = 0; i < 256; i++) {
      uint32_t c = i;
      for (int k = 0; k < 8; k++) c = (c >> 1) ^ (kPoly & (0u - (c & 1)));
      t[0][i] = c;
    }
    for (uint32_t i = 0; i < 256; i++) {
      uint32_t c = t[0][i];
      t[1][i] = (c >> 8) ^ t[0][c & 0xFF];
      c = t[1][i];
      t[2][i] = (c >> 8) ^ t[0][c & 0xFF];
      c = t[2][i];
      t[3][i] = (c >> 8) ^ t[0][c & 0xFF];
    }
  }
};

const Tables& GetTables() {
  static const Tables tables;
  return tables;
}

}  // namespace

uint32_t Crc32c::Compute(const void* data, size_t len) {
  return Extend(0, data, len);
}

uint32_t Crc32c::Extend(uint32_t crc, const void* data, size_t len) {
  const Tables& T = GetTables();
  const uint8_t* p = static_cast<const uint8_t*>(data);
  crc = ~crc;
  while (len >= 4) {
    uint32_t w = static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
                 (static_cast<uint32_t>(p[2]) << 16) |
                 (static_cast<uint32_t>(p[3]) << 24);
    crc ^= w;
    crc = T.t[3][crc & 0xFF] ^ T.t[2][(crc >> 8) & 0xFF] ^
          T.t[1][(crc >> 16) & 0xFF] ^ T.t[0][(crc >> 24) & 0xFF];
    p += 4;
    len -= 4;
  }
  while (len > 0) {
    crc = T.t[0][(crc ^ *p) & 0xFF] ^ (crc >> 8);
    p++;
    len--;
  }
  return ~crc;
}

}  // namespace internal
}  // namespace kv
