// rpack 核心实现: 包格式 v1 的读写、内容去重、重写保元数据、损坏诊断。
#include "rpack/rpack.hpp"

#include <fcntl.h>
#include <sys/resource.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <unordered_map>
#include <unordered_set>

#include "checksum.hpp"
#include "codec.hpp"

namespace rpack {

using codec::BufferReader;
using codec::BufferWriter;
using codec::getU32;
using codec::getU64;
using codec::putU32;
using codec::putU64;

namespace {

constexpr char kFileMagic[8] = {'R', 'P', 'A', 'K', 'P', 'A', 'C', '1'};
constexpr char kFrameMagic[4] = {'B', 'L', 'B', '1'};
constexpr char kCatalogMagic[4] = {'C', 'A', 'T', '1'};
constexpr char kCatalogEnd[4] = {'E', 'N', 'D', '1'};
constexpr uint64_t kMaxIndexBytes = 256ull * 1024 * 1024;

struct FileHeader {
  uint32_t version = kFormatVersion;
  uint32_t headerSize = static_cast<uint32_t>(kHeaderSize);
  uint64_t indexOffset = 0;
  uint64_t indexLength = 0;
  uint32_t indexCrc32 = 0;
  uint32_t flags = 0;
};

void encodeFileHeader(uint8_t out[kHeaderSize], const FileHeader& h) {
  std::memset(out, 0, kHeaderSize);
  std::memcpy(out + 0, kFileMagic, 8);
  putU32(out + 8, h.version);
  putU32(out + 12, h.headerSize);
  putU64(out + 16, h.indexOffset);
  putU64(out + 24, h.indexLength);
  putU32(out + 32, h.indexCrc32);
  putU32(out + 36, h.flags);
}

// 返回 false 时已通过 err 给出错误码; 这里直接抛异常更简单。
FileHeader decodeFileHeader(const uint8_t in[kHeaderSize]) {
  if (std::memcmp(in + 0, kFileMagic, 8) != 0) {
    throw RpackError(Err::BadMagic,
                     "文件头魔数不是 RPAKPAC1，不是 rpack 报告附件包");
  }
  FileHeader h;
  h.version = getU32(in + 8);
  h.headerSize = getU32(in + 12);
  h.indexOffset = getU64(in + 16);
  h.indexLength = getU64(in + 24);
  h.indexCrc32 = getU32(in + 32);
  h.flags = getU32(in + 36);
  if (h.version != kFormatVersion) {
    throw RpackError(Err::UnsupportedVersion,
                     "包格式版本 " + std::to_string(h.version) + " 不受支持(本工具支持 v1)");
  }
  if (h.headerSize != kHeaderSize) {
    throw RpackError(Err::UnsupportedVersion,
                     "文件头长度 " + std::to_string(h.headerSize) + " 不受支持");
  }
  return h;
}

// 帧头布局(56 字节):
// 0  magic[4]="BLB1" | 4 headerSize u32=56 | 8 sha256[32] |
// 40 contentLength u64 | 48 contentCrc32 u32 | 52 flags u32
void encodeFrameHeader(uint8_t out[kFrameHeaderSize], const BlobInfo& b) {
  std::memset(out, 0, kFrameHeaderSize);
  std::memcpy(out + 0, kFrameMagic, 4);
  putU32(out + 4, static_cast<uint32_t>(kFrameHeaderSize));
  std::memcpy(out + 8, b.sha256.data(), 32);
  putU64(out + 40, b.contentSize);
  putU32(out + 48, b.contentCrc32);
  putU32(out + 52, 0);
}

std::string hexOf(const uint8_t* p, size_t n) {
  static const char* d = "0123456789abcdef";
  std::string s;
  s.resize(n * 2);
  for (size_t i = 0; i < n; ++i) {
    s[i * 2] = d[p[i] >> 4];
    s[i * 2 + 1] = d[p[i] & 0xF];
  }
  return s;
}

void validateCatalog(const Catalog& cat) {
  std::unordered_set<std::string> reportIds;
  for (const Report& r : cat.reports) {
    if (r.id.empty()) {
      throw RpackError(Err::InvalidArgument, "存在没有 id 的报告");
    }
    if (!reportIds.insert(r.id).second) {
      throw RpackError(Err::DuplicateKey, "报告 id 重复: " + r.id);
    }
    std::unordered_set<std::string> versionIds;
    for (const Version& v : r.versions) {
      if (v.id.empty()) {
        throw RpackError(Err::InvalidArgument, "报告 " + r.id + " 存在没有 id 的版本");
      }
      if (!versionIds.insert(v.id).second) {
        throw RpackError(Err::DuplicateKey,
                         "报告 " + r.id + " 的版本 id 重复: " + v.id);
      }
      std::unordered_set<std::string> names;
      for (size_t i = 0; i < v.attachments.size(); ++i) {
        const Attachment& a = v.attachments[i];
        if (!a.name.empty()) {
          if (!names.insert(a.name).second) {
            throw RpackError(Err::DuplicateKey,
                             "报告 " + r.id + " / 版本 " + v.id +
                                 " 内附件名重复: " + a.name +
                                 "（同名附件请放在不同版本中）");
          }
        }
      }
    }
  }
}

std::vector<uint8_t> encodeCatalog(const Catalog& cat,
                                    const std::vector<BlobInfo>& blobs) {
  BufferWriter w;
  w.bytes(kCatalogMagic, 4);
  w.u32(kFormatVersion);
  w.u32(static_cast<uint32_t>(blobs.size()));
  for (const BlobInfo& b : blobs) {
    w.bytes(b.sha256.data(), 32);
    w.u64(b.contentSize);
    w.u64(b.frameOffset);
    w.u32(b.contentCrc32);
  }
  w.u32(static_cast<uint32_t>(cat.reports.size()));
  for (const Report& r : cat.reports) {
    w.lstr(r.id);
    w.lstr(r.name);
    w.u32(0); // report flags
    w.u32(static_cast<uint32_t>(r.versions.size()));
    for (const Version& v : r.versions) {
      w.lstr(v.id);
      w.u32(0); // version flags
      w.u32(static_cast<uint32_t>(v.attachments.size()));
      for (const Attachment& a : v.attachments) {
        w.lstr(a.name);
        w.u8(a.descriptionEncoding);
        w.lstr(a.description);
        w.u32(a.blobRef);
        w.u32(0); // attachment flags
        w.lstr(a.extra);
      }
    }
  }
  w.bytes(kCatalogEnd, 4);
  return w.take();
}

Catalog decodeCatalog(const uint8_t* p, size_t n, std::vector<BlobInfo>& blobs) {
  BufferReader r(p, n, Err::IndexCorrupt);
  if (n < 8 || std::memcmp(p, kCatalogMagic, 4) != 0) {
    throw RpackError(Err::IndexCorrupt, "索引缺少 CAT1 魔数");
  }
  r.skip(4);
  uint32_t catVersion = r.u32();
  if (catVersion != kFormatVersion) {
    throw RpackError(Err::UnsupportedVersion,
                     "索引版本 " + std::to_string(catVersion) + " 不受支持");
  }
  uint32_t blobCount = r.u32();
  blobs.clear();
  blobs.reserve(std::min<uint32_t>(blobCount, 1u << 20));
  for (uint32_t i = 0; i < blobCount; ++i) {
    BlobInfo b;
    const uint8_t* h = r.raw(32);
    std::memcpy(b.sha256.data(), h, 32);
    b.hashHex = hexOf(h, 32);
    b.contentSize = r.u64();
    b.frameOffset = r.u64();
    b.contentCrc32 = r.u32();
    b.frameSize = kFrameHeaderSize + b.contentSize + 4;
    blobs.push_back(std::move(b));
  }
  uint32_t reportCount = r.u32();
  Catalog cat;
  cat.reports.reserve(std::min<uint32_t>(reportCount, 1u << 20));
  for (uint32_t ri = 0; ri < reportCount; ++ri) {
    Report rep;
    rep.id = r.lstr();
    rep.name = r.lstr();
    r.u32(); // report flags
    uint32_t versionCount = r.u32();
    rep.versions.reserve(versionCount);
    for (uint32_t vi = 0; vi < versionCount; ++vi) {
      Version ver;
      ver.id = r.lstr();
      r.u32(); // version flags
      uint32_t attCount = r.u32();
      ver.attachments.reserve(attCount);
      for (uint32_t ai = 0; ai < attCount; ++ai) {
        Attachment a;
        a.name = r.lstr();
        a.descriptionEncoding = r.u8();
        a.description = r.lstr();
        a.blobRef = r.u32();
        r.u32(); // attachment flags
        a.extra = r.lstr();
        if (a.blobRef >= blobs.size()) {
          throw RpackError(Err::IndexCorrupt,
                           "索引记录 " + rep.id + "/" + ver.id + "/" + a.name +
                               " 引用了不存在的 Blob #" + std::to_string(a.blobRef));
        }
        ver.attachments.push_back(std::move(a));
      }
      rep.versions.push_back(std::move(ver));
    }
    cat.reports.push_back(std::move(rep));
  }
  const uint8_t* end = r.raw(4);
  if (std::memcmp(end, kCatalogEnd, 4) != 0) {
    throw RpackError(Err::IndexCorrupt, "索引缺少 END1 结束标记");
  }
  if (r.pos() != n) {
    throw RpackError(Err::IndexCorrupt,
                     "索引存在 " + std::to_string(n - r.pos()) + " 字节多余内容");
  }
  return cat;
}

void fsyncFile(const std::string& path) {
  int fd = ::open(path.c_str(), O_RDONLY);
  if (fd >= 0) {
    (void)::fsync(fd);
    ::close(fd);
  }
}

void fsyncParentDir(const std::string& path) {
  std::string dir = std::filesystem::path(path).parent_path().string();
  if (dir.empty()) dir = ".";
  int fd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY);
  if (fd >= 0) {
    (void)::fsync(fd);
    ::close(fd);
  }
}

// 把已完成的临时文件收尾: 补写头、fsync、原子替换。
void finalizePackage(const std::string& tmpPath, const std::string& targetPath,
                     std::ofstream& out, uint64_t indexOffset,
                     const std::vector<uint8_t>& indexBytes, uint32_t indexCrc) {
  out.write(reinterpret_cast<const char*>(indexBytes.data()),
            static_cast<std::streamsize>(indexBytes.size()));
  if (!out) {
    throw RpackError(Err::Io, "写入索引失败: " + tmpPath);
  }
  FileHeader fh;
  fh.indexOffset = indexOffset;
  fh.indexLength = indexBytes.size();
  fh.indexCrc32 = indexCrc;
  uint8_t header[kHeaderSize];
  encodeFileHeader(header, fh);
  out.seekp(0, std::ios::beg);
  out.write(reinterpret_cast<const char*>(header),
            static_cast<std::streamsize>(kHeaderSize));
  out.flush();
  if (!out) {
    throw RpackError(Err::Io, "写回文件头失败: " + tmpPath);
  }
  out.close();
  fsyncFile(tmpPath);
  if (std::rename(tmpPath.c_str(), targetPath.c_str()) != 0) {
    int e = errno;
    std::remove(tmpPath.c_str());
    throw RpackError(Err::Io,
                    "原子替换失败 " + targetPath + ": " + std::strerror(e));
  }
  fsyncParentDir(targetPath);
}

ContentIdentity identityFromStream(ContentStream& s) {
  checksum::Sha256 sha;
  checksum::Crc32 crc;
  std::vector<uint8_t> buf(kChunkSize);
  ContentIdentity id;
  while (true) {
    size_t n = s.read(buf.data(), buf.size());
    if (n == 0) break;
    sha.update(buf.data(), n);
    crc.update(buf.data(), n);
    id.size += n;
  }
  id.sha256 = sha.finalize();
  id.crc32 = crc.value();
  return id;
}

}  // namespace

