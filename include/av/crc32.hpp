#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace av {

// IEEE 802.3 CRC-32 (same polynomial as zlib / PNG).
uint32_t crc32Ieee(const void* data, size_t len, uint32_t init = 0);
uint32_t crc32Ieee(const std::string& s, uint32_t init = 0);

}  // namespace av
