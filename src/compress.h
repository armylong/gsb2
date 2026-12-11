// 轻量 LZSS 块压缩/解压（自研、确定性、无第三方依赖）。
// 段数据块按 ~48KB 未压缩目标切分；不可压缩时回退 raw。
//
// 压缩流语法（字节序列）：
//   循环：u8 lit_len；随后 lit_len 个字面量字节；
//         若字面量后已是输入末尾则结束；
//         否则读 u16 offset(1..65535) 与 u16 match_len(>=3)；
//         match_len==0 表示一个纯字面量续块（lit_len=255 时用于长字面量段）。
// 匹配允许重叠（RLE 式逐字节拷贝）。
#pragma once

#include <cstdint>
#include <vector>

namespace lathebatch::detail {

enum BlockCodec : uint8_t {
  kCodecRaw = 0,
  kCodecLzss = 1,
};

std::vector<uint8_t> lzss_compress(const uint8_t* data, size_t n);
std::vector<uint8_t> lzss_decompress(const uint8_t* data, size_t n, size_t expected_size);

// 选择压缩率更好的编码；返回的 stored 即块载荷，codec 标出实际编码。
struct CompressedBlock {
  uint8_t codec;
  std::vector<uint8_t> stored;
};
CompressedBlock compress_block(const uint8_t* data, size_t n);
// 按块头中的 codec 解压并校验长度（长度不符抛 StoreError(Corruption)）。
std::vector<uint8_t> decompress_block(uint8_t codec, const uint8_t* stored, size_t n,
                                      size_t expected_size);

}  // namespace lathebatch::detail
