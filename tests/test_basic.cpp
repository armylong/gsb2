// 要求 1 + 基础正确性：多版本、签收、报告字段/结论/来源绑定、幂等与窗口。
#include <cmath>
#include <thread>

#include "lathebatch/lathebatch.h"
#include "codec.h"
#include "compress.h"
#include "test_framework.h"
#include "test_util.h"

using namespace lathebatch;
using namespace lathebatch::detail;

namespace {
struct TempDir {
  std::string path;
  explicit TempDir(const std::string& p = "basic") : path(lbtest::temp_dir(p)) {}
  ~TempDir() { lbtest::remove_tree(path); }
};

MeasurementVersion make_version(const std::string& vid, const std::string& part,
                                const std::string& source, double od) {
  MeasurementVersion v;
  v.version_id = vid;
  v.part_id = part;
  v.source = source;
  v.group_id = "G1";
  v.captured_at_ms = 1733500000000LL;
  v.dims = {
      {"outer_diameter", od, 25.0, 0.020, -0.010},
      {"length", 120.0 + std::fmod(od, 0.01), 120.0, 0.050, -0.050},
      {"bore", 12.004, 12.0, 0.015, 0.0},
  };
  return v;
}
}  // namespace

LB_TEST(tolerance_boundary_semantics) {
  Dimension ok_hi{"d", 25.020, 25.0, 0.020, -0.010};   // 上边界算合格
  Dimension ok_lo{"d", 24.990, 25.0, 0.020, -0.010};   // 下边界算合格
  Dimension bad_hi{"d", 25.021, 25.0, 0.020, -0.010};
  Dimension bad_lo{"d", 24.989, 25.0, 0.020, -0.010};
  LB_CHECK(within_tolerance(ok_hi));
  LB_CHECK(within_tolerance(ok_lo));
  LB_CHECK(!within_tolerance(bad_hi));
  LB_CHECK(!within_tolerance(bad_lo));
  LB_CHECK(evaluate(make_version("v", "p", "s", 25.05)) == Conclusion::Fail);
  LB_CHECK(evaluate(make_version("v", "p", "s", 24.995)) == Conclusion::Pass);
}

LB_TEST(codec_and_lzss_roundtrip) {
  MeasurementVersion v = make_version("MV-X", "PART-X", "ST-1", 25.007);
  auto payload = encode_version_payload(v);
  MeasurementVersion u;
  LB_CHECK(decode_version_payload(payload.data(), payload.size(), u));
  LB_CHECK(u.version_id == v.version_id && u.part_id == v.part_id);
  LB_CHECK_EQ(u.dims.size(), v.dims.size());
  for (size_t i = 0; i < v.dims.size(); ++i) {
    LB_CHECK(u.dims[i].name == v.dims[i].name);
    LB_CHECK(std::memcmp(&u.dims[i].value, &v.dims[i].value, sizeof(double)) == 0);
  }
  Record rec{kRecReport, 7, "r:SO-1", encode_report_payload(Report{
                                         "R:SO-1", "SO-1", "P", "V", "fp", "S", "G",
                                         "a", 1, 7, Conclusion::Fail, v.dims, true})};
  auto env = encode_record(rec);
  Record r2;
  LB_CHECK(decode_record_bytes(env, r2));
  Report rp;
  LB_CHECK(decode_report_payload(r2.payload.data(), r2.payload.size(), rp));
  LB_CHECK(rp.signoff_no == "SO-1" && rp.dims.size() == 3 && rp.conclusion == Conclusion::Fail);

  // LZSS 对结构化重复数据与随机数据都必须无损。
  std::vector<uint8_t> data(20000);
  for (size_t i = 0; i < data.size(); ++i) data[i] = uint8_t("LATHE-BATCH-2026"[i % 16] ^ (i % 7));
  auto z = lzss_compress(data.data(), data.size());
  auto back = lzss_decompress(z.data(), z.size(), data.size());
  LB_CHECK(back.size() == data.size());
  LB_CHECK(std::memcmp(back.data(), data.data(), data.size()) == 0);
  auto cb = compress_block(data.data(), data.size());
  auto back2 = decompress_block(cb.codec, cb.stored.data(), cb.stored.size(), data.size());
  LB_CHECK(std::memcmp(back2.data(), data.data(), data.size()) == 0);
}

