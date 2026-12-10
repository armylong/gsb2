// rpack 单元 + 对抗测试: 正常往返、去重归属、多轮重写、损坏隔离、畸形输入不崩溃。
#include <unistd.h>

#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <random>
#include <set>
#include <string>
#include <vector>

#include "checksum.hpp"
#include "codec.hpp"
#include "rpack/rpack.hpp"

namespace fs = std::filesystem;
using namespace rpack;

namespace {

int g_checks = 0;
int g_failures = 0;

void check(bool cond, const std::string& expr, const char* file, int line) {
  ++g_checks;
  if (!cond) {
    throw std::runtime_error(std::string("CHECK 失败: ") + expr + " @ " + file + ":" +
                             std::to_string(line));
  }
}

#define CHECK(cond) check((cond), #cond, __FILE__, __LINE__)

bool throwsCode(const std::function<void()>& fn, Err expected) {
  try {
    fn();
  } catch (const RpackError& e) {
    return e.code() == expected;
  } catch (...) {
    return false;
  }
  return false;
}

struct TempDir {
  fs::path path;
  static inline int counter = 0;
  TempDir() {
    path = fs::temp_directory_path() /
           ("rpack_test_" + std::to_string(::getpid()) + "_" + std::to_string(++counter));
    fs::create_directories(path);
  }
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
  }
  std::string at(const std::string& name) const { return (path / name).string(); }
};

std::vector<uint8_t> patternBytes(uint8_t seed, size_t n) {
  std::vector<uint8_t> v(n);
  for (size_t i = 0; i < n; ++i) {
    v[i] = static_cast<uint8_t>((seed + static_cast<unsigned>(i) * 37u + (i % 251)) & 0xFF);
  }
  return v;
}

class MemStream : public ContentStream {
 public:
  explicit MemStream(const std::vector<uint8_t>& v) : v_(v) {}
  size_t read(uint8_t* dst, size_t n) override {
    size_t got = std::min(n, v_.size() - pos_);
    if (got) std::memcpy(dst, v_.data() + pos_, got);
    pos_ += got;
    return got;
  }

 private:
  const std::vector<uint8_t>& v_;
  size_t pos_ = 0;
};

class MemProvider : public ContentProvider {
 public:
  std::map<std::string, std::vector<uint8_t>> content;
  std::optional<ContentIdentity> probe(const RecordRef& ref) override {
    auto it = content.find(ref.attachment.sourceHint);
    if (it == content.end()) {
      throw RpackError(Err::InvalidArgument, "测试缺少内容键: " + ref.attachment.sourceHint);
    }
    ContentIdentity id;
    id.size = it->second.size();
    id.sha256 = checksum::sha256Buffer(it->second.data(), it->second.size());
    checksum::Crc32 crc;
    crc.update(it->second.data(), it->second.size());
    id.crc32 = crc.value();
    return id;
  }
  std::unique_ptr<ContentStream> open(const RecordRef& ref) override {
    auto it = content.find(ref.attachment.sourceHint);
    if (it == content.end()) {
      throw RpackError(Err::InvalidArgument, "测试缺少内容键: " + ref.attachment.sourceHint);
    }
    return std::make_unique<MemStream>(it->second);
  }
};

struct ExpectedKey {
  std::string rid, vid, name;
  bool operator<(const ExpectedKey& o) const {
    return std::tie(rid, vid, name) < std::tie(o.rid, o.vid, o.name);
  }
};

