// tbc::Reader - bounds-checked, zero-copy TBC cursor.
//
// All reads are validated against the remaining buffer before touching
// memory. A Reader over a length-delimited sub-message shares the parent's
// root coordinate system (so Error::offset is always relative to the original
// top-level buffer) and carries the nesting depth and field path for precise
// diagnostics. The parser never uses recursion itself: schema-driven decode
// loops create child Readers and the depth cap is enforced at that boundary.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "tbc/error.hpp"
#include "tbc/limits.hpp"
#include "tbc/span.hpp"
#include "tbc/varint.hpp"
#include "tbc/wire.hpp"

namespace tbc {

inline const Limits& default_limits() noexcept {
  static const Limits kDefault;
  return kDefault;
}

class Reader {
public:
  // Default-constructible so callers can declare a child Reader and assign
  // it from child_message()/child_blob(). A default Reader must not be read.
  Reader() = default;

  // Root reader over a complete message buffer.
  Reader(const uint8_t* data, size_t size, const Limits* limits = nullptr)
      : data_(data),
        size_(size),
        base_offset_(0),
        limits_(limits != nullptr ? limits : &default_limits()),
        depth_(0) {}

  // Child reader (usually over a length-delimited payload). `base_offset` is
  // the absolute offset of `data[0]` inside the root buffer.
  Reader(const uint8_t* data, size_t size, size_t base_offset,
         const Limits* limits, size_t depth, std::vector<uint32_t> path,
         uint32_t ctx_field = 0)
      : data_(data),
        size_(size),
        base_offset_(base_offset),
        limits_(limits != nullptr ? limits : &default_limits()),
        depth_(depth),
        path_(std::move(path)),
        ctx_field_(ctx_field) {}

  // ---- position / geometry ------------------------------------------------

  const uint8_t* data() const noexcept { return data_; }
  size_t size() const noexcept { return size_; }
  size_t position() const noexcept { return pos_; }
  size_t remaining() const noexcept { return size_ - pos_; }
  bool eof() const noexcept { return pos_ == size_; }
  const uint8_t* current() const noexcept { return data_ + pos_; }
  size_t absolute_offset() const noexcept { return base_offset_ + pos_; }
  size_t depth() const noexcept { return depth_; }
  uint32_t context_field() const noexcept { return ctx_field_; }
  const Limits& limits() const noexcept { return *limits_; }
  const std::vector<uint32_t>& path() const noexcept { return path_; }

  void set_context_field(uint32_t f) noexcept { ctx_field_ = f; }

  // Advance without validation - only for callers that have already checked
  // the range (e.g. after decoding a child payload of known length).
  void advance(size_t n) noexcept { pos_ += n; }

  // Build a fully-located error. `rel_at` is a position in this reader's
  // buffer; SIZE_MAX means the current cursor.
  void report(Error& err, ErrorCode code, std::string message,
              size_t rel_at = static_cast<size_t>(-1),
              uint32_t field = 0) const {
    const size_t rel = (rel_at == static_cast<size_t>(-1)) ? pos_ : rel_at;
    err.set(code, std::move(message), base_offset_ + rel, depth_,
            field != 0 ? field : ctx_field_, path_);
  }

  // ---- primitive reads ----------------------------------------------------

  bool read_u8(uint8_t& out, Error& err) {
    if (!require(1, err)) return false;
    out = data_[pos_++];
    return true;
  }

  bool read_u64(uint64_t& out, Error& err) {
    return read_varint(out, limits_->max_varint_bytes,
                       limits_->canonical_varint, err);
  }

  bool read_u32(uint32_t& out, Error& err) {
    uint64_t v = 0;
    if (!read_varint(v, limits_->max_varint_bytes,
                     limits_->canonical_varint, err)) {
      return false;
    }
    if (v > UINT32_MAX) {
      report(err, ErrorCode::VarintOverflow,
             "varint value " + std::to_string(v) + " does not fit uint32",
             pos_);
      return false;
    }
    out = static_cast<uint32_t>(v);
    return true;
  }

  bool read_i64_zigzag(int64_t& out, Error& err) {
    uint64_t v = 0;
    if (!read_varint(v, limits_->max_varint_bytes,
                     limits_->canonical_varint, err)) {
      return false;
    }
    out = zigzag_decode_i64(v);
    return true;
  }

