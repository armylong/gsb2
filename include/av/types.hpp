#pragma once

#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

namespace av {

// Error codes carried by av::Error so callers (CLI / verifier) can distinguish
// "not found" from corruption or I/O failure.
enum class ErrCode {
  Io = 1,
  Invalid = 2,
  NotFound = 3,
  Corrupt = 4,
  Locked = 5,
};

class Error : public std::runtime_error {
public:
  Error(ErrCode code, const std::string& msg)
      : std::runtime_error(msg), code_(code) {}
  ErrCode code() const { return code_; }

private:
  ErrCode code_;
};

// Content-addressed blob id: 64 lowercase hex chars of SHA-256(bytes).
using BlobId = std::string;

struct Entry {
  std::string name;
  BlobId blob;
  uint64_t size = 0;
};

enum class OpType : uint8_t {
  Put = 1,      // add or replace the bytes at `name`
  Rename = 2,   // move `name` to `newName` (same bytes)
  Delete = 3,  // remove `name`
};

struct Op {
  OpType type = OpType::Put;
  std::string name;     // Put: target name; Rename: source; Delete: target
  std::string newName;  // Rename destination
  std::string content;  // Put: raw bytes (not persisted into the manifest)
  BlobId blob;          // Put: resolved content id (filled by the store)
  uint64_t size = 0;    // Put: resolved byte length
};

inline Op makePut(std::string name, std::string content) {
  Op op;
  op.type = OpType::Put;
  op.name = std::move(name);
  op.content = std::move(content);
  return op;
}

inline Op makeRename(std::string from, std::string to) {
  Op op;
  op.type = OpType::Rename;
  op.name = std::move(from);
  op.newName = std::move(to);
  return op;
}

inline Op makeDelete(std::string name) {
  Op op;
  op.type = OpType::Delete;
  op.name = std::move(name);
  return op;
}

struct Page {
  std::vector<Entry> items;
  std::string nextCursor;  // non-empty iff hasMore
  bool hasMore = false;
};

struct GcOptions {
  uint64_t keepRecent = 8;      // always retain the newest N releases
  uint64_t pinTtlMs = 15000;    // pin files whose mtime is older are considered dead
};

struct GcReport {
  uint64_t headId = 0;
  std::vector<uint64_t> retainedReleases;
  uint64_t manifestsRemoved = 0;
  uint64_t blobFilesRemoved = 0;
  uint64_t stalePinsRemoved = 0;
  uint64_t tempFilesRemoved = 0;
  uint64_t bytesFreedLogical = 0;     // sum of apparent sizes of unlinked files
  uint64_t bytesFreedAllocated = 0;   // sum of on-disk blocks of unlinked files
  uint64_t diskBeforeAllocated = 0;
  uint64_t diskAfterAllocated = 0;
  uint64_t retainedContentLogical = 0;   // unique reachable blob bytes
  uint64_t retainedContentAllocated = 0; // unique reachable blob blocks
};

struct DiskUsage {
  uint64_t logicalBytes = 0;
  uint64_t allocatedBytes = 0;
  uint64_t fileCount = 0;
};

// Deterministic crash injection used by the crash verification harness and the
// crash CLI script. Activated through the AV_CRASH_STAGE environment variable.
// Stages: after_blob | after_manifest | after_wal | after_compact | torn_wal.
namespace crash {
bool active(const char* stage);
[[noreturn]] void die();
void maybe(const char* stage);  // kill(SIGKILL) if AV_CRASH_STAGE == stage
}  // namespace crash

uint64_t nowMillis();

}  // namespace av
