// rpack 命令行: pack / list / info / export / export-all / rename / verify。
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <map>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "checksum.hpp"
#include "minijson.hpp"
#include "rpack/rpack.hpp"

namespace fs = std::filesystem;
using namespace rpack;

namespace {

struct CliArgs {
  bool json = false;
  std::vector<std::string> pos;
  std::map<std::string, std::string> kv;
};

void printHelp() {
  std::printf(
      "rpack —— 离线实验报告附件包 (格式 v1, C++17, 零依赖)\n"
      "\n"
      "用法:\n"
      "  rpack pack <manifest.json> -o <pkg.rpack>\n"
      "      按清单打包; 清单内 file 相对清单目录, 缺省 file 表示空内容附件;\n"
      "      description 可为字符串, 或 {\"raw_hex\":\"...\",\"encoding\":1} 保留旧版说明字节。\n"
      "  rpack list <pkg.rpack> [--json]            列出报告/版本/附件目录\n"
      "  rpack info <pkg.rpack> [--json]            体积/去重/内存统计\n"
      "  rpack verify <pkg.rpack> [--json]          逐 Blob 校验并报告损坏作用域\n"
      "  rpack export <pkg.rpack> -r <报告id> -v <版本id> -o <目录> [--json]\n"
      "      导出指定报告版本(流式, 逐附件校验)\n"
      "  rpack export-all <pkg.rpack> -o <目录> [--json]\n"
      "      导出全部报告版本并写 catalog.json\n"
      "  rpack rename <pkg.rpack> <报告id> <新名称>\n"
      "      仅改报告名称并原子重写整包, 所有说明/扩展字节原样保留\n"
      "\n"
      "退出码: 0 成功; 1 IO/未知错误; 2 附件损坏(已给出受影响范围);\n"
      "        3 包/索引格式错误或不完整; 4 参数/清单错误; 5 报告或版本不存在。\n"
      "全局开关: --json 以 JSON 输出结果与错误。\n");
}

CliArgs parseArgs(int argc, char** argv) {
  CliArgs a;
  std::map<std::string, std::string> shortToLong = {
      {"o", "out"}, {"r", "report"}, {"v", "version"}};
  for (int i = 1; i < argc; ++i) {
    std::string s = argv[i];
    if (s == "--json") {
      a.json = true;
    } else if (s == "-h" || s == "--help") {
      printHelp();
      std::exit(0);
    } else if (s == "--version") {
      std::printf("rpack 1.0.0 (package format v1)\n");
      std::exit(0);
    } else if (s.rfind("--", 0) == 0) {
      std::string key = s.substr(2);
      if (i + 1 < argc && std::string(argv[i + 1]).rfind("-", 0) != 0) {
        a.kv[key] = argv[++i];
      } else {
        a.kv[key] = "true";
      }
    } else if (s.rfind("-", 0) == 0 && s.size() == 2) {
      auto it = shortToLong.find(s.substr(1));
      if (it == shortToLong.end()) {
        throw RpackError(Err::InvalidArgument, "未知参数: " + s);
      }
      if (i + 1 >= argc) throw RpackError(Err::InvalidArgument, "参数 " + s + " 缺少值");
      a.kv[it->second] = argv[++i];
    } else {
      a.pos.push_back(s);
    }
  }
  return a;
}

std::string readTextFile(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw RpackError(Err::Io, "无法读取文件: " + path);
  std::string s((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  if (in.fail() && !in.eof()) throw RpackError(Err::Io, "读取失败: " + path);
  return s;
}

std::string hexDecode(const std::string& hex) {
  if (hex.size() % 2 != 0) throw RpackError(Err::InvalidArgument, "raw_hex 长度为奇数");
  auto val = [](char c) -> int {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
  };
  std::string out;
  out.reserve(hex.size() / 2);
  for (size_t i = 0; i < hex.size(); i += 2) {
    int hi = val(hex[i]), lo = val(hex[i + 1]);
    if (hi < 0 || lo < 0) throw RpackError(Err::InvalidArgument, "raw_hex 含非十六进制字符");
    out.push_back(static_cast<char>((hi << 4) | lo));
  }
  return out;
}

std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  out.push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c)); // UTF-8 原样透传
        }
    }
  }
  out.push_back('"');
  return out;
}

// 把附件显示名变成安全的导出名(保留中文等 UTF-8 字符)。
std::string safeExportName(const std::string& name, uint32_t index) {
  std::string base;
  for (char ch : name) {
    unsigned char c = static_cast<unsigned char>(ch);
    if (c == '/' || c == '\\' || c == ':' || c == '\0' || c < 0x20) {
      base.push_back('_');
    } else {
      base.push_back(ch);
    }
  }
  // 去掉首尾空格/点, 避免 "." / ".." 或隐藏目录歧义。
  while (!base.empty() && (base.front() == ' ' || base.front() == '.')) base.erase(base.begin());
  while (!base.empty() && (base.back() == ' ' || base.back() == '.')) base.pop_back();
  if (base.empty()) base = "attachment-" + std::to_string(index + 1);
  if (base.size() > 180) base.resize(180);
  return base;
}

