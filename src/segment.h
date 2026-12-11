// 不可变排序段（SST 风格）：若干压缩数据块 + 一个索引块 + 固定长度尾页。
// 记录按写入顺序追加（压缩合并时由调用方按键排序后写入）。
#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

#include "codec.h"

namespace lathebatch::detail {

constexpr char kSegmentMagic[4] = {'L', 'S', 'S', 'T'};
constexpr char kFooterMagic[4] = {'L', 'S', 'F', 'T'};
constexpr size_t kFooterSize = 36;  // 4 + 8 + 4 + 8 + 8 + 4

struct IndexEntry {
  uint8_t kind = 0;
  std::string key;
  uint64_t seq = 0;
  uint64_t block_offset = 0;   // 数据块头在段文件中的偏移
  uint32_t rec_offset = 0;    // 记录信封在“解压后块载荷”中的偏移
  uint32_t rec_len = 0;       // 记录信封长度
  uint64_t segment_id = 0;    // 仅内存：所属段 id（不写入索引块）
  std::vector<uint8_t> meta;  // 类型相关轻量元数据（见 codec.h）
};

// 段写入器：add_record 累积到目标块大小后压缩落盘；finish 写索引与尾页。
class SegmentWriter {
 public:
  SegmentWriter(std::string path, uint32_t block_target_bytes);
  ~SegmentWriter();

  // meta 为该记录的索引元数据（版本/签收/报告/窗口各自的 Meta 编码）。
  void add_record(const Record& rec, const std::vector<uint8_t>& meta);
  // 完成段文件：写索引块+尾页，fsync，返回文件字节数。
  uint64_t finish();

  const std::vector<IndexEntry>& entries() const { return entries_; }
  const std::string& path() const { return path_; }

 private:
  void flush_block();
  void write_raw(const uint8_t* p, size_t n);

  std::string path_;
  int fd_ = -1;
  uint32_t block_target_;
  uint64_t file_pos_ = 0;
  std::vector<uint8_t> block_buf_;  // 当前未压缩块载荷（[u32 len][envelope] 拼接）
  std::vector<IndexEntry> entries_;
  uint64_t max_seq_ = 0;
};

// 段读取器：打开时只读尾页与索引块，得到全部 IndexEntry；记录按 Loc 按需解压块。
class SegmentReader {
 public:
  explicit SegmentReader(const std::string& path);

  const std::string& path() const { return path_; }
  const std::vector<IndexEntry>& entries() const { return entries_; }
  const IndexEntry* find(const std::string& key) const;

  // 读取某条记录的完整信封字节（会解压其所在块并校验 CRC）。
  std::vector<uint8_t> read_envelope(const IndexEntry& entry) const;
  // 便捷：按 key 读并解码 Record。
  bool read_record(const std::string& key, Record& out) const;

 private:
  std::string path_;
  std::vector<IndexEntry> entries_;
  std::unordered_map<std::string, size_t> index_pos_;
};

// 解码索引块载荷（供 SegmentReader 与测试复用）。
bool decode_index_block(const uint8_t* data, size_t len, std::vector<IndexEntry>& out);
std::vector<uint8_t> encode_index_block(const std::vector<IndexEntry>& entries);

// 从段文件尾读取并解析尾页；返回索引块偏移/长度等。
struct Footer {
  uint64_t index_block_offset = 0;
  uint32_t index_block_total = 0;  // 含块头的总字节
  uint64_t record_count = 0;
  uint64_t max_seq = 0;
};
Footer read_footer(int fd, uint64_t file_size);

// 直接按索引项回读一条记录信封（不重新解析索引）。
std::vector<uint8_t> read_entry_envelope(const std::string& path, const IndexEntry& entry);

// 顺序扫描一个段的全部记录：每个数据块只解压一次（压缩合并/完整性核对用）。
std::vector<Record> scan_segment_records(const std::string& path,
                                         const std::vector<IndexEntry>& entries);

}  // namespace lathebatch::detail
