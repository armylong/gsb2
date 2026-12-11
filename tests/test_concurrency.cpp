// 要求 2：两组检验员并发修正同一零件时，签收记录与随后生成的报告严格对应，
// 不出现部分字段来自后续签收；两组已确认记录互不丢失、重复业务号收敛。
#include <atomic>
#include <chrono>
#include <mutex>
#include <thread>
#include <vector>

#include "lathebatch/lathebatch.h"
#include "codec.h"
#include "test_framework.h"
#include "test_util.h"

using namespace lathebatch;
using namespace lathebatch::detail;

namespace {
struct TempDir {
  std::string path;
  explicit TempDir(const std::string& p = "conc") : path(lbtest::temp_dir(p)) {}
  ~TempDir() { lbtest::remove_tree(path); }
};

// 逐字段核对一份报告与它所绑定的签收/版本完全同源。
void assert_report_matches(Store& store, const std::string& no) {
  Signoff s = store.get_signoff(no).value();
  Report r = store.create_report(no);  // 幂等；并发下也只存一份
  LB_CHECK(r.signoff_no == no);
  LB_CHECK(r.version_id == s.version_id);
  LB_CHECK(r.part_id == s.part_id);
  LB_CHECK(r.group_id == s.group_id);
  LB_CHECK(r.fingerprint == s.fingerprint);
  LB_CHECK(r.conclusion == s.conclusion);
  LB_CHECK(r.source == s.source);
  LB_CHECK(r.dims.size() == s.dims.size());
  for (size_t i = 0; i < r.dims.size(); ++i) {
    LB_CHECK(r.dims[i].name == s.dims[i].name);
    LB_CHECK(r.dims[i].value == s.dims[i].value);
    LB_CHECK(r.dims[i].nominal == s.dims[i].nominal);
  }
  // 报告里的尺寸必须能在版本记录中按指纹复现。
  auto mv = store.get_version(s.version_id).value();
  LB_CHECK(r.source == mv.source);
  LB_CHECK(r.dims[0].value == mv.dims[0].value);
  LB_CHECK(r.conclusion == evaluate(mv));
}
}  // namespace