// ---- 打包用内容源 ----
class FileStream : public ContentStream {
 public:
  explicit FileStream(std::string path) : in_(path, std::ios::binary) {
    if (!in_) throw RpackError(Err::Io, "无法打开附件文件: " + path);
  }
  size_t read(uint8_t* dst, size_t n) override {
    in_.read(reinterpret_cast<char*>(dst), static_cast<std::streamsize>(n));
    std::streamsize g = in_.gcount();
    return g < 0 ? 0 : static_cast<size_t>(g);
  }

 private:
  std::ifstream in_;
};

class EmptyStream : public ContentStream {
 public:
  size_t read(uint8_t*, size_t) override { return 0; }
};

class FileContentProvider : public ContentProvider {
 public:
  std::optional<ContentIdentity> probe(const RecordRef& ref) override {
    const std::string& p = ref.attachment.sourceHint;
    if (p.empty()) {
      ContentIdentity id;
      id.sha256 = checksum::sha256Buffer(nullptr, 0);
      id.crc32 = 0;
      id.size = 0;
      return id;
    }
    auto it = cache_.find(p);
    if (it != cache_.end()) return it->second;
    ContentIdentity id = hashFile(p);
    cache_.emplace(p, id);
    return id;
  }

  std::unique_ptr<ContentStream> open(const RecordRef& ref) override {
    const std::string& p = ref.attachment.sourceHint;
    if (p.empty()) return std::make_unique<EmptyStream>();
    return std::make_unique<FileStream>(p);
  }

 private:
  static ContentIdentity hashFile(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw RpackError(Err::Io, "无法打开附件文件: " + path);
    checksum::Sha256 sha;
    checksum::Crc32 crc;
    std::vector<uint8_t> buf(kChunkSize);
    ContentIdentity id;
    while (true) {
      in.read(reinterpret_cast<char*>(buf.data()),
              static_cast<std::streamsize>(buf.size()));
      std::streamsize g = in.gcount();
      if (g <= 0) break;
      sha.update(buf.data(), static_cast<size_t>(g));
      crc.update(buf.data(), static_cast<size_t>(g));
      id.size += static_cast<uint64_t>(g);
    }
    id.sha256 = sha.finalize();
    id.crc32 = crc.value();
    return id;
  }
  std::map<std::string, ContentIdentity> cache_;
};

Catalog buildCatalogFromManifest(const std::string& manifestPath) {
  std::string text = readTextFile(manifestPath);
  json::Value root;
  try {
    root = json::parseJson(text);
  } catch (const std::exception& e) {
    throw RpackError(Err::InvalidArgument, std::string("清单不是合法 JSON: ") + e.what());
  }
  if (!root.isObject() || !root.has("reports") || !root.at("reports").isArray()) {
    throw RpackError(Err::InvalidArgument, "清单根对象必须包含 reports 数组");
  }
  fs::path base = fs::path(manifestPath).parent_path();
  if (base.empty()) base = ".";
  base = fs::absolute(base);

  Catalog cat;
  for (const json::Value& rv : root.at("reports").asArray()) {
    if (!rv.isObject() || !rv.has("id") || !rv.at("id").isString()) {
      throw RpackError(Err::InvalidArgument, "每个报告必须有字符串 id");
    }
    Report rep;
    rep.id = rv.at("id").asString();
    rep.name = rv.has("name") && rv.at("name").isString() ? rv.at("name").asString() : "";
    if (!rv.has("versions") || !rv.at("versions").isArray()) {
      throw RpackError(Err::InvalidArgument, "报告 " + rep.id + " 缺少 versions 数组");
    }
    for (const json::Value& vv : rv.at("versions").asArray()) {
      if (!vv.isObject() || !vv.has("id") || !vv.at("id").isString()) {
        throw RpackError(Err::InvalidArgument, "报告 " + rep.id + " 下每个版本必须有 id");
      }
      Version ver;
      ver.id = vv.at("id").asString();
      if (!vv.has("attachments") || !vv.at("attachments").isArray()) {
        throw RpackError(Err::InvalidArgument,
                         "报告 " + rep.id + "/" + ver.id + " 缺少 attachments 数组");
      }
      for (const json::Value& av : vv.at("attachments").asArray()) {
        if (!av.isObject()) throw RpackError(Err::InvalidArgument, "附件必须是对象");
        Attachment a;
        a.name = av.has("name") && av.at("name").isString() ? av.at("name").asString() : "";
        if (av.has("description")) {
          const json::Value& d = av.at("description");
          if (d.isString()) {
            a.description = d.asString();
            a.descriptionEncoding = 0;
          } else if (d.isObject()) {
            if (d.has("raw_hex") && d.at("raw_hex").isString()) {
              a.description = hexDecode(d.at("raw_hex").asString());
            } else if (d.has("text") && d.at("text").isString()) {
              a.description = d.at("text").asString();
            }
            a.descriptionEncoding = static_cast<uint8_t>(
                d.has("encoding") ? d.at("encoding").asInt(1) : 1);
          } else {
            throw RpackError(Err::InvalidArgument,
                             "附件 " + a.name + " 的 description 必须是字符串或对象");
          }
        }
        if (av.has("description_encoding") && av.at("description_encoding").isNumber()) {
          a.descriptionEncoding =
              static_cast<uint8_t>(av.at("description_encoding").asInt());
        }
        std::string file = av.has("file") && av.at("file").isString() ?
                               av.at("file").asString() : "";
        if (!file.empty()) {
          fs::path fp(file);
          if (fp.is_relative()) fp = base / fp;
          std::error_code ec;
          a.sourceHint = fs::weakly_canonical(fp, ec).string();
          if (ec) a.sourceHint = fp.string();
        }
        ver.attachments.push_back(std::move(a));
      }
      rep.versions.push_back(std::move(ver));
    }
    cat.reports.push_back(std::move(rep));
  }
  return cat;
}

