// lathe_bench —— 500 万条基础读数负载验收。
//
// 流程：确定性生成 5,000,000 条尺寸读数（200,000 个测量版本 × 25 尺寸，
// 分布在 10,000 个零件上），批量入库 + 批量签收 + 探针报告/窗口，
// 全量压缩后关闭；重新打开并计时到“首个正确报告”核对完成（预算 10s）；
// 随后立即继续单条/批量签收并统计延迟；输出 JSON 证据。
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#include <sys/resource.h>
#include <sys/utsname.h>

#include "lathebatch/lathebatch.h"

using namespace lathebatch;

namespace fs = std::filesystem;
using SteadyClock = std::chrono::steady_clock;

static MeasurementVersion lbtest_make_version(const std::string& vid,
                                               const std::string& part,
                                               const std::string& source, double od);

static double ms_since(SteadyClock::time_point t0) {
  return std::chrono::duration<double, std::milli>(SteadyClock::now() - t0).count();
}

struct Probe {
  std::string no;
  std::string vid;
  std::string part;
  std::string source;
  std::string group;
  std::string fingerprint;
  Conclusion conclusion;
  std::vector<Dimension> dims;
};

static bool dims_exact(const std::vector<Dimension>& a, const std::vector<Dimension>& b) {
  if (a.size() != b.size()) return false;
  for (size_t i = 0; i < a.size(); ++i) {
    if (a[i].name != b[i].name) return false;
    if (std::memcmp(&a[i].value, &b[i].value, sizeof(double)) != 0 ||
        std::memcmp(&a[i].nominal, &b[i].nominal, sizeof(double)) != 0 ||
        std::memcmp(&a[i].tol_upper, &b[i].tol_upper, sizeof(double)) != 0 ||
        std::memcmp(&a[i].tol_lower, &b[i].tol_lower, sizeof(double)) != 0)
      return false;
  }
  return true;
}

static std::string json_escape(const std::string& s) {
  std::string o;
  for (char c : s) {
    if (c == '"' || c == '\\') o.push_back('\\');
    o.push_back(c);
  }
  return o;
}

