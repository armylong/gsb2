#include "codec.h"

namespace calibdb::codec {
namespace {

void append_le32(std::uint32_t& acc, std::uint8_t byte) {
  acc ^= byte;
  for (int i = 0; i < 8; ++i) {
    acc = (acc >> 1) ^ (0xEDB88320u & (0u - (acc & 1u)));
  }
}

}  // namespace

void put_u8(std::vector<std::uint8_t>& b, std::uint8_t v) { b.push_back(v); }

void put_u32(std::vector<std::uint8_t>& b, std::uint32_t v) {
  for (int i = 0; i < 4; ++i) b.push_back(static_cast<std::uint8_t>(v >> (8 * i)));
}

void put_u64(std::vector<std::uint8_t>& b, std::uint64_t v) {
  for (int i = 0; i < 8; ++i) b.push_back(static_cast<std::uint8_t>(v >> (8 * i)));
}

void put_i64(std::vector<std::uint8_t>& b, std::int64_t v) {
  put_u64(b, static_cast<std::uint64_t>(v));
}

bool Reader::u8(std::uint8_t& out) {
  if (remaining() < 1) return false;
  out = data_[pos_++];
  return true;
}

bool Reader::u32(std::uint32_t& out) {
  if (remaining() < 4) return false;
  std::uint32_t v = 0;
  for (int i = 0; i < 4; ++i) v |= static_cast<std::uint32_t>(data_[pos_ + i]) << (8 * i);
  pos_ += 4;
  out = v;
  return true;
}

bool Reader::u64(std::uint64_t& out) {
  if (remaining() < 8) return false;
  std::uint64_t v = 0;
  for (int i = 0; i < 8; ++i) v |= static_cast<std::uint64_t>(data_[pos_ + i]) << (8 * i);
  pos_ += 8;
  out = v;
  return true;
}

bool Reader::i64(std::int64_t& out) {
  std::uint64_t v = 0;
  if (!u64(v)) return false;
  out = static_cast<std::int64_t>(v);
  return true;
}

std::uint32_t crc32(const void* data, std::size_t n) {
  return crc32_final(crc32_update(kCrcInit, data, n));
}

std::uint32_t crc32(const std::vector<std::uint8_t>& v) {
  return crc32(v.data(), v.size());
}

std::uint32_t crc32_update(std::uint32_t acc, const void* data, std::size_t n) {
  const std::uint8_t* p = static_cast<const std::uint8_t*>(data);
  for (std::size_t i = 0; i < n; ++i) append_le32(acc, p[i]);
  return acc;
}

}  // namespace calibdb::codec
