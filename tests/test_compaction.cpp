// 要求 3：持续运行中压缩旧数据时，被快照钉住的历史样品与已落盘窗口报告不变；
// 压缩与并发写入交错后数据完整、重开一致。
#include <algorithm>
#include <atomic>
#include <chrono>
#include <thread>

#include "lathebatch/lathebatch.h"
#include "common.h"
#include "test_framework.h"
#include "test_util.h"

using namespace lathebatch;
using namespace lathebatch::detail;

namespace {
struct TempDir {
  std::string path;
  explicit TempDir(const std::string& p = "compact") : path(lbtest::temp_dir(p)) {}
  ~TempDir() { lbtest::remove_tree(path); }
};

void load_dataset(Store& store, uint64_t seed, uint32_t parts, uint32_t vpp, uint32_t dims) {
  DemoDataset ds = make_demo_dataset(seed, parts, vpp, dims, 97);
  for (size_t i = 0; i < ds.versions.size(); i += 200) {
    size_t n = std::min<size_t>(200, ds.versions.size() - i);
    store.ingest_versions(std::vector<MeasurementVersion>(ds.versions.begin() + i,
                                                          ds.versions.begin() + i + n));
  }
  for (size_t i = 0; i < ds.requests.size(); i += 200) {
    size_t n = std::min<size_t>(200, ds.requests.size() - i);
    store.signoff_batch(std::vector<SignoffRequest>(ds.requests.begin() + i,
                                                   ds.requests.begin() + i + n));
  }
}
}  // namespace

LB_TEST(compaction_pins_old_files_and_freezes_window_report) {
  TempDir td("pin");
  std::string w1_json_before;
  std::string w1_hash_before;
  std::vector<std::pair<std::string, double>> old_samples;
  uint64_t w1_entries = 0;

  {
    auto store = Store::open(td.path);
    load_dataset(*store, 777, 30, 10, 12);  // 300 版本 / 300 签收 / 3600 读数
    store->flush();  // 全部进入段文件

    WindowReport w1 = store->build_window_now("W-W1");
    LB_CHECK_EQ(w1.entries.size(), 300u);
    store->persist_window(w1);
    w1_entries = w1.entries.size();
    w1_hash_before = w1.content_hash;
    w1_json_before = to_json(w1);

    // 钉住当前快照：此后的压缩不得改变它能读到的历史样品。
    Snapshot snap = store->snapshot();
    LB_CHECK(snap.valid());
    for (uint64_t vi : {0ULL, 1ULL, 97ULL, 123ULL, 299ULL}) {
      char buf[32];
      std::snprintf(buf, sizeof(buf), "MV-%06llu", (unsigned long long)vi);
      std::string vid = buf;
      auto v = snap.read_version(vid);
      LB_CHECK(v.has_value());
      old_samples.emplace_back(vid, v->dims[0].value);
    }

    // 第一次全量压缩：生成新段，旧段因快照钉住必须仍在磁盘上。
    store->compact();
    LB_CHECK(lbtest::file_exists(td.path + "/segments/seg-000001.sst"));
    LB_CHECK(lbtest::file_exists(td.path + "/segments/seg-000002.sst"));

    // 压缩期间持续写入新修正，并生成新窗口；旧快照与 W1 必须纹丝不动。
    for (int round = 0; round < 4; ++round) {
      for (int i = 0; i < 10; ++i) {
        uint64_t id = 10000ULL + uint64_t(round) * 100 + i;
        std::string vid = "MV-NEW-" + std::to_string(id);
        std::string no = "SO-NEW-" + std::to_string(id);
        MeasurementVersion v = lbtest::make_test_version(vid, "P-00001", "STATION-TEMP-0" +
                                                                          std::to_string(1 + round % 8),
                                                         25.0 + (i %  5) * 0.002);
        store->ingest_version(v);
        store->signoff({no, "P-00001", vid, (round % 2 ? "G1" : "G2"), "new-inspector", 0});
      }
      store->compact();

      // 旧快照读到的历史样品逐值不变。
      for (auto& [vid, val] : old_samples) {
        auto v = snap.read_version(vid);
        LB_CHECK(v.has_value());
        LB_CHECK(v->dims[0].value == val);
      }
      // 已落盘的 W1 内容/哈希/JSON 不变。
      auto w1_now = store->get_window("W-W1");
      LB_CHECK(w1_now.has_value());
      LB_CHECK_EQ(w1_now->content_hash, w1_hash_before);
      LB_CHECK_EQ(to_json(*w1_now), w1_json_before);
      LB_CHECK_EQ(w1_now->entries.size(), w1_entries);

      // 旧快照的时间窗视图仍然只有压缩前的 300 条。
      WindowReport old_view = store->build_window("W-OLD-VIEW", snap);
      LB_CHECK_EQ(old_view.entries.size(), w1_entries);
    }

    VerifyResult vr = store->verify_integrity();
    LB_CHECK(vr.ok);
    if (!vr.ok)
      for (auto& e : vr.errors) std::printf("pin verify: %s\n", e.c_str());

    // 释放快照后再压缩一次：旧段应被延迟回收，新数据与 W1 仍可经当前段读取。
    snap = Snapshot{};
    store->compact();
    LB_CHECK(!lbtest::file_exists(td.path + "/segments/seg-000001.sst"));
    auto w1_after_gc = store->get_window("W-W1");
    LB_CHECK(w1_after_gc.has_value() && w1_after_gc->content_hash == w1_hash_before);
    auto v_old = store->get_version("MV-000299");
    LB_CHECK(v_old.has_value());
    store.reset();
  }

  // 重开：压缩 + 回收 + 崩溃安全的清单之后，W1 与历史样品仍与最初完全一致。
  auto store2 = Store::open(td.path);
  VerifyResult vr2 = store2->verify_integrity();
  LB_CHECK(vr2.ok);
  auto w1 = store2->get_window("W-W1");
  LB_CHECK(w1.has_value());
  LB_CHECK_EQ(w1->content_hash, w1_hash_before);
  LB_CHECK_EQ(to_json(*w1), w1_json_before);
  for (auto& [vid, val] : old_samples) {
    auto v = store2->get_version(vid);
    LB_CHECK(v.has_value());
    LB_CHECK(v->dims[0].value == val);
  }
  LB_CHECK(store2->stats().signoff_count == 300 + 40);
}

