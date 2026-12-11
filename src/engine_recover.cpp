#include "engine_internal.h"

#include <algorithm>

namespace lathebatch::detail {

// 把段索引中的轻量元数据装入目录（不解压数据块）。
static void apply_index_entry(Store::Impl& impl, const IndexEntry& e) {
  switch (e.kind) {
    case kRecVersion: {
      VersionMeta m;
      if (!decode_version_meta(e.meta.data(), e.meta.size(), m))
        throw StoreError(ErrorCode::Corruption, "段索引 Version 元数据损坏: " + e.key);
      impl.versions[m.version_id] = std::move(m);
      break;
    }
    case kRecSignoff: {
      SignoffMeta m;
      if (!decode_signoff_meta(e.meta.data(), e.meta.size(), m))
        throw StoreError(ErrorCode::Corruption, "段索引 Signoff 元数据损坏: " + e.key);
      std::string no = m.signoff_no;
      if (impl.signoffs.emplace(no, m).second) {
        impl.signoff_order.push_back(m);
        impl.part_signoffs[m.part_id].push_back(no);
      }
      break;
    }
    case kRecReport: {
      ReportMeta m;
      if (!decode_report_meta(e.meta.data(), e.meta.size(), m))
        throw StoreError(ErrorCode::Corruption, "段索引 Report 元数据损坏: " + e.key);
      impl.reports[m.signoff_no] = std::move(m);
      break;
    }
    case kRecWindow: {
      WindowMeta m;
      if (!decode_window_meta(e.meta.data(), e.meta.size(), m))
        throw StoreError(ErrorCode::Corruption, "段索引 Window 元数据损坏: " + e.key);
      impl.windows[m.window_id] = std::move(m);
      break;
    }
    default:
      throw StoreError(ErrorCode::Corruption, "段索引未知记录类型: " + std::to_string(e.kind));
  }
}

void apply_record_to_catalog(Store::Impl& impl, const Record& rec) {
  switch (rec.kind) {
    case kRecVersion: {
      MeasurementVersion v;
      if (!decode_version_payload(rec.payload.data(), rec.payload.size(), v))
        throw StoreError(ErrorCode::Corruption, "WAL Version 载荷解码失败: " + rec.key);
      VersionMeta m;
      m.version_id = v.version_id;
      m.part_id = v.part_id;
      m.source = v.source;
      m.group_id = v.group_id;
      m.fingerprint = version_fingerprint(v);
      m.captured_at_ms = v.captured_at_ms;
      m.dim_count = uint32_t(v.dims.size());
      impl.versions[m.version_id] = std::move(m);
      break;
    }
    case kRecSignoff: {
      Signoff s;
      if (!decode_signoff_payload(rec.payload.data(), rec.payload.size(), s))
        throw StoreError(ErrorCode::Corruption, "WAL Signoff 载荷解码失败: " + rec.key);
      SignoffMeta m;
      m.signoff_no = s.signoff_no;
      m.part_id = s.part_id;
      m.version_id = s.version_id;
      m.group_id = s.group_id;
      m.signer = s.signer;
      m.fingerprint = s.fingerprint;
      m.signed_at_ms = s.signed_at_ms;
      m.seq = s.commit_seq;
      m.conclusion = uint8_t(s.conclusion);
      auto [it, inserted] = impl.signoffs.emplace(m.signoff_no, m);
      if (inserted) {
        impl.signoff_order.push_back(m);
        impl.part_signoffs[m.part_id].push_back(m.signoff_no);
      } else {
        it->second = m;  // 检查点后 WAL 前缀重放：同记录幂等刷新
      }
      break;
    }
    case kRecReport: {
      Report r;
      if (!decode_report_payload(rec.payload.data(), rec.payload.size(), r))
        throw StoreError(ErrorCode::Corruption, "WAL Report 载荷解码失败: " + rec.key);
      ReportMeta m;
      m.report_id = r.report_id;
      m.signoff_no = r.signoff_no;
      m.part_id = r.part_id;
      m.version_id = r.version_id;
      m.fingerprint = r.fingerprint;
      m.source = r.source;
      m.group_id = r.group_id;
      m.signer = r.signer;
      m.signed_at_ms = r.signed_at_ms;
      m.seq = r.commit_seq;
      m.conclusion = uint8_t(r.conclusion);
      impl.reports[m.signoff_no] = std::move(m);
      break;
    }
    case kRecWindow: {
      WindowReport w;
      if (!decode_window_payload(rec.payload.data(), rec.payload.size(), w))
        throw StoreError(ErrorCode::Corruption, "WAL Window 载荷解码失败: " + rec.key);
      WindowMeta m;
      m.window_id = w.window_id;
      m.content_hash = w.content_hash;
      m.snapshot_seq = w.snapshot_seq;
      m.from_ms = w.from_ms;
      m.to_ms = w.to_ms;
      m.generated_at_ms = w.generated_at_ms;
      m.entry_count = w.entries.size();
      m.pass_count = w.pass_count;
      m.fail_count = w.fail_count;
      impl.windows[m.window_id] = std::move(m);
      break;
    }
    default:
      throw StoreError(ErrorCode::Corruption, "WAL 未知记录类型");
  }
}

std::vector<uint8_t> index_meta_for_record(const Record& rec) {
  switch (rec.kind) {
    case kRecVersion: {
      MeasurementVersion v;
      if (!decode_version_payload(rec.payload.data(), rec.payload.size(), v))
        throw StoreError(ErrorCode::Corruption, "重建索引时 Version 解码失败");
      VersionMeta m;
      m.version_id = v.version_id;
      m.part_id = v.part_id;
      m.source = v.source;
      m.group_id = v.group_id;
      m.fingerprint = version_fingerprint(v);
      m.captured_at_ms = v.captured_at_ms;
      m.dim_count = uint32_t(v.dims.size());
      return encode_version_meta(m);
    }
    case kRecSignoff: {
      Signoff s;
      if (!decode_signoff_payload(rec.payload.data(), rec.payload.size(), s))
        throw StoreError(ErrorCode::Corruption, "重建索引时 Signoff 解码失败");
      SignoffMeta m;
      m.signoff_no = s.signoff_no;
      m.part_id = s.part_id;
      m.version_id = s.version_id;
      m.group_id = s.group_id;
      m.signer = s.signer;
      m.fingerprint = s.fingerprint;
      m.signed_at_ms = s.signed_at_ms;
      m.seq = s.commit_seq;
      m.conclusion = uint8_t(s.conclusion);
      return encode_signoff_meta(m);
    }
    case kRecReport: {
      Report r;
      if (!decode_report_payload(rec.payload.data(), rec.payload.size(), r))
        throw StoreError(ErrorCode::Corruption, "重建索引时 Report 解码失败");
      ReportMeta m;
      m.report_id = r.report_id;
      m.signoff_no = r.signoff_no;
      m.part_id = r.part_id;
      m.version_id = r.version_id;
      m.fingerprint = r.fingerprint;
      m.source = r.source;
      m.group_id = r.group_id;
      m.signer = r.signer;
      m.signed_at_ms = r.signed_at_ms;
      m.seq = r.commit_seq;
      m.conclusion = uint8_t(r.conclusion);
      return encode_report_meta(m);
    }
    case kRecWindow: {
      WindowReport w;
      if (!decode_window_payload(rec.payload.data(), rec.payload.size(), w))
        throw StoreError(ErrorCode::Corruption, "重建索引时 Window 解码失败");
      WindowMeta m;
      m.window_id = w.window_id;
      m.content_hash = w.content_hash;
      m.snapshot_seq = w.snapshot_seq;
      m.from_ms = w.from_ms;
      m.to_ms = w.to_ms;
      m.generated_at_ms = w.generated_at_ms;
      m.entry_count = w.entries.size();
      m.pass_count = w.pass_count;
      m.fail_count = w.fail_count;
      return encode_window_meta(m);
    }
  }
  throw StoreError(ErrorCode::Corruption, "未知记录类型");
}

}  // namespace lathebatch::detail

