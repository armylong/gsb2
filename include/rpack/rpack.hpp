// rpack: 离线实验报告附件包
//
// 设计要点（对应任务要求）:
//  - 逻辑目录(Catalog)与物理内容(Blob)分离: 每份报告的每个版本持有具名附件记录,
//    记录只引用内容哈希对应的 Blob; 相同内容全局只存一份(内容寻址去重)。
//  - 逻辑身份(报告 id/名称、版本 id、附件名、说明)绝不参与内容去重键,
//    因此同名、同内容、空内容都能按各自版本独立导出, 反复读写后字节归属不变。
//  - 每个 Blob 独立成帧并带 SHA-256 + CRC32 校验; 单个 Blob 损坏只影响引用它的记录,
//    verify() 给出损坏 Blob 与受影响的报告/版本/附件范围。
//  - 附件说明按原始字节 + 编码标签保存, 未知/旧版字段以不透明扩展块原样透传,
//    重写(如仅改报告名)时逐字节保留。
//  - 索引带 CRC 且位于包尾, 头部记录其偏移/长度; 索引截断或校验失败给出明确错误码。
//  - 内容一律分块流式读写, 不把整个附件或整个包载入内存。
#pragma once

#include <array>
#include <cstdint>
#include <fstream>
#include <functional>
#include <memory>
#include <optional>
#include <ostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace rpack {

inline constexpr uint32_t kFormatVersion = 1;
inline constexpr size_t kHeaderSize = 64;
inline constexpr size_t kFrameHeaderSize = 56;
inline constexpr size_t kChunkSize = 1u << 20; // 1 MiB 流式块

// 稳定错误码: CLI 的 --json 输出与退出码都基于它, 便于脚本断言。
enum class Err {
  Ok = 0,
  Io,                 // 文件读写失败
  BadMagic,           // 包魔数错误(根本不是 rpack)
  UnsupportedVersion, // 格式版本不支持
  HeaderTruncated,    // 固定头都不完整
  IndexTruncated,     // 索引声明范围超出文件 / 索引被截断
  IndexCrc,           // 索引校验和不匹配(索引损坏)
  IndexCorrupt,       // 索引结构无法解析(字段越界、魔数错误等)
  BlobFrame,          // Blob 帧头/帧校验错误
  BlobTruncated,      // Blob 数据被截断
  BlobCrc,            // Blob 内容 CRC32 不匹配
  BlobHash,           // Blob 内容 SHA-256 不匹配
  NotFound,           // 报告/版本/记录不存在
  DuplicateKey,      // 逻辑键重复
  InvalidArgument,    // 调用参数/清单非法
  PathUnsafe,         // 导出路径越界
  CorruptAttachment,  // 导出时某个附件损坏(聚合结果)
};

const char* errCodeName(Err code);
int exitCodeFor(Err code); // CLI 进程退出码

class RpackError : public std::runtime_error {
 public:
  RpackError(Err code, std::string message);
  Err code() const noexcept { return code_; }
  const std::string& codeName() const { return code_name_; }

 private:
  Err code_;
  std::string code_name_;
};

// 一条逻辑附件记录。description 是“可选说明”的原始字节:
// encoding=0 表示 UTF-8 文本; 1 表示旧版编码(如 GBK), 工具不转码只原样保存;
// 255 表示完全不透明字节。extra 是解析时无法识别的扩展 TLV 原始块,
// 重写包时必须原样写回。blobRef 由读取端填充, 指向 blobs() 表。
struct Attachment {
  std::string name;
  uint8_t descriptionEncoding = 0;
  std::string description;
  std::string extra;
  uint32_t blobRef = 0xFFFFFFFFu;

  // 仅打包时使用的瞬时提示(如源文件路径), 不写入索引。
  std::string sourceHint;
};

struct Version {
  std::string id;
  std::vector<Attachment> attachments;
};

struct Report {
  std::string id;    // 稳定标识, 改名不变
  std::string name;  // 展示名称, 可单独修改
  std::vector<Version> versions;
};

struct Catalog {
  std::vector<Report> reports;
};

// 物理内容块(去重后的 Blob)。
struct BlobInfo {
  std::array<uint8_t, 32> sha256{};
  std::string hashHex;
  uint64_t contentSize = 0;
  uint32_t contentCrc32 = 0;
  uint64_t frameOffset = 0; // BLB1 帧起始偏移
  uint64_t frameSize = 0;   // kFrameHeaderSize + contentSize + 4(帧尾 CRC)
};

// 一条逻辑记录对某个 Blob 的引用定位, 用于损坏作用域报告。
struct RecordLocation {
  std::string reportId;
  std::string reportName;
  std::string versionId;
  std::string attachmentName;
  uint32_t blobRef = 0;
};

struct DamagedBlob {
  uint32_t blobRef = 0;
  std::string hashHex;
  uint64_t frameOffset = 0;
  std::string code; // Err 码名
  std::string reason;
};

