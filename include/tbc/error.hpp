// tbc::Error - structured, locatable decode errors.
//
// Every parser failure carries:
//   code    - stable machine-readable error class
//   message - human readable explanation (English, stable wording)
//   offset  - byte offset of the failure inside the *root* buffer
//   depth   - nesting depth at which the failure was observed (root = 0)
//   field   - field number currently being decoded (0 when not field specific)
//   path    - field-number path from the root message down to the message
//             that contained the failure, e.g. [4, 2] means
//             root.field[4] (repeated Reading).field[2].
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace tbc {

enum class ErrorCode : int {
  Ok = 0,

  // Structural / framing
  Truncated,            // input ended before a complete value/frame
  TrailingBytes,        // a message/frame payload was not fully consumed
  BadMagic,             // stream frame magic mismatch
  BadFrameHeader,       // unsupported version/flags/reserved/header
  FrameTooLarge,        // declared frame length exceeds policy cap
  FrameChecksum,        // optional CRC32 trailer mismatch

  // Varint
  VarintTooLong,        // LEB128 exceeds the allowed byte count / continuation runaway
  VarintNonCanonical,   // overlong encoding with redundant zero group
  VarintOverflow,       // decoded value does not fit the target integer type

  // Length / bounds / limits
  LengthOutOfRange,      // declared length points outside the available bytes
  MessageTooLarge,       // whole message / sub-message exceeds max_message_bytes
  DepthExceeded,         // nested object depth exceeds max_depth
  ArrayTooLarge,        // array element count exceeds max_array_elements
  MultiplicationOverflow, // count * stride / size arithmetic overflow

  // Tags / wire types
  TagInvalid,           // tag is zero, malformed or field number out of range
  WireTypeMismatch,      // field present with an unexpected wire type
  UnsupportedWireType,  // wire type (groups / reserved) cannot be skipped safely

  // Payload semantics
  Utf8Invalid,          // string field is not valid UTF-8 (only checked on request)
  InvalidData,          // generic semantic rejection
  AllocationFailed,     // bounded allocation failed (real OOM)
};

const char* error_code_name(ErrorCode code) noexcept;

struct Error {
  ErrorCode code = ErrorCode::Ok;
  std::string message;
  size_t offset = 0;
  size_t depth = 0;
  uint32_t field = 0;
  std::vector<uint32_t> path;

  bool ok() const noexcept { return code == ErrorCode::Ok; }
  explicit operator bool() const noexcept { return code == ErrorCode::Ok; }

  void set(ErrorCode c, std::string msg, size_t off, size_t d, uint32_t f,
           std::vector<uint32_t> p = {}) {
    code = c;
    message = std::move(msg);
    offset = off;
    depth = d;
    field = f;
    path = std::move(p);
  }

  void clear() { *this = Error{}; }

  // One-line, fully located description, e.g.
  //   tbc error [VarintNonCanonical] at offset 17 depth 2 field 3 path 4>2: ...
  std::string describe() const;
};

// Convenience for callers that prefer exceptions-free status returns.
class Status {
public:
  Status() = default;
  explicit Status(Error e) : err_(std::move(e)) {}
  bool ok() const noexcept { return err_.ok(); }
  explicit operator bool() const noexcept { return ok(); }
  const Error& error() const noexcept { return err_; }
  Error& error() noexcept { return err_; }

  static Status success() { return Status{}; }
  static Status failure(Error e) { return Status{std::move(e)}; }

private:
  Error err_;
};

inline const char* error_code_name(ErrorCode code) noexcept {
  switch (code) {
    case ErrorCode::Ok: return "Ok";
    case ErrorCode::Truncated: return "Truncated";
    case ErrorCode::TrailingBytes: return "TrailingBytes";
    case ErrorCode::BadMagic: return "BadMagic";
    case ErrorCode::BadFrameHeader: return "BadFrameHeader";
    case ErrorCode::FrameTooLarge: return "FrameTooLarge";
    case ErrorCode::FrameChecksum: return "FrameChecksum";
    case ErrorCode::VarintTooLong: return "VarintTooLong";
    case ErrorCode::VarintNonCanonical: return "VarintNonCanonical";
    case ErrorCode::VarintOverflow: return "VarintOverflow";
    case ErrorCode::LengthOutOfRange: return "LengthOutOfRange";
    case ErrorCode::MessageTooLarge: return "MessageTooLarge";
    case ErrorCode::DepthExceeded: return "DepthExceeded";
    case ErrorCode::ArrayTooLarge: return "ArrayTooLarge";
    case ErrorCode::MultiplicationOverflow: return "MultiplicationOverflow";
    case ErrorCode::TagInvalid: return "TagInvalid";
    case ErrorCode::WireTypeMismatch: return "WireTypeMismatch";
    case ErrorCode::UnsupportedWireType: return "UnsupportedWireType";
    case ErrorCode::Utf8Invalid: return "Utf8Invalid";
    case ErrorCode::InvalidData: return "InvalidData";
    case ErrorCode::AllocationFailed: return "AllocationFailed";
  }
  return "Unknown";
}

inline std::string Error::describe() const {
  std::string s = "tbc error [";
  s += error_code_name(code);
  s += "] at offset ";
  s += std::to_string(offset);
  s += " depth ";
  s += std::to_string(depth);
  if (field != 0) {
    s += " field ";
    s += std::to_string(field);
  }
  if (!path.empty()) {
    s += " path ";
    for (size_t i = 0; i < path.size(); ++i) {
      if (i) s += '>';
      s += std::to_string(path[i]);
    }
  }
  if (!message.empty()) {
    s += ": ";
    s += message;
  }
  return s;
}

}  // namespace tbc
