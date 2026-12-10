// internal.h — private formats and helpers. Not a public API.
#pragma once

#include "tsdb/tsdb.h"

#include <map>
#include <string>
#include <utility>
#include <vector>

namespace tsdb::detail {

constexpr uint32_t kSegMagic = 0x52545353;     // "SSTR"
constexpr uint32_t kSegEndMagic = 0x444E5353;  // "SSND"
constexpr uint32_t kSegVersion = 1;
constexpr uint32_t kIdxMagic = 0x58444954;     // "TIDX"
constexpr uint32_t kIdxEndMagic = 0x58444945;  // "XIDE"
constexpr uint32_t kIdxVersion = 1;
constexpr uint32_t kManMagic = 0x4E414D54;     // "TMAN"
constexpr uint32_t kManVersion = 1;
constexpr uint32_t kWalMagic = 0x4C415754;     // "TWAL"
constexpr uint32_t kWalVersion = 1;
constexpr size_t kSegHeaderBytes = 52;
constexpr size_t kSegHeaderCrcAt = 48;  // crc covers bytes [0, 48)
constexpr size_t kIdxHeaderBytes = 32;
constexpr size_t kIdxHeaderCrcAt = 28;
constexpr size_t kManHeaderBytes = 48;
constexpr size_t kManTailBytes = 24;
constexpr size_t kWalHeaderBytes = 32;
constexpr size_t kWalRecHeaderBytes = 12;      // magic, len, crc

// Total order for tables and streaming merges:
// (series asc, ts asc), point before tombstone at equal keys, lsn asc last.
struct RecLess {
  bool operator()(const Rec& a, const Rec& b) const;
};
bool RecEqual(const Rec& a, const Rec& b);

// Global merge: sorts `records` by RecLess, folds equal keys and range
// tombstones, discards points hidden by a tombstone with a larger lsn, and
// omits tombstones with lsn <= drop_below (the caller proved nothing outside
// this merge can still be hidden by them). Result is sorted by RecLess.
std::vector<Rec> MergeRecords(std::vector<Rec> records, uint64_t drop_below);

struct SegmentInfo {
  int level = 0;
  std::string id;    // hex id; data <id>.sst, index <id>.idx
  uint64_t min_lsn = 0;
  uint64_t max_lsn = 0;
  uint64_t size = 0;
  uint64_t n_recs = 0;
  std::string min_series;
  std::string max_series;
};

struct Manifest {
  uint64_t generation = 0;
  // All records with lsn <= wal_floor are represented by `segments`; recovery
  // replays only WAL records above it.
  uint64_t wal_floor = 0;
  // Highest LSN assigned when this manifest was published (bounds next LSN).
  uint64_t last_lsn = 0;
  // Monotone audit: tombstones with lsn <= this were legally discarded.
  uint64_t tombstone_horizon = 0;
  std::vector<SegmentInfo> segments;
};

std::string EncodeManifest(const Manifest& m);
bool DecodeManifest(const std::string& data, Manifest* out, std::string* err);

std::string EncodeSegment(const std::vector<Rec>& recs, uint64_t min_lsn,
                          uint64_t max_lsn);
bool DecodeSegment(const std::string& data, std::vector<Rec>* recs,
                   uint64_t* min_lsn, uint64_t* max_lsn, uint64_t* n_recs,
                   std::string* err);

struct IndexEntry {
  std::string series;
  uint64_t ordinal = 0;
};
std::string EncodeIndex(const std::vector<Rec>& recs,
                        std::vector<IndexEntry>* entries_out);
bool DecodeIndex(const std::string& data, std::vector<IndexEntry>* out,
                 std::string* err);

namespace fs {
bool WriteAll(int fd, const void* buf, size_t len);
bool PReadAll(int fd, void* buf, size_t len, off_t off);
bool FsyncDir(const std::string& dir);
bool Mkdirs(const std::string& path, std::string* err);
bool Remove(const std::string& path);
bool Rename(const std::string& from, const std::string& to);
bool Exists(const std::string& path);
uint64_t Size(const std::string& path);
bool List(const std::string& dir, std::vector<std::string>* out);
bool ReadAll(const std::string& path, std::string* out);
std::vector<std::string> SplitSuffix(const std::vector<std::string>& names,
                                     const std::string& suffix);
std::vector<std::string> SplitPrefix(const std::vector<std::string>& names,
                                     const std::string& prefix);
uint64_t NowNs();
}  // namespace fs

// Writes `data` chunk-wise to `tmp_path` then renames to `final_path`.
// before_write(path, offset, chunk) may edit the chunk and returns the byte
// count to actually write; negative means "crash now", leaving the temp file
// torn at `offset`. after_sync(path) may truncate the final file. Returns
// false on a simulated crash or I/O error. Callers verify by reading back.
bool PersistFile(const std::string& final_path, const std::string& tmp_path,
                 const std::string& data, bool sync, const CrashHooks& hooks,
                 std::string* err);

// Segment id -> basenames.
std::string SegDataName(const std::string& id);
std::string SegIndexName(const std::string& id);
std::string ManifestName(uint64_t gen);
uint64_t ManifestGenFromName(const std::string& name);  // 0 if not a manifest

// Write/verify both data and index. On success the files at their final names
// are reads-verified; on failure (including injected corruption) they are
// left behind and must be treated as an aborted publish.
bool WriteSegmentFiles(const std::string& seg_dir, const std::string& id,
                       const std::vector<Rec>& recs, uint64_t min_lsn,
                       uint64_t max_lsn, bool sync, const CrashHooks& hooks,
                       uint64_t* size_out, std::string* err);
bool ReadSegmentFiles(const std::string& seg_dir, const std::string& id,
                      std::vector<Rec>* recs, uint64_t* min_lsn,
                      uint64_t* max_lsn, std::string* err);
// Ensures <id>.idx exists and matches the data; rebuilds it otherwise.
bool EnsureIndexFile(const std::string& seg_dir, const std::string& id,
                     const std::vector<Rec>& recs, bool sync,
                     const CrashHooks& hooks, std::string* err);

bool WriteManifestFile(const std::string& meta_dir, const Manifest& m,
                       bool sync, const CrashHooks& hooks, std::string* err);
struct VerifiedManifest {
  bool ok = false;
  Manifest manifest;
  std::string error;
};
VerifiedManifest ReadVerifiedManifest(const std::string& path);

std::string NewId(uint64_t seq);

}  // namespace tsdb::detail
