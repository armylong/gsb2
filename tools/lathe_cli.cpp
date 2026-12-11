// lathe_cli —— 车床测量批次库命令行工具 + 崩溃/并发测试 worker。
//
// 常用命令：
//   demo      --dir D                     跑通需求 1 的完整叙事并自检
//   seed      --dir D [--parts P ...]    生成确定性数据集并入库/签收
//   ingest-version --dir D --version-id .. --part .. --source .. --dims '...'
//   signoff   --dir D --no .. --part .. --version .. [--group G1] [--signer ..]
//   report    --dir D --no .. [--persist]
//   window    --dir D --id W1 [--from-ms ..] [--to-ms ..] [--persist]
//   get-window --dir D --id W1
//   compact | flush | stats | verify
//   crash-worker --dir D --ready-file F --acks A --duration-ms MS
//                [--hook none|segment|manifest] [--seed-versions N]
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include <unistd.h>

#include "lathebatch/lathebatch.h"
#include "test_hooks.h"

using namespace lathebatch;

namespace {

struct Args {
  std::string cmd;
  std::vector<std::string> pos;
  std::unordered_map<std::string, std::string> kv;
  bool has(const std::string& k) const { return kv.count(k); }
  std::string get(const std::string& k, const std::string& def = "") const {
    auto it = kv.find(k);
    return it == kv.end() ? def : it->second;
  }
  int geti(const std::string& k, int def) const {
    auto it = kv.find(k);
    if (it == kv.end()) return def;
    try { return std::stoi(it->second); } catch (...) { return def; }
  }
  uint64_t getu64(const std::string& k, uint64_t def) const {
    auto it = kv.find(k);
    if (it == kv.end()) return def;
    try { return std::stoull(it->second); } catch (...) { return def; }
  }
};

Args parse_args(int argc, char** argv) {
  Args a;
  if (argc < 2) return a;
  a.cmd = argv[1];
  for (int i = 2; i < argc; ++i) {
    std::string s = argv[i];
    if (s.size() > 2 && s[0] == '-' && s[1] == '-') {
      std::string key = s.substr(2);
      if (i + 1 < argc && argv[i + 1][0] != '-') {
        a.kv[key] = argv[++i];
      } else {
        a.kv[key] = "true";
      }
    } else if (s.rfind("--", 0) == 0) {
      a.kv[s.substr(2)] = "true";
    } else {
      a.pos.push_back(s);
    }
  }
  return a;
}

int print_error(const StoreError& e) {
  std::cerr << "{\"error\":\"" << e.what() << "\",\"code\":" << int(e.code()) << "}\n";
  switch (e.code()) {
    case ErrorCode::Conflict: return 3;
    case ErrorCode::NotFound: return 4;
    case ErrorCode::Locked: return 5;
    case ErrorCode::Corruption: return 6;
    case ErrorCode::InvalidArgument: return 2;
    default: return 7;
  }
}

// 解析 "name=value:nominal:up:low,name=..."。
std::vector<Dimension> parse_dims(const std::string& spec) {
  std::vector<Dimension> dims;
  std::stringstream ss(spec);
  std::string item;
  while (std::getline(ss, item, ',')) {
    if (item.empty()) continue;
    Dimension d;
    auto eq = item.find('=');
    if (eq == std::string::npos) throw StoreError(ErrorCode::InvalidArgument, "尺寸格式错误: " + item);
    d.name = item.substr(0, eq);
    std::string rest = item.substr(eq + 1);
    // value:nominal:up:low
    std::vector<std::string> parts;
    std::stringstream rs(rest);
    std::string tok;
    while (std::getline(rs, tok, ':')) parts.push_back(tok);
    if (parts.size() != 4)
      throw StoreError(ErrorCode::InvalidArgument, "尺寸需要 value:nominal:up:low 四元组: " + item);
    d.value = std::stod(parts[0]);
    d.nominal = std::stod(parts[1]);
    d.tol_upper = std::stod(parts[2]);
    d.tol_lower = std::stod(parts[3]);
    dims.push_back(d);
  }
  return dims;
}

void print_verify(const VerifyResult& v) {
  std::cout << "{\n  \"ok\": " << (v.ok ? "true" : "false")
            << ",\n  \"versions\": " << v.versions
            << ",\n  \"signoffs\": " << v.signoffs
            << ",\n  \"reports\": " << v.reports
            << ",\n  \"windows\": " << v.windows << ",\n  \"errors\": [";
  for (size_t i = 0; i < v.errors.size(); ++i) {
    std::cout << (i ? "," : "") << "\n    \"";
    for (char c : v.errors[i]) {
      if (c == '"' || c == '\\') std::cout << '\\';
      std::cout << c;
    }
    std::cout << '"';
  }
  std::cout << (v.errors.empty() ? "]\n}" : "\n  ]\n}");
}

// ---------------- demo：需求 1 的叙事 + 自检 ----------------
int cmd_demo(const Args& a) {
  std::string dir = a.get("dir", "runtime/demo-db");
  Options opt;
  opt.dir = dir;
  auto store = Store::open(opt);

  const int64_t t0 = 1733500000000LL;
  MeasurementVersion v1;
  v1.version_id = "MV-SHAFT-01-V1";
  v1.part_id = "SHAFT-2026-001";
  v1.source = "STATION-TEMP-03";
  v1.group_id = "G1";
  v1.captured_at_ms = t0;
  v1.dims = {
      {"outer_diameter", 24.995, 25.000, 0.020, -0.010},
      {"overall_length", 120.010, 120.000, 0.050, -0.050},
      {"inner_bore", 12.004, 12.000, 0.015, 0.000},
  };
  MeasurementVersion v2 = v1;
  v2.version_id = "MV-SHAFT-01-V2";
  v2.source = "STATION-TEMP-07";  // 另一组检验员在临时工位修正
  v2.group_id = "G2";
  v2.captured_at_ms = t0 + 3600000;
  v2.dims[0].value = 25.050;      // 超上差 0.03：不合格
  MeasurementVersion v3 = v1;
  v3.version_id = "MV-SHAFT-01-V3";
  v3.source = "STATION-TEMP-03";
  v3.group_id = "G1";
  v3.captured_at_ms = t0 + 7200000;
  v3.dims[0].value = 25.008;      // 修正后合格

  store->ingest_versions({v1, v2, v3});

  SignoffRequest r1{"SO-SHAFT-001", "SHAFT-2026-001", "MV-SHAFT-01-V1", "G1",
                    "inspector-zhang", t0 + 60000};
  SignoffRequest r2{"SO-SHAFT-002", "SHAFT-2026-001", "MV-SHAFT-01-V2", "G2",
                    "inspector-li", t0 + 3660000};
  SignoffRequest r3{"SO-SHAFT-003", "SHAFT-2026-001", "MV-SHAFT-01-V3", "G1",
                    "inspector-zhang", t0 + 7260000};
  Signoff s1 = store->signoff(r1);
  Signoff s2 = store->signoff(r2);
  Signoff s3 = store->signoff(r3);

  // 重复提交同一业务签收号：必须返回同一记录、同一序号。
  Signoff s1_again = store->signoff(r1);
  if (s1_again.commit_seq != s1.commit_seq || s1_again.version_id != s1.version_id) {
    std::cerr << "DEMO FAIL: 幂等签收返回了不同记录\n";
    return 1;
  }

  Report rp1 = store->create_report("SO-SHAFT-001");
  Report rp2 = store->create_report("SO-SHAFT-002");
  Report rp3 = store->create_report("SO-SHAFT-003");

  WindowReport w = store->build_window_now("W-SHIFT-DEMO", t0 - 1, t0 + 8000000);
  store->persist_window(w);
  store->compact();

  // ---- 关键不变量自检：每份报告的尺寸/结论/来源必须属于它自己的签收版本 ----
  int failures = 0;
  auto check = [&](bool cond, const std::string& msg) {
    std::cout << (cond ? "  [OK] " : "  [FAIL] ") << msg << "\n";
    if (!cond) ++failures;
  };
  check(rp1.conclusion == Conclusion::Pass, "SO-SHAFT-001 结论 PASS（V1 尺寸合格）");
  check(rp1.source == "STATION-TEMP-03" && rp1.dims[0].value == 24.995,
        "SO-SHAFT-001 报告保留 V1 来源与尺寸 24.995（不被后续 V2/V3 污染）");
  check(rp2.conclusion == Conclusion::Fail && rp2.dims[0].value == 25.050 &&
            rp2.source == "STATION-TEMP-07",
        "SO-SHAFT-002 报告绑定 V2：超差 25.050 / FAIL / 来源 STATION-TEMP-07");
  check(rp3.conclusion == Conclusion::Pass && rp3.dims[0].value == 25.008,
        "SO-SHAFT-003 报告绑定 V3：修正值 25.008 / PASS");
  auto latest = store->latest_signoff("SHAFT-2026-001");
  check(latest && latest->signoff_no == "SO-SHAFT-003" && latest->dims[0].value == 25.008,
        "零件最近一次签收是 SO-SHAFT-003 且其尺寸与签收同批");
  auto wrec = store->get_window("W-SHIFT-DEMO");
  check(wrec && wrec->entries.size() == 3 && wrec->fail_count == 1 && wrec->pass_count == 2,
        "窗口报告含 3 条签收（2 合格 1 不合格）且条目自包含");
  VerifyResult vr = store->verify_integrity();
  check(vr.ok, "全库完整性核对通过（" + std::to_string(vr.signoffs) + " 签收）");

  std::cout << "\n--- SO-SHAFT-001 报告 JSON ---\n" << to_json(rp1) << "\n";
  std::cout << "\n--- 统计 ---\n" << to_json(store->stats()) << "\n";
  if (failures) {
    std::cerr << "DEMO FAIL: " << failures << " 项自检未通过\n";
    return 1;
  }
  std::cout << "DEMO PASS: 尺寸与签收批次绑定不变量全部成立，重复签收号幂等。\n";
  return 0;
}

// ---------------- seed：确定性大数据集 ----------------
int cmd_seed(const Args& a) {
  std::string dir = a.get("dir", "runtime/seed-db");
  uint64_t seed = a.getu64("seed", 20261211);
  uint32_t parts = uint32_t(a.geti("parts", 200));
  uint32_t vpp = uint32_t(a.geti("versions-per-part", 20));
  uint32_t dims = uint32_t(a.geti("dims", 25));
  size_t batch = size_t(a.geti("batch", 2000));
  bool do_compact = a.has("compact");
  bool make_probes = !a.has("no-probes");  // 默认生成几个探针报告

  Options opt;
  opt.dir = dir;
  auto store = Store::open(opt);
  DemoDataset ds = make_demo_dataset(seed, parts, vpp, dims, 97);

  for (size_t i = 0; i < ds.versions.size(); i += batch) {
    size_t n = std::min(batch, ds.versions.size() - i);
    std::vector<MeasurementVersion> chunk(ds.versions.begin() + i,
                                         ds.versions.begin() + i + n);
    store->ingest_versions(chunk);
  }
  for (size_t i = 0; i < ds.requests.size(); i += batch) {
    size_t n = std::min(batch, ds.requests.size() - i);
    std::vector<SignoffRequest> chunk(ds.requests.begin() + i, ds.requests.begin() + i + n);
    store->signoff_batch(chunk);
  }
  if (make_probes) {
    uint64_t mid = uint64_t(ds.requests.size() / 2);
    uint64_t last = uint64_t(ds.requests.size()) - 1;
    for (uint64_t idx : {0ULL, mid, last}) {
      if (idx < ds.requests.size()) store->create_report(ds.requests[idx].signoff_no);
    }
    WindowReport w = store->build_window_now("W-SEED-ALL");
    store->persist_window(w);
  }
  if (do_compact) store->compact();
  VerifyResult vr = store->verify_integrity();
  std::cout << to_json(store->stats()) << "\n";
  print_verify(vr);
  return vr.ok ? 0 : 6;
}

// ---------------- 崩溃 worker ----------------
int cmd_crash_worker(const Args& a) {
  std::string dir = a.get("dir");
  std::string ready_file = a.get("ready-file");
  std::string acks_file = a.get("acks");
  int duration_ms = a.geti("duration-ms", 4000);
  uint64_t seed_versions = a.getu64("seed-versions", 4000);
  std::string hook = a.get("hook", "none");
  if (hook == "segment") test::set_crash_hook(test::CrashPoint::AfterSegmentRename);
  else if (hook == "manifest") test::set_crash_hook(test::CrashPoint::AfterManifestCommit);

  Options opt;
  opt.dir = dir;
  auto store = Store::open(opt);

  auto ack = [&](const std::string& line) {
    if (acks_file.empty()) return;
    FILE* f = std::fopen(acks_file.c_str(), "a");
    if (!f) return;
    std::fputs(line.c_str(), f);
    std::fputc('\n', f);
    std::fflush(f);
    int fd = fileno(f);
    if (fd >= 0) (void)fsync(fd);
    std::fclose(f);
  };

  // 固定的两组基础记录 + 一个重复签收号。
  store->ingest_version({"V-BASE-DUP", "PART-DUP", "STATION-TEMP-01", "G1", 0,
                        {{"d1", 10.001, 10.0, 0.02, -0.02}}});
  SignoffRequest dup_req{"SO-DUP", "PART-DUP", "V-BASE-DUP", "G1", "dup-inspector", 0};
  Signoff dup = store->signoff(dup_req);
  ack("D SO-DUP " + std::to_string(dup.commit_seq));

  for (int i = 1; i <= 3; ++i) {
    std::string vid = "V-BASE-A-" + std::to_string(i);
    store->ingest_version({vid, "PART-A", "STATION-TEMP-02", "G1", 0,
                           {{"d1", 10.0 + i * 0.001, 10.0, 0.02, -0.02}}});
    Signoff s = store->signoff({"SO-BASE-A-" + std::to_string(i), "PART-A", vid, "G1",
                                "ga", 0});
    ack("A SO-BASE-A-" + std::to_string(i) + " " + std::to_string(s.commit_seq));
  }
  for (int i = 1; i <= 3; ++i) {
    std::string vid = "V-BASE-B-" + std::to_string(i);
    store->ingest_version({vid, "PART-B", "STATION-TEMP-04", "G2", 0,
                           {{"d1", 10.0 - i * 0.001, 10.0, 0.02, -0.02}}});
    Signoff s = store->signoff({"SO-BASE-B-" + std::to_string(i), "PART-B", vid, "G2",
                                "gb", 0});
    ack("B SO-BASE-B-" + std::to_string(i) + " " + std::to_string(s.commit_seq));
  }

  if (hook != "none") {
    // 确定性崩溃点：压缩/落段走到钩子即终止（store->compact 内 _exit）。
    store->compact();
    std::cerr << "crash-worker: hook did not fire\n";
    return 99;
  }

  // 大量种子版本，让压缩窗口足够宽。
  DemoDataset seed = make_demo_dataset(20261211, uint32_t(seed_versions / 20 + 1), 20, 8, 0);
  std::vector<MeasurementVersion> sv(seed.versions.begin(),
                                      seed.versions.begin() +
                                          std::min<size_t>(seed_versions, seed.versions.size()));
  store->ingest_versions(sv);
  store->flush();  // 种子进入段文件，压缩合并有实质工作

  if (!ready_file.empty()) {
    FILE* f = std::fopen(ready_file.c_str(), "w");
    if (f) {
      std::fputs("ready\n", f);
      std::fflush(f);
      fsync(fileno(f));
      std::fclose(f);
    }
  }

  std::atomic<bool> stop{false};
  std::atomic<uint64_t> counter{0};

  auto group_writer = [&](const char* tag, const char* group, const char* station) {
    while (!stop.load()) {
      uint64_t i = counter.fetch_add(1) + 1;
      std::string no = std::string("SO-") + tag + "-" + std::to_string(i);
      std::string vid = std::string("V-") + tag + "-" + std::to_string(i);
      MeasurementVersion mv;
      mv.version_id = vid;
      mv.part_id = "PART-" + std::string(tag);
      mv.source = station;
      mv.group_id = group;
      mv.captured_at_ms = 0;
      bool fail = (i % 50 == 0);
      mv.dims = {{"outer_diameter", fail ? 26.05 : 25.0 + (i % 7) * 0.001, 25.0, 0.02, -0.01},
                 {"length", 120.0 + (i % 3) * 0.002, 120.0, 0.05, -0.05}};
      try {
        store->ingest_version(mv);
        Signoff s = store->signoff({no, mv.part_id, vid, group,
                                    std::string("inspector-") + tag, 0});
        ack(std::string(tag[0] == 'A' ? "A" : "B") + " " + no + " " +
            std::to_string(s.commit_seq));
      } catch (const std::exception& e) {
        std::cerr << "worker " << tag << " error: " << e.what() << "\n";
      }
    }
  };

  std::thread ta(group_writer, "A", "G1", "STATION-TEMP-02");
  std::thread tb(group_writer, "B", "G2", "STATION-TEMP-06");

  std::thread dup_thread([&] {
    while (!stop.load()) {
      try {
        Signoff s = store->signoff(dup_req);  // 反复重提同一业务签收号
        ack("D SO-DUP " + std::to_string(s.commit_seq));
      } catch (const std::exception& e) {
        std::cerr << "dup error: " << e.what() << "\n";
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
  });

  std::thread reporter([&] {
    while (!stop.load()) {
      try {
        (void)store->load_or_build_report("SO-DUP");
        WindowReport w = store->build_window_now("W-LIVE-READ");
        (void)w;
      } catch (...) {
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
  });

  std::thread compactor([&] {
    while (!stop.load()) {
      try {
        store->compact();
      } catch (const std::exception& e) {
        std::cerr << "compact error: " << e.what() << "\n";
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
  });

  auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(duration_ms);
  while (std::chrono::steady_clock::now() < deadline)
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
  stop.store(true);
  ta.join();
  tb.join();
  dup_thread.join();
  reporter.join();
  compactor.join();
  std::cout << "crash-worker finished cleanly\n";
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  Args a = parse_args(argc, argv);
  try {
    if (a.cmd == "demo") return cmd_demo(a);
    if (a.cmd == "seed") return cmd_seed(a);
    if (a.cmd == "crash-worker") return cmd_crash_worker(a);

    std::string dir = a.get("dir");
    if (dir.empty()) {
      std::cerr << "缺少 --dir；可用命令: demo seed ingest-version signoff report window "
                   "get-window compact flush stats verify crash-worker\n";
      return 2;
    }
    Options opt;
    opt.dir = dir;
    auto store = Store::open(opt);

    if (a.cmd == "ingest-version") {
      MeasurementVersion v;
      v.version_id = a.get("version-id");
      v.part_id = a.get("part");
      v.source = a.get("source", "STATION-UNKNOWN");
      v.group_id = a.get("group");
      v.captured_at_ms = int64_t(a.getu64("captured-at", 0));
      v.dims = parse_dims(a.get("dims"));
      store->ingest_version(v);
      std::cout << to_json(*store->get_version(v.version_id)) << "\n";
      return 0;
    }
    if (a.cmd == "signoff") {
      SignoffRequest req;
      req.signoff_no = a.get("no");
      req.part_id = a.get("part");
      req.version_id = a.get("version");
      req.group_id = a.get("group");
      req.signer = a.get("signer");
      req.signed_at_ms = int64_t(a.getu64("at", 0));
      Signoff s = store->signoff(req);
      std::cout << to_json(s) << "\n";
      return 0;
    }
    if (a.cmd == "report") {
      std::string no = a.get("no");
      Report r = a.has("persist") ? store->create_report(no)
                                  : store->load_or_build_report(no);
      std::cout << to_json(r) << "\n";
      return 0;
    }
    if (a.cmd == "window") {
      std::string id = a.get("id", "W-1");
      int64_t from = int64_t(a.getu64("from-ms", 0));
      int64_t to = a.has("to-ms") ? int64_t(a.getu64("to-ms", 0))
                                  : (std::numeric_limits<int64_t>::max)();
      WindowReport w = store->build_window_now(id, from, to);
      if (a.has("persist")) w = store->persist_window(w);
      std::cout << to_json(w) << "\n";
      return 0;
    }
    if (a.cmd == "get-window") {
      auto w = store->get_window(a.get("id"));
      if (!w) {
        std::cerr << "window not found\n";
        return 4;
      }
      std::cout << to_json(*w) << "\n";
      return 0;
    }
    if (a.cmd == "compact") {
      store->compact();
      std::cout << to_json(store->stats()) << "\n";
      return 0;
    }
    if (a.cmd == "flush") {
      store->flush();
      std::cout << to_json(store->stats()) << "\n";
      return 0;
    }
    if (a.cmd == "stats") {
      std::cout << to_json(store->stats()) << "\n";
      return 0;
    }
    if (a.cmd == "verify") {
      VerifyResult vr = store->verify_integrity();
      print_verify(vr);
      std::cout << "\n";
      return vr.ok ? 0 : 6;
    }
    std::cerr << "未知命令: " << a.cmd << "\n";
    return 2;
  } catch (const StoreError& e) {
    return print_error(e);
  } catch (const std::exception& e) {
    std::cerr << "{\"error\":\"" << e.what() << "\"}\n";
    return 1;
  }
}
