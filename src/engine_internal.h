// 引擎内部共享定义：段句柄、快照钉、Store::Impl 与跨编译单元的内部方法。
#pragma once

#include <atomic>
#include <memory>
#include <shared_mutex>
#include <unordered_map>
#include <vector>

#include "lathebatch/lathebatch.h"
#include "codec.h"
#include "common.h"
#include "manifest.h"
#include "segment.h"
#include "wal.h"

namespace lathebatch::detail {

constexpr const char* kWalFile = "wal.log";
constexpr const char* kLockFile = "LOCK";
constexpr const char* kSegmentsDir = "segments";

std::string segments_dir(const std::string& dir);
std::string segment_path(const std::string& dir, uint64_t id);
std::string segment_tmp_path(const std::string& dir, uint64_t id);
std::string segment_filename(uint64_t id);

// 一个已打开索引的段（文件不可变）。
struct SegmentHandle {
  uint64_t id = 0;
  std::string path;
  uint64_t bytes = 0;
  std::vector<IndexEntry> entries;
  std::unordered_map<std::string, size_t> pos;

  static std::shared_ptr<SegmentHandle> open(uint64_t id, const std::string& path);
  const IndexEntry* find(const std::string& key) const;
  std::vector<uint8_t> read_envelope(const IndexEntry& e) const;
  std::vector<Record> scan_records() const;
};

// 某一时刻的段文件集 + 全量键索引。快照持有 shared_ptr<Version>，
// 因此压缩切换清单后旧段文件仍被钉住（SegmentHandle 也被 Version 持有）。
struct Version {
  std::vector<std::shared_ptr<SegmentHandle>> segments;
  std::unordered_map<std::string, const IndexEntry*> index;

  const IndexEntry* lookup(const std::string& key) const;
  // 按索引项回读记录信封。
  std::vector<uint8_t> read_envelope(const IndexEntry& e) const;
};

std::shared_ptr<Version> build_version(const ManifestData& manifest, const std::string& dir);

// Snapshot 内部钉对象（公共 Snapshot 以 shared_ptr<void> 持有它）。
struct SnapshotPin {
  uint64_t seq = 0;
  std::shared_ptr<Version> version;
  std::shared_ptr<std::atomic<int64_t>> counter;
  Store::Impl* engine = nullptr;
  ~SnapshotPin();
};

// 从一条已解码记录同步目录（调用方持有 catalog_mu 唯一锁或恢复单线程）。
void apply_record_to_catalog(Store::Impl& impl, const Record& rec);

// 读取一条记录信封：先内存表，再指定 Version（可为当前）的段索引。
// 返回 false 表示不存在。
bool read_envelope_through(const Store::Impl& impl, const std::shared_ptr<Version>& version,
                           const std::string& key, std::vector<uint8_t>& out);

// 由记录构造段索引元数据。
std::vector<uint8_t> index_meta_for_record(const Record& rec);

}  // namespace lathebatch::detail

// Store::Impl 定义（公共头里只有不完整声明）。
namespace lathebatch {
class Store::Impl {
 public:
  Options opts;
  std::string dir;
  std::unique_ptr<detail::FileLock> lock;
  std::unique_ptr<detail::WalWriter> wal;
  detail::ManifestData manifest;
  std::shared_ptr<detail::Version> version;

  mutable std::mutex commit_mu;                // 串行化提交序号/WAL/检查点
  mutable std::shared_mutex catalog_mu;  // 保护下面的目录与 mem

  // 内存表：key -> 记录信封字节（提交后、落段前的最新数据）。
  std::unordered_map<std::string, std::vector<uint8_t>> mem;
  std::unordered_map<std::string, detail::SignoffMeta> signoffs;
  std::vector<detail::SignoffMeta> signoff_order;
  std::unordered_map<std::string, std::vector<std::string>> part_signoffs;
  std::unordered_map<std::string, detail::VersionMeta> versions;
  std::unordered_map<std::string, detail::ReportMeta> reports;
  std::unordered_map<std::string, detail::WindowMeta> windows;

  std::atomic<uint64_t> last_seq{0};
  std::shared_ptr<std::atomic<int64_t>> snap_counter =
      std::make_shared<std::atomic<int64_t>>(0);

  // 旧版本集合的弱引用：快照/在途读者持有强引用期间，其段文件不得回收。
  std::mutex legacy_mu;
  std::vector<std::weak_ptr<detail::Version>> legacy_versions;
  void publish_version_locked(std::shared_ptr<detail::Version> next,
                             const std::vector<std::string>& erase_mem_keys = {});
  void reclaim_legacy();

  // ---- 生命周期 / 恢复 ----
  explicit Impl(Options options);
  void recover();
  void open_wal();

  // ---- 提交（调用方持 commit_mu） ----
  // 把若干记录作为一个事务写入 WAL 并应用目录；分配并返回 seq。
  uint64_t commit_txn_locked(std::vector<detail::Record> records, int64_t ts_ms = 0);
  // 记录已带好相同 seq（载荷内嵌序号时使用），直接追加并应用。
  uint64_t commit_prepared_locked(std::vector<detail::Record> records, int64_t ts_ms = 0);
  // 提交后若 mem 超阈值则落段（调用方持 commit_mu）。
  void maybe_flush_locked();
  void flush_locked();
  void compact_locked();

  // ---- 读 ----
  std::shared_ptr<detail::Version> current_version() const {
    std::shared_lock<std::shared_mutex> lk(catalog_mu);
    return version;
  }
  std::optional<MeasurementVersion> get_version_via(const std::string& id,
                                                     const std::shared_ptr<detail::Version>& v) const;
  std::optional<Signoff> get_signoff_via(const std::string& no,
                                          const std::shared_ptr<detail::Version>& v) const;
  Report build_report(const std::string& no, const std::shared_ptr<detail::Version>& v) const;

  Snapshot make_snapshot() const;
  VerifyResult verify() const;
  StoreStats stats() const;

  // 崩溃钩子触发点（compaction 内部调用）。
  void fire_hook(int point) const;
};
}  // namespace lathebatch
