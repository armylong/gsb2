#include "engine_internal.h"

#include <unistd.h>

#include <cerrno>
#include <cstdio>
#include <set>

#include "test_hooks.h"

namespace lathebatch {

void Store::Impl::fire_hook(int point) const {
  if (test::crash_hook().load() == point) {
    // 模拟保存与压缩交错时的意外关闭：不析构、不清理，直接终止进程。
    std::fflush(nullptr);
    ::_exit(137);
  }
}

void Store::Impl::publish_version_locked(std::shared_ptr<detail::Version> next,
                                        const std::vector<std::string>& erase_mem_keys) {
  auto old = version;
  {
    std::unique_lock<std::shared_mutex> lk(catalog_mu);
    version = std::move(next);
    // 新段集已可见后才删除对应内存表键：读者要么在 mem 命中，要么在新 Version 命中，
    // 不会出现“mem 已清空、新段未发布”的空窗。
    for (const std::string& k : erase_mem_keys) mem.erase(k);
  }
  if (old) {
    std::lock_guard<std::mutex> lk(legacy_mu);
    legacy_versions.push_back(old);  // 隐式转 weak；快照/在途读者可能仍持有 old
  }
  reclaim_legacy();
}

void Store::Impl::reclaim_legacy() {
  // 1) 收集所有仍存活的旧 Version（快照、在途读者的强引用会让 weak.lock 成功）。
  std::set<uint64_t> pinned_ids;
  {
    std::lock_guard<std::mutex> lk(legacy_mu);
    for (auto it = legacy_versions.begin(); it != legacy_versions.end();) {
      if (auto v = it->lock()) {
        for (const auto& seg : v->segments) pinned_ids.insert(seg->id);
        ++it;
      } else {
        it = legacy_versions.erase(it);  // 已无强引用
      }
    }
  }
  {
    std::shared_lock<std::shared_mutex> lk(catalog_mu);
    if (version)
      for (const auto& seg : version->segments) pinned_ids.insert(seg->id);
  }
  std::set<uint64_t> live_ids;
  for (const auto& s : manifest.segments) live_ids.insert(s.id);

  // 2) 扫描 segments 目录：不在当前清单、也不被任何存活 Version 引用的段才可删除。
  bool removed_any = false;
  for (const std::string& name : detail::list_dir(detail::segments_dir(dir))) {
    if (name.size() < 9 || name.compare(0, 4, "seg-") != 0 ||
        name.compare(name.size() - 4, 4, ".sst") != 0)
      continue;
    uint64_t id = 0;
    try {
      id = std::stoull(name.substr(4, name.size() - 8));
    } catch (...) {
      continue;
    }
    if (live_ids.count(id) || pinned_ids.count(id)) continue;
    std::string path = detail::join_path(detail::segments_dir(dir), name);
    if (::unlink(path.c_str()) == 0) removed_any = true;
    else if (errno != ENOENT) {
      // 回收失败不影响正确性：下次开库的孤儿 GC 会清理。
    }
  }
  if (removed_any) detail::fsync_dir(detail::segments_dir(dir));
}

namespace {

void rename_segment_into_place(const std::string& tmp_path, const std::string& final_path) {
  if (::rename(tmp_path.c_str(), final_path.c_str()) != 0) {
    throw StoreError(ErrorCode::Io,
                     "段文件 rename 失败: " + tmp_path + " -> " + final_path + ": " +
                         std::strerror(errno));
  }
  size_t slash = final_path.find_last_of('/');
  std::string parent = (slash == std::string::npos) ? std::string(".")
                                                     : final_path.substr(0, slash);
  detail::fsync_dir(parent);
}

// 把一组记录写成一个新段并原子接入清单；返回新段信息与新版本。
struct WrittenSegment {
  detail::SegmentInfo info;
  std::shared_ptr<detail::Version> version;
};

WrittenSegment write_and_publish(Store::Impl& impl,
                                 std::vector<detail::Record> records_sorted,
                                 bool replace_all,
                                 const std::vector<std::string>& erase_mem_keys) {
  uint64_t sid = impl.manifest.next_segment_id++;
  std::string rel = detail::join_path(detail::kSegmentsDir, detail::segment_filename(sid));
  std::string final_path = detail::join_path(impl.dir, rel);
  std::string tmp_path = detail::segment_tmp_path(impl.dir, sid);

  uint64_t min_seq = UINT64_MAX;
  uint64_t max_seq = 0;
  {
    detail::SegmentWriter writer(tmp_path, impl.opts.block_target_bytes);
    for (const detail::Record& rec : records_sorted) {
      std::vector<uint8_t> meta = detail::index_meta_for_record(rec);
      writer.add_record(rec, meta);
      min_seq = std::min(min_seq, rec.seq);
      max_seq = std::max(max_seq, rec.seq);
    }
    uint64_t bytes = writer.finish();
    if (records_sorted.empty()) min_seq = 0;
    rename_segment_into_place(tmp_path, final_path);
    impl.fire_hook(static_cast<int>(lathebatch::test::CrashPoint::AfterSegmentRename));

    detail::ManifestData nm = impl.manifest;
    detail::SegmentInfo si;
    si.id = sid;
    si.file = rel;
    si.min_seq = min_seq;
    si.max_seq = max_seq;
    si.record_count = records_sorted.size();
    si.bytes = bytes;
    if (replace_all) {
      nm.segments.clear();
      nm.segments.push_back(si);
    } else {
      nm.segments.push_back(si);
    }
    nm.next_segment_id = impl.manifest.next_segment_id;
    nm.last_durable_seq = impl.last_seq;
    detail::save_manifest_atomic(impl.dir, nm);
    impl.fire_hook(static_cast<int>(lathebatch::test::CrashPoint::AfterManifestCommit));

    impl.wal->truncate_all();

    auto nv = detail::build_version(nm, impl.dir);

    impl.manifest = std::move(nm);
    impl.publish_version_locked(nv, erase_mem_keys);
    return {si, nv};
  }
}

}  // namespace

void Store::Impl::flush_locked() {
  std::vector<detail::Record> recs;
  std::vector<std::string> keys;
  {
    std::unique_lock<std::shared_mutex> lk(catalog_mu);
    if (mem.empty()) return;
    recs.reserve(mem.size());
    keys.reserve(mem.size());
    // 只复制解码，不清空 mem；键在新 Version 发布的同一把锁内删除（消除读空窗）。
    for (auto& [key, env] : mem) {
      detail::Record rec;
      if (!detail::decode_record_bytes(env, rec))
        throw StoreError(ErrorCode::Corruption, "内存表记录信封损坏: " + key);
      recs.push_back(std::move(rec));
      keys.push_back(key);
    }
  }
  std::sort(recs.begin(), recs.end(),
            [](const detail::Record& a, const detail::Record& b) { return a.key < b.key; });
  // 追加新段（不替换旧段）。
  write_and_publish(*this, std::move(recs), /*replace_all=*/false, keys);
}

void Store::Impl::compact_locked() {
  // 先把内存表落段，保证所有已提交记录都已进入不可变段。
  flush_locked();

  // 收集当前段集里的全部记录，按键去重（崩溃恢复可能让同一键在多段出现）。
  std::unordered_map<std::string, detail::Record> merged;
  if (version) {
    for (const auto& seg : version->segments) {
      std::vector<detail::Record> recs = seg->scan_records();  // 每块只解压一次
      for (detail::Record& rec : recs) {
        auto it = merged.find(rec.key);
        if (it == merged.end()) merged.emplace(rec.key, std::move(rec));
        else if (rec.seq > it->second.seq) it->second = std::move(rec);
      }
    }
  }
  if (merged.empty()) return;  // 空库无需压缩

  std::vector<detail::Record> recs;
  recs.reserve(merged.size());
  for (auto& [k, r] : merged) recs.push_back(std::move(r));
  std::sort(recs.begin(), recs.end(),
            [](const detail::Record& a, const detail::Record& b) { return a.key < b.key; });

  // 全量合并为一个压缩段，替换整个段集。
  write_and_publish(*this, std::move(recs), /*replace_all=*/true, {});
}

}  // namespace lathebatch