LB_TEST(compaction_runs_concurrently_with_writes) {
  TempDir td("compact_conc");
  Options opt;
  opt.dir = td.path;
  opt.memtable_max_records = 128;  // 频繁落段，制造压缩/保存交错
  auto store = Store::open(opt);

  std::atomic<bool> stop{false};
  std::atomic<int> writer_errors{0};
  std::vector<std::thread> writers;
  for (int t = 0; t < 3; ++t) {
    writers.emplace_back([&, t] {
      try {
        for (int i = 0; i < 120; ++i) {
          uint64_t id = uint64_t(t) * 10000 + i;
          std::string vid = "CW-" + std::to_string(id);
          std::string no = "CSO-" + std::to_string(id);
          store->ingest_version(lbtest::make_test_version(
              vid, "PART-CW", "ST-" + std::to_string(t), 25.0 + (i %  20) * 0.001));
          store->signoff({no, "PART-CW", vid, (t % 2 ? "G1" : "G2"), "w", 0});
          if (i %  10 == 0) (void)store->load_or_build_report(no);
        }
      } catch (const std::exception& e) {
        writer_errors.fetch_add(1);
        std::printf("writer %d error: %s\n", t, e.what());
      }
    });
  }
  std::thread compactor([&] {
    while (!stop.load()) {
      try {
        store->compact();
      } catch (const std::exception& e) {
        std::printf("compactor error: %s\n", e.what());
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(3));
    }
  });
  for (auto& th : writers) th.join();
  stop.store(true);
  compactor.join();

  LB_CHECK_EQ(writer_errors.load(), 0);
  LB_CHECK_EQ(store->stats().signoff_count, 360u);
  VerifyResult vr = store->verify_integrity();
  LB_CHECK(vr.ok);
  if (!vr.ok)
    for (auto& e : vr.errors) std::printf("conc-compact verify: %s\n", e.c_str());

  store->compact();
  store.reset();  // 释放锁后再“重开”
  auto store2 = Store::open(td.path);
  VerifyResult vr2 = store2->verify_integrity();
  LB_CHECK(vr2.ok);
  LB_CHECK_EQ(store2->stats().signoff_count, 360u);
  for (int i = 0; i < 120; i += 13) {
    std::string no = "CSO-" + std::to_string(i);  // t=0 的记录
    auto s = store2->get_signoff(no);
    LB_CHECK(s.has_value());
    Report r = store2->load_or_build_report(no);
    LB_CHECK(r.conclusion == s->conclusion && r.dims[0].value == s->dims[0].value);
  }
}
