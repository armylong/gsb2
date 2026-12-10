// Streaming atomic file writer for the checkpoint.  Writes to "<path>.tmp",
// fsyncs, then renames; a crash leaves either the old file or the new one,
// never a mixture.
#pragma once

#include "codec.h"

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

namespace calibdb::io {

class AtomicWriter {
 public:
  AtomicWriter(const std::string& path, const std::string& tmp_path);
  ~AtomicWriter();
  AtomicWriter(const AtomicWriter&) = delete;
  AtomicWriter& operator=(const AtomicWriter&) = delete;

  void write(const void* data, std::size_t n);
  void put_u8(std::uint8_t v) { write(&v, 1); }
  void put_u32(std::uint32_t v);
  void put_u64(std::uint64_t v);
  void put_i64(std::int64_t v);
  std::uint64_t count() const { return count_; }
  // CRC-32 of every byte written so far.
  std::uint32_t content_crc() const;

  // fsync + rename + fsync(dir).
  void commit();

 private:
  std::string path_;
  std::string tmp_path_;
  std::FILE* f_ = nullptr;
  std::uint64_t count_ = 0;
  std::uint32_t crc_ = 0xFFFFFFFFu;
};

// Buffered sequential reader for the checkpoint.
class CheckpointReader {
 public:
  explicit CheckpointReader(const std::string& path);
  ~CheckpointReader();
  CheckpointReader(const CheckpointReader&) = delete;
  CheckpointReader& operator=(const CheckpointReader&) = delete;

  bool read(void* dst, std::size_t n);
  bool u8(std::uint8_t& out);
  bool u32(std::uint32_t& out);
  bool u64(std::uint64_t& out);
  bool i64(std::int64_t& out);
  bool at_end() const { return offset_ >= size_; }
  std::uint64_t offset() const { return offset_; }
  std::uint64_t size() const { return size_; }
  // Re-read the whole file from the start (used for the CRC pass).
  void rewind();
  // Random access, without disturbing the sequential position.
  bool read_at(std::uint64_t off, void* dst, std::size_t n) const;

 private:
  std::FILE* f_ = nullptr;
  std::uint64_t offset_ = 0;
  std::uint64_t size_ = 0;
};

// CRC-32 over the next `n` bytes of the file, without consuming the stream.
std::uint32_t crc_range(const std::string& path, std::uint64_t offset,
                        std::uint64_t n);

}  // namespace calibdb::io
