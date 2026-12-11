#include "engine_internal.h"

#include <algorithm>

namespace lathebatch {

using namespace lathebatch::detail;

// ---------------- 事务提交 ----------------
uint64_t Store::Impl::commit_prepared_locked(std::vector<Record> records, int64_t ts_ms) {
  if (records.empty()) return last_seq;
  uint64_t seq = records.front().seq;
  int64_t ts = ts_ms != 0 ? ts_ms : now_ms();
  wal->append_txn(seq, ts, records);
  {
    std::unique_lock<std::shared_mutex> lk(catalog_mu);
    for (const Record& r : records) {
      mem[r.key] = encode_record(r);
      apply_record_to_catalog(*this, r);
    }
  }
  maybe_flush_locked();
  return seq;
}

uint64_t Store::Impl::commit_txn_locked(std::vector<Record> records, int64_t ts_ms) {
  if (records.empty()) return last_seq;
  uint64_t seq = ++last_seq;
  for (Record& r : records) r.seq = seq;
  return commit_prepared_locked(std::move(records), ts_ms);
}

void Store::Impl::maybe_flush_locked() {
  size_t n = 0;
  {
    std::shared_lock<std::shared_mutex> lk(catalog_mu);
    n = mem.size();
  }
  if (opts.memtable_max_records > 0 && n >= opts.memtable_max_records) flush_locked();
}

namespace {
void require_nonempty(const std::string& s, const char* field) {
  if (s.empty()) throw StoreError(ErrorCode::InvalidArgument, std::string("字段为空: ") + field);
}

// 读取一个版本的完整内容（调用方持有 commit_mu 或为只读上下文）。
MeasurementVersion load_version_full(const Store::Impl& impl, const std::string& id,
                                     const std::shared_ptr<Version>& v) {
  std::vector<uint8_t> env;
  if (!read_envelope_through(impl, v, version_key(id), env))
    throw StoreError(ErrorCode::NotFound, "测量版本不存在: " + id);
  Record rec;
  if (!decode_record_bytes(env, rec))
    throw StoreError(ErrorCode::Corruption, "版本记录信封损坏: " + id);
  MeasurementVersion mv;
  if (!decode_version_payload(rec.payload.data(), rec.payload.size(), mv))
    throw StoreError(ErrorCode::Corruption, "版本载荷解码失败: " + id);
  return mv;
}
}  // namespace

// ---------------- 要求 1：测量版本入库（幂等） ----------------
void Store::ingest_version(const MeasurementVersion& v) {
  require_nonempty(v.version_id, "version_id");
  require_nonempty(v.part_id, "part_id");
  std::lock_guard<std::mutex> lk(impl_->commit_mu);

  {
    std::shared_lock<std::shared_mutex> cat(impl_->catalog_mu);
    auto it = impl_->versions.find(v.version_id);
    if (it != impl_->versions.end()) {
      if (it->second.fingerprint == version_fingerprint(v)) return;  // 同一包重传
      throw StoreError(ErrorCode::Conflict,
                       "version_id 已存在但内容不同: " + v.version_id);
    }
  }
  Record rec;
  rec.kind = kRecVersion;
  rec.key = version_key(v.version_id);
  rec.payload = encode_version_payload(v);
  impl_->commit_txn_locked({std::move(rec)});
}

void Store::ingest_versions(const std::vector<MeasurementVersion>& versions) {
  if (versions.empty()) return;
  for (const auto& v : versions) {
    require_nonempty(v.version_id, "version_id");
    require_nonempty(v.part_id, "part_id");
  }
  std::lock_guard<std::mutex> lk(impl_->commit_mu);

  std::vector<Record> fresh;
  {
    std::shared_lock<std::shared_mutex> cat(impl_->catalog_mu);
    for (const MeasurementVersion& v : versions) {
      auto it = impl_->versions.find(v.version_id);
      if (it != impl_->versions.end()) {
        if (it->second.fingerprint != version_fingerprint(v))
          throw StoreError(ErrorCode::Conflict,
                           "version_id 已存在但内容不同: " + v.version_id);
        continue;  // 幂等跳过
      }
      Record rec;
      rec.kind = kRecVersion;
      rec.key = version_key(v.version_id);
      rec.payload = encode_version_payload(v);
      fresh.push_back(std::move(rec));
    }
  }
  if (!fresh.empty()) impl_->commit_txn_locked(std::move(fresh));
}

// ---------------- 要求 1/2/4：批次签收（业务号幂等） ----------------
Signoff Store::signoff(const SignoffRequest& req) {
  require_nonempty(req.signoff_no, "signoff_no");
  require_nonempty(req.part_id, "part_id");
  require_nonempty(req.version_id, "version_id");

  std::lock_guard<std::mutex> lk(impl_->commit_mu);

  // 1) 业务签收号已存在：绑定一致则返回原记录（同一 seq），否则 Conflict。
  //    只在短临界区内拷贝元数据，绝不在持有 catalog 锁时再调用会加锁的读路径。
  std::optional<SignoffMeta> existing;
  {
    std::shared_lock<std::shared_mutex> cat(impl_->catalog_mu);
    auto it = impl_->signoffs.find(req.signoff_no);
    if (it != impl_->signoffs.end()) existing = it->second;
  }
  if (existing) {
    if (existing->part_id != req.part_id || existing->version_id != req.version_id) {
      throw StoreError(ErrorCode::Conflict,
                       "业务签收号已绑定其他零件/版本: " + req.signoff_no);
    }
    auto cur = impl_->current_version();
    auto got = impl_->get_signoff_via(req.signoff_no, cur);
    if (!got) throw StoreError(ErrorCode::Corruption, "签收目录存在但记录缺失: " + req.signoff_no);
    return *got;
  }

  // 2) 新签收：取绑定版本，复核零件、指纹与结论。
  auto cur = impl_->current_version();
  MeasurementVersion mv = load_version_full(*impl_, req.version_id, cur);
  if (mv.part_id != req.part_id)
    throw StoreError(ErrorCode::InvalidArgument,
                      "签收零件 " + req.part_id + " 与版本所属零件 " + mv.part_id + " 不一致");
  std::string fp = version_fingerprint(mv);
  Conclusion conclusion = evaluate(mv);
  int64_t ts = req.signed_at_ms != 0 ? req.signed_at_ms : now_ms();

  // 3) 预留提交序号；签收载荷内嵌该序号，保证“记录/报告/序号”同属一次提交。
  uint64_t seq = ++impl_->last_seq;
  Signoff s;
  s.signoff_no = req.signoff_no;
  s.part_id = req.part_id;
  s.version_id = req.version_id;
  s.group_id = req.group_id;
  s.signer = req.signer;
  s.signed_at_ms = ts;
  s.commit_seq = seq;
  s.conclusion = conclusion;
  s.fingerprint = fp;
  s.source = mv.source;
  s.dims = mv.dims;

  Record rec;
  rec.kind = kRecSignoff;
  rec.seq = seq;
  rec.key = signoff_key(req.signoff_no);
  rec.payload = encode_signoff_payload(s);
  impl_->commit_prepared_locked({std::move(rec)}, ts);
  return s;
}

std::vector<Signoff> Store::signoff_batch(const std::vector<SignoffRequest>& requests) {
  if (requests.empty()) return {};
  for (const auto& r : requests) {
    require_nonempty(r.signoff_no, "signoff_no");
    require_nonempty(r.part_id, "part_id");
    require_nonempty(r.version_id, "version_id");
  }
  std::lock_guard<std::mutex> lk(impl_->commit_mu);
  auto cur = impl_->current_version();

  std::vector<Signoff> result(requests.size());
  std::vector<Record> fresh;
  uint64_t seq = ++impl_->last_seq;  // 整批新记录一个事务、一个序号
  int64_t ts = now_ms();

  for (size_t i = 0; i < requests.size(); ++i) {
    const SignoffRequest& req = requests[i];
    std::optional<SignoffMeta> existing;
    {
      std::shared_lock<std::shared_mutex> cat(impl_->catalog_mu);
      auto it = impl_->signoffs.find(req.signoff_no);
      if (it != impl_->signoffs.end()) existing = it->second;
    }
    if (existing) {
      if (existing->part_id != req.part_id || existing->version_id != req.version_id)
        throw StoreError(ErrorCode::Conflict,
                         "业务签收号已绑定其他零件/版本: " + req.signoff_no);
      auto got = impl_->get_signoff_via(req.signoff_no, cur);
      if (!got) throw StoreError(ErrorCode::Corruption, "签收记录缺失: " + req.signoff_no);
      result[i] = std::move(*got);
      continue;
    }
    MeasurementVersion mv = load_version_full(*impl_, req.version_id, cur);
    if (mv.part_id != req.part_id)
      throw StoreError(ErrorCode::InvalidArgument,
                        "签收零件与版本所属零件不一致: " + req.signoff_no);
    Signoff s;
    s.signoff_no = req.signoff_no;
    s.part_id = req.part_id;
    s.version_id = req.version_id;
    s.group_id = req.group_id;
    s.signer = req.signer;
    s.signed_at_ms = req.signed_at_ms != 0 ? req.signed_at_ms : ts;
    s.commit_seq = seq;
    s.conclusion = evaluate(mv);
    s.fingerprint = version_fingerprint(mv);
    s.source = mv.source;
    s.dims = mv.dims;
    result[i] = s;

    Record rec;
    rec.kind = kRecSignoff;
    rec.seq = seq;
    rec.key = signoff_key(req.signoff_no);
    rec.payload = encode_signoff_payload(s);
    fresh.push_back(std::move(rec));
  }
  if (!fresh.empty()) impl_->commit_prepared_locked(std::move(fresh), ts);
  return result;
}

// ---------------- 报告持久化（幂等） ----------------
Report Store::create_report(const std::string& signoff_no) {
  require_nonempty(signoff_no, "signoff_no");
  std::lock_guard<std::mutex> lk(impl_->commit_mu);

  auto cur = [&] {
    std::shared_lock<std::shared_mutex> vlk(impl_->catalog_mu);
    return impl_->version;
  }();

  std::vector<uint8_t> env;
  if (read_envelope_through(*impl_, cur, report_key(signoff_no), env)) {
    Record rec;
    if (!decode_record_bytes(env, rec))
      throw StoreError(ErrorCode::Corruption, "报告记录信封损坏: " + signoff_no);
    Report r;
    if (!decode_report_payload(rec.payload.data(), rec.payload.size(), r))
      throw StoreError(ErrorCode::Corruption, "报告载荷解码失败: " + signoff_no);
    return r;  // 已生成过：报告不可变，直接返回同一份
  }

  Report r = impl_->build_report(signoff_no, cur);
  Record rec;
  rec.kind = kRecReport;
  rec.key = report_key(signoff_no);
  rec.payload = encode_report_payload(r);
  impl_->commit_txn_locked({std::move(rec)});
  return r;
}

WindowReport Store::persist_window(const WindowReport& w) {
  require_nonempty(w.window_id, "window_id");
  std::lock_guard<std::mutex> lk(impl_->commit_mu);

  auto cur = [&] {
    std::shared_lock<std::shared_mutex> vlk(impl_->catalog_mu);
    return impl_->version;
  }();
  std::vector<uint8_t> env;
  if (read_envelope_through(*impl_, cur, window_key(w.window_id), env)) {
    Record rec;
    if (!decode_record_bytes(env, rec))
      throw StoreError(ErrorCode::Corruption, "窗口报告信封损坏: " + w.window_id);
    WindowReport existing;
    if (!decode_window_payload(rec.payload.data(), rec.payload.size(), existing))
      throw StoreError(ErrorCode::Corruption, "窗口报告解码失败: " + w.window_id);
    return existing;  // 同一窗口号内容冻结，重复落盘返回原报告
  }

  WindowReport to_store = w;
  if (to_store.generated_at_ms == 0) to_store.generated_at_ms = now_ms();
  if (to_store.content_hash.empty())
    to_store.content_hash = hex16(hash_window_entries(to_store.entries));
  Record rec;
  rec.kind = kRecWindow;
  rec.key = window_key(w.window_id);
  rec.payload = encode_window_payload(to_store);
  impl_->commit_txn_locked({std::move(rec)});
  return to_store;
}

}  // namespace lathebatch
