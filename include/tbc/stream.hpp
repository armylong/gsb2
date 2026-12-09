// tbc::stream - length-prefixed framing and incremental reassembly.
//
// Frame layout (little-endian):
//
//   offset  size  field
//   0       4     magic = bytes "TBC1" (u32 LE 0x31434254)
//   4       1     format version = 1
//   5       1     flags (bit0 = CRC32 trailer present)
//   6       2     reserved, must be zero
//   8       4     payload length N (the encoded TBC message bytes)
//   12      N     payload
//   12+N    4     optional CRC32-IEEE over the 12-byte header + payload
//
// The StreamDecoder is a push-style state machine: feed() accepts arbitrary
// chunks (one byte, a whole buffer, or anything in between); next() yields
// complete frames or reports NeedMore. A declared payload length is checked
// against Limits::max_message_bytes before any allocation beyond the bytes
// actually arrived, so a 0xFFFFFFFF length claim cannot trigger a huge
// preallocation. The decoder handles sticky packets, half packets and
// byte-wise fragmentation and never requires the whole stream in memory.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#include "tbc/crc32.hpp"
#include "tbc/error.hpp"
#include "tbc/limits.hpp"
#include "tbc/span.hpp"
#include "tbc/wire.hpp"

namespace tbc {

constexpr uint32_t kFrameMagic = 0x31434254u;  // wire bytes: 54 42 43 31 = "TBC1"
constexpr uint8_t kFrameVersion = 1;
constexpr uint8_t kFrameFlagCrc32 = 0x01u;
constexpr size_t kFrameHeaderSize = 12;
constexpr size_t kFrameCrcSize = 4;
constexpr uint8_t kKnownFrameFlags = kFrameFlagCrc32;

// Encode one complete frame around a message payload.
inline std::vector<uint8_t> make_frame(ByteSpan payload,
                                       bool with_crc32 = true) {
    const uint8_t flags = with_crc32 ? kFrameFlagCrc32 : 0;
    const size_t total =
        kFrameHeaderSize + payload.size() + (with_crc32 ? kFrameCrcSize : 0);
    std::vector<uint8_t> frame(total, 0);

    uint8_t* h = frame.data();
    put_le_u32(h + 0, kFrameMagic);
    h[4] = kFrameVersion;
    h[5] = flags;
    put_le_u16(h + 6, 0);  // reserved
    if (payload.size() > UINT32_MAX) {
      // Frame length field is u32; callers must stay within Limits anyway.
      frame.clear();
      return frame;
    }
    put_le_u32(h + 8, static_cast<uint32_t>(payload.size()));
    if (!payload.empty()) {
      std::memcpy(h + kFrameHeaderSize, payload.data(), payload.size());
    }
    if (with_crc32) {
      const uint32_t crc = crc32_ieee(h, kFrameHeaderSize + payload.size());
      put_le_u32(h + kFrameHeaderSize + payload.size(), crc);
    }
    return frame;
  }

enum class PopResult { Frame, NeedMore, Error };

class StreamDecoder {
public:
  explicit StreamDecoder(Limits limits = Limits{}) : limits_(limits) {}

  void reset() {
    buf_.clear();
    head_ = 0;
    base_offset_ = 0;
    failed_ = false;
    last_error_.clear();
  }

  const Limits& limits() const noexcept { return limits_; }
  bool failed() const noexcept { return failed_; }
  const Error& error() const noexcept { return last_error_; }

  // Bytes currently held in the reassembly buffer (including any not-yet
  // compacted consumed prefix; mainly useful for tests/observability).
  size_t buffered_bytes() const noexcept { return buf_.size() - head_; }

  // Append an arbitrary network chunk. Copies into the internal buffer;
  // bounded by frame cap because incomplete frames never grow beyond the
  // declared (policy-checked) length plus what the peer has actually sent.
  void feed(const uint8_t* data, size_t n) {
    if (data == nullptr || n == 0) return;
    buf_.insert(buf_.end(), data, data + n);
  }

  void feed(ByteSpan chunk) { feed(chunk.data(), chunk.size()); }