const char* errCodeName(Err code) {
  switch (code) {
    case Err::Ok: return "ok";
    case Err::Io: return "io";
    case Err::BadMagic: return "bad_magic";
    case Err::UnsupportedVersion: return "unsupported_version";
    case Err::HeaderTruncated: return "header_truncated";
    case Err::IndexTruncated: return "index_truncated";
    case Err::IndexCrc: return "index_crc";
    case Err::IndexCorrupt: return "index_corrupt";
    case Err::BlobFrame: return "blob_frame";
    case Err::BlobTruncated: return "blob_truncated";
    case Err::BlobCrc: return "blob_crc";
    case Err::BlobHash: return "blob_hash";
    case Err::NotFound: return "not_found";
    case Err::DuplicateKey: return "duplicate_key";
    case Err::InvalidArgument: return "invalid_argument";
    case Err::PathUnsafe: return "path_unsafe";
    case Err::CorruptAttachment: return "corrupt_attachment";
  }
  return "unknown";
}

int exitCodeFor(Err code) {
  switch (code) {
    case Err::Ok: return 0;
    case Err::NotFound: return 5;
    case Err::DuplicateKey:
    case Err::InvalidArgument:
    case Err::PathUnsafe:
      return 4;
    case Err::BadMagic:
    case Err::UnsupportedVersion:
    case Err::HeaderTruncated:
    case Err::IndexTruncated:
    case Err::IndexCrc:
    case Err::IndexCorrupt:
    case Err::BlobFrame:
      return 3;
    case Err::BlobTruncated:
    case Err::BlobCrc:
    case Err::BlobHash:
    case Err::CorruptAttachment:
      return 2;
    case Err::Io:
      return 1;
  }
  return 1;
}