namespace lathebatch {

void Store::Impl::recover() {
  detail::mkdir_p(dir);
  detail::mkdir_p(detail::segments_dir(dir));

  // 单进程写锁：两个进程同时打开同一库会被拒绝（崩溃后内核自动释放）。
  lock = std::make_unique<detail::FileLock>(detail::join_path(dir, detail::kLockFile));

  manifest = detail::load_manifest_or_default(dir);
  detail::gc_orphan_files(dir, manifest);
  version = detail::build_version(manifest, dir);

  // 1) 段索引元数据 -> 目录（不读数据块）。
  {
    std::unique_lock<std::shared_mutex> lk(catalog_mu);
    for (const auto& seg : version->segments)
      for (const detail::IndexEntry& e : seg->entries)
        detail::apply_index_entry(*this, e);
    std::sort(signoff_order.begin(), signoff_order.end(),
              [](const detail::SignoffMeta& a, const detail::SignoffMeta& b) {
                if (a.seq != b.seq) return a.seq < b.seq;
                return a.signoff_no < b.signoff_no;
              });
  }

  // 2) WAL 扫描：残尾/坏帧截断；完整事务按序重放（检查点后的重复前缀幂等）。
  const std::string wal_path = detail::join_path(dir, detail::kWalFile);
  detail::WalScanResult scan = detail::scan_wal(wal_path);
  if (scan.torn_tail) detail::truncate_wal_file(wal_path, scan.good_end);

  uint64_t wal_max_seq = 0;
  {
    std::unique_lock<std::shared_mutex> lk(catalog_mu);
    for (const detail::WalFrame& frame : scan.frames) {
      wal_max_seq = std::max(wal_max_seq, frame.seq);
      for (const detail::Record& rec : frame.ops) {
        mem[rec.key] = detail::encode_record(rec);
        detail::apply_record_to_catalog(*this, rec);
      }
    }
    std::sort(signoff_order.begin(), signoff_order.end(),
              [](const detail::SignoffMeta& a, const detail::SignoffMeta& b) {
                if (a.seq != b.seq) return a.seq < b.seq;
                return a.signoff_no < b.signoff_no;
              });
  }

  last_seq = std::max(manifest.last_durable_seq, wal_max_seq);
  open_wal();
}

}  // namespace lathebatch