Catalog buildTrickyCatalog(MemProvider& prov, std::map<ExpectedKey, std::vector<uint8_t>>& expect) {
  auto put = [&](const std::string& key, std::vector<uint8_t> bytes) {
    prov.content[key] = std::move(bytes);
    return key;
  };
  std::vector<uint8_t> oldUv = patternBytes(0x11, 12345);
  std::vector<uint8_t> newUv = patternBytes(0x22, 22000);
  std::vector<uint8_t> diag = patternBytes(0x33, 5000);
  std::vector<uint8_t> empty;
  std::vector<uint8_t> legacyBytes = {0xD7, 0xCF, 0xCD, 0xE2, 0xB9, 0xE2}; // GBK 中文样例
  std::vector<uint8_t> extraTlv = {0x7F, 'T', 'L', 'V', 0x01, 0x02, 0xFF};
  std::vector<uint8_t> misc = patternBytes(0x44, 333);

  put("old-uv", oldUv);
  put("new-uv", newUv);
  put("diag", diag);
  put("empty", empty);
  put("legacy-payload", misc);

  Catalog cat;
  Report r1;
  r1.id = "R1";
  r1.name = "紫外实验报告";
  {
    Version v1;
    v1.id = "v1";
    Attachment a;
    a.name = "紫外图.png";
    a.sourceHint = "old-uv";
    v1.attachments.push_back(a);
    expect[{r1.id, v1.id, a.name}] = oldUv;

    Attachment d;
    d.name = "说明图.svg";
    d.sourceHint = "diag";
    d.description = "同一份说明图的 UTF-8 说明";
    d.descriptionEncoding = 0;
    v1.attachments.push_back(d);
    expect[{r1.id, v1.id, d.name}] = diag;

    Attachment e;
    e.name = "空附件.txt";
    e.sourceHint = "empty";
    v1.attachments.push_back(e);
    expect[{r1.id, v1.id, e.name}] = empty;

    Attachment leg;
    leg.name = "旧版说明附件.bin";
    leg.sourceHint = "legacy-payload";
    leg.description = std::string(reinterpret_cast<const char*>(legacyBytes.data()),
                                  legacyBytes.size());
    leg.descriptionEncoding = 1; // 旧版 GBK, 看不懂也要原样留
    leg.extra = std::string(reinterpret_cast<const char*>(extraTlv.data()), extraTlv.size());
    v1.attachments.push_back(leg);
    expect[{r1.id, v1.id, leg.name}] = misc;
    r1.versions.push_back(std::move(v1));
  }
  {
    Version v2;
    v2.id = "v2";
    Attachment a;
    a.name = "紫外图.png"; // 与 v1 同名但内容已换成新紫外图
    a.sourceHint = "new-uv";
    a.description = "换图后的说明";
    v2.attachments.push_back(a);
    expect[{r1.id, v2.id, a.name}] = newUv;

    Attachment d;
    d.name = "说明图.svg"; // 同内容同名, 跨版本重复
    d.sourceHint = "diag";
    v2.attachments.push_back(d);
    expect[{r1.id, v2.id, d.name}] = diag;

    Attachment e;
    e.name = "空附件.txt";
    e.sourceHint = "empty";
    v2.attachments.push_back(e);
    expect[{r1.id, v2.id, e.name}] = empty;
    r1.versions.push_back(std::move(v2));
  }
  cat.reports.push_back(std::move(r1));

  Report r2;
  r2.id = "R2";
  r2.name = "另一份报告";
  {
    Version v1;
    v1.id = "v1";
    Attachment a;
    a.name = "紫外图.png"; // 跨报告同名同内容
    a.sourceHint = "old-uv";
    v1.attachments.push_back(a);
    expect[{r2.id, v1.id, a.name}] = oldUv;

    Attachment e;
    e.name = "空白内容";
    e.sourceHint = "empty"; // 不同记录键, 同样是空内容
    v1.attachments.push_back(e);
    expect[{r2.id, v1.id, e.name}] = empty;
    r2.versions.push_back(std::move(v1));
  }
  cat.reports.push_back(std::move(r2));
  return cat;
}

void assertAllBytes(const PackageReader& r,
                    const std::map<ExpectedKey, std::vector<uint8_t>>& expect) {
  for (const Report& rep : r.catalog().reports) {
    for (const Version& ver : rep.versions) {
      for (const Attachment& a : ver.attachments) {
        ExpectedKey k{rep.id, ver.id, a.name};
        auto it = expect.find(k);
        CHECK(it != expect.end());
        std::vector<uint8_t> got = r.readAttachment(a);
        CHECK(got == it->second);
      }
    }
  }
}

