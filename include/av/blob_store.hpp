#pragma once

#include <cstdint>
#include <memory>
#include <set>
#include <string>

#include "av/types.hpp"

namespace av {

// Sequential/streaming reader for one immutable blob. Keeps the fd open so a
// long render read stays valid even if maintenance unlinks the directory entry
// (POSIX keeps the inode alive until the fd closes).
class BlobReader {
public:
  explicit BlobReader(int fd, uint64_t size);
  ~BlobReader();
  BlobReader(const BlobReader&) = delete;
  BlobReader& operator=(const BlobReader&) = delete;

  uint64_t size() const { return size_; }
  size_t read(void* buf, size_t n);  // returns 0 at EOF
  std::string readAll();

private:
  int fd_;
  uint64_t size_;
  uint64_t pos_ = 0;
};

class BlobStore {
public:
  explicit BlobStore(std::string blobRoot);

  const std::string& root() const { return root_; }
  static std::string shardOf(const BlobId& id);  // first two hex chars
  std::string pathFor(const BlobId& id) const;
  bool exists(const BlobId& id) const;

  // Hash content, stage via temp file + fsync + atomic rename. Returns the id.
  // If the final blob already exists it is reused (content-addressed dedup).
  BlobId put(const std::string& content);

  std::string readAll(const BlobId& id) const;
  std::unique_ptr<BlobReader> open(const BlobId& id) const;
  uint64_t sizeOf(const BlobId& id) const;

  // Delete every final blob whose id is not in `reachable`. Removes staging
  // leftovers too. Updates the report counters / freed bytes.
  void sweep(const std::set<BlobId>& reachable, GcReport& rep);

private:
  std::string root_;
};

}  // namespace av