// ---- JSON 目录输出 ----
std::string buildCatalogJson(const PackageReader& r, const std::string& pkgPath) {
  std::string s;
  s += "{";
  s += "\"ok\":true,\"format\":\"rpack\",\"format_version\":1,";
  s += "\"path\":" + jsonEscape(pkgPath) + ",";
  s += "\"package_bytes\":" + std::to_string(r.fileSize()) + ",";
  uint64_t logical = 0, distinct = 0;
  uint32_t rc = 0, vc = 0, ac = 0;
  for (const BlobInfo& b : r.blobs()) distinct += b.contentSize;
  s += "\"blob_count\":" + std::to_string(r.blobs().size()) + ",";
  s += "\"reports\":[";
  for (const Report& rep : r.catalog().reports) {
    ++rc;
    if (rc > 1) s += ",";
    s += "{\"id\":" + jsonEscape(rep.id) + ",\"name\":" + jsonEscape(rep.name) +
         ",\"versions\":[";
    for (size_t vi = 0; vi < rep.versions.size(); ++vi) {
      const Version& ver = rep.versions[vi];
      ++vc;
      if (vi) s += ",";
      s += "{\"id\":" + jsonEscape(ver.id) + ",\"attachments\":[";
      for (size_t ai = 0; ai < ver.attachments.size(); ++ai) {
        const Attachment& a = ver.attachments[ai];
        ++ac;
        if (ai) s += ",";
        const BlobInfo& b = r.blobs().at(a.blobRef);
        logical += b.contentSize;
        s += "{\"name\":" + jsonEscape(a.name) +
             ",\"description_encoding\":" + std::to_string(a.descriptionEncoding) +
             ",\"description_bytes\":" + std::to_string(a.description.size()) +
             ",\"extra_bytes\":" + std::to_string(a.extra.size()) +
             ",\"blob_ref\":" + std::to_string(a.blobRef) +
             ",\"size\":" + std::to_string(b.contentSize) +
             ",\"sha256\":" + jsonEscape(b.hashHex) + "}";
      }
      s += "]}";
    }
    s += "]}";
  }
  s += "],\"report_count\":" + std::to_string(rc) +
       ",\"version_count\":" + std::to_string(vc) +
       ",\"attachment_count\":" + std::to_string(ac) +
       ",\"logical_bytes\":" + std::to_string(logical) +
       ",\"distinct_bytes\":" + std::to_string(distinct) +
       ",\"peak_rss_bytes\":" + std::to_string(peakRssBytes()) + "}";
  return s;
}

void printHumanList(const PackageReader& r) {
  std::printf("包: %s (%llu 字节)\n", r.path().c_str(),
              static_cast<unsigned long long>(r.fileSize()));
  uint64_t logical = 0;
  for (const Report& rep : r.catalog().reports) {
    std::printf("\n报告 %s  名称: %s\n", rep.id.c_str(), rep.name.c_str());
    for (const Version& ver : rep.versions) {
      std::printf("  版本 %s  (%zu 个附件)\n", ver.id.c_str(), ver.attachments.size());
      for (const Attachment& a : ver.attachments) {
        const BlobInfo& b = r.blobs().at(a.blobRef);
        logical += b.contentSize;
        std::printf("    - %s  %llu B  sha256:%s\n", a.name.c_str(),
                    static_cast<unsigned long long>(b.contentSize),
                    b.hashHex.substr(0, 16).c_str());
        if (!a.description.empty()) {
          if (a.descriptionEncoding == 0) {
            std::printf("        说明: %s\n", a.description.c_str());
          } else {
            std::printf("        说明(旧版原始字节 %zu B, 编码标签 %u, 原样保留)\n",
                        a.description.size(), a.descriptionEncoding);
          }
        }
      }
    }
  }
  uint64_t distinct = 0;
  for (const BlobInfo& b : r.blobs()) distinct += b.contentSize;
  std::printf("\n合计: %zu 个 Blob, 逻辑附件 %llu B, 去重后物理内容 %llu B "
              "(去重率 %.1f%%), 峰值 RSS %.1f MiB\n",
              r.blobs().size(), static_cast<unsigned long long>(logical),
              static_cast<unsigned long long>(distinct),
              logical ? 100.0 * (1.0 - double(distinct) / double(logical)) : 0.0,
              double(peakRssBytes()) / (1024.0 * 1024.0));
}