RpackError::RpackError(Err code, std::string message)
    : std::runtime_error("[" + std::string(errCodeName(code)) + "] " + message),
      code_(code), code_name_(errCodeName(code)) {}

std::string toHex(const uint8_t* data, size_t n) { return hexOf(data, n); }
std::string toHex(const std::array<uint8_t, 32>& d) { return hexOf(d.data(), d.size()); }

uint32_t crc32Of(const uint8_t* data, size_t n) {
  return checksum::crc32Bytes(data, n);
}

uint64_t peakRssBytes() {
  struct rusage ru;
  if (::getrusage(RUSAGE_SELF, &ru) != 0) return 0;
#if defined(__APPLE__)
  return static_cast<uint64_t>(ru.ru_maxrss); // Darwin: 字节
#else
  return static_cast<uint64_t>(ru.ru_maxrss) * 1024ULL; // Linux: KiB
#endif
}

void writePackage(const std::string& path, const Catalog& catalogIn,
                  ContentProvider& provider) {
  validateCatalog(catalogIn);
  Catalog cat = catalogIn; // 副本: 写入 blobRef 不影响调用方

  std::string tmp = path + ".tmp." + std::to_string(static_cast<long long>(::getpid()));
  std::remove(tmp.c_str());

  try {
    std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
    if (!out) {
      throw RpackError(Err::Io, "无法创建临时包文件: " + tmp);
    }
    uint8_t header[kHeaderSize]{};
    out.write(reinterpret_cast<const char*>(header),
              static_cast<std::streamsize>(kHeaderSize));
    if (!out) throw RpackError(Err::Io, "写入文件头失败: " + tmp);

    std::vector<BlobInfo> blobs;
    std::unordered_map<std::string, uint32_t> hashToBlob;

    for (uint32_t ri = 0; ri < cat.reports.size(); ++ri) {
      Report& rep = cat.reports[ri];
      for (uint32_t vi = 0; vi < rep.versions.size(); ++vi) {
        Version& ver = rep.versions[vi];
        for (uint32_t ai = 0; ai < ver.attachments.size(); ++ai) {
          Attachment& att = ver.attachments[ai];
          RecordRef ref{rep, ver, ai, att};

          ContentIdentity id;
          bool haveIdentity = false;
          if (auto probe = provider.probe(ref)) {
            id = *probe;
            haveIdentity = true;
            if (id.size > 0x7FFFFFFFFFFFFFFFull) {
              throw RpackError(Err::InvalidArgument, "附件过大");
            }
          } else {
            std::unique_ptr<ContentStream> s = provider.open(ref);
            if (!s) throw RpackError(Err::Io, "内容源打开失败: " + att.name);
            id = identityFromStream(*s);
            haveIdentity = true;
          }
          (void)haveIdentity;
          std::string hx = toHex(id.sha256);

          auto it = hashToBlob.find(hx);
          uint32_t blobRef;
          if (it != hashToBlob.end()) {
            blobRef = it->second;
          } else {
            blobRef = static_cast<uint32_t>(blobs.size());
            BlobInfo b;
            b.sha256 = id.sha256;
            b.hashHex = hx;
            b.contentSize = id.size;
            b.contentCrc32 = id.crc32;
            b.frameOffset = static_cast<uint64_t>(out.tellp());

            uint8_t fh[kFrameHeaderSize];
            encodeFrameHeader(fh, b);
            uint32_t headerCrc = crc32Of(fh, kFrameHeaderSize);
            out.write(reinterpret_cast<const char*>(fh),
                      static_cast<std::streamsize>(kFrameHeaderSize));

            // 写入内容并顺带复算身份, 防止 ContentProvider 两次给出不一致字节。
            std::unique_ptr<ContentStream> s = provider.open(ref);
            if (!s) throw RpackError(Err::Io, "内容源打开失败: " + att.name);
            checksum::Sha256 verifySha;
            checksum::Crc32 verifyCrc;
            std::vector<uint8_t> buf(kChunkSize);
            uint64_t written = 0;
            while (true) {
              size_t n = s->read(buf.data(), buf.size());
              if (n == 0) break;
              out.write(reinterpret_cast<const char*>(buf.data()),
                        static_cast<std::streamsize>(n));
              if (!out) throw RpackError(Err::Io, "写入 Blob 内容失败");
              verifySha.update(buf.data(), n);
              verifyCrc.update(buf.data(), n);
              written += n;
            }
            std::array<uint8_t, 32> actualHash = verifySha.finalize();
            if (written != id.size || actualHash != id.sha256 ||
                verifyCrc.value() != id.crc32) {
              throw RpackError(Err::InvalidArgument,
                               "内容源在身份探测与写入之间给出了不一致的字节: " +
                                   rep.id + "/" + ver.id + "/" + att.name);
            }
            uint8_t fc[4];
            putU32(fc, headerCrc);
            out.write(reinterpret_cast<const char*>(fc), 4);
            if (!out) throw RpackError(Err::Io, "写入 Blob 帧尾失败");

            b.frameSize = kFrameHeaderSize + b.contentSize + 4;
            blobs.push_back(std::move(b));
            hashToBlob.emplace(hx, blobRef);
          }
          att.blobRef = blobRef;
        }
      }
    }

    std::vector<uint8_t> indexBytes = encodeCatalog(cat, blobs);
    uint64_t indexOffset = static_cast<uint64_t>(out.tellp());
    uint32_t indexCrc = crc32Of(indexBytes.data(), indexBytes.size());
    finalizePackage(tmp, path, out, indexOffset, indexBytes, indexCrc);
  } catch (...) {
    std::remove(tmp.c_str());
    throw;
  }
}