  bool read_i32_zigzag(int32_t& out, Error& err) {
    uint64_t v = 0;
    if (!read_varint(v, limits_->max_varint_bytes,
                     limits_->canonical_varint, err)) {
      return false;
    }
    if (v > UINT32_MAX) {
      report(err, ErrorCode::VarintOverflow,
             "zigzag varint value " + std::to_string(v) +
                 " does not fit int32",
             pos_);
      return false;
    }
    out = zigzag_decode_i32(static_cast<uint32_t>(v));
    return true;
  }

  bool read_fixed64(uint64_t& out, Error& err) {
    if (!require(8, err)) return false;
    out = get_le_u64(data_ + pos_);
    pos_ += 8;
    return true;
  }

  bool read_fixed32(uint32_t& out, Error& err) {
    if (!require(4, err)) return false;
    out = get_le_u32(data_ + pos_);
    pos_ += 4;
    return true;
  }

  bool read_double(double& out, Error& err) {
    uint64_t bits = 0;
    if (!read_fixed64(bits, err)) return false;
    out = bits_to_double(bits);
    return true;
  }

  bool read_float(float& out, Error& err) {
    uint32_t bits = 0;
    if (!read_fixed32(bits, err)) return false;
    out = bits_to_float(bits);
    return true;
  }

  // ---- tags and length-delimited values ------------------------------------

  // Read the next field tag. On success the cursor is just after the tag and
  // the reader's context field is updated.
  bool read_tag(uint32_t& field, WireType& wt, Error& err) {
    const size_t tag_start = pos_;
    uint64_t raw = 0;
    if (!read_varint(raw, limits_->max_varint_bytes,
                     limits_->canonical_varint, err, tag_start)) {
      return false;
    }
    uint32_t f = 0;
    WireType w = WireType::Varint;
    if (!parse_tag(raw, f, w)) {
      report(err, ErrorCode::TagInvalid,
             "invalid tag varint " + std::to_string(raw) +
                 " (field number 0, out of range, or unknown wire type)",
             tag_start);
      return false;
    }
    field = f;
    wt = w;
    ctx_field_ = f;
    return true;
  }

  // Read a length varint (the length prefix of a LengthDelimited value).
  bool read_length_value(size_t& len, Error& err) {
    uint64_t v = 0;
    if (!read_varint(v, limits_->max_varint_bytes,
                     limits_->canonical_varint, err)) {
      return false;
    }
    if (v > static_cast<uint64_t>(SIZE_MAX)) {
      report(err, ErrorCode::LengthOutOfRange,
             "length declaration " + std::to_string(v) +
                 " exceeds address space",
             pos_);
      return false;
    }
    len = static_cast<size_t>(v);
    return true;
  }

  // Validate a declared length against remaining bytes and the message cap.
  bool ensure_length(size_t len, uint32_t field, Error& err) const {
    if (len > remaining()) {
      report(err, ErrorCode::LengthOutOfRange,
             "declared length " + std::to_string(len) +
                 " exceeds remaining bytes " + std::to_string(remaining()),
             pos_, field);
      return false;
    }
    if (len > limits_->max_message_bytes) {
      report(err, ErrorCode::MessageTooLarge,
             "declared payload length " + std::to_string(len) +
                 " exceeds max_message_bytes " +
                 std::to_string(limits_->max_message_bytes),
             pos_, field);
      return false;
    }
    return true;
  }

  // Create a child reader over the next `len` bytes (cursor must already be
  // at the payload and the length validated). Used for nested messages:
  // enforces the depth cap and extends the field path. The parent cursor is
  // NOT advanced; the caller advances by `len` after the child is decoded.
  bool child_message(size_t len, uint32_t field, Error& err,
                     Reader& child) const {
    const int new_depth = static_cast<int>(depth_) + 1;
    if (!limits_->depth_allowed(new_depth)) {
      report(err, ErrorCode::DepthExceeded,
             "nesting depth " + std::to_string(new_depth) +
                 " exceeds max_depth " + std::to_string(limits_->max_depth),
             pos_, field);
      return false;
    }
    std::vector<uint32_t> path = path_;
    path.push_back(field);
    child = Reader(data_ + pos_, len, base_offset_ + pos_, limits_,
                   static_cast<size_t>(new_depth), std::move(path), field);
    return true;
  }