struct ExportedFile {
  std::string name;          // 原始附件名
  std::string output;        // 实际写出的文件名
  uint64_t size = 0;
  std::string sha256;
  uint8_t descEncoding = 0;
  size_t descBytes = 0;
  std::string descOutput;
  bool ok = false;
  std::string code;
  std::string error;
};

std::vector<ExportedFile> exportVersion(PackageReader& reader, const Report& rep,
                                       const Version& ver, const fs::path& dir) {
  std::error_code ec;
  fs::create_directories(dir, ec);
  std::vector<ExportedFile> results;
  std::vector<std::string> usedNames;

  for (uint32_t ai = 0; ai < ver.attachments.size(); ++ai) {
    const Attachment& a = ver.attachments[ai];
    ExportedFile ef;
    ef.name = a.name;
    ef.descEncoding = a.descriptionEncoding;
    ef.descBytes = a.description.size();
    ef.sha256 = reader.blobs().at(a.blobRef).hashHex;
    ef.size = reader.blobs().at(a.blobRef).contentSize;

    std::string outName = safeExportName(a.name, ai);
    std::string candidate = outName;
    uint32_t seq = 1;
    while (std::find(usedNames.begin(), usedNames.end(), candidate) != usedNames.end()) {
      candidate = outName + "~" + std::to_string(++seq);
    }
    usedNames.push_back(candidate);
    ef.output = candidate;

    fs::path target = dir / candidate;
    fs::path part = dir / (candidate + ".part");
    std::ofstream out(part, std::ios::binary | std::ios::trunc);
    if (!out) {
      ef.code = errCodeName(Err::Io);
      ef.error = "无法创建导出文件: " + part.string();
      results.push_back(std::move(ef));
      continue;
    }
    try {
      reader.streamAttachment(a, [&](const uint8_t* p, size_t n) {
        out.write(reinterpret_cast<const char*>(p), static_cast<std::streamsize>(n));
        if (!out) throw RpackError(Err::Io, "写出导出文件失败");
      });
      out.flush();
      if (!out) throw RpackError(Err::Io, "刷新导出文件失败");
      out.close();
      std::error_code renEc;
      fs::rename(part, target, renEc);
      if (renEc) {
        std::remove(part.string().c_str());
        throw RpackError(Err::Io, "重命名导出文件失败: " + renEc.message());
      }
      if (!a.description.empty()) {
        ef.descOutput = candidate + ".description";
        std::ofstream dout(dir / ef.descOutput, std::ios::binary | std::ios::trunc);
        dout.write(a.description.data(), static_cast<std::streamsize>(a.description.size()));
        dout.close();
      }
      ef.ok = true;
    } catch (const RpackError& e) {
      ef.code = e.codeName();
      ef.error = e.what();
      out.close();
      std::error_code rmEc;
      fs::remove(part, rmEc);
    }
    results.push_back(std::move(ef));
  }

  // 写该版本的导出清单(诚实记录每个附件成败与字节身份)。
  std::string mj;
  mj += "{";
  mj += "\"report_id\":" + jsonEscape(rep.id) +
        ",\"report_name\":" + jsonEscape(rep.name) +
        ",\"version_id\":" + jsonEscape(ver.id) + ",\"attachments\":[";
  for (size_t i = 0; i < results.size(); ++i) {
    const ExportedFile& f = results[i];
    if (i) mj += ",";
    mj += "{\"name\":" + jsonEscape(f.name) +
          ",\"output\":" + jsonEscape(f.output) +
          ",\"size\":" + std::to_string(f.size) +
          ",\"sha256\":" + jsonEscape(f.sha256) +
          ",\"description_encoding\":" + std::to_string(f.descEncoding) +
          ",\"description_bytes\":" + std::to_string(f.descBytes) +
          ",\"description_file\":" +
          (f.descOutput.empty() ? std::string("null") : jsonEscape(f.descOutput)) +
          ",\"ok\":" + std::string(f.ok ? "true" : "false");
    if (!f.ok) {
      mj += ",\"error_code\":" + jsonEscape(f.code) +
            ",\"error\":" + jsonEscape(f.error);
    }
    mj += "}";
  }
  mj += "]}";
  std::ofstream mjout(dir / "_version.json", std::ios::binary | std::ios::trunc);
  mjout << mj;
  return results;
}