std::unique_ptr<PackageReader> PackageReader::open(const std::string& path) {
  std::unique_ptr<PackageReader> r(new PackageReader());
  r->load(path);
  return r;
}

void PackageReader::load(const std::string& path) {
  path_ = path;
  file_.open(path, std::ios::binary);
  if (!file_) {
    throw RpackError(Err::Io, "无法打开包文件: " + path);
  }
  file_.seekg(0, std::ios::end);
  fileSize_ = static_cast<uint64_t>(file_.tellg());
  file_.seekg(0, std::ios::beg);

  uint8_t header[kHeaderSize];
  file_.read(reinterpret_cast<char*>(header), kHeaderSize);
  if (file_.gcount() != static_cast<std::streamsize>(kHeaderSize)) {
    throw RpackError(Err::HeaderTruncated,
                     "文件不足 64 字节, 连固定文件头都不完整(实际 " +
                         std::to_string(fileSize_) + " 字节)");
  }
  FileHeader h = decodeFileHeader(header);

  if (h.indexLength > kMaxIndexBytes) {
    throw RpackError(Err::IndexCorrupt,
                     "索引长度声明异常: " + std::to_string(h.indexLength));
  }
  if (h.indexOffset > fileSize_ || h.indexLength > fileSize_ - h.indexOffset) {
    throw RpackError(Err::IndexTruncated,
                     "索引不完整: 声明索引位于偏移 " +
                         std::to_string(h.indexOffset) + "、长度 " +
                         std::to_string(h.indexLength) + ", 但文件只有 " +
                         std::to_string(fileSize_) + " 字节");
  }

  std::vector<uint8_t> indexBytes(static_cast<size_t>(h.indexLength));
  if (h.indexLength != 0) {
    file_.clear();
    file_.seekg(static_cast<std::streamoff>(h.indexOffset), std::ios::beg);
    file_.read(reinterpret_cast<char*>(indexBytes.data()),
               static_cast<std::streamsize>(h.indexLength));
    if (file_.gcount() != static_cast<std::streamsize>(h.indexLength)) {
      throw RpackError(Err::IndexTruncated, "索引读取被截断");
    }
  }
  uint32_t actualCrc = crc32Of(indexBytes.data(), indexBytes.size());
  if (actualCrc != h.indexCrc32) {
    throw RpackError(Err::IndexCrc,
                     "索引 CRC32 不匹配: 头部记录 " + std::to_string(h.indexCrc32) +
                         ", 实际计算 " + std::to_string(actualCrc) +
                         " (索引可能已损坏或被截断改写)");
  }
  catalog_ = decodeCatalog(indexBytes.data(), indexBytes.size(), blobs_);
}

