// tbc::wire - TBC wire format constants and tag helpers.
//
// The encoding is a tag-length-value stream in the same family as protobuf:
// each field starts with a varint tag = (field_number << 3) | wire_type.
// Field numbers are the schema-evolution anchor: a decoder that does not
// know a field number skips the whole value using the wire type, which is
// exactly what makes new fields added by a newer sender transparent to an
// older receiver.
#pragma once

#include <cstdint>

#include "tbc/varint.hpp"

namespace tbc {

// Wire types we know how to skip/parse. Values 3/4 (protobuf groups) and
// 6/7 are intentionally rejected: with an unknown wire type a decoder cannot
// locate the next field boundary, so treating the packet as malformed is the
// only safe choice.
enum class WireType : uint8_t {
  Varint = 0,        // unsigned LEB128 (u64/u32/enum/bool)
  Fixed64 = 1,       // 8 little-endian bytes (double/u64)
  LengthDelimited = 2,  // varint length + bytes (string/bytes/nested/packed)
  Fixed32 = 5,       // 4 little-endian bytes (float/u32)
};

constexpr uint32_t kMaxFieldNumber = (1u << 29) - 1;  // 536,870,911
constexpr uint32_t kTagWireMask = 0x7u;

inline constexpr bool is_known_wire_type(uint32_t wt) noexcept {
  return wt == static_cast<uint32_t>(WireType::Varint) ||
         wt == static_cast<uint32_t>(WireType::Fixed64) ||
         wt == static_cast<uint32_t>(WireType::LengthDelimited) ||
         wt == static_cast<uint32_t>(WireType::Fixed32);
}

// Build a tag value. Returns false (and leaves tag untouched) for an invalid
// field number / wire type.
inline bool make_tag(uint32_t field_number, WireType wt, uint64_t& tag) noexcept {
  if (field_number == 0 || field_number > kMaxFieldNumber) return false;
  const uint32_t w = static_cast<uint32_t>(wt);
  if (!is_known_wire_type(w)) return false;
  tag = (static_cast<uint64_t>(field_number) << 3) | w;
  return true;
}

// Parse a raw decoded tag varint.
inline bool parse_tag(uint64_t raw_tag, uint32_t& field_number,
                      WireType& wt) noexcept {
  const uint32_t w = static_cast<uint32_t>(raw_tag & kTagWireMask);
  const uint64_t f = raw_tag >> 3;
  if (f == 0 || f > kMaxFieldNumber) return false;
  if (!is_known_wire_type(w)) return false;
  field_number = static_cast<uint32_t>(f);
  wt = static_cast<WireType>(w);
  return true;
}

// Little-endian fixed-width helpers (explicit shifts: portable regardless of
// host endianness).
inline void put_le_u16(uint8_t* out, uint16_t v) noexcept {
  out[0] = static_cast<uint8_t>(v & 0xFFu);
  out[1] = static_cast<uint8_t>((v >> 8) & 0xFFu);
}

inline uint16_t get_le_u16(const uint8_t* p) noexcept {
  return static_cast<uint16_t>(static_cast<uint16_t>(p[0]) |
                               (static_cast<uint16_t>(p[1]) << 8));
}

inline void put_le_u32(uint8_t* out, uint32_t v) noexcept {
  out[0] = static_cast<uint8_t>(v & 0xFFu);
  out[1] = static_cast<uint8_t>((v >> 8) & 0xFFu);
  out[2] = static_cast<uint8_t>((v >> 16) & 0xFFu);
  out[3] = static_cast<uint8_t>((v >> 24) & 0xFFu);
}

inline void put_le_u64(uint8_t* out, uint64_t v) noexcept {
  for (int i = 0; i < 8; ++i) {
    out[i] = static_cast<uint8_t>((v >> (8 * i)) & 0xFFu);
  }
}

inline uint32_t get_le_u32(const uint8_t* p) noexcept {
  return static_cast<uint32_t>(p[0]) |
         (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) |
         (static_cast<uint32_t>(p[3]) << 24);
}

inline uint64_t get_le_u64(const uint8_t* p) noexcept {
  uint64_t v = 0;
  for (int i = 0; i < 8; ++i) {
    v |= static_cast<uint64_t>(p[i]) << (8 * i);
  }
  return v;
}

inline uint32_t float_to_bits(float f) noexcept {
  uint32_t bits;
  __builtin_memcpy(&bits, &f, sizeof(bits));
  return bits;
}

inline float bits_to_float(uint32_t bits) noexcept {
  float f;
  __builtin_memcpy(&f, &bits, sizeof(f));
  return f;
}

inline uint64_t double_to_bits(double d) noexcept {
  uint64_t bits;
  __builtin_memcpy(&bits, &d, sizeof(bits));
  return bits;
}

inline double bits_to_double(uint64_t bits) noexcept {
  double d;
  __builtin_memcpy(&d, &bits, sizeof(d));
  return d;
}

}  // namespace tbc