int main(int argc, char** argv) {
  std::string dir = "build/bench-data-5m";
  std::string out_path = "results/bench_5m.json";
  uint64_t target_readings = 5'000'000;
  uint32_t dims_per_version = 25;
  int continue_single = 200;
  int continue_batch = 2000;
  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    auto next = [&]() -> std::string { return (i + 1 < argc) ? argv[++i] : ""; };
    if (a == "--dir") dir = next();
    else if (a == "--out") out_path = next();
    else if (a == "--readings") target_readings = std::stoull(next());
    else if (a == "--dims") dims_per_version = uint32_t(std::stoul(next()));
    else if (a == "--continue-single") continue_single = std::stoi(next());
    else if (a == "--continue-batch") continue_batch = std::stoi(next());
  }

  const uint64_t version_count = target_readings / dims_per_version;
  const uint32_t part_count = 10000;
  const uint32_t vpp = uint32_t(version_count / part_count);
  if (version_count * dims_per_version != target_readings || vpp * part_count != version_count) {
    std::cerr << "readings/dims 或版本/零件不能整除\n";
    return 2;
  }

  std::cout << "lathe_bench: readings=" << target_readings << " versions=" << version_count
            << " dims/version=" << dims_per_version << " parts=" << part_count
            << " versions/part=" << vpp << "\n";

  std::error_code ec;
  fs::remove_all(dir, ec);
  fs::create_directories(dir, ec);
  fs::create_directories(fs::path(out_path).parent_path(), ec);

  struct utsname un {};
  uname(&un);
  struct rusage ru_before {};
  getrusage(RUSAGE_SELF, &ru_before);

  // ---------------- 加载阶段 ----------------
  double gen_s = 0, ingest_s = 0, signoff_s = 0, window_s = 0, compact_s = 0;
  StoreStats st_before{};
  std::vector<Probe> probes;
  bool load_ok = true;
  std::string load_error;
  try {
    auto tg = SteadyClock::now();
    DemoDataset ds = make_demo_dataset(20261211ULL, part_count, vpp, dims_per_version, 97);
    gen_s = ms_since(tg) / 1000.0;
    if (ds.versions.size() != version_count || ds.requests.size() != version_count)
      throw std::runtime_error("数据集规模不符");
    uint64_t total_dims = 0;
    for (auto& v : ds.versions) total_dims += v.dims.size();
    if (total_dims != target_readings) throw std::runtime_error("读数总数不符");

    Options opt;
    opt.dir = dir;
    opt.memtable_max_records = 4096;
    auto store = Store::open(opt);

    auto ti = SteadyClock::now();
    const size_t chunk = 4000;
    for (size_t i = 0; i < ds.versions.size(); i += chunk) {
      size_t n = std::min(chunk, ds.versions.size() - i);
      store->ingest_versions(std::vector<MeasurementVersion>(ds.versions.begin() + i,
                                                               ds.versions.begin() + i + n));
    }
    ingest_s = ms_since(ti) / 1000.0;

    auto ts = SteadyClock::now();
    for (size_t i = 0; i < ds.requests.size(); i += chunk) {
      size_t n = std::min(chunk, ds.requests.size() - i);
      store->signoff_batch(std::vector<SignoffRequest>(ds.requests.begin() + i,
                                                       ds.requests.begin() + i + n));
    }
    signoff_s = ms_since(ts) / 1000.0;

    // 三个探针：首、中、尾（中间探针不在关闭前生成报告，用于重开后的首个报告计时）。
    for (uint64_t idx : {0ULL, version_count / 2, version_count - 1}) {
      const MeasurementVersion& v = ds.versions[idx];
      const SignoffRequest& rq = ds.requests[idx];
      Signoff s = store->signoff(rq);  // 已在批量中签收过 → 幂等返回原记录
      probes.push_back(Probe{rq.signoff_no, v.version_id, v.part_id, v.source, v.group_id,
                             s.fingerprint, s.conclusion, v.dims});
    }

    // 前 2000 条签收的窗口报告（自包含，落盘）。
    auto tw = SteadyClock::now();
    int64_t to_ms = 1733000000000LL + int64_t(2000) * 60000 + 200000;
    WindowReport w = store->build_window_now("W-BENCH-HEAD", 0, to_ms);
    store->persist_window(w);
    window_s = ms_since(tw) / 1000.0;

    auto tc = SteadyClock::now();
    store->compact();
    compact_s = ms_since(tc) / 1000.0;
    st_before = store->stats();

    VerifyResult vr = store->verify_integrity();
    if (!vr.ok) {
      load_ok = false;
      load_error = "加载后核对失败: " + (vr.errors.empty() ? "" : vr.errors.front());
    }
  } catch (const std::exception& e) {
    load_ok = false;
    load_error = e.what();
  }
  if (!load_ok) {
    std::cerr << "LOAD FAIL: " << load_error << "\n";
    return 1;
  }

  // ---------------- 重开：到首个正确报告 ----------------
  Options opt;
  opt.dir = dir;
  opt.memtable_max_records = 4096;
  double open_ms = 0, first_report_ms = 0, reopen_to_report_ms = 0;
  bool first_report_correct = false;
  std::string report_detail;
  StoreStats st_after{};
  double verify_s = -1;
  bool verify_ok = false;
  double cont_first_ms = -1, cont_p50_ms = -1, cont_p99_ms = -1, cont_max_ms = -1;
  double cont_total_s = -1, batch_s = -1;
  uint64_t rss_mb = 0;
  int continue_ok = 0;

  try {
    auto t_all = SteadyClock::now();
    auto t_open0 = SteadyClock::now();
    auto store2 = Store::open(opt);
    open_ms = ms_since(t_open0);
    auto t_rep0 = SteadyClock::now();
    const Probe& target = probes[1];  // 中间探针
    Report r = store2->load_or_build_report(target.no);
    first_report_ms = ms_since(t_rep0);
    reopen_to_report_ms = ms_since(t_all);

    bool ok = r.verified && r.signoff_no == target.no && r.report_id == ("R:" + target.no) &&
              r.version_id == target.vid && r.part_id == target.part &&
              r.fingerprint == target.fingerprint && r.source == target.source &&
              r.group_id == target.group && r.conclusion == target.conclusion &&
              dims_exact(r.dims, target.dims);
    first_report_correct = ok;
    if (!ok) report_detail = "首个报告字段与期望探针不一致";

    // 其余探针也核对。
    for (size_t i = 0; i < probes.size(); ++i) {
      const Probe& p = probes[i];
      Report rr = store2->load_or_build_report(p.no);
      if (rr.fingerprint != p.fingerprint || rr.conclusion != p.conclusion ||
          !dims_exact(rr.dims, p.dims)) {
        first_report_correct = false;
        report_detail = "探针 " + p.no + " 核对失败";
      }
    }

    // 全库完整性核对（顺序扫描）。
    auto tv = SteadyClock::now();
    VerifyResult vr2 = store2->verify_integrity();
    verify_s = ms_since(tv) / 1000.0;
    verify_ok = vr2.ok;
    if (!vr2.ok && report_detail.empty()) report_detail = "重开后 verify 失败";

    // ---------------- 核对后马上继续签收 ----------------
    std::vector<MeasurementVersion> cvs;
    cvs.reserve(continue_single);
    for (int i = 0; i < continue_single; ++i) {
      char buf[32];
      std::snprintf(buf, sizeof(buf), "CONT-V-%06d", i);
      cvs.push_back(lbtest_make_version(buf, "P-09999", "STATION-CONT",
                                        25.0 + (i %  30) * 0.001));
    }
    store2->ingest_versions(cvs);
    std::vector<double> lats;
    lats.reserve(continue_single);
    auto t_cont = SteadyClock::now();
    for (int i = 0; i < continue_single; ++i) {
      char vbuf[32], nbuf[32];
      std::snprintf(vbuf, sizeof(vbuf), "CONT-V-%06d", i);
      std::snprintf(nbuf, sizeof(nbuf), "SO-CONT-%06d", i);
      auto t1 = SteadyClock::now();
      Signoff s = store2->signoff({nbuf, "P-09999", vbuf, "G1", "continuing-inspector", 0});
      lats.push_back(ms_since(t1));
      if (s.commit_seq == 0 || s.dims.empty()) throw std::runtime_error("继续签收返回异常");
      ++continue_ok;
    }
    cont_total_s = ms_since(t_cont) / 1000.0;
    std::sort(lats.begin(), lats.end());
    cont_first_ms = lats.front();
    cont_p50_ms = lats[lats.size() / 2];
    cont_p99_ms = lats[size_t(lats.size() * 0.99)];
    cont_max_ms = lats.back();

    // 批量继续签收 2000 条（单事务）。
    std::vector<MeasurementVersion> bvs;
    std::vector<SignoffRequest> brs;
    bvs.reserve(continue_batch);
    brs.reserve(continue_batch);
    for (int i = 0; i < continue_batch; ++i) {
      char vbuf[32], nbuf[32];
      std::snprintf(vbuf, sizeof(vbuf), "BATCH-V-%06d", i);
      std::snprintf(nbuf, sizeof(nbuf), "SO-BATCH-%06d", i);
      bvs.push_back(lbtest_make_version(vbuf, "P-09998", "STATION-BATCH",
                                        25.0 + (i %  100) * 0.0005));
      brs.push_back({nbuf, "P-09998", vbuf, (i % 2 ? "G1" : "G2"), "batch-inspector", 0});
    }
    store2->ingest_versions(bvs);
    auto tb = SteadyClock::now();
    auto got = store2->signoff_batch(brs);
    batch_s = ms_since(tb) / 1000.0;
    if (got.size() != size_t(continue_batch)) throw std::runtime_error("批量签收数量不符");

    store2->compact();
    st_after = store2->stats();
    struct rusage ru_after {};
    getrusage(RUSAGE_SELF, &ru_after);
#if defined(__APPLE__)
    rss_mb = uint64_t(ru_after.ru_maxrss) / (1024ULL * 1024ULL);  // macOS 单位：字节
#else
    rss_mb = uint64_t(ru_after.ru_maxrss) / 1024ULL;               // Linux 单位：KB
#endif
  } catch (const std::exception& e) {
    report_detail = std::string("continue/reopen error: ") + e.what();
    first_report_correct = false;
  }

  const bool budget_pass = reopen_to_report_ms <= 10000.0;
  const bool overall_pass = first_report_correct && verify_ok && budget_pass &&
                            continue_ok == continue_single;

  std::ostringstream js;
  js << "{\n"
     << "  \"task\": \"lathebatch-5m-readings\",\n"
     << "  \"machine\": \"" << json_escape(un.sysname) << " " << json_escape(un.machine)
     << "\",\n"
     << "  \"cpu_count\": " << std::thread::hardware_concurrency() << ",\n"
     << "  \"readings\": " << target_readings << ",\n"
     << "  \"versions\": " << version_count << ",\n"
     << "  \"dims_per_version\": " << dims_per_version << ",\n"
     << "  \"parts\": " << part_count << ",\n"
     << "  \"load\": {\"generate_s\": " << std::fixed << std::setprecision(3) << gen_s
     << ", \"ingest_s\": " << ingest_s << ", \"signoff_s\": " << signoff_s
     << ", \"window_s\": " << window_s << ", \"compact_s\": " << compact_s << "},\n"
     << "  \"before_close\": {\"versions\": " << st_before.version_count
     << ", \"signoffs\": " << st_before.signoff_count
     << ", \"reports\": " << st_before.report_count
     << ", \"windows\": " << st_before.window_count
     << ", \"segments\": " << st_before.segment_count
     << ", \"segment_bytes\": " << st_before.segment_bytes
     << ", \"wal_bytes\": " << st_before.wal_bytes << "},\n"
     << "  \"reopen\": {\"open_ms\": " << std::setprecision(2) << open_ms
     << ", \"first_report_build_ms\": " << first_report_ms
     << ", \"reopen_to_first_correct_report_ms\": " << reopen_to_report_ms
     << ", \"budget_ms\": 10000, \"budget_pass\": " << (budget_pass ? "true" : "false")
     << ", \"first_report_correct\": " << (first_report_correct ? "true" : "false")
     << ", \"detail\": \"" << json_escape(report_detail) << "\",\n"
     << "    \"verify_s\": " << std::setprecision(3) << verify_s
     << ", \"verify_ok\": " << (verify_ok ? "true" : "false") << "},\n"
     << "  \"continue_signoff\": {\"single_count\": " << continue_single
     << ", \"ok\": " << continue_ok
     << ", \"total_s\": " << std::setprecision(3) << cont_total_s
     << ", \"first_ms\": " << std::setprecision(3) << cont_first_ms
     << ", \"p50_ms\": " << cont_p50_ms << ", \"p99_ms\": " << cont_p99_ms
     << ", \"max_ms\": " << cont_max_ms << ",\n"
     << "    \"batch_count\": " << continue_batch << ", \"batch_txn_s\": " << batch_s
     << "},\n"
     << "  \"after\": {\"signoffs\": " << st_after.signoff_count
     << ", \"segments\": " << st_after.segment_count
     << ", \"segment_bytes\": " << st_after.segment_bytes << "},\n"
     << "  \"rss_peak_mb\": " << rss_mb << ",\n"
     << "  \"result\": \"" << (overall_pass ? "PASS" : "FAIL") << "\"\n"
     << "}\n";

  std::ofstream out(out_path, std::ios::trunc);
  if (out) {
    out << js.str();
    out.close();
  }
  std::cout << js.str();
  std::cout << "\nMETRIC reopen_to_first_correct_report_ms=" << std::fixed
            << std::setprecision(2) << reopen_to_report_ms
            << " budget<=10000 pass=" << (budget_pass ? "yes" : "no") << "\n";
  std::cout << "RESULT: " << (overall_pass ? "PASS" : "FAIL") << "\n";
  return overall_pass ? 0 : 1;
}

// 基准内部使用的小构造助手（与测试同款三/多尺寸版本）。
static MeasurementVersion lbtest_make_version(const std::string& vid,
                                             const std::string& part,
                                             const std::string& source, double od) {
  MeasurementVersion v;
  v.version_id = vid;
  v.part_id = part;
  v.source = source;
  v.group_id = "G1";
  v.captured_at_ms = 0;
  v.dims = {
      {"outer_diameter", od, 25.0, 0.020, -0.010},
      {"length", 120.0, 120.0, 0.050, -0.050},
      {"bore", 12.004, 12.0, 0.015, 0.0},
  };
  return v;
}