void PackageReader::readExactAt(uint64_t offset, void* dst, size_t n,
                                Err code) const {
  file_.clear();
  file_.seekg(static_cast<std::streamoff>(offset), std::ios::beg);
  file_.read(reinterpret_cast<char*>(dst), static_cast<std::streamsize>(n));
  if (file_.gcount() != static_cast<std::streamsize>(n)) {
    throw RpackError(code,
                     "在偏移 " + std::to_string(offset) + " 读取 " +
                         std::to_string(n) + " 字节失败(文件截断或损坏)");
  }
}

const Report* PackageReader::findReport(const std::string& id) const {
  for (const Report& r : catalog_.reports) {
    if (r.id == id) return &r;
  }
  return nullptr;
}

const Version* PackageReader::findVersion(const Report& report,
                                           const std::string& versionId) const {
  for (const Version& v : report.versions) {
    if (v.id == versionId) return &v;
  }
  return nullptr;
}

void PackageReader::streamBlob(
    uint32_t blobRef,
    const std::function<void(const uint8_t*, size_t)>& sink) const {
  if (blobRef >= blobs_.size()) {
    throw RpackError(Err::IndexCorrupt, "Blob 引用越界: #" +
                                            std::to_string(blobRef));
  }
  const BlobInfo& b = blobs_[blobRef];
  uint64_t frameEnd = b.frameOffset + kFrameHeaderSize + b.contentSize + 4;
  if (b.frameOffset > fileSize_ || frameEnd > fileSize_ ||
      frameEnd < b.frameOffset) {
    throw RpackError(Err::BlobTruncated,
                     "Blob #" + std::to_string(blobRef) + "(" + b.hashHex.substr(0, 12) +
                         "...) 的帧范围 [" + std::to_string(b.frameOffset) + "," +
                         std::to_string(frameEnd) + ") 超出文件大小 " +
                         std::to_string(fileSize_));
  }

  uint8_t fh[kFrameHeaderSize];
  readExactAt(b.frameOffset, fh, kFrameHeaderSize, Err::BlobFrame);
  if (std::memcmp(fh, kFrameMagic, 4) != 0) {
    throw RpackError(Err::BlobFrame,
                     "Blob #" + std::to_string(blobRef) + " 帧魔数错误(偏移 " +
                         std::to_string(b.frameOffset) + ")");
  }
  uint32_t headerSize = getU32(fh + 4);
  if (headerSize != kFrameHeaderSize) {
    throw RpackError(Err::BlobFrame,
                     "Blob #" + std::to_string(blobRef) + " 帧头长度异常: " +
                         std::to_string(headerSize));
  }
  std::array<uint8_t, 32> frameHash{};
  std::memcpy(frameHash.data(), fh + 8, 32);
  uint64_t frameSize = getU64(fh + 40);
  uint32_t frameCrc = getU32(fh + 48);
  if (frameHash != b.sha256 || frameSize != b.contentSize ||
      frameCrc != b.contentCrc32) {
    throw RpackError(Err::BlobFrame,
                     "Blob #" + std::to_string(blobRef) +
                         " 帧头与索引中的哈希/长度/CRC 不一致");
  }

  uint64_t dataOffset = b.frameOffset + kFrameHeaderSize;
  file_.clear();
  file_.seekg(static_cast<std::streamoff>(dataOffset), std::ios::beg);

  checksum::Sha256 sha;
  checksum::Crc32 crc;
  std::vector<uint8_t> buf(kChunkSize);
  uint64_t remaining = b.contentSize;
  while (remaining > 0) {
    size_t want = static_cast<size_t>(std::min<uint64_t>(remaining, kChunkSize));
    file_.read(reinterpret_cast<char*>(buf.data()),
               static_cast<std::streamsize>(want));
    std::streamsize got = file_.gcount();
    if (got <= 0) {
      throw RpackError(Err::BlobTruncated,
                       "Blob #" + std::to_string(blobRef) + " 内容读取中途结束");
    }
    const uint8_t* p = buf.data();
    sha.update(p, static_cast<size_t>(got));
    crc.update(p, static_cast<size_t>(got));
    sink(p, static_cast<size_t>(got));
    remaining -= static_cast<uint64_t>(got);
    if (static_cast<size_t>(got) != want) {
      throw RpackError(Err::BlobTruncated,
                       "Blob #" + std::to_string(blobRef) + " 内容被截断");
    }
  }

  uint8_t tail[4];
  readExactAt(dataOffset + b.contentSize, tail, 4, Err::BlobTruncated);
  if (getU32(tail) != crc32Of(fh, kFrameHeaderSize)) {
    throw RpackError(Err::BlobFrame,
                     "Blob #" + std::to_string(blobRef) + " 帧头 CRC 不匹配");
  }
  std::array<uint8_t, 32> actualHash = sha.finalize();
  if (actualHash != b.sha256) {
    throw RpackError(Err::BlobHash,
                     "Blob #" + std::to_string(blobRef) + " 内容 SHA-256 不匹配: 期望 " +
                         b.hashHex + " 实际 " + toHex(actualHash));
  }
  if (crc.value() != b.contentCrc32) {
    throw RpackError(Err::BlobCrc,
                     "Blob #" + std::to_string(blobRef) + " 内容 CRC32 不匹配");
  }
}