struct VerifyReport {
  bool indexValid = true;
  std::vector<DamagedBlob> damaged;
  std::vector<RecordLocation> affected; // 所有引用损坏 Blob 的逻辑记录
  uint64_t packageBytes = 0;
  uint64_t logicalAttachmentBytes = 0;   // 按逻辑记录累计(含重复引用)
  uint64_t distinctBlobBytes = 0;        // 去重后物理内容字节
  uint32_t reportCount = 0;
  uint32_t versionCount = 0;
  uint32_t attachmentCount = 0;
  uint32_t blobCount = 0;

  bool ok() const { return damaged.empty() && indexValid; }
  // 受影响的“报告+版本”去重列表。
  std::vector<std::pair<std::string, std::string>> affectedVersions() const;
};

// 流式内容源: 打包器先探测/计算内容身份(SHA-256+CRC32+长度)用于去重,
// 仅对真正需要新写入的 Blob 再次 open() 读取内容。
class ContentStream {
 public:
  virtual ~ContentStream() = default;
  // 最多读 n 字节到 dst; 返回实际字节数, 0 表示 EOF。
  virtual size_t read(uint8_t* dst, size_t n) = 0;
};

struct ContentIdentity {
  std::array<uint8_t, 32> sha256{};
  uint32_t crc32 = 0;
  uint64_t size = 0;
};

struct RecordRef {
  const Report& report;
  const Version& version;
  uint32_t index;
  const Attachment& attachment;
};

class ContentProvider {
 public:
  virtual ~ContentProvider() = default;
  // 若身份可廉价获得(已缓存的文件哈希、内存字节), 直接返回; 否则返回 nullopt,
  // 打包器会 open() 一次并流式计算身份。
  virtual std::optional<ContentIdentity> probe(const RecordRef&) { return std::nullopt; }
  // 打开内容流; 对同一逻辑记录可能被调用多次(身份计算+写入), 对同一新 Blob
  // 的写入只会调用一次。
  virtual std::unique_ptr<ContentStream> open(const RecordRef&) = 0;
};

// 全包写入: 原子地写临时文件再 rename 到 path。catalog 中的逻辑结构是权威,
// 内容按哈希去重。失败抛 RpackError, 目标 path 不会留下半成品。
void writePackage(const std::string& path, const Catalog& catalog,
                  ContentProvider& provider);

// 读取 inPath 的索引, 对 catalog 执行 mutate(如改报告名), 然后把所有 Blob
// 帧逐字节拷贝到 outPath 并重新序列化索引(偏移随之重算)。Blob 内容不重编码。
void rewritePackage(const std::string& inPath, const std::string& outPath,
                    const std::function<void(Catalog&)>& mutate);

// 原地重写: 先写同目录临时文件再原子替换 path。
void rewriteInPlace(const std::string& path,
                     const std::function<void(Catalog&)>& mutate);

// 全包读取器: 打开即校验文件头与索引 CRC/结构; Blob 延迟到读取/校验时。
class PackageReader {
 public:
  static std::unique_ptr<PackageReader> open(const std::string& path);

  const Catalog& catalog() const { return catalog_; }
  const std::vector<BlobInfo>& blobs() const { return blobs_; }
  uint64_t fileSize() const { return fileSize_; }
  const std::string& path() const { return path_; }

  const Report* findReport(const std::string& id) const;
  const Version* findVersion(const Report& report,
                              const std::string& versionId) const;

  // 流式读取并校验指定 Blob; 每块通过 sink 输出。校验失败抛 RpackError。
  void streamBlob(uint32_t blobRef,
                  const std::function<void(const uint8_t*, size_t)>& sink) const;
  std::vector<uint8_t> readBlob(uint32_t blobRef) const;

  void streamAttachment(
      const Attachment& attachment,
      const std::function<void(const uint8_t*, size_t)>& sink) const;
  std::vector<uint8_t> readAttachment(const Attachment& attachment) const;

  // 逐 Blob 校验; 单个 Blob 损坏记录到 damaged 而不中断其余 Blob。
  VerifyReport verify() const;

  // 把指定 Blob 的完整帧(帧头+内容+帧尾)原样拷贝到 out, 供重写路径使用。
  void copyFrame(uint32_t blobRef, std::ostream& out) const;

 private:
  PackageReader() = default;
  void load(const std::string& path);
  void readExactAt(uint64_t offset, void* dst, size_t n, Err code) const;

  std::string path_;
  mutable std::ifstream file_;
  uint64_t fileSize_ = 0;
  Catalog catalog_;
  std::vector<BlobInfo> blobs_;
};

// 打开并校验整个包(索引错误直接抛), 然后执行逐 Blob 诊断。
VerifyReport verifyPackageFile(const std::string& path);

// 进程峰值常驻内存(字节), 跨平台归一化(macOS ru_maxrss 为字节, Linux 为 KB)。
uint64_t peakRssBytes();

// 工具函数
std::string toHex(const uint8_t* data, size_t n);
std::string toHex(const std::array<uint8_t, 32>& d);
uint32_t crc32Of(const uint8_t* data, size_t n);

}  // namespace rpack