// 收集与给定 Blob 引用集合相关的全部逻辑记录(受影响范围)。
std::vector<RecordLocation> collectScope(const PackageReader& reader,
                                         const std::vector<uint32_t>& blobRefs) {
  std::unordered_set<uint32_t> set(blobRefs.begin(), blobRefs.end());
  std::vector<RecordLocation> scope;
  for (const Report& r : reader.catalog().reports) {
    for (const Version& v : r.versions) {
      for (const Attachment& a : v.attachments) {
        if (set.count(a.blobRef)) {
          scope.push_back(RecordLocation{r.id, r.name, v.id, a.name, a.blobRef});
        }
      }
    }
  }
  return scope;
}

std::string scopeJson(const std::vector<RecordLocation>& scope) {
  std::string s = "[";
  for (size_t i = 0; i < scope.size(); ++i) {
    const RecordLocation& l = scope[i];
    if (i) s += ",";
    s += "{\"report_id\":" + jsonEscape(l.reportId) +
         ",\"report_name\":" + jsonEscape(l.reportName) +
         ",\"version_id\":" + jsonEscape(l.versionId) +
         ",\"attachment_name\":" + jsonEscape(l.attachmentName) +
         ",\"blob_ref\":" + std::to_string(l.blobRef) + "}";
  }
  return s + "]";
}

int cmdPack(const CliArgs& a) {
  if (a.pos.empty()) throw RpackError(Err::InvalidArgument, "缺少 manifest.json 路径");
  auto outIt = a.kv.find("out");
  if (outIt == a.kv.end()) throw RpackError(Err::InvalidArgument, "必须用 -o 指定输出包路径");
  Catalog cat = buildCatalogFromManifest(a.pos[0]);
  FileContentProvider provider;
  writePackage(outIt->second, cat, provider);
  uint32_t rc = static_cast<uint32_t>(cat.reports.size());
  uint32_t vc = 0, ac = 0;
  for (const Report& r : cat.reports) {
    vc += static_cast<uint32_t>(r.versions.size());
    for (const Version& v : r.versions) ac += static_cast<uint32_t>(v.attachments.size());
  }
  std::printf("rpack pack: 已生成 %s (报告 %u / 版本 %u / 附件 %u)\n",
              outIt->second.c_str(), rc, vc, ac);
  return 0;
}

int cmdList(const CliArgs& a) {
  if (a.pos.empty()) throw RpackError(Err::InvalidArgument, "缺少包路径");
  std::unique_ptr<PackageReader> r = PackageReader::open(a.pos[0]);
  if (a.json) {
    std::printf("%s\n", buildCatalogJson(*r, a.pos[0]).c_str());
  } else {
    printHumanList(*r);
  }
  return 0;
}

int cmdInfo(const CliArgs& a) {
  if (a.pos.empty()) throw RpackError(Err::InvalidArgument, "缺少包路径");
  std::unique_ptr<PackageReader> r = PackageReader::open(a.pos[0]);
  uint64_t logical = 0, distinct = 0;
  uint32_t ac = 0;
  for (const Report& rep : r->catalog().reports)
    for (const Version& v : rep.versions)
      for (const Attachment& x : v.attachments) {
        logical += r->blobs().at(x.blobRef).contentSize;
        ++ac;
      }
  for (const BlobInfo& b : r->blobs()) distinct += b.contentSize;
  if (a.json) {
    std::string s = "{";
    s += "\"ok\":true,\"path\":" + jsonEscape(a.pos[0]) + ",";
    s += "\"package_bytes\":" + std::to_string(r->fileSize()) + ",";
    s += "\"logical_bytes\":" + std::to_string(logical) + ",";
    s += "\"distinct_bytes\":" + std::to_string(distinct) + ",";
    s += "\"attachment_count\":" + std::to_string(ac) + ",";
    s += "\"blob_count\":" + std::to_string(r->blobs().size()) + ",";
    s += "\"size_ratio_to_logical\":" +
         std::to_string(logical ? double(r->fileSize()) / double(logical) : 0.0) + ",";
    s += "\"peak_rss_bytes\":" + std::to_string(peakRssBytes()) + ",";
    s += "\"blobs\":[";
    for (size_t i = 0; i < r->blobs().size(); ++i) {
      const BlobInfo& b = r->blobs()[i];
      if (i) s += ",";
      s += "{\"blob_ref\":" + std::to_string(i) +
           ",\"sha256\":" + jsonEscape(b.hashHex) +
           ",\"size\":" + std::to_string(b.contentSize) +
           ",\"crc32\":" + std::to_string(b.contentCrc32) +
           ",\"frame_offset\":" + std::to_string(b.frameOffset) +
           ",\"data_offset\":" + std::to_string(b.frameOffset + kFrameHeaderSize) +
           ",\"frame_size\":" + std::to_string(b.frameSize) + "}";
    }
    s += "]}";
    std::printf("%s\n", s.c_str());
  } else {
    std::printf("包: %s\n", a.pos[0].c_str());
    std::printf("  文件大小: %.3f MiB (%llu B)\n",
                double(r->fileSize()) / 1048576.0,
                static_cast<unsigned long long>(r->fileSize()));
    std::printf("  逻辑附件总量: %.3f MiB (%llu B, %u 条记录)\n",
                double(logical) / 1048576.0,
                static_cast<unsigned long long>(logical), ac);
    std::printf("  去重后内容: %.3f MiB (%zu 个 Blob)\n",
                double(distinct) / 1048576.0, r->blobs().size());
    std::printf("  包/逻辑总量: %.3f (要求 <= 0.40)\n",
                logical ? double(r->fileSize()) / double(logical) : 0.0);
    std::printf("  进程峰值 RSS: %.2f MiB\n",
                double(peakRssBytes()) / 1048576.0);
  }
  return 0;
}