std::vector<uint8_t> PackageReader::readBlob(uint32_t blobRef) const {
  std::vector<uint8_t> out;
  out.reserve(blobs_.at(blobRef).contentSize);
  streamBlob(blobRef, [&](const uint8_t* p, size_t n) {
    out.insert(out.end(), p, p + n);
  });
  return out;
}

void PackageReader::streamAttachment(
    const Attachment& attachment,
    const std::function<void(const uint8_t*, size_t)>& sink) const {
  streamBlob(attachment.blobRef, sink);
}

std::vector<uint8_t> PackageReader::readAttachment(const Attachment& attachment) const {
  return readBlob(attachment.blobRef);
}

void PackageReader::copyFrame(uint32_t blobRef, std::ostream& out) const {
  if (blobRef >= blobs_.size()) {
    throw RpackError(Err::IndexCorrupt, "Blob 引用越界");
  }
  const BlobInfo& b = blobs_[blobRef];
  std::vector<uint8_t> buf(kChunkSize);
  uint64_t remaining = b.frameSize;
  uint64_t offset = b.frameOffset;
  while (remaining > 0) {
    size_t want = static_cast<size_t>(std::min<uint64_t>(remaining, kChunkSize));
    readExactAt(offset, buf.data(), want, Err::BlobTruncated);
    out.write(reinterpret_cast<const char*>(buf.data()),
              static_cast<std::streamsize>(want));
    if (!out) throw RpackError(Err::Io, "重写时拷贝 Blob 帧失败");
    offset += want;
    remaining -= want;
  }
}

