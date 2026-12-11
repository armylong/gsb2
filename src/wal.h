// 预写日志：单活动文件 wal.log，帧 = 16 字节头 + 事务载荷 + CRC32。
// 一次提交（可含多条记录）编码为一个帧，单次 write 落盘后 fsync。
// 恢复时顺序扫描，遇到截断/CRC 错误的尾帧即停止并把文件截到 good_end。
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "codec.h"

namespace lathebatch::detail {

constexpr uint32_t kWalMagic = 0x4c57414cu;  // 字节序 "LWAL"
constexpr uint16_t kWalVersion = 1;
constexpr size_t kWalHeaderSize = 16;

// 编码一个事务帧（头 + 载荷）。
std::vector<uint8_t> encode_wal_frame(uint64_t seq, int64_t timestamp_ms,
                                     const std::vector<Record>& ops);
// 解码事务载荷（不含帧头）。
bool decode_wal_payload(const uint8_t* data, size_t len, uint64_t& seq,
                        int64_t& timestamp_ms, std::vector<Record>& ops);

class WalWriter {
 public:
  WalWriter(const std::string& path, bool fsync_each);
  ~WalWriter();

  // 追加一个事务帧并（按策略）fsync；返回帧在文件中的起始偏移。
  uint64_t append_txn(uint64_t seq, int64_t timestamp_ms, const std::vector<Record>& ops);
  void sync();
  // 检查点后把 WAL 截为 0 并 fsync（调用方须保证没有并发追加）。
  void truncate_all();
  uint64_t size_bytes() const;
  const std::string& path() const { return path_; }

 private:
  void write_all(const uint8_t* p, size_t n);
  std::string path_;
  int fd_ = -1;
  bool fsync_each_;
  uint64_t size_ = 0;
};

struct WalFrame {
  uint64_t offset = 0;
  uint64_t seq = 0;
  int64_t timestamp_ms = 0;
  std::vector<Record> ops;
};

struct WalScanResult {
  std::vector<WalFrame> frames;
  uint64_t good_end = 0;   // 最后一个完整有效帧之后的偏移
  bool torn_tail = false; // 末尾存在被截断/损坏的帧
};

// 扫描 WAL；文件不存在时返回空结果。
WalScanResult scan_wal(const std::string& path);
// 把 WAL 截断到 good_end（恢复时清理残尾）并 fsync。
void truncate_wal_file(const std::string& path, uint64_t good_end);

}  // namespace lathebatch::detail
