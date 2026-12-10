#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "av/types.hpp"

namespace av {

// Little-endian byte writer for the on-disk manifest / WAL payload formats.
class ByteWriter {
public:
  void u8(uint8_t v) { buf_.push_back(static_cast<char>(v)); }
  void u16(uint16_t v);
  void u32(uint32_t v);
  void u64(uint64_t v);
  void raw(const void* p, size_t n) { buf_.append(static_cast<const char*>(p), n); }
  void str(const std::string& s) { u32(static_cast<uint32_t>(s.size())); buf_ += s; }
  const std::string& data() const { return buf_; }
  std::string take() { return std::move(buf_); }

private:
  std::string buf_;
};

// Bounds-checked little-endian reader. A failed read marks the reader invalid;
// callers check ok() after decoding.
class ByteReader {
public:
  explicit ByteReader(const std::string& bytes) : b_(bytes) {}
  bool ok() const { return ok_; }
  bool eof() const { return pos_ >= b_.size(); }
  size_t remaining() const { return b_.size() - pos_; }
  uint8_t u8();
  uint16_t u16();
  uint32_t u32();
  uint64_t u64();
  std::string str();

private:
  const std::string& b_;
  size_t pos_ = 0;
  bool ok_ = true;
};

std::string toHex(const uint8_t* p, size_t n);
std::string fromHex(const std::string& hex);  // returns raw bytes; empty on bad input

// Validate a logical asset name. Names are byte-wise keys (UTF-8), not FS paths.
void validateName(const std::string& name);

// An immutable, sorted snapshot of one release: the complete name -> blob table
// plus the change set that produced it. Shared via shared_ptr by Snapshots.
struct Manifest {
  uint64_t id = 0;
  uint64_t parentId = 0;
  uint64_t createdAtMs = 0;
  std::vector<Op> ops;          // the batch that created this release
  std::vector<Entry> entries;   // sorted by name (byte-wise)

  const Entry* find(std::string_view name) const;
  // Prefix pagination with an opaque hex cursor (exclusive last name).
  Page prefixPage(std::string_view prefix, const std::string& cursor, size_t limit) const;

  std::string encode() const;
  static std::shared_ptr<Manifest> decode(const std::string& bytes);  // throws Error(Corrupt)
};

std::string releaseFileName(uint64_t id);   // 000...001.manifest
std::string releasePath(const std::string& root, uint64_t id);
uint64_t parseReleaseFileName(const std::string& fileName);  // 0 if not a release file

// Apply a batch of ops to `parent` and build the new manifest. Pure: no I/O.
// Resolves Put blob ids via Sha256; throws Error(Invalid) on bad batch.
std::shared_ptr<Manifest> buildRelease(const Manifest& parent,
                                      const std::vector<Op>& inputOps,
                                      uint64_t newId, uint64_t createdAtMs);

}  // namespace av
