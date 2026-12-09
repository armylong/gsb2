// tbc::codec - top-level encode/decode entry points and small helpers.
//
// A schema message type T only needs:
//   void encode(tbc::Writer& w) const;
//   static bool decode(tbc::Reader& r, T& out, tbc::Error& err);
//
// decode_message() applies the root byte cap, constructs the root Reader and
// enforces that the whole buffer is consumed (no trailing garbage).
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "tbc/error.hpp"
#include "tbc/limits.hpp"
#include "tbc/reader.hpp"
#include "tbc/span.hpp"
#include "tbc/writer.hpp"

namespace tbc {

// Encode a message into a fresh byte vector. `max_bytes` of 0 means unlimited
// (checked arithmetic still applies). Returns false only if the writer hit a
// cap or allocation failure; `err` is populated in that case.
template <typename Message>
inline bool encode_message(const Message& msg, std::vector<uint8_t>& out,
                           Error& err, size_t max_bytes = 0) {
  Writer w(512, max_bytes);
  msg.encode(w);
  if (!w.ok()) {
    err = w.error();
    return false;
  }
  out = w.release();
  return true;
}

template <typename Message>
inline std::vector<uint8_t> encode_message(const Message& msg,
                                            size_t max_bytes = 0) {
  std::vector<uint8_t> out;
  Error err;
  if (!encode_message(msg, out, err, max_bytes)) {
    // Encoding our own schema models never fails under normal use; the
    // capped overload is available for callers that want status handling.
    return {};
  }
  return out;
}

// Decode a complete top-level message. The buffer must contain exactly one
// message: any leftover byte is reported as TrailingBytes with its offset.
template <typename Message>
inline bool decode_message(ByteSpan bytes, const Limits& limits,
                           Message& msg, Error& err) {
  if (bytes.size() > limits.max_message_bytes) {
    err.set(ErrorCode::MessageTooLarge,
            "message size " + std::to_string(bytes.size()) +
                " exceeds max_message_bytes " +
                std::to_string(limits.max_message_bytes),
            bytes.size(), 0, 0, {});
    return false;
  }
  if (bytes.data() == nullptr && bytes.size() != 0) {
    err.set(ErrorCode::InvalidData, "null message buffer with nonzero size", 0,
            0, 0, {});
    return false;
  }

  Reader r(bytes.data(), bytes.size(), &limits);
  if (!Message::decode(r, msg, err)) return false;

  if (!r.eof()) {
    err.set(ErrorCode::TrailingBytes,
            "top-level message decoder stopped with " +
                std::to_string(r.remaining()) +
                " trailing byte(s) (garbage after message end)",
            r.absolute_offset(), r.depth(), r.context_field(), r.path());
    return false;
  }
  return true;
}

// Convenience overload taking a raw pointer + length.
template <typename Message>
inline bool decode_message(const uint8_t* data, size_t n,
                           const Limits& limits, Message& msg, Error& err) {
  return decode_message<Message>(ByteSpan(data, n), limits, msg, err);
}

// Validate UTF-8 (used by callers that treat string fields as text). The wire
// codec itself stores strings as opaque bytes and never rejects on this basis.
inline bool is_valid_utf8(const uint8_t* p, size_t n) noexcept {
  size_t i = 0;
  while (i < n) {
    const uint8_t b = p[i];
    size_t need = 0;
    uint32_t codepoint = 0;
    if (b < 0x80) {
      ++i;
      continue;
    } else if ((b & 0xE0) == 0xC0) {
      need = 1;
      codepoint = b & 0x1F;
      if (b < 0xC2) return false;  // overlong 2-byte
    } else if ((b & 0xF0) == 0xE0) {
      need = 2;
      codepoint = b & 0x0F;
    } else if ((b & 0xF8) == 0xF0) {
      need = 3;
      codepoint = b & 0x07;
      if (b > 0xF4) return false;
    } else {
      return false;
    }
    if (i + need >= n) return false;  // not enough continuation bytes
    for (size_t k = 1; k <= need; ++k) {
      const uint8_t c = p[i + k];
      if ((c & 0xC0) != 0x80) return false;
      codepoint = (codepoint << 6) | (c & 0x3F);
    }
    if (need == 2 && codepoint < 0x800) return false;          // overlong
    if (need == 3 && codepoint < 0x10000) return false;         // overlong
    if (codepoint >= 0xD800 && codepoint <= 0xDFFF) return false;  // surrogate
    if (codepoint > 0x10FFFF) return false;
    i += need + 1;
  }
  return true;
}

}  // namespace tbc
