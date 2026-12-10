// 小端定长整数 + u32 长度前缀字节串的底层编解码，全部带越界检查。
#pragma once

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#include "rpack/rpack.hpp"

namespace rpack::codec {

inline void putU8(uint8_t* p, uint8_t v) { p[0] = v; }

inline void putU32(uint8_t* p, uint32_t v) {
  p[0] = static_cast<uint8_t>(v);
  p[1] = static_cast<uint8_t>(v >> 8);
  p[2] = static_cast<uint8_t>(v >> 16);
  p[3] = static_cast<uint8_t>(v >> 24);
}

inline void putU64(uint8_t* p, uint64_t v) {
  for (int i = 0; i < 8; ++i) {
    p[i] = static_cast<uint8_t>((v >> (8 * i)) & 0xFFu);
  }
}

inline uint8_t getU8(const uint8_t* p) { return p[0]; }

inline uint32_t getU32(const uint8_t* p) {
  return uint32_t(p[0]) | (uint32_t(p[1]) << 8) | (uint32_t(p[2]) << 16) |
         (uint32_t(p[3]) << 24);
}

inline uint64_t getU64(const uint8_t* p) {
  uint64_t v = 0;
  for (int i = 0; i < 8; ++i) {
    v |= uint64_t(p[i]) << (8 * i);
  }
  return v;
}

// 动态字节缓冲写入器。
class BufferWriter {
 public:
  void u8(uint8_t v) { buf_.push_back(v); }
  void u32(uint32_t v) {
    uint8_t p[4];
    putU32(p, v);
    append(p, 4);
  }
  void u64(uint64_t v) {
    uint8_t p[8];
    putU64(p, v);
    append(p, 8);
  }
  void bytes(const void* data, size_t n) { append(data, n); }
  void raw(const std::string& s) { append(s.data(), s.size()); }
  // 长度前缀字符串/字节串: u32 长度 + 原始字节(不做编码转换)。
  void lstr(const std::string& s) {
    if (s.size() > 0xFFFFFFFFu) {
      throw RpackError(Err::InvalidArgument, "字段过长(>4GiB)");
    }
    u32(static_cast<uint32_t>(s.size()));
    append(s.data(), s.size());
  }
  const std::vector<uint8_t>& data() const { return buf_; }
  size_t size() const { return buf_.size(); }
  std::vector<uint8_t> take() { return std::move(buf_); }

 private:
  void append(const void* data, size_t n) {
    const uint8_t* p = static_cast<const uint8_t*>(data);
    buf_.insert(buf_.end(), p, p + n);
  }
  std::vector<uint8_t> buf_;
};

// 带边界的只读视图。任何越界都抛 RpackError，调用方按上下文选择错误码。
class BufferReader {
 public:
  BufferReader(const uint8_t* data, size_t n, Err overflowCode = Err::IndexTruncated)
      : p_(data), n_(n), pos_(0), overflow_(overflowCode) {}

  size_t pos() const { return pos_; }
  size_t remaining() const { return n_ - pos_; }
  bool eof() const { return pos_ == n_; }

  uint8_t u8() {
    need(1);
    return p_[pos_++];
  }
  uint32_t u32() {
    need(4);
    uint32_t v = getU32(p_ + pos_);
    pos_ += 4;
    return v;
  }
  uint64_t u64() {
    need(8);
    uint64_t v = getU64(p_ + pos_);
    pos_ += 8;
    return v;
  }
  const uint8_t* raw(size_t n) {
    need(n);
    const uint8_t* r = p_ + pos_;
    pos_ += n;
    return r;
  }
  // 读取 u32 长度前缀的原始字节串(允许含 NUL/非法 UTF-8)。
  std::string lstr() {
    uint32_t len = u32();
    const uint8_t* r = raw(len);
    return std::string(reinterpret_cast<const char*>(r), len);
  }
  void skip(size_t n) { raw(n); }

 private:
  void need(size_t n) {
    if (n > remaining()) {
      throw RpackError(overflow_,
                       "索引/数据在偏移 " + std::to_string(pos_) +
                           " 处越界(需要 " + std::to_string(n) +
                           " 字节, 剩余 " + std::to_string(remaining()) + ")");
    }
  }
  const uint8_t* p_;
  size_t n_;
  size_t pos_;
  Err overflow_;
};

}  // namespace rpack::codec
