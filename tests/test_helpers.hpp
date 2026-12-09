// Shared test helpers: decode through the reference telemetry model and
// small byte-builder utilities.
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "test_framework.hpp"
#include "telemetry_model.hpp"

namespace tbtest {

// Decode bytes as a top-level TelemetryMessage with the given limits.
inline tbc::Error decode_model(const std::vector<uint8_t>& buf,
                               const tbc::Limits& lim = tbc::Limits{}) {
  tbc::Error err;
  telem::TelemetryMessage msg;
  tbc::decode_message(tbc::ByteSpan(buf.data(), buf.size()), lim, msg, err);
  return err;
}

// Same, but also return the decoded message (for positive-path checks).
inline bool decode_model(const std::vector<uint8_t>& buf,
                         telem::TelemetryMessage& msg, tbc::Error& err,
                         const tbc::Limits& lim = tbc::Limits{}) {
  return tbc::decode_message(tbc::ByteSpan(buf.data(), buf.size()), lim, msg,
                             err);
}

inline std::string hex(const std::vector<uint8_t>& v) {
  static const char* d = "0123456789abcdef";
  std::string s;
  s.reserve(v.size() * 2);
  for (uint8_t b : v) {
    s.push_back(d[b >> 4]);
    s.push_back(d[b & 0xF]);
  }
  return s;
}

// Build a TBC field tag bytes for a field number + wire type.
inline std::vector<uint8_t> tag_bytes(uint32_t field, tbc::WireType wt) {
  tbc::Writer w;
  w.write_tag(field, wt);
  return w.release();
}

// Append a canonical varint to a vector.
inline void append_varint(std::vector<uint8_t>& out, uint64_t v) {
  uint8_t tmp[10];
  size_t n = tbc::encode_leb128(v, tmp, sizeof(tmp));
  out.insert(out.end(), tmp, tmp + n);
}

}  // namespace tbtest
