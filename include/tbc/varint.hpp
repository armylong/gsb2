// tbc::varint - hardened unsigned LEB128 (protobuf-style base-128 varint)
// plus zigzag signed mapping.
//
// Security properties:
//   * decoder never reads past `remaining` bytes;
//   * a continuation run longer than max_bytes is rejected (runaway varint);
//   * 64-bit overflow on the 10th byte is rejected;
//   * non-canonical (overlong) encodings such as 0x80 0x00 for zero are
//     rejected when canonical checking is enabled;
//   * every failure returns a stable ErrorCode, never UB/crash.
#pragma once

#include <cstddef>
#include <cstdint>

#include "tbc/error.hpp"

namespace tbc {

constexpr size_t kMaxVarintBytes64 = 10;
constexpr size_t kMaxVarintBytes32 = 5;

struct VarintDecode {
  bool ok = false;
  uint64_t value = 0;
  size_t consumed = 0;
  ErrorCode code = ErrorCode::Ok;
  const char* message = nullptr;
};

// Encode `value` as canonical LEB128 into `out` (capacity `cap`).
// Returns the number of bytes written, or 0 if `cap` is too small.
inline size_t encode_leb128(uint64_t value, uint8_t* out, size_t cap) noexcept {
  size_t n = 0;
  do {
    uint8_t b = static_cast<uint8_t>(value & 0x7Fu);
    value >>= 7;
    if (value != 0) b |= 0x80u;
    if (n >= cap) return 0;
    out[n++] = b;
  } while (value != 0);
  return n;
}

// Number of bytes a canonical encoding of `value` occupies (1..10).
inline size_t leb128_size(uint64_t value) noexcept {
  size_t n = 1;
  while (value >= 0x80u) {
    value >>= 7;
    ++n;
  }
  return n;
}

// Decode one LEB128 value from p[0 .. remaining).
// `max_bytes` bounds the continuation run (pass kMaxVarintBytes64 / 32).
// `canonical` enables minimal-encoding enforcement.
inline VarintDecode decode_leb128(const uint8_t* p, size_t remaining,
                                  size_t max_bytes, bool canonical) noexcept {
  VarintDecode r;
  if (max_bytes == 0 || p == nullptr) {
    r.code = ErrorCode::VarintTooLong;
    r.message = "varint decoder configured with zero max bytes";
    return r;
  }

  uint64_t value = 0;
  size_t i = 0;
  for (; i < max_bytes; ++i) {
    if (i >= remaining) {
      r.code = ErrorCode::Truncated;
      r.message = "varint truncated: continuation bit set but buffer ended";
      return r;
    }
    const uint8_t b = p[i];
    const uint64_t payload = static_cast<uint64_t>(b) & 0x7Fu;

    if (i == max_bytes - 1) {
      // Last allowed byte: its continuation bit must be clear.
      if (b & 0x80u) {
        r.code = ErrorCode::VarintTooLong;
        r.message = "varint exceeds maximum allowed byte count (runaway continuation)";
        return r;
      }
      // For a full uint64 decode the 10th group carries only one valid bit.
      if (max_bytes == kMaxVarintBytes64 && i == 9 && payload > 1u) {
        r.code = ErrorCode::VarintOverflow;
        r.message = "varint value overflows uint64 (10th byte too large)";
        return r;
      }
      // Shift 63 is only reached at i==9; payload<=1 there so no shift overflow.
      value |= payload << (7u * i);
      if (canonical && i >= 1 && payload == 0) {
        r.code = ErrorCode::VarintNonCanonical;
        r.message = "non-canonical varint: redundant trailing zero group";
        return r;
      }
      r.ok = true;
      r.value = value;
      r.consumed = i + 1;
      return r;
    }

    value |= payload << (7u * i);
    if ((b & 0x80u) == 0) {
      if (canonical && i >= 1 && payload == 0) {
        r.code = ErrorCode::VarintNonCanonical;
        r.message = "non-canonical varint: redundant trailing zero group";
        return r;
      }
      r.ok = true;
      r.value = value;
      r.consumed = i + 1;
      return r;
    }
  }

  // Unreachable: the loop always returns on the final allowed byte.
  r.code = ErrorCode::VarintTooLong;
  r.message = "varint too long";
  return r;
}

// ---- zigzag signed mapping ------------------------------------------------

inline uint64_t zigzag_encode_i64(int64_t v) noexcept {
  return (static_cast<uint64_t>(v) << 1) ^ static_cast<uint64_t>(v >> 63);
}

inline int64_t zigzag_decode_i64(uint64_t v) noexcept {
  return static_cast<int64_t>((v >> 1) ^ (uint64_t{0} - (v & 1u)));
}

inline uint32_t zigzag_encode_i32(int32_t v) noexcept {
  return (static_cast<uint32_t>(v) << 1) ^ static_cast<uint32_t>(v >> 31);
}

inline int32_t zigzag_decode_i32(uint32_t v) noexcept {
  return static_cast<int32_t>((v >> 1) ^ (uint32_t{0} - (v & 1u)));
}

}  // namespace tbc