// ---- 测试用例 ----
void test_checksum_vectors() {
  std::string emptyHex = toHex(checksum::sha256Buffer(nullptr, 0));
  CHECK(emptyHex == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  const char* abc = "abc";
  std::string abcHex = toHex(checksum::sha256Buffer(
      reinterpret_cast<const uint8_t*>(abc), 3));
  CHECK(abcHex == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const char* digits = "123456789";
  CHECK(crc32Of(reinterpret_cast<const uint8_t*>(digits), 9) == 0xCBF43926u);
}

void test_tricky_roundtrip_and_dedup() {
  TempDir td;
  MemProvider prov;
  std::map<ExpectedKey, std::vector<uint8_t>> expect;
  Catalog cat = buildTrickyCatalog(prov, expect);
  std::string pkg = td.at("tricky.rpack");
  writePackage(pkg, cat, prov);

  std::unique_ptr<PackageReader> r = PackageReader::open(pkg);
  CHECK(r->catalog().reports.size() == 2);
  CHECK(r->blobs().size() == 5); // old-uv/new-uv/diag/empty/misc
  VerifyReport vr = r->verify();
  CHECK(vr.ok());
  CHECK(vr.attachmentCount == 9);
  assertAllBytes(*r, expect);

  // 同内容记录必须指向同一个 blob, 但逻辑记录各自独立。
  const Report* r1 = r->findReport("R1");
  const Version* v1 = r->findVersion(*r1, "v1");
  const Version* v2 = r->findVersion(*r1, "v2");
  const Report* r2 = r->findReport("R2");
  const Version* r2v1 = r->findVersion(*r2, "v1");
  uint32_t oldRef1 = v1->attachments[0].blobRef; // R1/v1 紫外图 old
  uint32_t newRef = v2->attachments[0].blobRef; // R1/v2 紫外图 new
  uint32_t oldRef2 = r2v1->attachments[0].blobRef; // R2/v1 紫外图 old
  CHECK(oldRef1 == oldRef2);
  CHECK(oldRef1 != newRef);
  uint32_t diagRef1 = v1->attachments[1].blobRef;
  uint32_t diagRef2 = v2->attachments[1].blobRef;
  CHECK(diagRef1 == diagRef2);
  // 三个空附件引用同一个空 blob。
  CHECK(v1->attachments[2].blobRef == v2->attachments[2].blobRef);
  CHECK(v1->attachments[2].blobRef == r2v1->attachments[1].blobRef);
  CHECK(r->blobs().at(v1->attachments[2].blobRef).contentSize == 0);

  // 旧版说明字节与扩展块逐字节保留。
  const Attachment& leg = v1->attachments[3];
  CHECK(leg.descriptionEncoding == 1);
  CHECK(leg.description.size() == 6);
  CHECK(static_cast<uint8_t>(leg.description[0]) == 0xD7);
  CHECK(leg.extra.size() == 7);
  CHECK(static_cast<uint8_t>(leg.extra[0]) == 0x7F);
}

void test_rename_many_cycles_preserves_attribution() {
  TempDir td;
  MemProvider prov;
  std::map<ExpectedKey, std::vector<uint8_t>> expect;
  Catalog cat = buildTrickyCatalog(prov, expect);
  std::string pkg = td.at("cycles.rpack");
  writePackage(pkg, cat, prov);

  std::string legacyDesc;
  {
    std::unique_ptr<PackageReader> r = PackageReader::open(pkg);
    const Report* r1 = r->findReport("R1");
    const Version* v1 = r->findVersion(*r1, "v1");
    legacyDesc = v1->attachments[3].description;
  }

  for (int cycle = 0; cycle < 12; ++cycle) {
    std::string newName = "改名报告-" + std::to_string(cycle);
    rewriteInPlace(pkg, [&](Catalog& c) {
      Report* rep = nullptr;
      for (Report& rr : c.reports)
        if (rr.id == "R1") rep = &rr;
      CHECK(rep != nullptr);
      rep->name = newName;
      // 每两轮顺手改一次 R2 的名字, 覆盖多个报告。
      if (cycle % 2 == 0) {
        for (Report& rr : c.reports)
          if (rr.id == "R2") rr.name = "R2改名-" + std::to_string(cycle);
      }
    });
    std::unique_ptr<PackageReader> r = PackageReader::open(pkg);
    CHECK(r->verify().ok());
    const Report* r1 = r->findReport("R1");
    CHECK(r1 != nullptr);
    CHECK(r1->name == "改名报告-" + std::to_string(cycle));
    assertAllBytes(*r, expect);
    const Version* v1 = r->findVersion(*r1, "v1");
    CHECK(v1->attachments[3].description == legacyDesc);
    CHECK(v1->attachments[3].descriptionEncoding == 1);
    CHECK(v1->attachments[3].extra.size() == 7);
  }
  // 重复“恒等重写”应得到字节完全一致的包(偏移/CRC 确定性)。
  std::string other = td.at("identity.rpack");
  rewritePackage(pkg, other, [](Catalog&) {});
  std::ifstream a(pkg, std::ios::binary), b(other, std::ios::binary);
  std::string sa((std::istreambuf_iterator<char>(a)), std::istreambuf_iterator<char>());
  std::string sb((std::istreambuf_iterator<char>(b)), std::istreambuf_iterator<char>());
  CHECK(sa == sb);
}

void test_corruption_isolation_and_scope() {
  TempDir td;
  MemProvider prov;
  std::vector<uint8_t> shared = patternBytes(0x5A, 8192);
  std::vector<uint8_t> uniq = patternBytes(0x5B, 100);
  std::vector<uint8_t> good = patternBytes(0x5C, 200);
  prov.content["S"] = shared;
  prov.content["U"] = uniq;
  prov.content["G"] = good;

  Catalog cat;
  Report r1;
  r1.id = "R1";
  r1.name = "受影响报告";
  Version v1;
  v1.id = "v1";
  Attachment s1;
  s1.name = "共享图";
  s1.sourceHint = "S";
  v1.attachments.push_back(s1);
  Attachment u;
  u.name = "独有数据";
  u.sourceHint = "U";
  v1.attachments.push_back(u);
  r1.versions.push_back(v1);
  cat.reports.push_back(r1);

  Report r2;
  r2.id = "R2";
  r2.name = "另一引用者";
  Version r2v1;
  r2v1.id = "v1";
  Attachment s2;
  s2.name = "共享图副本";
  s2.sourceHint = "S";
  r2v1.attachments.push_back(s2);
  r2.versions.push_back(r2v1);
  cat.reports.push_back(r2);

  Report r3;
  r3.id = "R3";
  r3.name = "无关报告";
  Version r3v1;
  r3v1.id = "v1";
  Attachment g;
  g.name = "好附件";
  g.sourceHint = "G";
  r3v1.attachments.push_back(g);
  r3.versions.push_back(r3v1);
  cat.reports.push_back(r3);

  std::string pkg = td.at("corrupt.rpack");
  writePackage(pkg, cat, prov);

  std::string sharedHash = toHex(checksum::sha256Buffer(shared.data(), shared.size()));
  uint64_t dataOff = 0;
  uint32_t sref = 0;
  {
    std::unique_ptr<PackageReader> r = PackageReader::open(pkg);
    bool found = false;
    for (uint32_t i = 0; i < r->blobs().size(); ++i) {
      if (r->blobs()[i].hashHex == sharedHash) {
        sref = i;
        dataOff = r->blobs()[i].frameOffset + kFrameHeaderSize;
        found = true;
      }
    }
    CHECK(found);
  }
  // 中途翻转共享 Blob 内容区的一个字节。
  {
    std::fstream f(pkg, std::ios::binary | std::ios::in | std::ios::out);
    uint64_t pos = dataOff + 123;
    f.seekp(static_cast<std::streamoff>(pos));
    char c = 0;
    f.read(&c, 1);
    c = static_cast<char>(static_cast<unsigned char>(c) ^ 0xFF);
    f.seekp(static_cast<std::streamoff>(pos));
    f.write(&c, 1);
  }

  VerifyReport vr = verifyPackageFile(pkg);
  CHECK(!vr.ok());
  CHECK(vr.damaged.size() == 1);
  CHECK(vr.damaged[0].blobRef == sref);
  CHECK(vr.damaged[0].code == "blob_hash");
  CHECK(vr.affected.size() == 2);
  std::set<std::string> scope;
  for (const RecordLocation& l : vr.affected) {
    scope.insert(l.reportId + "/" + l.versionId + "/" + l.attachmentName);
  }
  CHECK(scope.count("R1/v1/共享图"));
  CHECK(scope.count("R2/v1/共享图副本"));
  CHECK(vr.affectedVersions().size() == 2);

  // 索引仍然完整可读。
  std::unique_ptr<PackageReader> r = PackageReader::open(pkg);
  const Report* r3p = r->findReport("R3");
  const Version* r3v = r->findVersion(*r3p, "v1");
  CHECK(r->readAttachment(r3v->attachments[0]) == good);
  const Report* r1p = r->findReport("R1");
  const Version* r1v = r->findVersion(*r1p, "v1");
  CHECK(r->readAttachment(r1v->attachments[1]) == uniq); // 同版本另一个 Blob 完好
  CHECK(throwsCode([&] { (void)r->readAttachment(r1v->attachments[0]); }, Err::BlobHash));
  const Report* r2p = r->findReport("R2");
  const Version* r2v = r->findVersion(*r2p, "v1");
  CHECK(throwsCode([&] { (void)r->readAttachment(r2v->attachments[0]); }, Err::BlobHash));
}

void test_format_failures() {
  TempDir td;
  MemProvider prov;
  std::map<ExpectedKey, std::vector<uint8_t>> expect;
  Catalog cat = buildTrickyCatalog(prov, expect);
  std::string good = td.at("good.rpack");
  writePackage(good, cat, prov);

  std::vector<uint8_t> head(64);
  {
    std::ifstream f(good, std::ios::binary);
    f.read(reinterpret_cast<char*>(head.data()), 64);
  }
  uint64_t indexOff = codec::getU64(head.data() + 16);
  uint64_t indexLen = codec::getU64(head.data() + 24);
  uint64_t fileSize = fs::file_size(good);
  CHECK(indexOff + indexLen <= fileSize);

  // 根本不是包。
  {
    std::string garbage = td.at("garbage.rpack");
    std::ofstream g(garbage, std::ios::binary);
    g << std::string(200, 'x');
    g.close();
    CHECK(throwsCode([&] { PackageReader::open(garbage); }, Err::BadMagic));
  }

  // 各种截断长度: 必须给出明确的头/索引失败码, 绝不崩溃。
  std::vector<uint64_t> cuts = {0, 10, 32, 63, 64, 65, 100, indexOff, indexOff + 1,
                                indexOff + 8, fileSize - 1};
  for (uint64_t cut : cuts) {
    if (cut > fileSize) continue;
    std::string t = td.at("cut_" + std::to_string(cut) + ".rpack");
    fs::copy_file(good, t, fs::copy_options::overwrite_existing);
    fs::resize_file(t, cut);
    bool okCode = false;
    try {
      auto r = PackageReader::open(t);
      (void)r;
    } catch (const RpackError& e) {
      okCode = e.code() == Err::HeaderTruncated || e.code() == Err::IndexTruncated ||
               e.code() == Err::IndexCrc;
    }
    CHECK(okCode);
  }

  // 索引区翻一个字节 -> CRC 失败。
  {
    std::string t = td.at("indexflip.rpack");
    fs::copy_file(good, t, fs::copy_options::overwrite_existing);
    std::fstream f(t, std::ios::binary | std::ios::in | std::ios::out);
    f.seekg(static_cast<std::streamoff>(indexOff + 5));
    char c;
    f.read(&c, 1);
    c = static_cast<char>(c ^ 0x01);
    f.seekp(static_cast<std::streamoff>(indexOff + 5));
    f.write(&c, 1);
    f.close();
    CHECK(throwsCode([&] { PackageReader::open(t); }, Err::IndexCrc));
  }
  // 魔数/版本破坏。
  {
    std::string t = td.at("magicflip.rpack");
    fs::copy_file(good, t, fs::copy_options::overwrite_existing);
    std::fstream f(t, std::ios::binary | std::ios::in | std::ios::out);
    f.seekp(0);
    f.put('X');
    f.close();
    CHECK(throwsCode([&] { PackageReader::open(t); }, Err::BadMagic));
  }
  {
    std::string t = td.at("verflip.rpack");
    fs::copy_file(good, t, fs::copy_options::overwrite_existing);
    std::fstream f(t, std::ios::binary | std::ios::in | std::ios::out);
    f.seekp(8);
    f.put(99);
    f.close();
    CHECK(throwsCode([&] { PackageReader::open(t); }, Err::UnsupportedVersion));
  }
}

void test_mutation_fuzz_no_crash() {
  TempDir td;
  MemProvider prov;
  std::map<ExpectedKey, std::vector<uint8_t>> expect;
  Catalog cat = buildTrickyCatalog(prov, expect);
  std::string good = td.at("fuzz-base.rpack");
  writePackage(good, cat, prov);
  uint64_t size = fs::file_size(good);

  std::mt19937 rng(20261211);
  for (int i = 0; i < 200; ++i) {
    std::string t = td.at("mut.rpack");
    fs::copy_file(good, t, fs::copy_options::overwrite_existing);
    if (rng() % 3 == 0) {
      uint64_t cut = rng() % (size + 1);
      fs::resize_file(t, cut);
    } else {
      std::fstream f(t, std::ios::binary | std::ios::in | std::ios::out);
      int flips = 1 + rng() % 3;
      for (int k = 0; k < flips; ++k) {
        uint64_t off = rng() % size;
        f.seekg(static_cast<std::streamoff>(off));
        char c;
        f.read(&c, 1);
        c = static_cast<char>(static_cast<unsigned char>(c) ^
                              static_cast<char>(1u << (rng() % 8)));
        f.seekp(static_cast<std::streamoff>(off));
        f.write(&c, 1);
      }
    }
    try {
      auto r = PackageReader::open(t);
      VerifyReport vr = r->verify();
      for (const DamagedBlob& d : vr.damaged) (void)d;
    } catch (const RpackError&) {
      // 预期: 格式/索引/Blob 错误都被显式报告。
    } catch (const std::exception& e) {
      CHECK(false); // 任何其他异常都是健壮性缺陷
      std::cerr << "fuzz case " << i << " 抛出非 RpackError: " << e.what() << "\n";
    }
  }
}

void test_empty_only_and_empty_catalog() {
  TempDir td;
  MemProvider prov;
  prov.content["e"] = {};
  Catalog cat;
  Report r;
  r.id = "E";
  r.name = "空附件报告";
  Version v;
  v.id = "v1";
  Attachment a;
  a.name = "nothing";
  a.sourceHint = "e";
  v.attachments.push_back(a);
  r.versions.push_back(v);
  cat.reports.push_back(r);
  std::string pkg = td.at("empty.rpack");
  writePackage(pkg, cat, prov);
  std::unique_ptr<PackageReader> rd = PackageReader::open(pkg);
  CHECK(rd->blobs().size() == 1);
  CHECK(rd->blobs()[0].contentSize == 0);
  CHECK(rd->readAttachment(rd->catalog().reports[0].versions[0].attachments[0]).empty());
  CHECK(rd->verify().ok());

  Catalog emptyCat;
  std::string pkg2 = td.at("zeroreports.rpack");
  writePackage(pkg2, emptyCat, prov);
  std::unique_ptr<PackageReader> rd2 = PackageReader::open(pkg2);
  CHECK(rd2->catalog().reports.empty());
  CHECK(rd2->verify().ok());
}

struct TestCase {
  const char* name;
  void (*fn)();
};

}  // namespace

int main() {
  std::vector<TestCase> tests = {
      {"checksum_vectors", test_checksum_vectors},
      {"tricky_roundtrip_and_dedup", test_tricky_roundtrip_and_dedup},
      {"rename_many_cycles_preserves_attribution",
       test_rename_many_cycles_preserves_attribution},
      {"corruption_isolation_and_scope", test_corruption_isolation_and_scope},
      {"format_failures", test_format_failures},
      {"mutation_fuzz_no_crash", test_mutation_fuzz_no_crash},
      {"empty_only_and_empty_catalog", test_empty_only_and_empty_catalog},
  };
  for (const TestCase& t : tests) {
    int before = g_failures;
    std::cout << "[ RUN  ] " << t.name << std::endl;
    try {
      t.fn();
      std::cout << "[  OK  ] " << t.name << " (累计 CHECK " << g_checks << ")\n";
    } catch (const std::exception& e) {
      ++g_failures;
      std::cout << "[ FAIL ] " << t.name << ": " << e.what() << "\n";
    }
    (void)before;
  }
  std::cout << "\n==== " << (g_failures == 0 ? "全部通过" : "存在失败") << ": "
            << tests.size() - g_failures << "/" << tests.size() << " 个用例, "
            << g_checks << " 个断言 ====\n";
  return g_failures == 0 ? 0 : 1;
}
