// tbc::Writer - bounds-checked TBC encoder with a growable byte buffer.
//
// The encoder is intentionally simple and allocation-amortized: it starts
// with a small inline-capacity guess and doubles. Every append goes through
// checked size arithmetic and an optional absolute byte cap, so a buggy or
// hostile caller cannot drive an unbounded allocation. Once a write fails the
// writer enters a sticky failed state; `ok()`/`error()` report it and the
// produced buffer is never used as a valid message.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>

#include "tbc/error.hpp"
#include "tbc/limits.hpp"
#include "tbc/varint.hpp"
#include "tbc/wire.hpp"

namespace tbc {

class Writer {
public:
    explicit Writer(size_t initial_capacity = 256, size_t max_bytes = 0)
        : max_bytes_(max_bytes) {
    buf_.reserve(initial_capacity);
  }

  bool ok() const noexcept { return !failed_; }
  const Error& error() const noexcept { return error_; }

  size_t size() const noexcept { return buf_.size(); }
  const uint8_t* data() const noexcept { return buf_.data(); }
  const std::vector<uint8_t>& buffer() const noexcept { return buf_; }

  // Move the encoded bytes out. Even after failure this returns whatever was
  // written; callers must check ok() first.
  std::vector<uint8_t> release() { return std::move(buf_); }

  void clear() {
    buf_.clear();
    failed_ = false;
    error_.clear();
  }

  // ---- primitive writes ---------------------------------------------------

  void write_byte(uint8_t b) {
    if (failed_) return;
    if (!reserve_add(1)) return;
    buf_.push_back(b);
  }

  void write_bytes(const uint8_t* p, size_t n) {
    if (failed_) return;
    if (n == 0) return;
    if (p == nullptr) {
      fail(ErrorCode::InvalidData, "write_bytes with null pointer and nonzero length");
      return;
    }
    if (!reserve_add(n)) return;
    buf_.insert(buf_.end(), p, p + n);
  }

  void write_varint_u64(uint64_t v) {
    uint8_t tmp[kMaxVarintBytes64];
    size_t n = encode_leb128(v, tmp, sizeof(tmp));
    write_bytes(tmp, n);
  }

  void write_zigzag_i64(int64_t v) { write_varint_u64(zigzag_encode_i64(v)); }
  void write_zigzag_i32(int32_t v) { write_varint_u64(static_cast<uint64_t>(zigzag_encode_i32(v))); }

  void write_fixed64(uint64_t v) {
    uint8_t tmp[8];
    put_le_u64(tmp, v);
    write_bytes(tmp, sizeof(tmp));
  }

  void write_fixed32(uint32_t v) {
    uint8_t tmp[4];
    put_le_u32(tmp, v);
    write_bytes(tmp, sizeof(tmp));
  }

  void write_tag(uint32_t field_number, WireType wt) {
    uint64_t tag = 0;
    if (!make_tag(field_number, wt, tag)) {
      fail(ErrorCode::TagInvalid, "invalid field number or wire type in tag");
      return;
    }
    write_varint_u64(tag);
  }

  // ---- field writes (tag + value) ----------------------------------------

  void f_varint(uint32_t field, uint64_t v) {
    write_tag(field, WireType::Varint);
    write_varint_u64(v);
  }

  void f_u32(uint32_t field, uint32_t v) { f_varint(field, static_cast<uint64_t>(v)); }
  void f_bool(uint32_t field, bool v) { f_varint(field, v ? 1u : 0u); }
  void f_enum(uint32_t field, int32_t v) { f_varint(field, static_cast<uint64_t>(static_cast<uint32_t>(v))); }

  void f_sint64(uint32_t field, int64_t v) {
    write_tag(field, WireType::Varint);
    write_zigzag_i64(v);
  }

  void f_sint32(uint32_t field, int32_t v) {
    write_tag(field, WireType::Varint);
    write_zigzag_i32(v);
  }

  void f_fixed64_bits(uint32_t field, uint64_t bits) {
    write_tag(field, WireType::Fixed64);
    write_fixed64(bits);
  }

  void f_double(uint32_t field, double v) {
    f_fixed64_bits(field, double_to_bits(v));
  }

  void f_fixed32_bits(uint32_t field, uint32_t bits) {
    write_tag(field, WireType::Fixed32);
    write_fixed32(bits);
  }

  void f_float(uint32_t field, float v) { f_fixed32_bits(field, float_to_bits(v)); }

  // Length-delimited value: string / bytes / serialized nested message.
  void f_bytes(uint32_t field, const uint8_t* p, size_t n) {
    write_tag(field, WireType::LengthDelimited);
    write_varint_u64(static_cast<uint64_t>(n));
    write_bytes(p, n);
  }