int cmdVerify(const CliArgs& a) {
  if (a.pos.empty()) throw RpackError(Err::InvalidArgument, "缺少包路径");
  std::unique_ptr<PackageReader> r = PackageReader::open(a.pos[0]);
  VerifyReport vr = r->verify();

  if (a.json) {
    std::string s = "{";
    s += "\"ok\":" + std::string(vr.ok() ? "true" : "false") + ",";
    s += "\"path\":" + jsonEscape(a.pos[0]) + ",";
    s += "\"package_bytes\":" + std::to_string(vr.packageBytes) + ",";
    s += "\"report_count\":" + std::to_string(vr.reportCount) + ",";
    s += "\"version_count\":" + std::to_string(vr.versionCount) + ",";
    s += "\"attachment_count\":" + std::to_string(vr.attachmentCount) + ",";
    s += "\"blob_count\":" + std::to_string(vr.blobCount) + ",";
    s += "\"logical_bytes\":" + std::to_string(vr.logicalAttachmentBytes) + ",";
    s += "\"distinct_bytes\":" + std::to_string(vr.distinctBlobBytes) + ",";
    s += "\"damaged_blob_count\":" + std::to_string(vr.damaged.size()) + ",";
    s += "\"affected_record_count\":" + std::to_string(vr.affected.size()) + ",";
    s += "\"affected_version_count\":" + std::to_string(vr.affectedVersions().size()) + ",";
    s += "\"peak_rss_bytes\":" + std::to_string(peakRssBytes()) + ",";
    s += "\"damaged\":[";
    for (size_t i = 0; i < vr.damaged.size(); ++i) {
      const DamagedBlob& d = vr.damaged[i];
      if (i) s += ",";
      s += "{\"blob_ref\":" + std::to_string(d.blobRef) +
           ",\"sha256\":" + jsonEscape(d.hashHex) +
           ",\"frame_offset\":" + std::to_string(d.frameOffset) +
           ",\"code\":" + jsonEscape(d.code) +
           ",\"reason\":" + jsonEscape(d.reason) + "}";
    }
    s += "],\"affected\":" + scopeJson(vr.affected) + ",";
    s += "\"blobs\":[";
    for (size_t i = 0; i < r->blobs().size(); ++i) {
      const BlobInfo& b = r->blobs()[i];
      if (i) s += ",";
      s += "{\"blob_ref\":" + std::to_string(i) +
           ",\"sha256\":" + jsonEscape(b.hashHex) +
           ",\"size\":" + std::to_string(b.contentSize) +
           ",\"frame_offset\":" + std::to_string(b.frameOffset) +
           ",\"data_offset\":" + std::to_string(b.frameOffset + kFrameHeaderSize) + "}";
    }
    s += "]}";
    std::printf("%s\n", s.c_str());
  } else {
    std::printf("校验包: %s\n", a.pos[0].c_str());
    std::printf("  报告 %u / 版本 %u / 附件记录 %u / Blob %u\n", vr.reportCount,
                vr.versionCount, vr.attachmentCount, vr.blobCount);
    if (vr.ok()) {
      std::printf("  全部 %u 个 Blob 校验通过 (SHA-256 + CRC32), 未发现损坏。\n",
                  vr.blobCount);
    } else {
      std::fprintf(stderr, "  发现 %zu 个损坏 Blob:\n", vr.damaged.size());
      for (const DamagedBlob& d : vr.damaged) {
        std::fprintf(stderr, "    - Blob #%u %s 偏移 %llu [%s] %s\n", d.blobRef,
                     d.hashHex.substr(0, 20).c_str(),
                     static_cast<unsigned long long>(d.frameOffset), d.code.c_str(),
                     d.reason.c_str());
      }
      std::fprintf(stderr, "  受影响逻辑记录 %zu 条, 涉及 %zu 个报告版本:\n",
                   vr.affected.size(), vr.affectedVersions().size());
      for (const RecordLocation& l : vr.affected) {
        std::fprintf(stderr, "    * 报告 %s(%s) / 版本 %s / 附件 %s\n",
                     l.reportId.c_str(), l.reportName.c_str(), l.versionId.c_str(),
                     l.attachmentName.c_str());
      }
      std::fprintf(stderr, "  其余报告与 Blob 不受影响, 仍可正常读取。\n");
    }
    std::printf("  峰值 RSS %.2f MiB\n", double(peakRssBytes()) / 1048576.0);
  }
  return vr.ok() ? 0 : 2;
}

