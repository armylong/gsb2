// Byte-level helpers shared by the WAL and the checkpoint snapshot.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace calibdb::codec {

void put_u8(std::vector<std::uint8_t>& b, std::uint8_t v);
void put_u32(std::vector<std::uint8_t>& b, std::uint32_t v);
void put_u64(std::vector<std::uint8_t>& b, std::uint64_t v);
void put_i64(std::vector<std::uint8_t>& b, std::int64_t v);

// Reader over a byte span.  All getters return false (and leave the reader
// unchanged) when the span is exhausted.
class Reader {
 public:
  Reader(const std::uint8_t* data, std::size_t size)
      : data_(data), size_(size) {}
  explicit Reader(const std::vector<std::uint8_t>& v)
      : Reader(v.data(), v.size()) {}

  bool u8(std::uint8_t& out);
  bool u32(std::uint32_t& out);
  bool u64(std::uint64_t& out);
  bool i64(std::int64_t& out);

  std::size_t remaining() const { return size_ - pos_; }
  bool at_end() const { return pos_ == size_; }

 private:
  const std::uint8_t* data_;
  std::size_t size_;
  std::size_t pos_ = 0;
};

std::uint32_t crc32(const void* data, std::size_t n);
std::uint32_t crc32(const std::vector<std::uint8_t>& v);

// Streaming CRC-32 (IEEE); use update over successive chunks then final().
constexpr std::uint32_t kCrcInit = 0xFFFFFFFFu;
std::uint32_t crc32_update(std::uint32_t acc, const void* data, std::size_t n);
inline std::uint32_t crc32_final(std::uint32_t acc) { return acc ^ 0xFFFFFFFFu; }

}  // namespace calibdb::codec
