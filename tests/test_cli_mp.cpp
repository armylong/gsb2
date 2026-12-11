// 端到端多进程：两个检验组以独立 CLI 进程并发签收同一批版本，
// 另有 10 个进程重发同一业务签收号；文件锁排队 + WAL 幂等保证不丢不重。
#include <atomic>
#include <chrono>
#include <string>
#include <thread>
#include <vector>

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
  explicit TempDir(const std::string& p = "mp") : path(lbtest::temp_dir(p)) {}
  ~TempDir() { lbtest::remove_tree(path); }
};

int run_verify_cli(const std::string& dir, std::string& output) {
  std::string log = dir + "/verify_cli.log";
  std::vector<std::string> args = {"verify", "--dir", dir};
  pid_t pid = lbtest::spawn_process(LATHE_CLI_BIN, args, log);
  int rc = lbtest::wait_exit(pid);
  output = lbtest::read_file(log);
  return rc;
}
}  // namespace

LB_TEST(multiprocess_two_groups_concurrent_cli_signoffs) {
  TempDir td("mp_cli");

  // 先用 CLI seed 建 16 个版本/签收（4 零件 × 4 版本 × 6 读数）。
  {
    std::string log = td.path + "/seed.log";
    std::vector<std::string> args = {"seed", "--dir", td.path, "--parts", "4",
                                    "--versions-per-part", "4", "--dims", "6",
                                    "--batch", "100", "--no-probes"};
    pid_t pid = lbtest::spawn_process(LATHE_CLI_BIN, args, log);
    LB_CHECK_EQ(lbtest::wait_exit(pid), 0);
  }

  // 并发拉起 30 个唯一签收进程（两组各 15）+ 10 个同一业务号重发进程。
  struct Job {
    std::vector<std::string> args;
    std::string log;
  };
  std::vector<Job> jobs;
  auto add_signoff = [&](const std::string& no, const std::string& part,
                         const std::string& version, const std::string& group) {
    static std::atomic<int> seq{0};
    int id = seq.fetch_add(1);
    jobs.push_back({{"signoff", "--dir", td.path, "--no", no, "--part", part,
                     "--version", version, "--group", group, "--signer",
                     "mp-" + std::to_string(id)},
                    td.path + "/mp_" + std::to_string(id) + ".log"});
  };
  // seed 数据集：part P-0000p 拥有版本 MV-%06d，vi ∈ [4p, 4p+3]。
  for (int k = 0; k < 15; ++k) {
    char vbuf[32], pbuf[32];
    std::snprintf(vbuf, sizeof(vbuf), "MV-%06d", k);            // MP-A 绑 vi=0..14
    std::snprintf(pbuf, sizeof(pbuf), "P-%0005d", k / 4);        // 所属零件
    add_signoff("MP-A-" + std::to_string(k + 1), pbuf, vbuf, "G1");

    int vi = 4 + (k % 4);                                        // MP-B 绑 vi=4..7 → P-00001
    std::snprintf(vbuf, sizeof(vbuf), "MV-%06d", vi);
    add_signoff("MP-B-" + std::to_string(k + 1), "P-00001", vbuf, "G2");
  }
  for (int i = 0; i < 10; ++i)
    add_signoff("MP-DUP", "P-00000", "MV-000002", "G1");

  std::vector<pid_t> pids;
  for (size_t i = 0; i < jobs.size(); ++i)
    pids.push_back(lbtest::spawn_process(LATHE_CLI_BIN, jobs[i].args, jobs[i].log));
  int failed = 0;
  for (size_t i = 0; i < pids.size(); ++i) {
    int rc = lbtest::wait_exit(pids[i]);
    if (rc != 0) {
      ++failed;
      std::printf("mp job %zu rc=%d log:\n%s\n", i, rc,
                  lbtest::file_exists(jobs[i].log) ? lbtest::read_file(jobs[i].log).c_str()
                                                   : "(no log)");
    }
  }
  LB_CHECK_EQ(failed, 0);

  auto store = Store::open(td.path);
  // seed 16 + MP-A 15 + MP-B 15 + MP-DUP 1 = 47。
  LB_CHECK_EQ(store->stats().signoff_count, 47u);
  VerifyResult vr = store->verify_integrity();
  LB_CHECK(vr.ok);
  for (int i = 1; i <= 15; ++i) {
    auto a = store->get_signoff("MP-A-" + std::to_string(i));
    auto b = store->get_signoff("MP-B-" + std::to_string(i));
    LB_CHECK(a.has_value() && b.has_value());
    Report ra = store->load_or_build_report("MP-A-" + std::to_string(i));
    LB_CHECK(ra.version_id == a->version_id && ra.dims[0].value == a->dims[0].value);
  }
  auto dup = store->get_signoff("MP-DUP").value();
  LB_CHECK(dup.version_id == "MV-000002" && dup.group_id == "G1");
  store.reset();  // 释放 LOCK，再让独立 CLI 进程核对

  // 再用独立 CLI 进程做全库核对，退出码必须为 0。
  std::string verify_out;
  int verify_rc = run_verify_cli(td.path, verify_out);
  LB_CHECK_EQ(verify_rc, 0);
  LB_CHECK(verify_out.find("\"ok\": true") != std::string::npos);
}