int cmdExport(const CliArgs& a, bool all) {
  if (a.pos.empty()) throw RpackError(Err::InvalidArgument, "缺少包路径");
  auto outIt = a.kv.find("out");
  if (outIt == a.kv.end()) throw RpackError(Err::InvalidArgument, "必须用 -o 指定导出目录");
  std::unique_ptr<PackageReader> reader = PackageReader::open(a.pos[0]);

  struct FailedVersion {
    std::string reportId, reportName, versionId;
    std::vector<uint32_t> blobRefs;
    std::vector<ExportedFile> files;
  };
  std::vector<FailedVersion> failures;
  uint32_t exportedFiles = 0;
  uint64_t exportedBytes = 0;
  fs::path outRoot = outIt->second;

  auto runOne = [&](const Report& rep, const Version& ver, const fs::path& dir) {
    std::vector<ExportedFile> fs2 = exportVersion(*reader, rep, ver, dir);
    uint32_t okCount = 0;
    std::vector<uint32_t> badRefs;
    for (size_t i = 0; i < fs2.size(); ++i) {
      const ExportedFile& f = fs2[i];
      if (f.ok) {
        ++okCount;
        exportedFiles++;
        exportedBytes += f.size;
      } else {
        // ExportedFile 顺序与附件顺序一致。
        badRefs.push_back(ver.attachments[i].blobRef);
      }
    }
    if (okCount < fs2.size()) {
      failures.push_back(FailedVersion{rep.id, rep.name, ver.id, badRefs, std::move(fs2)});
    }
  };

  if (all) {
    for (const Report& rep : reader->catalog().reports) {
      for (const Version& ver : rep.versions) {
        std::string rid = safeExportName(rep.id, 0);
        std::string vid = safeExportName(ver.id, 0);
        runOne(rep, ver, outRoot / rid / vid);
      }
    }
    std::ofstream cj(outRoot / "catalog.json", std::ios::binary | std::ios::trunc);
    cj << buildCatalogJson(*reader, a.pos[0]);
    cj.close();
  } else {
    auto rIt = a.kv.find("report");
    auto vIt = a.kv.find("version");
    if (rIt == a.kv.end() || vIt == a.kv.end()) {
      throw RpackError(Err::InvalidArgument, "指定版本导出需要 -r <报告id> -v <版本id>");
    }
    const Report* rep = reader->findReport(rIt->second);
    if (!rep) {
      throw RpackError(Err::NotFound, "找不到报告 id: " + rIt->second);
    }
    const Version* ver = reader->findVersion(*rep, vIt->second);
    if (!ver) {
      throw RpackError(Err::NotFound,
                       "报告 " + rep->id + " 下找不到版本 id: " + vIt->second);
    }
    runOne(*rep, *ver, outRoot);
  }

  bool hasFailure = !failures.empty();
  std::vector<RecordLocation> scope;
  for (const FailedVersion& fv : failures) {
    auto sc = collectScope(*reader, fv.blobRefs);
    scope.insert(scope.end(), sc.begin(), sc.end());
  }
  // 去重 scope
  std::map<std::string, RecordLocation> scopeMap;
  for (const RecordLocation& l : scope) {
    scopeMap[l.reportId + "\0" + l.versionId + "\0" + l.attachmentName] = l;
  }
  std::vector<RecordLocation> scopeUniq;
  for (auto& [k, v] : scopeMap) scopeUniq.push_back(std::move(v));

  if (a.json) {
    std::string s = "{";
    s += "\"ok\":" + std::string(!hasFailure ? "true" : "false") + ",";
    s += "\"package\":" + jsonEscape(a.pos[0]) + ",";
    s += "\"out_dir\":" + jsonEscape(outRoot.string()) + ",";
    s += "\"exported_files\":" + std::to_string(exportedFiles) + ",";
    s += "\"exported_bytes\":" + std::to_string(exportedBytes) + ",";
    s += "\"failed_versions\":[";
    for (size_t i = 0; i < failures.size(); ++i) {
      const FailedVersion& fv = failures[i];
      if (i) s += ",";
      s += "{\"report_id\":" + jsonEscape(fv.reportId) +
           ",\"report_name\":" + jsonEscape(fv.reportName) +
           ",\"version_id\":" + jsonEscape(fv.versionId) + ",\"failed_attachments\":[";
      bool first = true;
      for (const ExportedFile& f : fv.files) {
        if (f.ok) continue;
        if (!first) s += ",";
        first = false;
        s += "{\"name\":" + jsonEscape(f.name) +
             ",\"output\":" + jsonEscape(f.output) +
             ",\"code\":" + jsonEscape(f.code) +
             ",\"error\":" + jsonEscape(f.error) + "}";
      }
      s += "]}";
    }
    s += "],\"affected_scope\":" + scopeJson(scopeUniq) + ",";
    s += "\"peak_rss_bytes\":" + std::to_string(peakRssBytes()) + "}";
    std::printf("%s\n", s.c_str());
  } else {
    std::printf("导出结束: 成功写出 %u 个附件, 共 %llu 字节, 目录 %s%s\n", exportedFiles,
                static_cast<unsigned long long>(exportedBytes), outRoot.string().c_str(),
                hasFailure ? " (存在损坏附件, 详见 stderr)" : "");
    for (const FailedVersion& fv : failures) {
      std::fprintf(stderr,
                   "  报告 %s(%s)/版本 %s 存在损坏附件:\n", fv.reportId.c_str(),
                   fv.reportName.c_str(), fv.versionId.c_str());
      for (const ExportedFile& f : fv.files) {
        if (!f.ok) {
          std::fprintf(stderr, "    - %s -> %s [%s] %s\n", f.name.c_str(),
                       f.output.c_str(), f.code.c_str(), f.error.c_str());
        }
      }
    }
    if (!scopeUniq.empty()) {
      std::fprintf(stderr, "  受同一损坏内容影响的全部记录 (%zu 条):\n", scopeUniq.size());
      for (const RecordLocation& l : scopeUniq) {
        std::fprintf(stderr, "    * %s(%s) / %s / %s\n", l.reportId.c_str(),
                     l.reportName.c_str(), l.versionId.c_str(), l.attachmentName.c_str());
      }
    }
  }
  return hasFailure ? 2 : 0;
}

