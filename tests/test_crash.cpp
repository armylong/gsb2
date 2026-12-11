// 要求 4：保存与压缩交错时意外关闭后的崩溃恢复。
// 覆盖：WAL 残尾截断、压缩两个崩溃点的确定性进程死亡、随机 SIGKILL 工作负载、
// 崩溃后重提同一业务签收号不产生新版本、不吞掉另一组已确认记录。
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstring>
#include <fstream>
#include <map>
#include <sstream>
#include <thread>

#include "lathebatch/lathebatch.h"
#include "test_framework.h"
#include "test_util.h"

#ifndef LATHE_CLI_BIN
#define LATHE_CLI_BIN "lathe_cli"
#endif

using namespace lathebatch;

namespace {
struct TempDir {
  std::string path;
  explicit TempDir(const std::string& p = "crash") : path(lbtest::temp_dir(p)) {}
  ~TempDir() { lbtest::remove_tree(path); }
};

void wait_for_file(const std::string& p, int timeout_ms = 30000) {
  int waited = 0;
  while (!lbtest::file_exists(p) && waited < timeout_ms) {
    usleep(50 * 1000);
    waited += 50;
  }
  LB_CHECK(lbtest::file_exists(p));
}

// 解析 worker 的 ack 行："<TAG> <signoff_no> <seq>"。
std::map<std::string, uint64_t> parse_acks(const std::string& path) {
  std::map<std::string, uint64_t> acks;
  std::ifstream in(path);
  std::string line;
  while (std::getline(in, line)) {
    char tag = 0;
    std::string no;
    uint64_t seq = 0;
    std::istringstream iss(line);
    if ((iss >> tag >> no >> seq)) acks[no] = seq;  // 重复号保留首次/末次均可（seq 相同）
  }
  return acks;
}

void assert_signoff_consistent(Store& store, const std::string& no) {
  auto s = store.get_signoff(no);
  LB_CHECK(s.has_value());
  Report r = store.load_or_build_report(no);
  LB_CHECK(r.version_id == s->version_id);
  LB_CHECK(r.fingerprint == s->fingerprint);
  LB_CHECK(r.conclusion == s->conclusion);
  LB_CHECK(r.source == s->source);
  LB_CHECK(r.dims.size() == s->dims.size());
  LB_CHECK(r.dims[0].value == s->dims[0].value);
}
}  // namespace

LB_TEST(torn_wal_tail_discarded_commits_survive) {
  TempDir td("torn");
  {
    auto store = Store::open(td.path);
    for (int i = 0; i < 20; ++i) {
      std::string vid = "TV-" + std::to_string(i);
      store->ingest_version(lbtest::make_test_version(vid, "PART-T", "ST-T", 25.0 + i * 0.001));
      store->signoff({"TSO-" + std::to_string(i), "PART-T", vid, "G1", "t", 0});
    }
    LB_CHECK_EQ(store->stats().signoff_count, 20u);
  }
  // 模拟最后一次写入只落了半截/垃圾字节：追加一段无法构成完整帧的残尾。
  std::string wal = td.path + "/wal.log";
  {
    std::ofstream f(wal, std::ios::app | std::ios::binary);
    const unsigned char garbage[11] = {'L', 'W', 'A', 'L', 0, 1, 0, 1, 0xff, 0xff, 0xff};
    f.write(reinterpret_cast<const char*>(garbage), sizeof(garbage));
  }
  auto store2 = Store::open(td.path);  // 恢复时应截断残尾
  LB_CHECK_EQ(store2->stats().signoff_count, 20u);
  VerifyResult vr = store2->verify_integrity();
  LB_CHECK(vr.ok);
  for (int i = 0; i < 20; i += 3) assert_signoff_consistent(*store2, "TSO-" + std::to_string(i));
}

LB_TEST(crash_at_segment_rename_and_manifest_hook_recover) {
  for (const std::string& hook : {"segment", "manifest"}) {
    TempDir td(("hook_" + hook).c_str());
    std::string acks = td.path + "/acks.txt";
    std::string log = td.path + "/worker.log";
    std::vector<std::string> args = {"crash-worker", "--dir", td.path,
                                     "--hook", hook, "--acks", acks};
    pid_t pid = lbtest::spawn_process(LATHE_CLI_BIN, args, log);
    int rc = lbtest::wait_exit(pid);
    LB_CHECK_EQ(rc, 137);  // worker 在钩子点 _exit(137)，等价于意外终止

    auto store = Store::open(td.path);
    VerifyResult vr = store->verify_integrity();
    LB_CHECK(vr.ok);
    LB_CHECK_EQ(store->stats().signoff_count, 7u);  // DUP + A1..3 + B1..3
    LB_CHECK_EQ(store->stats().version_count, 7u);

    auto ack_map = parse_acks(acks);
    for (const std::string& no : {"SO-DUP", "SO-BASE-A-1", "SO-BASE-A-2", "SO-BASE-A-3",
                                  "SO-BASE-B-1", "SO-BASE-B-2", "SO-BASE-B-3"}) {
      LB_CHECK(ack_map.count(no) == 1);
      assert_signoff_consistent(*store, no);
    }
    uint64_t dup_seq = ack_map.at("SO-DUP");

    // 崩溃后重提同一业务签收号：返回原记录、原序号，不新建版本。
    SignoffRequest dup_req{"SO-DUP", "PART-DUP", "V-BASE-DUP", "G1", "dup-inspector", 0};
    Signoff again = store->signoff(dup_req);
    LB_CHECK_EQ(again.commit_seq, dup_seq);
    LB_CHECK_EQ(store->stats().signoff_count, 7u);

    // 另一组（父进程扮演）新确认的记录必须与原有两组共存。
    store->ingest_version(lbtest::make_test_version("V-PARENT-A", "PART-A", "ST-PA", 25.012));
    store->ingest_version(lbtest::make_test_version("V-PARENT-B", "PART-B", "ST-PB", 24.987));
    store->signoff({"SO-PARENT-A", "PART-A", "V-PARENT-A", "G1", "parent-a", 0});
    store->signoff({"SO-PARENT-B", "PART-B", "V-PARENT-B", "G2", "parent-b", 0});
    store->compact();
    LB_CHECK_EQ(store->stats().signoff_count, 9u);
    store.reset();

    auto store2 = Store::open(td.path);
    VerifyResult vr2 = store2->verify_integrity();
    LB_CHECK(vr2.ok);
    LB_CHECK_EQ(store2->stats().signoff_count, 9u);
    assert_signoff_consistent(*store2, "SO-BASE-A-2");
    assert_signoff_consistent(*store2, "SO-BASE-B-3");
    assert_signoff_consistent(*store2, "SO-PARENT-A");
    assert_signoff_consistent(*store2, "SO-PARENT-B");
    Signoff dup_after = store2->signoff(dup_req);
    LB_CHECK_EQ(dup_after.commit_seq, dup_seq);
    LB_CHECK_EQ(store2->stats().signoff_count, 9u);
  }
}

