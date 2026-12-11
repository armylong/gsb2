#include "engine_internal.h"

#include <algorithm>
#include <set>

namespace lathebatch {

using namespace lathebatch::detail;

namespace {
std::shared_ptr<Version> current_version_of(const Store::Impl& impl) {
  std::shared_lock<std::shared_mutex> lk(impl.catalog_mu);
  return impl.version;
}

bool same_dims(const std::vector<Dimension>& a, const std::vector<Dimension>& b) {
  if (a.size() != b.size()) return false;
  for (size_t i = 0; i < a.size(); ++i) {
    if (a[i].name != b[i].name) return false;
    if (std::memcmp(&a[i].value, &b[i].value, sizeof(double)) != 0) return false;
    if (std::memcmp(&a[i].nominal, &b[i].nominal, sizeof(double)) != 0) return false;
    if (std::memcmp(&a[i].tol_upper, &b[i].tol_upper, sizeof(double)) != 0) return false;
    if (std::memcmp(&a[i].tol_lower, &b[i].tol_lower, sizeof(double)) != 0) return false;
  }
  return true;
}
}  // namespace

// ---------------- Impl 读原语 ----------------
std::optional<MeasurementVersion> Store::Impl::get_version_via(
    const std::string& id, const std::shared_ptr<Version>& v) const {
  std::vector<uint8_t> env;
  if (!read_envelope_through(*this, v, version_key(id), env)) return std::nullopt;
  Record rec;
  if (!decode_record_bytes(env, rec))
    throw StoreError(ErrorCode::Corruption, "版本记录信封损坏: " + id);
  MeasurementVersion mv;
  if (!decode_version_payload(rec.payload.data(), rec.payload.size(), mv))
    throw StoreError(ErrorCode::Corruption, "版本载荷解码失败: " + id);
  return mv;
}

std::optional<Signoff> Store::Impl::get_signoff_via(
    const std::string& no, const std::shared_ptr<Version>& v) const {
  std::vector<uint8_t> env;
  if (!read_envelope_through(*this, v, signoff_key(no), env)) return std::nullopt;
  Record rec;
  if (!decode_record_bytes(env, rec))
    throw StoreError(ErrorCode::Corruption, "签收记录信封损坏: " + no);
  Signoff s;
  if (!decode_signoff_payload(rec.payload.data(), rec.payload.size(), s))
    throw StoreError(ErrorCode::Corruption, "签收载荷解码失败: " + no);
  auto mv = get_version_via(s.version_id, v);
  if (!mv) throw StoreError(ErrorCode::Corruption, "签收绑定的版本缺失: " + s.version_id);
  s.source = mv->source;
  s.dims = mv->dims;
  return s;
}

Report Store::Impl::build_report(const std::string& no,
                                 const std::shared_ptr<Version>& v) const {
  SignoffMeta sm;
  {
    std::shared_lock<std::shared_mutex> lk(catalog_mu);
    auto it = signoffs.find(no);
    if (it == signoffs.end()) throw StoreError(ErrorCode::NotFound, "签收不存在: " + no);
    sm = it->second;
  }
  auto mv = get_version_via(sm.version_id, v);
  if (!mv) throw StoreError(ErrorCode::Corruption, "报告绑定的测量版本缺失: " + sm.version_id);

  std::string fp = version_fingerprint(*mv);
  if (fp != sm.fingerprint)
    throw StoreError(ErrorCode::Corruption,
                     "版本指纹与签收记录不一致（绑定错位）: " + no);
  Conclusion calc = evaluate(*mv);
  if (uint8_t(calc) != sm.conclusion)
    throw StoreError(ErrorCode::Corruption, "检验结论与尺寸重算结果不一致: " + no);
  if (mv->part_id != sm.part_id)
    throw StoreError(ErrorCode::Corruption, "签收零件与版本零件不一致: " + no);

  Report r;
  r.report_id = "R:" + no;
  r.signoff_no = sm.signoff_no;
  r.part_id = sm.part_id;
  r.version_id = sm.version_id;
  r.fingerprint = sm.fingerprint;
  r.source = mv->source;  // 来源逐字取自绑定版本
  r.group_id = sm.group_id;
  r.signer = sm.signer;
  r.signed_at_ms = sm.signed_at_ms;
  r.commit_seq = sm.seq;
  r.conclusion = calc;
  r.dims = mv->dims;  // 尺寸逐字取自绑定版本
  r.verified = true;
  return r;
}

Snapshot Store::Impl::make_snapshot() const {
  std::lock_guard<std::mutex> cl(commit_mu);
  auto pin = std::make_shared<SnapshotPin>();
  pin->seq = last_seq.load();
  pin->counter = snap_counter;
  pin->engine = const_cast<Store::Impl*>(this);
  {
    std::shared_lock<std::shared_mutex> lk(catalog_mu);
    pin->version = version;
  }
  snap_counter->fetch_add(1);
  Snapshot s;
  s.seq_ = pin->seq;
  s.pin_ = std::static_pointer_cast<void>(pin);
  return s;
}

// ---------------- 公共读 API ----------------
std::optional<MeasurementVersion> Store::get_version(const std::string& version_id) const {
  return impl_->get_version_via(version_id, current_version_of(*impl_));
}

std::optional<Signoff> Store::get_signoff(const std::string& signoff_no) const {
  return impl_->get_signoff_via(signoff_no, current_version_of(*impl_));
}

std::optional<Signoff> Store::latest_signoff(const std::string& part_id) const {
  std::optional<SignoffMeta> best;
  {
    std::shared_lock<std::shared_mutex> lk(impl_->catalog_mu);
    for (const SignoffMeta& m : impl_->signoff_order) {
      if (m.part_id != part_id) continue;
      if (!best || m.seq > best->seq ||
          (m.seq == best->seq && m.signoff_no > best->signoff_no))
        best = m;
    }
  }
  if (!best) return std::nullopt;
  return impl_->get_signoff_via(best->signoff_no, current_version_of(*impl_));
}

std::vector<Signoff> Store::signoffs_for_part(const std::string& part_id) const {
  std::vector<SignoffMeta> metas;
  {
    std::shared_lock<std::shared_mutex> lk(impl_->catalog_mu);
    for (const SignoffMeta& m : impl_->signoff_order)
      if (m.part_id == part_id) metas.push_back(m);
  }
  std::vector<Signoff> out;
  out.reserve(metas.size());
  auto v = current_version_of(*impl_);
  for (const SignoffMeta& m : metas) {
    auto s = impl_->get_signoff_via(m.signoff_no, v);
    if (s) out.push_back(std::move(*s));
  }
  return out;
}

Report Store::load_or_build_report(const std::string& signoff_no) const {
  auto v = current_version_of(*impl_);
  std::vector<uint8_t> env;
  if (read_envelope_through(*impl_, v, report_key(signoff_no), env)) {
    Record rec;
    if (decode_record_bytes(env, rec)) {
      Report r;
      if (decode_report_payload(rec.payload.data(), rec.payload.size(), r)) {
        r.verified = true;
        return r;
      }
    }
  }
  return impl_->build_report(signoff_no, v);
}

std::optional<Report> Store::get_report_record(const std::string& signoff_no) const {
  auto v = current_version_of(*impl_);
  std::vector<uint8_t> env;
  if (!read_envelope_through(*impl_, v, report_key(signoff_no), env)) return std::nullopt;
  Record rec;
  if (!decode_record_bytes(env, rec))
    throw StoreError(ErrorCode::Corruption, "报告信封损坏: " + signoff_no);
  Report r;
  if (!decode_report_payload(rec.payload.data(), rec.payload.size(), r))
    throw StoreError(ErrorCode::Corruption, "报告载荷损坏: " + signoff_no);
  return r;
}

Snapshot Store::snapshot() const { return impl_->make_snapshot(); }

WindowReport Store::build_window(const std::string& window_id, const Snapshot& snap,
                                 int64_t from_ms, int64_t to_ms) const {
  auto pin = static_cast<SnapshotPin*>(snap.pin_.get());
  auto v = pin ? pin->version : current_version_of(*impl_);
  uint64_t seq = snap.valid() ? snap.seq() : impl_->last_seq.load();

  std::vector<SignoffMeta> metas;
  {
    std::shared_lock<std::shared_mutex> lk(impl_->catalog_mu);
    for (const auto& [no, m] : impl_->signoffs) {
      (void)no;
      if (m.seq > seq) continue;
      if (m.signed_at_ms < from_ms || m.signed_at_ms > to_ms) continue;
      metas.push_back(m);
    }
  }
  std::sort(metas.begin(), metas.end(), [](const SignoffMeta& a, const SignoffMeta& b) {
    if (a.seq != b.seq) return a.seq < b.seq;
    return a.signoff_no < b.signoff_no;
  });

  WindowReport w;
  w.window_id = window_id;
  w.snapshot_seq = seq;
  w.from_ms = from_ms;
  w.to_ms = to_ms;
  w.generated_at_ms = now_ms();
  w.entries.reserve(metas.size());
  for (const SignoffMeta& m : metas) {
    Report r = impl_->build_report(m.signoff_no, v);
    WindowEntry e;
    e.signoff_no = r.signoff_no;
    e.part_id = r.part_id;
    e.version_id = r.version_id;
    e.fingerprint = r.fingerprint;
    e.source = r.source;
    e.group_id = r.group_id;
    e.signed_at_ms = r.signed_at_ms;
    e.commit_seq = r.commit_seq;
    e.conclusion = r.conclusion;
    e.dims = r.dims;
    if (r.conclusion == Conclusion::Pass) ++w.pass_count;
    else ++w.fail_count;
    w.entries.push_back(std::move(e));
  }
  w.content_hash = hex16(hash_window_entries(w.entries));
  return w;
}

WindowReport Store::build_window_now(const std::string& window_id, int64_t from_ms,
                                     int64_t to_ms) const {
  Snapshot snap = snapshot();
  return build_window(window_id, snap, from_ms, to_ms);
}

std::optional<WindowReport> Store::get_window(const std::string& window_id) const {
  auto v = current_version_of(*impl_);
  std::vector<uint8_t> env;
  if (!read_envelope_through(*impl_, v, window_key(window_id), env)) return std::nullopt;
  Record rec;
  if (!decode_record_bytes(env, rec))
    throw StoreError(ErrorCode::Corruption, "窗口报告信封损坏: " + window_id);
  WindowReport w;
  if (!decode_window_payload(rec.payload.data(), rec.payload.size(), w))
    throw StoreError(ErrorCode::Corruption, "窗口报告载荷损坏: " + window_id);
  return w;
}

// ---------------- Snapshot 读取 ----------------
std::optional<MeasurementVersion> Snapshot::read_version(const std::string& version_id) const {
  auto pin = static_cast<detail::SnapshotPin*>(pin_.get());
  if (!pin || !pin->engine) return std::nullopt;
  return pin->engine->get_version_via(version_id, pin->version);
}

std::optional<Signoff> Snapshot::read_signoff(const std::string& signoff_no) const {
  auto pin = static_cast<detail::SnapshotPin*>(pin_.get());
  if (!pin || !pin->engine) return std::nullopt;
  return pin->engine->get_signoff_via(signoff_no, pin->version);
}

// ---------------- 统计与完整性核对 ----------------
StoreStats Store::Impl::stats() const {
  StoreStats s;
  std::shared_lock<std::shared_mutex> lk(catalog_mu);
  s.last_seq = last_seq.load();
  s.version_count = versions.size();
  s.signoff_count = signoffs.size();
  s.report_count = reports.size();
  s.window_count = windows.size();
  s.segment_count = version ? version->segments.size() : 0;
  s.mem_records = mem.size();
  s.live_snapshots = snap_counter->load();
  uint64_t bytes = 0;
  if (version)
    for (const auto& seg : version->segments) bytes += seg->bytes;
  s.segment_bytes = bytes;
  s.wal_bytes = wal ? wal->size_bytes() : 0;
  return s;
}

VerifyResult Store::Impl::verify() const {
  VerifyResult vr;
  std::vector<SignoffMeta> sms;
  std::unordered_map<std::string, SignoffMeta> smap;
  std::unordered_map<std::string, VersionMeta> vms;
  std::unordered_map<std::string, ReportMeta> rms;
  std::unordered_map<std::string, WindowMeta> wms;
  std::shared_ptr<Version> v;
  std::vector<std::pair<std::string, std::vector<uint8_t>>> mem_snapshot;
  {
    std::shared_lock<std::shared_mutex> lk(catalog_mu);
    vr.versions = versions.size();
    vr.signoffs = signoffs.size();
    vr.reports = reports.size();
    vr.windows = windows.size();
    sms.reserve(signoffs.size());
    smap.reserve(signoffs.size() * 2);
    for (const auto& [k, m] : signoffs) {
      sms.push_back(m);
      smap[m.signoff_no] = m;
    }
    vms = versions;
    rms = reports;
    wms = windows;
    v = version;
    if (v)
      for (const auto& seg : v->segments)
        if (!file_exists(seg->path)) vr.errors.push_back("段文件缺失: " + seg->path);
    mem_snapshot.reserve(mem.size());
    for (const auto& [k, env] : mem) mem_snapshot.emplace_back(k, env);
  }

  auto fail = [&](const std::string& e) { vr.errors.push_back(e); };

  // 顺序扫描全部段（每块解压一次），再用内存表覆盖；得到当前逻辑记录全集。
  std::unordered_map<std::string, Record> recs;
  if (v) {
    for (const auto& seg : v->segments) {
      std::vector<Record> rs = seg->scan_records();
      for (Record& r : rs) recs[r.key] = std::move(r);
    }
  }
  for (const auto& [k, env] : mem_snapshot) {
    Record r;
    if (!decode_record_bytes(env, r)) {
      fail("内存记录信封损坏: " + k);
      continue;
    }
    recs[k] = std::move(r);
  }

  auto load_version = [&](const std::string& id, MeasurementVersion& out) -> bool {
    auto it = recs.find(version_key(id));
    if (it == recs.end()) return false;
    return decode_version_payload(it->second.payload.data(), it->second.payload.size(), out);
  };

  // 版本：记录载荷指纹 + 元数据一致。
  for (const auto& [id, m] : vms) {
    auto it = recs.find(version_key(id));
    if (it == recs.end()) {
      fail("版本记录读不到: " + id);
      continue;
    }
    if (hex16(fnv1a64(it->second.payload)) != m.fingerprint)
      fail("版本指纹不符: " + id);
    MeasurementVersion mv;
    if (!decode_version_payload(it->second.payload.data(), it->second.payload.size(), mv)) {
      fail("版本载荷解码失败: " + id);
      continue;
    }
    if (mv.part_id != m.part_id || mv.source != m.source || mv.dims.size() != m.dim_count)
      fail("版本元数据不一致: " + id);
  }

  // 签收：绑定版本存在，指纹与结论可重算复现。
  for (const SignoffMeta& m : sms) {
    MeasurementVersion mv;
    if (!load_version(m.version_id, mv)) {
      fail("签收 " + m.signoff_no + " 绑定版本缺失: " + m.version_id);
      continue;
    }
    if (version_fingerprint(mv) != m.fingerprint)
      fail("签收 " + m.signoff_no + " 版本指纹不一致（绑定错位）");
    if (uint8_t(evaluate(mv)) != m.conclusion)
      fail("签收 " + m.signoff_no + " 结论与尺寸重算不符");
    if (mv.part_id != m.part_id)
      fail("签收 " + m.signoff_no + " 零件与版本不符");
  }

  // 已持久化报告：必须与“签收→版本”的推导逐字段一致。
  for (const auto& [no, rm] : rms) {
    auto it = recs.find(report_key(no));
    if (it == recs.end()) {
      fail("报告记录读不到: " + no);
      continue;
    }
    Report stored;
    if (!decode_report_payload(it->second.payload.data(), it->second.payload.size(), stored)) {
      fail("报告载荷损坏: " + no);
      continue;
    }
    auto sm_it = smap.find(no);
    if (sm_it == smap.end()) {
      fail("报告缺少对应签收: " + no);
      continue;
    }
    MeasurementVersion mv;
    if (!load_version(sm_it->second.version_id, mv)) {
      fail("报告 " + no + " 绑定版本缺失");
      continue;
    }
    Conclusion calc = evaluate(mv);
    if (stored.signoff_no != no || stored.version_id != sm_it->second.version_id ||
        stored.fingerprint != sm_it->second.fingerprint || stored.source != mv.source ||
        stored.conclusion != calc || !same_dims(stored.dims, mv.dims))
      fail("持久化报告与签收绑定内容不一致: " + no);
  }

  // 窗口报告：哈希与每条目对应关系。
  for (const auto& [id, wm] : wms) {
    auto it = recs.find(window_key(id));
    if (it == recs.end()) {
      fail("窗口报告读不到: " + id);
      continue;
    }
    WindowReport w;
    if (!decode_window_payload(it->second.payload.data(), it->second.payload.size(), w)) {
      fail("窗口载荷损坏: " + id);
      continue;
    }
    if (w.content_hash != hex16(hash_window_entries(w.entries)))
      fail("窗口报告内容哈希不符: " + id);
    if (w.entries.size() != wm.entry_count)
      fail("窗口报告条目数不符: " + id);
    for (const WindowEntry& e : w.entries) {
      MeasurementVersion mv;
      if (!load_version(e.version_id, mv)) {
        fail("窗口 " + id + " 条目 " + e.signoff_no + " 版本缺失");
        continue;
      }
      if (e.fingerprint != version_fingerprint(mv) || e.source != mv.source ||
          e.conclusion != evaluate(mv) || !same_dims(e.dims, mv.dims))
        fail("窗口 " + id + " 条目 " + e.signoff_no + " 字段与绑定版本不一致");
    }
  }

  vr.ok = vr.errors.empty();
  return vr;
}

}  // namespace lathebatch
