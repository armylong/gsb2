#ifndef KV_SRC_UTIL_H_
#define KV_SRC_UTIL_H_

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace kv {
namespace internal {

inline uint16_t Decode16(const void* p) {
  const uint8_t* b = static_cast<const uint8_t*>(p);
  return static_cast<uint16_t>(b[0] | (b[1] << 8));
}
inline uint32_t Decode32(const void* p) {
  const uint8_t* b = static_cast<const uint8_t*>(p);
  return static_cast<uint32_t>(b[0]) | (static_cast<uint32_t>(b[1]) << 8) |
         (static_cast<uint32_t>(b[2]) << 16) | (static_cast<uint32_t>(b[3]) << 24);
}
inline uint64_t Decode64(const void* p) {
  const uint8_t* b = static_cast<const uint8_t*>(p);
  return static_cast<uint64_t>(Decode32(b)) |
         (static_cast<uint64_t>(Decode32(b + 4)) << 32);
}
inline void Encode16(void* p, uint16_t v) {
  uint8_t* b = static_cast<uint8_t*>(p);
  b[0] = static_cast<uint8_t>(v);
  b[1] = static_cast<uint8_t>(v >> 8);
}
inline void Encode32(void* p, uint32_t v) {
  uint8_t* b = static_cast<uint8_t*>(p);
  b[0] = static_cast<uint8_t>(v);
  b[1] = static_cast<uint8_t>(v >> 8);
  b[2] = static_cast<uint8_t>(v >> 16);
  b[3] = static_cast<uint8_t>(v >> 24);
}
inline void Encode64(void* p, uint64_t v) {
  uint8_t* b = static_cast<uint8_t*>(p);
  Encode32(b, static_cast<uint32_t>(v));
  Encode32(b + 4, static_cast<uint32_t>(v >> 32));
}

// Hardware-independent CRC32C (Castagnoli) with a splice table.  Used for page
// and meta checksums so torn writes are always detected.
class Crc32c {
 public:
  static uint32_t Compute(const void* data, size_t len);
  static uint32_t Extend(uint32_t crc, const void* data, size_t len);
};

inline bool IsPowerOfTwo(uint64_t v) { return v != 0 && (v & (v - 1)) == 0; }

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_UTIL_H_