  // Extract the next complete frame. On PopResult::Frame, `payload` receives
  // an owned copy of the frame's message bytes. On NeedMore the stream is
  // waiting for more bytes (err is cleared/ok). On Error the decoder is
  // sticky: subsequent calls return the same error until reset().
  PopResult next(std::vector<uint8_t>& payload, Error& err) {
    if (failed_) {
      err = last_error_;
      return PopResult::Error;
    }
    // Clear any stale error from a previous call so callers can reuse one
    // Error object across frames.
    err.clear();

    compact_if_needed();

    const size_t avail = buf_.size() - head_;
    const uint64_t here = base_offset_ + head_;

    if (avail < kFrameHeaderSize) {
      err.clear();
      return PopResult::NeedMore;
    }

    const uint8_t* h = buf_.data() + head_;

    if (get_le_u32(h + 0) != kFrameMagic) {
      return fail(err, ErrorCode::BadMagic,
                   "frame magic mismatch: expected TBC1 (0x" +
                       hex_u32(kFrameMagic) + "), got 0x" +
                       hex_u32(get_le_u32(h + 0)),
                   static_cast<size_t>(here));
    }
    if (h[4] != kFrameVersion) {
      return fail(err, ErrorCode::BadFrameHeader,
                   "unsupported frame version " + std::to_string(h[4]) +
                       " (expected " + std::to_string(kFrameVersion) + ")",
                   static_cast<size_t>(here + 4));
    }
    if ((h[5] & static_cast<uint8_t>(~kKnownFrameFlags)) != 0) {
      return fail(err, ErrorCode::BadFrameHeader,
                   "frame uses unknown flag bits 0x" + hex_u8(h[5]),
                   static_cast<size_t>(here + 5));
    }
    if (get_le_u16(h + 6) != 0) {
      return fail(err, ErrorCode::BadFrameHeader,
                   "reserved header field must be zero",
                   static_cast<size_t>(here + 6));
    }

    const uint32_t payload_len = get_le_u32(h + 8);
    if (static_cast<size_t>(payload_len) > limits_.max_message_bytes) {
      return fail(err, ErrorCode::FrameTooLarge,
                   "frame payload length " + std::to_string(payload_len) +
                       " exceeds max_message_bytes " +
                       std::to_string(limits_.max_message_bytes) +
                       " (length declaration rejected before allocation)",
                   static_cast<size_t>(here + 8));
    }

    const bool has_crc = (h[5] & kFrameFlagCrc32) != 0;
    const size_t trailer = has_crc ? kFrameCrcSize : 0;

    // Checked total (payload_len is already capped to <= 1 MiB here, so no
    // overflow is possible; the helper keeps the arithmetic explicit).
    size_t total = 0;
    if (!detail::checked_add(kFrameHeaderSize,
                              static_cast<size_t>(payload_len), total) ||
        !detail::checked_add(total, trailer, total)) {
      return fail(err, ErrorCode::MultiplicationOverflow,
                   "frame size arithmetic overflow",
                   static_cast<size_t>(here + 8));
    }

    if (avail < total) {
      // Half / fragmented frame: wait for the rest. We deliberately do not
      // allocate payload_len; only arrived bytes sit in buf_.
      err.clear();
      return PopResult::NeedMore;
    }

    const uint8_t* payload_ptr = h + kFrameHeaderSize;

    if (has_crc) {
      const uint32_t expected_crc =
          crc32_ieee(h, kFrameHeaderSize + payload_len);
      const uint32_t actual_crc =
          get_le_u32(h + kFrameHeaderSize + payload_len);
      if (expected_crc != actual_crc) {
        return fail(err, ErrorCode::FrameChecksum,
                     "frame CRC32 mismatch: expected 0x" + hex_u32(expected_crc) +
                         ", got 0x" + hex_u32(actual_crc),
                     static_cast<size_t>(here + kFrameHeaderSize +
                                         payload_len));
      }
    }

    payload.assign(payload_ptr, payload_ptr + payload_len);
    head_ += total;
    return PopResult::Frame;
  }

  // Called when the transport reports end-of-stream. Returns true only if
  // every fed byte was consumed as complete frames; any residual byte is a
  // truncated frame or trailing garbage and is reported with its offset.
  bool finish(Error& err) {
    if (failed_) {
      err = last_error_;
      return false;
    }
    compact_if_needed();
    if (head_ == buf_.size()) {
      err.clear();
      return true;
    }
    const size_t at = base_offset_ + head_;
    const size_t residual = buf_.size() - head_;
    Error e;
    e.set(ErrorCode::Truncated,
          "stream ended with " + std::to_string(residual) +
              " unconsumed byte(s) (truncated frame or trailing garbage)",
          at, 0, 0, {});
    failed_ = true;
    last_error_ = e;
    err = e;
    return false;
  }

private:
  static std::string hex_u8(uint8_t v) {
    static const char* d = "0123456789abcdef";
    return std::string{d[v >> 4], d[v & 0xF]};
  }
  static std::string hex_u32(uint32_t v) {
    char buf[8];
    for (int i = 7; i >= 0; --i) {
      buf[i] = "0123456789abcdef"[v & 0xFu];
      v >>= 4;
    }
    return std::string(buf, 8);
  }

  PopResult fail(Error& err, ErrorCode code, std::string msg, size_t offset) {
    Error e;
    e.set(code, std::move(msg), offset, 0, 0, {});
    failed_ = true;
    last_error_ = e;
    err = e;
    return PopResult::Error;
  }

  // Drop the consumed prefix once it is large enough and dominates the
  // remaining data, keeping memory linear in the largest incomplete frame.
  void compact_if_needed() {
    if (head_ == 0) return;
    const size_t remaining = buf_.size() - head_;
    if (head_ >= 64u * 1024u || head_ >= remaining) {
      buf_.erase(buf_.begin(),
                  buf_.begin() + static_cast<std::ptrdiff_t>(head_));
      base_offset_ += head_;
      head_ = 0;
    }
  }

  Limits limits_;
  std::vector<uint8_t> buf_;
  size_t head_ = 0;
  size_t base_offset_ = 0;  // logical stream offset of buf_[0]
  bool failed_ = false;
  Error last_error_;
};

// One-shot helper: parse a buffer containing zero or more concatenated frames
// (the "whole packet" reference path) into owned payloads.
inline bool split_all_frames(const uint8_t* data, size_t n,
                             const Limits& limits,
                             std::vector<std::vector<uint8_t>>& payloads,
                             Error& err) {
  StreamDecoder dec(limits);
  dec.feed(data, n);
  for (;;) {
    std::vector<uint8_t> payload;
    PopResult pr = dec.next(payload, err);
    if (pr == PopResult::Frame) {
      payloads.push_back(std::move(payload));
    } else if (pr == PopResult::NeedMore) {
      return dec.finish(err);
    } else {
      return false;
    }
  }
}

}  // namespace tbc
