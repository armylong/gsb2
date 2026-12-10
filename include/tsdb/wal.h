// wal.h — append-only write-ahead log in the store directory.
#pragma once

#include "tsdb/internal.h"

#include <string>
#include <utility>
#include <vector>

namespace tsdb::detail {

constexpr uint32_t kWalFrameMagic = 0x524D5246;  // "FRMR"

// Frames: [magic u32][len u32][crc u32][payload len bytes]. Replay stops at
// the first incomplete or invalid frame, which yields a durable prefix.
class Wal {
 public:
  Wal(std::string dir, bool sync, bool verify)
      : dir_(std::move(dir)), sync_(sync), verify_(verify) {}
  ~Wal();
  Wal(const Wal&) = delete;
  Wal& operator=(const Wal&) = delete;

  bool Open(uint64_t start_lsn, CrashHooks* hooks, std::string* err);
  bool Append(const std::vector<Rec>& recs, std::string* err);
  void Close();
  uint64_t size() const { return size_; }
  uint64_t start_lsn() const { return start_lsn_; }
  const std::string& path() const { return path_; }

 private:
  std::string dir_;
  bool sync_ = true;
  bool verify_ = true;
  std::string path_;
  int fd_ = -1;
  uint64_t size_ = 0;
  uint64_t start_lsn_ = 0;
  void RollBack(uint64_t old_size);
  CrashHooks* hooks_ = nullptr;
};

struct WalReplay {
  std::vector<Rec> records;  // lsn ascending, only lsn > skip_leq
  uint64_t max_lsn = 0;      // max lsn seen at all (including skipped)
  uint64_t files = 0;
  uint64_t good_frames = 0;
  // Benign torn tails: an incomplete final frame, normal after a crash. The
  // file's good prefix is used and the file may be discarded.
  std::vector<std::string> torn;
  // Fatal corruption: a complete frame failed its CRC, or the frame stream is
  // malformed before EOF. Silently truncating here could drop acknowledged
  // writes, so recovery must refuse to open.
  std::vector<std::string> corrupt;
};

// Reads every WAL file sorted by start lsn. Records are applied in lsn order;
// a file that ends mid-frame is truncated logically at the last good frame.
WalReplay ReplayWal(const std::string& wal_dir, uint64_t skip_leq);

// Deletes WAL files whose entire record range is covered by `min_floor`, i.e.
// whose immediate successor starts at or below the floor. The newest file is
// never removed. Returns paths removed.
std::vector<std::string> CollectWalGarbage(const std::string& wal_dir,
                                           uint64_t min_floor,
                                           const std::string& keep_path);

}  // namespace tsdb::detail
