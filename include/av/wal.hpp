#pragma once

#include <cstdint>
#include <optional>
#include <string>

#include "av/codec.hpp"

namespace av {

// Append-only checksummed commit log.
//
// Frame layout (all integers little-endian):
//   u32 payloadLen; u32 crc32(type + payload); u8 type; payload[payloadLen]
// payload (COMMIT and CHECKPOINT share it):
//   u64 releaseId; u64 parentId; u64 createdAtMs; u32 opCount; str manifestFileName
//
// A crash mid-append leaves a torn tail: recovery stops at the first invalid
// frame and truncates the file there, so the last durable frame is the head.
class Wal {
public:
  static constexpr uint8_t kCommit = 1;
  static constexpr uint8_t kCheckpoint = 2;
  static constexpr uint32_t kMaxFramePayload = 1u << 24;  // 16 MiB sanity bound

  struct Record {
    uint8_t type = kCommit;
    uint64_t id = 0;
    uint64_t parentId = 0;
    uint64_t createdAtMs = 0;
    uint32_t opCount = 0;
    std::string manifestFile;
  };

  explicit Wal(std::string path);
  ~Wal();

  // Append a COMMIT frame for `m`, flush and fsync. Honors AV_CRASH_STAGE.
  void appendCommit(const Manifest& m);

  // Atomically replace the log with a single CHECKPOINT frame at `rec`.
  void writeCheckpoint(const Record& rec);

  // Parse the log, truncate any torn/corrupt tail, return the last head record.
  std::optional<Record> recover();

  std::optional<Record> head() const { return head_; }
  uint64_t sizeBytes() const;
  const std::string& path() const { return path_; }

  static std::string encodeFrame(const Record& rec, uint8_t type);

private:
  std::string path_;
  int fd_ = -1;
  std::optional<Record> head_;

  void openAppend();
  void appendFrame(const std::string& frame);  // write-all + fsync
};

}  // namespace av