LB_TEST(random_sigkill_during_save_and_compact_keeps_both_groups) {
  TempDir td("sigkill");
  std::string acks = td.path + "/acks.txt";
  std::string ready = td.path + "/ready";
  std::string log = td.path + "/worker.log";

  std::vector<std::string> args = {"crash-worker",
                                  "--dir", td.path,
                                  "--acks", acks,
                                  "--ready-file", ready,
                                  "--duration-ms", "30000",
                                  "--seed-versions", "2500"};
  pid_t pid = lbtest::spawn_process(LATHE_CLI_BIN, args, log);
  wait_for_file(ready);
  // 让写入线程与压缩线程充分交错后，在任意时刻杀死整个进程。
  usleep(350 * 1000);
  int kill_rc = ::kill(pid, SIGKILL);
  LB_CHECK_EQ(kill_rc, 0);
  int status = 0;
  waitpid(pid, &status, 0);
  LB_CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL);

  std::map<std::string, uint64_t> ack_map = parse_acks(acks);
  LB_CHECK(ack_map.size() >= 7);  // 至少基础 7 个业务号都已落 ack

  auto store = Store::open(td.path);
  VerifyResult vr = store->verify_integrity();
  LB_CHECK(vr.ok);
  if (!vr.ok)
    for (auto& e : vr.errors) std::printf("sigkill verify: %s\n", e.c_str());

  // 所有 worker 已确认（写了 ack）的签收号都必须在重开后的库里且自洽。
  for (const auto& [no, seq] : ack_map) {
    if (no.rfind("SO-A-", 0) == 0 || no.rfind("SO-B-", 0) == 0 || no == "SO-DUP" ||
        no.rfind("SO-BASE-", 0) == 0) {
      auto s = store->get_signoff(no);
      LB_CHECK(s.has_value());
      if (s) {
        LB_CHECK_EQ(s->commit_seq, seq);
        assert_signoff_consistent(*store, no);
      }
    }
  }
  // 两组基础记录都在（没有互相吞掉）。
  for (const std::string& no : {"SO-BASE-A-1", "SO-BASE-A-2", "SO-BASE-A-3",
                                "SO-BASE-B-1", "SO-BASE-B-2", "SO-BASE-B-3", "SO-DUP"})
    LB_CHECK(store->get_signoff(no).has_value());

  // 重复提交固定业务签收号：幂等，不新增版本/记录。
  uint64_t dup_seq = ack_map.at("SO-DUP");
  Signoff dup = store->signoff({"SO-DUP", "PART-DUP", "V-BASE-DUP", "G1", "dup-inspector", 0});
  LB_CHECK_EQ(dup.commit_seq, dup_seq);

  // 崩溃后两组立刻可以继续签收。
  store->ingest_version(lbtest::make_test_version("V-RECOVER-A", "PART-A", "ST-RA", 25.02));
  store->ingest_version(lbtest::make_test_version("V-RECOVER-B", "PART-B", "ST-RB", 24.98));
  store->signoff({"SO-RECOVER-A", "PART-A", "V-RECOVER-A", "G1", "ra", 0});
  store->signoff({"SO-RECOVER-B", "PART-B", "V-RECOVER-B", "G2", "rb", 0});
  store->compact();
  store.reset();

  auto store2 = Store::open(td.path);
  VerifyResult vr2 = store2->verify_integrity();
  LB_CHECK(vr2.ok);
  LB_CHECK(store2->get_signoff("SO-RECOVER-A").has_value());
  LB_CHECK(store2->get_signoff("SO-RECOVER-B").has_value());
  Signoff dup2 = store2->signoff({"SO-DUP", "PART-DUP", "V-BASE-DUP", "G1", "dup-inspector", 0});
  LB_CHECK_EQ(dup2.commit_seq, dup_seq);
}
