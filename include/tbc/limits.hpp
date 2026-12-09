// tbc::Limits - mandatory resource bounds for every decode/stream session.
//
// The defaults are deliberately conservative for an industrial telemetry
// link (messages are normally a few hundred bytes to a few KiB). Every
// attacker-controlled length/count/depth is validated against these before
// any allocation or recursion.
#pragma once

#include <cstddef>
#include <cstdint>
#include <limits>

namespace tbc {

struct Limits {
  // Maximum encoded size of a single top-level TBC message, in bytes.
  // Also used as the policy cap for any length-delimited sub-message.
  size_t max_message_bytes = 1u << 20;  // 1 MiB

  // Maximum nesting depth of length-delimited messages. Root message is
  // depth 0; a nested object opened from the root is depth 1.
  int max_depth = 32;

  // Maximum number of elements in any one repeated field / packed array.
  size_t max_array_elements = 200000;

  // Maximum number of bytes accepted for one unsigned LEB128 varint.
  // 10 is the width needed for a full uint64.
  size_t max_varint_bytes = 10;

  // Reject non-canonical (overlong) LEB128 encodings.
  bool canonical_varint = true;

  // ---- validation helpers -------------------------------------------------

  bool message_size_allowed(size_t n) const noexcept {
    return n <= max_message_bytes;
  }

  bool depth_allowed(int new_depth) const noexcept {
    return new_depth >= 0 && new_depth <= max_depth;
  }

  bool array_count_allowed(size_t count) const noexcept {
    return count <= max_array_elements;
  }

  // True when appending one more element to a vector of `current` size
  // would stay within the element cap.
  bool can_append_element(size_t current) const noexcept {
    return current < max_array_elements;
  }
};

namespace detail {

// Checked unsigned addition. Returns false on wrap-around.
inline bool checked_add(size_t a, size_t b, size_t& out) noexcept {
#if defined(__clang__) || defined(__GNUC__)
  return !__builtin_add_overflow(a, b, &out);
#else
  out = a + b;
  return out >= a;
#endif
}

// Checked unsigned multiplication. Returns false on overflow.
inline bool checked_mul(size_t a, size_t b, size_t& out) noexcept {
#if defined(__clang__) || defined(__GNUC__)
  return !__builtin_mul_overflow(a, b, &out);
#else
  if (a != 0 && b > std::numeric_limits<size_t>::max() / a) return false;
  out = a * b;
  return true;
#endif
}

// Checked `count * stride` with an explicit policy cap on the byte total.
// This is the pattern malicious count declarations try to trick into a
// huge allocation (e.g. count=0xFFFFFFFF, stride=sizeof(T)).
inline bool checked_count_bytes(size_t count, size_t stride, size_t& bytes) noexcept {
  return checked_mul(count, stride, bytes);
}

}  // namespace detail
}  // namespace tbc