VerifyReport PackageReader::verify() const {
  VerifyReport vr;
  vr.packageBytes = fileSize_;
  vr.blobCount = static_cast<uint32_t>(blobs_.size());

  std::unordered_set<uint32_t> damagedRefs;
  for (uint32_t i = 0; i < blobs_.size(); ++i) {
    try {
      streamBlob(i, [](const uint8_t*, size_t) {});
    } catch (const RpackError& e) {
      vr.damaged.push_back(DamagedBlob{
          i, blobs_[i].hashHex, blobs_[i].frameOffset, e.codeName(), e.what()});
      damagedRefs.insert(i);
    }
  }

  for (const BlobInfo& b : blobs_) vr.distinctBlobBytes += b.contentSize;

  for (const Report& r : catalog_.reports) {
    ++vr.reportCount;
    for (const Version& v : r.versions) {
      ++vr.versionCount;
      for (const Attachment& a : v.attachments) {
        ++vr.attachmentCount;
        if (a.blobRef < blobs_.size()) {
          vr.logicalAttachmentBytes += blobs_[a.blobRef].contentSize;
        }
        if (damagedRefs.count(a.blobRef)) {
          vr.affected.push_back(RecordLocation{
              r.id, r.name, v.id, a.name, a.blobRef});
        }
      }
    }
  }
  return vr;
}