  void f_bytes_view(uint32_t field, ByteSpan s) { f_bytes(field, s.data(), s.size()); }

  void f_string(uint32_t field, std::string_view s) {
    f_bytes(field, reinterpret_cast<const uint8_t*>(s.data()), s.size());
  }

  // std::string / char* / string literals all implicitly convert to
  // std::string_view, so no extra overload is needed (a second overload
  // would make string-literal calls ambiguous).
  void f_string(uint32_t field, const char* s) {
    f_string(field, std::string_view(s));
  }

  // Emit a nested message by encoding `encode_fn(Writer&)` into a temporary
  // buffer and wrapping it as a length-delimited field.
  template <typename EncodeFn>
  void f_message(uint32_t field, EncodeFn&& encode_fn) {
    Writer sub(128, max_bytes_);
    encode_fn(sub);
    if (!sub.ok()) {
      fail(sub.error().code, "nested message encoding failed: " + sub.error().message);
      return;
    }
    f_bytes(field, sub.data(), sub.size());
  }

  // Append an already-encoded complete field (tag+value) verbatim. Used to
  // preserve unknown fields while forwarding a message across versions.
  void f_raw_field(const uint8_t* tlv, size_t n) { write_bytes(tlv, n); }
  void f_raw_field(ByteSpan tlv) { write_bytes(tlv.data(), tlv.size()); }

  // ---- packed repeated scalar arrays --------------------------------------
  // A packed array is one LengthDelimited field whose payload is the
  // concatenation of the element encodings. The decoder accepts both packed
  // and per-element tagged forms.

  template <typename Iter>
  void f_packed_varints(uint32_t field, Iter begin, Iter end) {
    Writer blob(128, max_bytes_);
    for (Iter it = begin; it != end; ++it) {
      blob.write_varint_u64(static_cast<uint64_t>(*it));
      if (!blob.ok()) {
        fail(blob.error().code, "packed varint encoding failed: " + blob.error().message);
        return;
      }
    }
    f_bytes(field, blob.data(), blob.size());
  }

  template <typename T>
  void f_packed_varints_ptr(uint32_t field, const T* p, size_t n) {
    Writer blob(128, max_bytes_);
    for (size_t i = 0; i < n; ++i) {
      blob.write_varint_u64(static_cast<uint64_t>(p[i]));
      if (!blob.ok()) {
        fail(blob.error().code, "packed varint encoding failed");
        return;
      }
    }
    f_bytes(field, blob.data(), blob.size());
  }

  void f_packed_fixed64(uint32_t field, const double* p, size_t n) {
    Writer blob(64, max_bytes_);
    for (size_t i = 0; i < n; ++i) blob.write_fixed64(double_to_bits(p[i]));
    f_bytes(field, blob.data(), blob.size());
  }

  void f_packed_fixed64_bits(uint32_t field, const uint64_t* p, size_t n) {
    Writer blob(64, max_bytes_);
    for (size_t i = 0; i < n; ++i) blob.write_fixed64(p[i]);
    f_bytes(field, blob.data(), blob.size());
  }

  void f_packed_fixed32(uint32_t field, const float* p, size_t n) {
    Writer blob(64, max_bytes_);
    for (size_t i = 0; i < n; ++i) blob.write_fixed32(float_to_bits(p[i]));
    f_bytes(field, blob.data(), blob.size());
  }

private:
  bool reserve_add(size_t extra) {
    size_t new_size = buf_.size();
    size_t total = 0;
    if (!detail::checked_add(new_size, extra, total)) {
      fail(ErrorCode::MultiplicationOverflow, "writer size arithmetic overflow");
      return false;
    }
    if (max_bytes_ != 0 && total > max_bytes_) {
      fail(ErrorCode::MessageTooLarge,
           "encoded message exceeds writer byte cap (" + std::to_string(max_bytes_) + ")");
      return false;
    }
    if (buf_.capacity() < total) {
      size_t cap = buf_.capacity() == 0 ? 256 : buf_.capacity();
      while (cap < total) {
        if (detail::checked_mul(cap, 2, cap) == false || cap > (size_t(1) << 30)) {
          cap = total;
          break;
        }
      }
      if (cap < total) cap = total;
      try {
        buf_.reserve(cap);
      } catch (const std::bad_alloc&) {
        fail(ErrorCode::AllocationFailed, "writer buffer allocation failed");
        return false;
      }
    }
    return true;
  }

  void fail(ErrorCode code, std::string msg) {
    failed_ = true;
    error_.set(code, std::move(msg), buf_.size(), 0, 0, {});
  }

  std::vector<uint8_t> buf_;
  size_t max_bytes_;
  bool failed_ = false;
  Error error_;
};

}  // namespace tbc