LB_TEST(req1_report_fields_belong_to_signoff_version) {
  TempDir td("req1");
  {
    auto store = Store::open(td.path);
    auto v1 = make_version("MV-1", "SHAFT-1", "STATION-TEMP-03", 24.995);  // 合格
    auto v2 = make_version("MV-2", "SHAFT-1", "STATION-TEMP-07", 25.050);  // 超差
    auto v3 = make_version("MV-3", "SHAFT-1", "STATION-TEMP-03", 25.008);  // 修正合格
    store->ingest_versions({v1, v2, v3});

    Signoff s1 = store->signoff({"SO-1", "SHAFT-1", "MV-1", "G1", "zhang", 1000});
    Signoff s2 = store->signoff({"SO-2", "SHAFT-1", "MV-2", "G2", "li", 2000});
    Signoff s3 = store->signoff({"SO-3", "SHAFT-1", "MV-3", "G1", "zhang", 3000});
    LB_CHECK(s1.conclusion == Conclusion::Pass);
    LB_CHECK(s2.conclusion == Conclusion::Fail);
    LB_CHECK(s3.conclusion == Conclusion::Pass);
    LB_CHECK(s1.source == "STATION-TEMP-03");
    LB_CHECK(s2.source == "STATION-TEMP-07");
    LB_CHECK(s1.dims[0].value == 24.995);
    LB_CHECK(s2.dims[0].value == 25.050);

    Report r1 = store->create_report("SO-1");
    Report r2 = store->create_report("SO-2");
    Report r3 = store->create_report("SO-3");
    LB_CHECK(r1.verified && r1.conclusion == Conclusion::Pass);
    LB_CHECK(r1.dims[0].value == 24.995 && r1.source == "STATION-TEMP-03");
    // 关键：旧签收报告不被后续版本改写。
    LB_CHECK(r2.dims[0].value == 25.050 && r2.conclusion == Conclusion::Fail &&
            r2.version_id == "MV-2");
    LB_CHECK(r3.dims[0].value == 25.008 && r3.version_id == "MV-3");

    auto latest = store->latest_signoff("SHAFT-1");
    LB_CHECK(latest.has_value() && latest->signoff_no == "SO-3");
    LB_CHECK(store->signoffs_for_part("SHAFT-1").size() == 3);

    WindowReport w = store->build_window_now("W1", 0, 5000);
    LB_CHECK(w.entries.size() == 3);
    LB_CHECK(w.pass_count == 2 && w.fail_count == 1);
    store->persist_window(w);
    store->compact();
    VerifyResult vr = store->verify_integrity();
    LB_CHECK(vr.ok);
    if (!vr.ok) for (auto& e : vr.errors) std::printf("  verify: %s\n", e.c_str());
  }
  // 重开后所有对应关系原样成立。
  auto store2 = Store::open(td.path);
  VerifyResult vr2 = store2->verify_integrity();
  LB_CHECK(vr2.ok);
  Report r1 = store2->load_or_build_report("SO-1");
  Report r2 = store2->get_report_record("SO-2").value();
  LB_CHECK(r1.dims[0].value == 24.995 && r1.conclusion == Conclusion::Pass);
  LB_CHECK(r2.dims[0].value == 25.050 && r2.conclusion == Conclusion::Fail);
  auto mv2 = store2->get_version("MV-2").value();
  LB_CHECK(r2.source == "STATION-TEMP-07" && r2.fingerprint == version_fingerprint(mv2));
  auto w = store2->get_window("W1");
  LB_CHECK(w.has_value() && w->entries.size() == 3 && w->content_hash.size() == 16);
  auto latest = store2->latest_signoff("SHAFT-1");
  LB_CHECK(latest->signoff_no == "SO-3" && latest->dims[0].value == 25.008);
}