VerifyReport verifyPackageFile(const std::string& path) {
  std::unique_ptr<PackageReader> reader = PackageReader::open(path);
  return reader->verify();
}

std::vector<std::pair<std::string, std::string>> VerifyReport::affectedVersions() const {
  std::vector<std::pair<std::string, std::string>> out;
  std::unordered_set<std::string> seen;
  for (const RecordLocation& loc : affected) {
    std::string key = loc.reportId + "\0" + loc.versionId;
    if (seen.insert(key).second) {
      out.emplace_back(loc.reportId, loc.versionId);
    }
  }
  return out;
}

void rewritePackage(const std::string& inPath, const std::string& outPath,
                    const std::function<void(Catalog&)>& mutate) {
  std::unique_ptr<PackageReader> reader = PackageReader::open(inPath);
  Catalog cat = reader->catalog();
  if (mutate) mutate(cat);
  validateCatalog(cat);

  std::string tmp = outPath + ".tmp." + std::to_string(static_cast<long long>(::getpid()));
  std::remove(tmp.c_str());
  try {
    std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
    if (!out) throw RpackError(Err::Io, "无法创建临时包文件: " + tmp);
    uint8_t header[kHeaderSize]{};
    out.write(reinterpret_cast<const char*>(header), kHeaderSize);

    std::vector<BlobInfo> newBlobs;
    newBlobs.reserve(reader->blobs().size());
    for (uint32_t i = 0; i < reader->blobs().size(); ++i) {
      const BlobInfo& old = reader->blobs()[i];
      BlobInfo nb = old;
      nb.frameOffset = static_cast<uint64_t>(out.tellp());
      reader->copyFrame(i, out);
      newBlobs.push_back(nb);
    }

    std::vector<uint8_t> indexBytes = encodeCatalog(cat, newBlobs);
    uint64_t indexOffset = static_cast<uint64_t>(out.tellp());
    uint32_t indexCrc = crc32Of(indexBytes.data(), indexBytes.size());
    finalizePackage(tmp, outPath, out, indexOffset, indexBytes, indexCrc);
  } catch (...) {
    std::remove(tmp.c_str());
    throw;
  }
}

void rewriteInPlace(const std::string& path,
                     const std::function<void(Catalog&)>& mutate) {
  std::string tmp = path + ".rw." + std::to_string(static_cast<long long>(::getpid()));
  rewritePackage(path, tmp, mutate);
  if (std::rename(tmp.c_str(), path.c_str()) != 0) {
    int e = errno;
    std::remove(tmp.c_str());
    throw RpackError(Err::Io,
                    "原地替换失败 " + path + ": " + std::strerror(e));
  }
  fsyncParentDir(path);
}

}  // namespace rpack