LB_TEST(two_groups_concurrent_corrections_reports_always_consistent) {
  TempDir td("two_groups");
  constexpr int kPerGroup = 60;
  auto store = Store::open(td.path);

  // 两组各自的“固定签收号”对应固定修正版本，由重试线程反复提交（模拟超时重发）。
  store->ingest_version(MeasurementVersion{
      "V-DUP-G1", "PART-C", "STATION-TEMP-01", "G1", 0,
      {{"outer_diameter", 25.011, 25.0, 0.02, -0.01}}});
  store->ingest_version(MeasurementVersion{
      "V-DUP-G2", "PART-C", "STATION-TEMP-08", "G2", 0,
      {{"outer_diameter", 24.988, 25.0, 0.02, -0.01}}});
  SignoffRequest dup_g1{"SO-DUP-G1", "PART-C", "V-DUP-G1", "G1", "inspector-a", 0};
  SignoffRequest dup_g2{"SO-DUP-G2", "PART-C", "V-DUP-G2", "G2", "inspector-b", 0};
  store->signoff(dup_g1);
  store->signoff(dup_g2);

  std::atomic<int> errors{0};
  std::string first_error;
  std::mutex err_mu;
  auto record_error = [&](const std::string& e) {
    errors.fetch_add(1);
    std::lock_guard<std::mutex> lk(err_mu);
    if (first_error.empty()) first_error = e;
  };

  auto group_worker = [&](const char* tag, const char* group, const char* station,
                          int count) {
    try {
      for (int i = 1; i <= count; ++i) {
        std::string vid = std::string("CV-") + tag + "-" + std::to_string(i);
        std::string no = std::string("SO-C") + tag + "-" + std::to_string(i);
        double marker = 25.0 + double(i % 50) * 0.001 + (tag[0] == 'A' ? 0.0 : 0.0003);
        MeasurementVersion v;
        v.version_id = vid;
        v.part_id = "PART-C";
        v.source = station;
        v.group_id = group;
        v.captured_at_ms = 1733500000000LL + i;
        v.dims = {
            {"outer_diameter", marker, 25.0, 0.020, -0.010},
            {"length", 120.0 + double(i % 7) * 0.001, 120.0, 0.050, -0.050},
        };
        store->ingest_version(v);
        Signoff s = store->signoff({no, "PART-C", vid, group,
                                    std::string("inspector-") + tag, 0});
        if (s.version_id != vid || s.dims[0].value != marker || s.source != station)
          record_error("签收返回与请求不对应: " + no);
        // 签收后立刻生成报告并逐字段核对（与其它线程的写入并发）。
        assert_report_matches(*store, no);
      }
    } catch (const std::exception& e) {
      record_error(std::string("group ") + tag + ": " + e.what());
    }
  };

  auto dup_retry = [&](const SignoffRequest& req) {
    try {
      for (int i = 0; i < 40; ++i) {
        Signoff s = store->signoff(req);
        if (s.version_id != req.version_id)
          record_error("重复签收返回了不同版本: " + req.signoff_no);
        (void)store->load_or_build_report(req.signoff_no);
        std::this_thread::yield();
      }
    } catch (const std::exception& e) {
      record_error(std::string("dup retry: ") + e.what());
    }
  };

  // 报告/窗口读取线程：在写入风暴中反复构建窗口，任何跨字段拼接都会抛错。
  std::atomic<bool> stop_reader{false};
  std::thread reader([&] {
    try {
      uint64_t n = 0;
      while (!stop_reader.load()) {
        WindowReport w = store->build_window_now("W-CONC-READ");
        for (const WindowEntry& e : w.entries) {
          auto mv = store->get_version(e.version_id);
          if (!mv || e.fingerprint != version_fingerprint(*mv) ||
              e.dims[0].value != mv->dims[0].value || e.source != mv->source) {
            record_error("窗口条目与绑定版本不一致: " + e.signoff_no);
            return;
          }
        }
        if ((++n % 50) == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
    } catch (const std::exception& e) {
      record_error(std::string("reader: ") + e.what());
    }
  });

  std::thread ga(group_worker, "A", "G1", "STATION-TEMP-02", kPerGroup);
  std::thread gb(group_worker, "B", "G2", "STATION-TEMP-06", kPerGroup);
  std::thread da(dup_retry, dup_g1);
  std::thread db(dup_retry, dup_g2);
  ga.join();
  gb.join();
  da.join();
  db.join();
  stop_reader.store(true);
  reader.join();

  LB_CHECK_EQ(errors.load(), 0);
  if (errors.load()) std::printf("first concurrency error: %s\n", first_error.c_str());

  StoreStats st = store->stats();
  // 两组各 60 个唯一签收 + 2 个固定重复号，每个业务号在目录中只有一条。
  LB_CHECK_EQ(st.signoff_count, uint64_t(2 * kPerGroup + 2));
  LB_CHECK_EQ(st.version_count, uint64_t(2 * kPerGroup + 2));

  auto part_list = store->signoffs_for_part("PART-C");
  LB_CHECK_EQ(part_list.size(), static_cast<size_t>(2 * kPerGroup + 2));

  // 逐条复核所有签收的报告对应关系。
  for (int i = 1; i <= kPerGroup; ++i) {
    assert_report_matches(*store, "SO-CA-" + std::to_string(i));
    assert_report_matches(*store, "SO-CB-" + std::to_string(i));
  }
  assert_report_matches(*store, "SO-DUP-G1");
  assert_report_matches(*store, "SO-DUP-G2");

  VerifyResult vr = store->verify_integrity();
  LB_CHECK(vr.ok);
  if (!vr.ok)
    for (auto& e : vr.errors) std::printf("verify: %s\n", e.c_str());

  // 最近签收必须落在某个确定版本上，且报告自洽。
  auto latest = store->latest_signoff("PART-C");
  LB_CHECK(latest.has_value());
  Report lr = store->load_or_build_report(latest->signoff_no);
  LB_CHECK(lr.version_id == latest->version_id);
  LB_CHECK(lr.dims[0].value == latest->dims[0].value);

  // 压缩与并发读取交错后再核对（压缩线程在测试里由主线程在写入结束后触发多次）。
  for (int round = 0; round < 3; ++round) {
    store->compact();
    VerifyResult vr2 = store->verify_integrity();
    LB_CHECK(vr2.ok);
    assert_report_matches(*store, "SO-CA-7");
    assert_report_matches(*store, "SO-CB-13");
    assert_report_matches(*store, "SO-DUP-G2");
  }

  // 重开：两组记录与报告全部还在且对应。
  store.reset();
  auto store2 = Store::open(td.path);
  VerifyResult vr3 = store2->verify_integrity();
  LB_CHECK(vr3.ok);
  LB_CHECK_EQ(store2->stats().signoff_count, uint64_t(2 * kPerGroup + 2));
  for (int i = 1; i <= kPerGroup; i += 7) {
    Signoff a = store2->get_signoff("SO-CA-" + std::to_string(i)).value();
    Report r = store2->get_report_record("SO-CA-" + std::to_string(i)).value();
    LB_CHECK(r.dims[0].value == a.dims[0].value && r.source == a.source &&
            r.conclusion == a.conclusion);
    Signoff b = store2->get_signoff("SO-CB-" + std::to_string(i)).value();
    Report rb = store2->get_report_record("SO-CB-" + std::to_string(i)).value();
    LB_CHECK(rb.dims[0].value == b.dims[0].value && rb.source == b.source);
  }
  auto dup_after = store2->get_signoff("SO-DUP-G1").value();
  LB_CHECK(dup_after.version_id == "V-DUP-G1");
}

LB_TEST(concurrent_batch_signoffs_from_two_groups_no_lost_records) {
  TempDir td("batch_conc");
  auto store = Store::open(td.path);
  constexpr int kThreads = 8;
  constexpr int kPerThread = 25;
  std::atomic<int> ok{0};
  std::atomic<int> fail{0};
  std::vector<std::thread> ths;
  for (int t = 0; t < kThreads; ++t) {
    ths.emplace_back([&, t] {
      try {
        std::vector<MeasurementVersion> vs;
        std::vector<SignoffRequest> reqs;
        for (int i = 0; i < kPerThread; ++i) {
          uint64_t id = uint64_t(t) * 1000 + i;
          std::string vid = "CBV-" + std::to_string(id);
          vs.push_back(lbtest::make_test_version(
              vid, "PART-BATCH", "ST-" + std::to_string(t % 4),
              25.0 + (i % 10) * 0.002));
          reqs.push_back({"CBSO-" + std::to_string(id), "PART-BATCH", vid,
                          (t % 2 ? "G1" : "G2"), "w", 0});
        }
        store->ingest_versions(vs);
        auto got = store->signoff_batch(reqs);
        LB_CHECK_EQ(got.size(), reqs.size());
        ok.fetch_add(kPerThread);
      } catch (...) {
        fail.fetch_add(1);
      }
    });
  }
  for (auto& th : ths) th.join();
  LB_CHECK_EQ(fail.load(), 0);
  LB_CHECK_EQ(ok.load(), kThreads * kPerThread);
  LB_CHECK_EQ(store->stats().signoff_count, uint64_t(kThreads * kPerThread));
  VerifyResult vr = store->verify_integrity();
  LB_CHECK(vr.ok);
}