int cmdRename(const CliArgs& a) {
  if (a.pos.size() < 3) {
    throw RpackError(Err::InvalidArgument,
                     "用法: rpack rename <pkg.rpack> <报告id> <新名称>");
  }
  const std::string& pkg = a.pos[0];
  const std::string& reportId = a.pos[1];
  const std::string& newName = a.pos[2];
  if (newName.empty()) throw RpackError(Err::InvalidArgument, "新报告名称不能为空");
  std::string oldName;
  rewriteInPlace(pkg, [&](Catalog& cat) {
    Report* rep = nullptr;
    for (Report& r : cat.reports) {
      if (r.id == reportId) {
        rep = &r;
        break;
      }
    }
    if (!rep) throw RpackError(Err::NotFound, "找不到报告 id: " + reportId);
    oldName = rep->name;
    rep->name = newName;
  });
  std::printf("rpack rename: 报告 %s 名称已由 \"%s\" 改为 \"%s\" (整包已原子重写, "
              "说明与扩展字节原样保留)\n",
              reportId.c_str(), oldName.c_str(), newName.c_str());
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    CliArgs args = parseArgs(argc, argv);
    if (args.pos.empty()) {
      printHelp();
      return 0;
    }
    const std::string cmd = args.pos[0];
    args.pos.erase(args.pos.begin()); // 其余 pos[0] 起才是子命令自己的位置参数
    if (cmd == "pack") return cmdPack(args);
    if (cmd == "list") return cmdList(args);
    if (cmd == "info") return cmdInfo(args);
    if (cmd == "verify") return cmdVerify(args);
    if (cmd == "export") return cmdExport(args, false);
    if (cmd == "export-all") return cmdExport(args, true);
    if (cmd == "rename") return cmdRename(args);
    std::fprintf(stderr, "rpack: 未知命令 %s\n", cmd.c_str());
    printHelp();
    return 4;
  } catch (const RpackError& e) {
    // --json 标志可能出现在任意位置, 重新扫描 argv。
    bool jsonMode = false;
    for (int i = 1; i < argc; ++i) {
      if (std::string(argv[i]) == "--json") jsonMode = true;
    }
    if (jsonMode) {
      std::printf("{\"ok\":false,\"error\":{\"code\":\"%s\",\"message\":%s}}\n",
                  e.codeName().c_str(), jsonEscape(e.what()).c_str());
    } else {
      std::fprintf(stderr, "rpack: %s\n", e.what());
    }
    return exitCodeFor(e.code());
  } catch (const std::exception& e) {
    std::fprintf(stderr, "rpack: 内部错误: %s\n", e.what());
    return 1;
  }
}
