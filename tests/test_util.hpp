// SPDX-License-Identifier: MIT
// 测试公共工具：极简断言框架、确定性 PRNG、手工分块构造器（用于制造畸形样本）。
#ifndef SIF_TEST_UTIL_HPP
#define SIF_TEST_UTIL_HPP

#include "sif/sif.hpp"
#include "sif/crc32.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <string>
#include <vector>

namespace siftest {

// ---------------- 极简测试框架 ----------------

struct TestStats {
    int passed = 0;
    int failed = 0;
    std::string current;
};

inline TestStats& stats() {
    static TestStats s;
    return s;
}

inline void checkImpl(bool cond, const char* expr, const char* file, int line) {
    if (cond) {
        ++stats().passed;
    } else {
        ++stats().failed;
        std::fprintf(stderr, "FAIL [%s] %s:%d: %s\n",
                     stats().current.c_str(), file, line, expr);
    }
}

#define CHECK(cond) siftest::checkImpl((cond), #cond, __FILE__, __LINE__)

#define CHECK_EQ(a, b)                                                                      \
    siftest::checkImpl((a) == (b), #a " == " #b, __FILE__, __LINE__)

inline int runAll(const std::vector<std::pair<std::string, std::function<void()>>>& tests) {
    for (const auto& [name, fn] : tests) {
        stats().current = name;
        std::printf("[ RUN  ] %s\n", name.c_str());
        fn();
        std::printf("[ DONE ] %s\n", name.c_str());
    }
    std::printf("\n%d assertions passed, %d failed\n",
                stats().passed, stats().failed);
    return stats().failed == 0 ? 0 : 1;
}

// ---------------- 确定性 PRNG（xorshift32 + LCG，无随机设备依赖） ----------------

class Rng {
public:
    explicit Rng(uint32_t seed = 0x12345678u) : x_(seed ? seed : 1u) {}

    uint32_t next32() {
        uint32_t x = x_;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        x_ = x;
        return x;
    }
    uint32_t bounded(uint32_t n) { // [0, n)，n 必须 > 0
        return n == 0 ? 0 : next32() % n;
    }
    uint8_t next8() { return static_cast<uint8_t>(next32() >> 24); }

private:
    uint32_t x_;
};

// ---------------- 手工分块构造（畸形样本生成用） ----------------

inline void putU32BE(std::vector<uint8_t>& v, uint32_t x) {
    v.push_back(static_cast<uint8_t>((x >> 24) & 0xFFu));
    v.push_back(static_cast<uint8_t>((x >> 16) & 0xFFu));
    v.push_back(static_cast<uint8_t>((x >> 8) & 0xFFu));
    v.push_back(static_cast<uint8_t>(x & 0xFFu));
}
inline void putU32LE(std::vector<uint8_t>& v, uint32_t x) {
    v.push_back(static_cast<uint8_t>(x & 0xFFu));
    v.push_back(static_cast<uint8_t>((x >> 8) & 0xFFu));
    v.push_back(static_cast<uint8_t>((x >> 16) & 0xFFu));
    v.push_back(static_cast<uint8_t>((x >> 24) & 0xFFu));
}
inline void putU16LE(std::vector<uint8_t>& v, uint16_t x) {
    v.push_back(static_cast<uint8_t>(x & 0xFFu));
    v.push_back(static_cast<uint8_t>((x >> 8) & 0xFFu));
}

// 构造一个完整分块（可选择是否写正确 CRC / 是否破坏长度字段）。
// badLen: 写入与实际载荷不符的长度声明。
inline std::vector<uint8_t> makeChunk(uint32_t tag, const std::vector<uint8_t>& payload,
                                      bool badCrc = false, bool badLen = false) {
    std::vector<uint8_t> out;
    putU32BE(out, badLen ? static_cast<uint32_t>(payload.size()) + 7u
                         : static_cast<uint32_t>(payload.size()));
    uint8_t tb[4] = {static_cast<uint8_t>((tag >> 24) & 0xFFu),
                     static_cast<uint8_t>((tag >> 16) & 0xFFu),
                     static_cast<uint8_t>((tag >> 8) & 0xFFu),
                     static_cast<uint8_t>(tag & 0xFFu)};
    sif::Crc32 crc;
    crc.update(tb, 4);
    crc.update(payload.data(), payload.size());
    out.insert(out.end(), tb, tb + 4);
    out.insert(out.end(), payload.begin(), payload.end());
    uint32_t c = crc.finish();
    if (badCrc) c ^= 0xDEADBEEFu;
    putU32BE(out, c);
    return out;
}

inline std::vector<uint8_t> magicBytes() {
    const uint8_t m[9] = {'S', 'I', 'F', 'I', 'M', 'G', '0', '1', '\n'};
    return std::vector<uint8_t>(m, m + 9);
}

inline std::vector<uint8_t> ihdrPayload(uint32_t w, uint32_t h, uint8_t bd,
                                        uint8_t ch, sif::ColorType ct,
                                        sif::Compression cm = sif::Compression::RLE,
                                        sif::Filter f = sif::Filter::Paeth,
                                        uint16_t rowsPerBlock = 8) {
    std::vector<uint8_t> p;
    putU32LE(p, w);
    putU32LE(p, h);
    p.push_back(bd);
    p.push_back(ch);
    p.push_back(static_cast<uint8_t>(ct));
    p.push_back(static_cast<uint8_t>(cm));
    p.push_back(static_cast<uint8_t>(f));
    p.push_back(0);
    putU16LE(p, rowsPerBlock);
    return p;
}

inline std::vector<uint8_t> iendChunk() {
    return makeChunk(sif::kTagIEND, {});
}

// ---------------- 图像生成 ----------------

inline sif::Image makeImage(uint32_t w, uint32_t h, uint8_t bd, uint8_t ch,
                            sif::ColorType ct, Rng rng, bool gradient = false) {
    sif::Image img;
    img.width = w;
    img.height = h;
    img.bitDepth = bd;
    img.channels = ch;
    img.colorType = ct;
    uint64_t total = 0;
    img.totalSize(total);
    img.pixels.resize(static_cast<size_t>(total));

    if (bd >= 8) {
        for (size_t i = 0; i < img.pixels.size(); ++i) {
            if (gradient) {
                uint32_t v = (static_cast<uint32_t>(i) * 37u +
                              static_cast<uint32_t>(i >> 3) * 11u);
                img.pixels[i] = bd == 16 ? static_cast<uint8_t>(v)
                                         : static_cast<uint8_t>(v & 0xFFu);
            } else {
                img.pixels[i] = rng.next8();
            }
        }
    } else {
        // 亚字节：随机字节即可（测试关注往返字节一致性与索引范围）。
        for (size_t i = 0; i < img.pixels.size(); ++i)
            img.pixels[i] = rng.next8();
    }
    return img;
}

// 构造保证索引合法的调色板图像。
inline sif::Image makePaletteImage(uint32_t w, uint32_t h, uint8_t bd,
                                   uint32_t paletteCount, uint8_t entrySize,
                                   Rng rng) {
    sif::Image img = makeImage(w, h, bd, 1, sif::ColorType::Palette, rng);
    img.paletteCount = paletteCount;
    img.paletteEntrySize = entrySize;
    img.palette.resize(static_cast<size_t>(paletteCount) * entrySize);
    for (auto& b : img.palette) b = rng.next8();

    // 把每个索引限制到 [0, paletteCount)。
    uint32_t maxIdx = paletteCount - 1;
    for (uint32_t y = 0; y < h; ++y) {
        uint64_t stride64 = 0;
        img.rowStride(stride64);
        uint8_t* row = img.pixels.data() + static_cast<size_t>(y) *
                                               static_cast<size_t>(stride64);
        for (uint32_t x = 0; x < w; ++x) {
            uint32_t idx = rng.bounded(paletteCount);
            switch (bd) {
            case 1:
                if (maxIdx >= 1)
                    row[x >> 3] = static_cast<uint8_t>(
                        (row[x >> 3] & ~(1u << (7 - (x & 7u)))) |
                        ((idx & 1u) << (7 - (x & 7u))));
                else
                    row[x >> 3] =
                        static_cast<uint8_t>(row[x >> 3] & ~(1u << (7 - (x & 7u))));
                break;
            case 2:
                row[x >> 2] = static_cast<uint8_t>(
                    (row[x >> 2] & ~(3u << (6 - (x & 3u) * 2u))) |
                    ((idx & 3u) << (6 - (x & 3u) * 2u)));
                break;
            case 4:
                if (x & 1u)
                    row[x >> 1] = static_cast<uint8_t>((row[x >> 1] & 0xF0u) |
                                                        (idx & 0x0Fu));
                else
                    row[x >> 1] = static_cast<uint8_t>((row[x >> 1] & 0x0Fu) |
                                                       ((idx & 0x0Fu) << 4));
                break;
            case 8:
                row[x] = static_cast<uint8_t>(idx);
                break;
            case 16:
                row[2 * x] = static_cast<uint8_t>(idx & 0xFFu);
                row[2 * x + 1] = static_cast<uint8_t>((idx >> 8) & 0xFFu);
                break;
            default:
                break;
            }
        }
    }
    return img;
}

// 标准往返：编码 -> 解码 -> 逐字节比对。
inline bool roundtrip(const sif::Image& in, sif::Image& out,
                      const sif::EncodeOptions& opts = sif::EncodeOptions{}) {
    std::vector<uint8_t> blob;
    sif::Result er = sif::encode(in, opts, blob);
    if (!er.ok()) {
        std::fprintf(stderr, "encode failed: %s (%s)\n",
                     sif::statusMessage(er.status), er.detail.c_str());
        return false;
    }
    sif::Result dr = sif::decode(blob, out);
    if (!dr.ok()) {
        std::fprintf(stderr, "decode failed: %s (%s)\n",
                     sif::statusMessage(dr.status), dr.detail.c_str());
        return false;
    }
    return in.pixels == out.pixels &&
           in.width == out.width && in.height == out.height &&
           in.bitDepth == out.bitDepth && in.channels == out.channels &&
           in.colorType == out.colorType;
}

} // namespace siftest

#endif // SIF_TEST_UTIL_HPP
