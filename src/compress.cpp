#include "compress.h"

#include "common.h"

#include <cstring>

namespace lathebatch::detail {

namespace {

void put_u16(std::vector<uint8_t>& out, uint16_t v) {
  out.push_back(uint8_t(v & 0xff));
  out.push_back(uint8_t((v >> 8) & 0xff));
}

uint16_t get_u16(const uint8_t* p) {
  return uint16_t(p[0]) | uint16_t(p[1] << 8);
}

// 输出一段字面量。语法上每个序列都以 u8 lit_len 开头，因此 count==0 时
// 也要写一个 0 字节（后面要么跟匹配头，要么作为流终止）。
// count>255 时用 ml=0 的续块分隔。followed_by_match 仅用于语义说明：
// 最后一个字面量块之后，由调用方决定写匹配头还是结束流。
void emit_literals(std::vector<uint8_t>& out, const uint8_t* data, size_t start,
                   size_t count) {
  if (count == 0) {
    out.push_back(0);
    return;
  }
  size_t pos = start;
  size_t remaining = count;
  while (remaining > 0) {
    uint8_t chunk = uint8_t(std::min<size_t>(remaining, 255));
    out.push_back(chunk);
    out.insert(out.end(), data + pos, data + pos + chunk);
    pos += chunk;
    remaining -= chunk;
    if (remaining > 0) {
      put_u16(out, 0);  // offset
      put_u16(out, 0);  // match_len == 0 => 纯字面量续块
    }
  }
}

}  // namespace

std::vector<uint8_t> lzss_compress(const uint8_t* data, size_t n) {
  std::vector<uint8_t> out;
  out.reserve(n / 2 + 64);

  constexpr size_t kHashBits = 16;
  constexpr size_t kHashSize = 1u << kHashBits;
  std::vector<int> head(kHashSize, -1);

  auto hash4 = [&](size_t i) -> size_t {
    uint32_t h = uint32_t(data[i]) | (uint32_t(data[i + 1]) << 8) |
                  (uint32_t(data[i + 2]) << 16) | (uint32_t(data[i + 3]) << 24);
    h *= 0x9e3779b9u;
    return size_t((h >> 16) & (kHashSize - 1));
  };

  size_t lit_start = 0;
  size_t i = 0;
  while (i < n) {
    int candidate = -1;
    size_t match_len = 0;
    size_t match_pos = 0;
    if (i + 4 <= n) {
      size_t h = hash4(i);
      candidate = head[h];
      head[h] = int(i);
      if (candidate >= 0 && size_t(i - candidate) <= 65535) {
        size_t max_len = std::min<size_t>(65535, n - i);
        size_t l = 0;
        while (l < max_len && data[candidate + l] == data[i + l]) ++l;
        if (l >= 3) {
          match_len = l;
          match_pos = size_t(candidate);
        }
      }
    }
    if (match_len >= 3) {
      emit_literals(out, data, lit_start, i - lit_start);
      put_u16(out, uint16_t(i - match_pos));
      put_u16(out, uint16_t(match_len));
      i += match_len;
      lit_start = i;
    } else {
      ++i;
    }
  }
  emit_literals(out, data, lit_start, n - lit_start);
  return out;
}

std::vector<uint8_t> lzss_decompress(const uint8_t* data, size_t n, size_t expected_size) {
  std::vector<uint8_t> out;
  out.reserve(expected_size ? expected_size : n * 2);

  size_t p = 0;
  while (p < n) {
    uint8_t lit_len = data[p++];
    if (p + lit_len > n) {
      throw StoreError(ErrorCode::Corruption, "LZSS 字面量越界（块损坏）");
    }
    out.insert(out.end(), data + p, data + p + lit_len);
    p += lit_len;
    if (p == n) break;
    if (p + 4 > n) {
      throw StoreError(ErrorCode::Corruption, "LZSS 匹配头截断（块损坏）");
    }
    uint16_t offset = get_u16(data + p);
    uint16_t match_len = get_u16(data + p + 2);
    p += 4;
    if (match_len == 0) continue;  // 字面量续块
    if (offset == 0 || offset > out.size()) {
      throw StoreError(ErrorCode::Corruption, "LZSS 回溯偏移非法（块损坏）");
    }
    size_t start = out.size() - offset;
    for (uint16_t k = 0; k < match_len; ++k) {
      out.push_back(out[start + k]);  // 允许重叠
    }
  }
  if (expected_size != 0 && out.size() != expected_size) {
    throw StoreError(ErrorCode::Corruption,
                     "LZSS 解压长度不符: 期望 " + std::to_string(expected_size) +
                         " 实际 " + std::to_string(out.size()));
  }
  return out;
}

CompressedBlock compress_block(const uint8_t* data, size_t n) {
  auto z = lzss_compress(data, n);
  if (!z.empty() && z.size() < n) return {kCodecLzss, std::move(z)};
  std::vector<uint8_t> raw(data, data + n);
  return {kCodecRaw, std::move(raw)};
}

std::vector<uint8_t> decompress_block(uint8_t codec, const uint8_t* stored, size_t n,
                                      size_t expected_size) {
  if (codec == kCodecRaw) {
    if (expected_size != 0 && n != expected_size) {
      throw StoreError(ErrorCode::Corruption, "raw 块长度不符");
    }
    return std::vector<uint8_t>(stored, stored + n);
  }
  if (codec == kCodecLzss) return lzss_decompress(stored, n, expected_size);
  throw StoreError(ErrorCode::Corruption, "未知块压缩编码: " + std::to_string(codec));
}

}  // namespace lathebatch::detail