  // Child reader for a flat packed-array blob (no extra message depth and
  // no path extension; element errors still carry absolute offsets).
  bool child_blob(size_t len, uint32_t field, Error& err,
                  Reader& child) const {
    if (!ensure_length(len, field, err)) return false;
    child = Reader(data_ + pos_, len, base_offset_ + pos_, limits_, depth_,
                   path_, field);
    return true;
  }

  // Read a complete length-delimited value as a zero-copy span and advance.
  bool read_bytes_span(ByteSpan& out, Error& err) {
    const uint32_t f = ctx_field_;
    size_t len = 0;
    if (!read_length_value(len, err)) return false;
    if (!ensure_length(len, f, err)) return false;
    out = ByteSpan(data_ + pos_, len);
    pos_ += len;
    return true;
  }

  bool read_string(std::string& out, Error& err) {
    ByteSpan s;
    if (!read_bytes_span(s, err)) return false;
    out.assign(reinterpret_cast<const char*>(s.data()), s.size());
    return true;
  }

  // Skip the value of a field whose tag was just read. Fully validates the
  // value (including varint canonical/overflow rules) so malformed data in
  // unknown fields is still rejected.
  bool skip_field(WireType wt, uint32_t field, Error& err) {
    ByteSpan raw;
    return read_raw_field(static_cast<size_t>(-1), wt, field, raw, err);
  }

  // Like skip_field but returns the exact bytes of the whole field
  // (tag + length prefix + value) starting at `tag_begin`. When tag_begin is
  // SIZE_MAX the tag is assumed to start immediately before the current
  // cursor... that case is not usable for raw capture; callers pass the real
  // tag start recorded before read_tag.
  bool read_raw_field(size_t tag_begin, WireType wt, uint32_t field,
                      ByteSpan& raw, Error& err) {
    const size_t value_start = pos_;
    switch (wt) {
      case WireType::Varint: {
        uint64_t v = 0;
        if (!read_varint(v, limits_->max_varint_bytes,
                         limits_->canonical_varint, err)) {
          return false;
        }
        break;
      }
      case WireType::Fixed64: {
        uint64_t v = 0;
        if (!read_fixed64(v, err)) return false;
        break;
      }
      case WireType::Fixed32: {
        uint32_t v = 0;
        if (!read_fixed32(v, err)) return false;
        break;
      }
      case WireType::LengthDelimited: {
        size_t len = 0;
        if (!read_length_value(len, err)) return false;
        if (!ensure_length(len, field, err)) return false;
        pos_ += len;
        break;
      }
      default: {
        report(err, ErrorCode::UnsupportedWireType,
               "cannot skip field with unsupported wire type " +
                   std::to_string(static_cast<uint32_t>(wt)),
               value_start, field);
        return false;
      }
    }
    if (tag_begin != static_cast<size_t>(-1) && tag_begin <= size_) {
      raw = ByteSpan(data_ + tag_begin, pos_ - tag_begin);
    } else {
      raw = ByteSpan(data_ + value_start, pos_ - value_start);
    }
    return true;
  }

private:
  bool require(size_t n, Error& err) const {
    if (n <= remaining()) return true;
    report(err, ErrorCode::Truncated,
           "truncated value: need " + std::to_string(n) + " bytes, only " +
               std::to_string(remaining()) + " remain",
           pos_);
    return false;
  }

  bool read_varint(uint64_t& out, size_t max_bytes, bool canonical,
                   Error& err, size_t at = static_cast<size_t>(-1)) {
    const size_t start = (at == static_cast<size_t>(-1)) ? pos_ : at;
    VarintDecode d = decode_leb128(data_ + pos_, remaining(), max_bytes,
                                   canonical);
    if (!d.ok) {
      report(err, d.code,
             std::string("varint decode failed: ") +
                 (d.message != nullptr ? d.message : "unknown"),
             start);
      return false;
    }
    out = d.value;
    pos_ += d.consumed;
    return true;
  }

  const uint8_t* data_ = nullptr;
  size_t size_ = 0;
  size_t pos_ = 0;
  size_t base_offset_ = 0;
  const Limits* limits_ = nullptr;
  size_t depth_ = 0;
  std::vector<uint32_t> path_;
  uint32_t ctx_field_ = 0;
};

}  // namespace tbc
