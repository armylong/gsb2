#include "av/crc32.hpp"

#include <string>

namespace av {

namespace {
uint32_t table[256];
bool tableReady = false;

void buildTable() {
  for (uint32_t i = 0; i < 256; ++i) {
    uint32_t c = i;
    for (int k = 0; k < 8; ++k) {
      c = (c & 1) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
    }
    table[i] = c;
  }
  tableReady = true;
}
}  // namespace

uint32_t crc32Ieee(const void* data, size_t len, uint32_t init) {
  if (!tableReady) buildTable();
  uint32_t crc = init ^ 0xFFFFFFFFu;
  const uint8_t* p = static_cast<const uint8_t*>(data);
  for (size_t i = 0; i < len; ++i) {
    crc = table[(crc ^ p[i]) & 0xFF] ^ (crc >> 8);
  }
  return crc ^ 0xFFFFFFFFu;
}

uint32_t crc32Ieee(const std::string& s, uint32_t init) {
  return crc32Ieee(s.data(), s.size(), init);
}

}  // namespace av