LB_TEST(signoff_business_number_is_idempotent_key) {
  TempDir td("idem");
  auto store = Store::open(td.path);
  store->ingest_version(make_version("V1", "P1", "ST-1", 25.0));
  SignoffRequest req{"SO-DUP", "P1", "V1", "G1", "a", 100};
  Signoff a = store->signoff(req);
  Signoff b = store->signoff(req);  // 完全重复提交
  LB_CHECK_EQ(a.commit_seq, b.commit_seq);
  LB_CHECK(a.signoff_no == b.signoff_no && a.version_id == b.version_id);
  LB_CHECK(store->stats().signoff_count == 1);

  // 同一业务号绑定不同版本/零件 -> 冲突，绝不新建。
  store->ingest_version(make_version("V2", "P1", "ST-2", 25.01));
  SignoffRequest conflict{"SO-DUP", "P1", "V2", "G2", "b", 200};
  LB_CHECK_THROWS(store->signoff(conflict), ErrorCode::Conflict);
  LB_CHECK(store->stats().signoff_count == 1);
  auto still = store->get_signoff("SO-DUP").value();
  LB_CHECK(still.version_id == "V1" && still.group_id == "G1");

  // 同 version_id 不同内容重传 -> 冲突；同内容重传幂等。
  MeasurementVersion same = make_version("V1", "P1", "ST-1", 25.0);
  store->ingest_version(same);
  MeasurementVersion changed = make_version("V1", "P1", "ST-1", 24.0);
  LB_CHECK_THROWS(store->ingest_version(changed), ErrorCode::Conflict);

  // 不存在的版本签收 -> NotFound。
  LB_CHECK_THROWS(store->signoff({"SO-X", "P1", "NOPE", "G1", "a", 1}),
                  ErrorCode::NotFound);
}

LB_TEST(signoff_batch_is_one_atomic_txn) {
  TempDir td("batch");
  auto store = Store::open(td.path);
  std::vector<MeasurementVersion> vs;
  std::vector<SignoffRequest> reqs;
  for (int i = 0; i < 50; ++i) {
    std::string vid = "BV-" + std::to_string(i);
    vs.push_back(make_version(vid, "PB", "ST-B", 25.0 + (i % 5) * 0.001));
    reqs.push_back({"BSO-" + std::to_string(i), "PB", vid, (i % 2 ? "G1" : "G2"),
                    "ins", 1000 + i});
  }
  store->ingest_versions(vs);
  auto got = store->signoff_batch(reqs);
  LB_CHECK_EQ(got.size(), reqs.size());
  uint64_t seq = got[0].commit_seq;
  for (const auto& s : got) LB_CHECK_EQ(s.commit_seq, seq);  // 整批同序号
  LB_CHECK(store->stats().signoff_count == 50);
  // 批量重放：全部幂等返回。
  auto got2 = store->signoff_batch(reqs);
  LB_CHECK_EQ(got2[20].commit_seq, seq);
  LB_CHECK(store->stats().signoff_count == 50);
}

LB_TEST(persisted_report_is_immutable_and_idempotent) {
  TempDir td("report");
  auto store = Store::open(td.path);
  store->ingest_version(make_version("V", "P", "ST-X", 25.0));
  store->signoff({"S", "P", "V", "G1", "a", 1});
  Report r1 = store->create_report("S");
  uint64_t seq1 = store->stats().last_seq;
  Report r2 = store->create_report("S");  // 重复生成不新增记录
  LB_CHECK_EQ(seq1, store->stats().last_seq);
  LB_CHECK(r1.report_id == r2.report_id && r1.commit_seq == r2.commit_seq);
  LB_CHECK(store->stats().report_count == 1);
  WindowReport w1 = store->build_window_now("W");
  WindowReport w2 = store->persist_window(w1);
  WindowReport w3 = store->persist_window(w1);
  LB_CHECK(w2.content_hash == w3.content_hash);
  LB_CHECK(store->stats().window_count == 1);
}
