// SPDX-License-Identifier: MIT
// 正常图像正确性测试：所有合法色深/颜色类型/滤波器/压缩组合的逐字节往返、
// 调色板、元信息、分块校验、几何边界与 2048x2048 性能基线。
#include "test_util.hpp"
#include "sif/crc32.hpp"

using namespace sif;
using namespace siftest;

namespace {

void testBasicRoundtrips() {
    Rng rng(1001);
    const struct {
        uint32_t w, h;
        uint8_t bd, ch;
        ColorType ct;
    } cases[] = {
        {1, 1, 1, 1, ColorType::Grayscale},
        {1, 1, 8, 1, ColorType::Grayscale},
        {7, 3, 1, 1, ColorType::Grayscale},
        {13, 5, 2, 1, ColorType::Grayscale},
        {17, 11, 4, 1, ColorType::Grayscale},
        {31, 19, 8, 1, ColorType::Grayscale},
        {33, 23, 16, 1, ColorType::Grayscale},
        {64, 48, 8, 3, ColorType::RGB},
        {65, 33, 16, 3, ColorType::RGB},
        {100, 50, 8, 2, ColorType::Grayscale},   // 多通道科学栅格
        {100, 50, 16, 7, ColorType::Grayscale},  // 7 通道
        {100, 50, 16, 16, ColorType::Grayscale}, // 16 通道上限
        {100, 50, 16, 5, ColorType::Grayscale},
    };
    for (const auto& c : cases) {
        Image in = makeImage(c.w, c.h, c.bd, c.ch, c.ct, rng);
        for (Filter f : {Filter::None, Filter::Sub, Filter::Up, Filter::Paeth}) {
            for (Compression cm : {Compression::None, Compression::RLE}) {
                for (bool adaptive : {false, true}) {
                    EncodeOptions opts;
                    opts.filter = f;
                    opts.compression = cm;
                    opts.adaptiveFilter = adaptive;
                    opts.rowsPerBlock = 7; // 故意不整除，测多块边界
                    Image out;
                    CHECK(roundtrip(in, out, opts));
                }
            }
        }
    }
}

void testPaletteRoundtrips() {
    Rng rng(2002);
    const uint8_t bds[] = {1, 2, 4, 8, 16};
    for (uint8_t bd : bds) {
        uint32_t maxColors = bd == 1  ? 2u
                             : bd == 2 ? 4u
                             : bd == 4 ? 16u
                                       : 256u;
        for (uint32_t cnt : {2u, maxColors, std::min<uint32_t>(maxColors, 17u)}) {
            if (cnt > maxColors) continue;
        for (uint8_t es : {static_cast<uint8_t>(3), static_cast<uint8_t>(4)}) {
                Image in = makePaletteImage(47, 29, bd, cnt, es, rng);
                EncodeOptions opts;
                opts.filter = Filter::Paeth;
                opts.compression = Compression::RLE;
                opts.rowsPerBlock = 13;
                Image out;
                CHECK(roundtrip(in, out, opts));
                CHECK_EQ(out.paletteCount, cnt);
                CHECK_EQ(out.paletteEntrySize, es);
                CHECK(out.palette == in.palette);

                Image rgb;
                Result er = expandPalette(out, rgb);
                CHECK(er.ok());
                CHECK_EQ(rgb.channels, es);
                CHECK_EQ(rgb.pixels.size(),
                         static_cast<size_t>(47) * 29u * es);
                // 抽查展开值与调色板一致。
                uint64_t stride = 0;
                out.rowStride(stride);
                const uint8_t* src = out.pixels.data() + 10 * stride;
                uint32_t idx = 0;
                switch (bd) {
                case 1: idx = (src[5 >> 3] >> (7 - (5 & 7u))) & 1u; break;
                case 2: idx = (src[5 >> 2] >> (6 - (5 & 3u) * 2u)) & 3u; break;
                case 4: idx = (5 & 1u) ? (src[5 >> 1] & 0x0Fu)
                                        : (src[5 >> 1] >> 4); break;
                case 8: idx = src[5]; break;
                case 16:
                    idx = static_cast<uint32_t>(src[10]) |
                          (static_cast<uint32_t>(src[11]) << 8);
                    break;
                }
                CHECK(std::memcmp(rgb.pixels.data() + (10u * 47u + 5u) * es,
                                  out.palette.data() + idx * es, es) == 0);
            }
        }
    }
}

void testMetadataRoundtrip() {
    Rng rng(3003);
    Image in = makeImage(20, 20, 8, 3, ColorType::RGB, rng);
    in.metadata.push_back({"author", {'a', 'l', 'i', 'c', 'e'}});
    in.metadata.push_back({"x-offset", {0x01, 0x00, 0x00, 0x00}});
    in.metadata.push_back({"空值", {}});
    in.metadata.push_back({"dup", {1}});
    in.metadata.push_back({"dup", {2}});

    EncodeOptions opts;
    std::vector<uint8_t> blob;
    CHECK(encode(in, opts, blob).ok());
    Image out;
    CHECK(decode(blob, out).ok());
    CHECK_EQ(out.metadata.size(), 5u);
    CHECK(out.metadata[0].key == "author");
    CHECK(out.metadata[0].value.size() == 5);
    CHECK(out.metadata[1].key == "x-offset");
    CHECK(out.metadata[2].value.empty());
    CHECK(out.metadata[3].key == "dup" && out.metadata[3].value[0] == 1);
    CHECK(out.metadata[4].key == "dup" && out.metadata[4].value[0] == 2);
}

void testNestedExtc() {
    // 手工构造 3 层嵌套 EXTC，元信息应被完整解出。
    Rng rng(4004);
    Image base = makeImage(8, 8, 8, 1, ColorType::Grayscale, rng);
    EncodeOptions opts;
    std::vector<uint8_t> blob;
    CHECK(encode(base, opts, blob).ok());

    auto metaChunk = [](const std::string& k, const std::vector<uint8_t>& v) {
        std::vector<uint8_t> p;
        putU16LE(p, static_cast<uint16_t>(k.size()));
        putU32LE(p, static_cast<uint32_t>(v.size()));
        p.insert(p.end(), k.begin(), k.end());
        p.insert(p.end(), v.begin(), v.end());
        return makeChunk(kTagMETA, p);
    };

    std::vector<uint8_t> level2;
    auto c2 = metaChunk("l2", {2});
    level2.insert(level2.end(), c2.begin(), c2.end());

    std::vector<uint8_t> ext2;
    putU32LE(ext2, static_cast<uint32_t>(level2.size()));
    ext2.insert(ext2.end(), level2.begin(), level2.end());
    auto extc2 = makeChunk(kTagEXTC, ext2);

    std::vector<uint8_t> level1;
    auto c1 = metaChunk("l1", {1});
    level1.insert(level1.end(), c1.begin(), c1.end());
    level1.insert(level1.end(), extc2.begin(), extc2.end());

    std::vector<uint8_t> ext1;
    putU32LE(ext1, static_cast<uint32_t>(level1.size()));
    ext1.insert(ext1.end(), level1.begin(), level1.end());
    auto extc1 = makeChunk(kTagEXTC, ext1);

    // 插到首个 IDAT 之前（IHDR 之后）。
    size_t insertAt = 9 + 12 + 16; // magic + IHDR chunk header + payload(16) + crc
    blob.insert(blob.begin() + static_cast<std::ptrdiff_t>(insertAt),
                extc1.begin(), extc1.end());

    Image out;
    CHECK(decode(blob, out).ok());
    bool sawL1 = false, sawL2 = false;
    for (const auto& m : out.metadata) {
        if (m.key == "l1" && m.value.size() == 1 && m.value[0] == 1) sawL1 = true;
        if (m.key == "l2" && m.value.size() == 1 && m.value[0] == 2) sawL2 = true;
    }
    CHECK(sawL1);
    CHECK(sawL2);
    CHECK(out.pixels == base.pixels);
}

void testRleEffectivenessAndCompressible() {
    // 高可压缩图：RLE 体积应明显小于原始。
    Image img;
    img.width = 256;
    img.height = 256;
    img.bitDepth = 8;
    img.channels = 1;
    img.colorType = ColorType::Grayscale;
    img.pixels.assign(256u * 256u, 0xAB);

    EncodeOptions rle, raw;
    rle.compression = Compression::RLE;
    rle.adaptiveFilter = false;
    rle.filter = Filter::None;
    raw.compression = Compression::None;
    raw.adaptiveFilter = false;
    raw.filter = Filter::None;

    std::vector<uint8_t> bRle, bRaw;
    CHECK(encode(img, rle, bRle).ok());
    CHECK(encode(img, raw, bRaw).ok());
    CHECK(bRle.size() < bRaw.size() / 10);

    Image out;
    CHECK(decode(bRle, out).ok());
    CHECK(out.pixels == img.pixels);
}

void testBlockChecksums() {
    Rng rng(5005);
    Image in = makeImage(30, 20, 8, 3, ColorType::RGB, rng);
    EncodeOptions opts;
    opts.rowsPerBlock = 5; // 4 个 IDAT 块
    std::vector<uint8_t> blob;
    CHECK(encode(in, opts, blob).ok());

    // 翻转某个 IDAT 内部字节，必须被 CRC 拦截。
    size_t idatPos = blob.size() - 1;
    for (size_t i = 9; i + 12 < blob.size(); ++i) {
        if (blob[i] == 'I' && blob[i + 1] == 'D' && blob[i + 2] == 'A' &&
            blob[i + 3] == 'T') {
            idatPos = i - 4;
            break;
        }
    }
    CHECK(idatPos + 20 < blob.size());
    blob[idatPos + 16] ^= 0x01u;
    Image out;
    Result r = decode(blob, out);
    CHECK(!r.ok());
    CHECK_EQ(r.status, Status::BadChecksum);
}

void testGeometryBoundaries() {
    Rng rng(6006);
    // 亚字节行宽边界（1/2/4 bit 的非整字节行）。
    for (uint8_t bd : {static_cast<uint8_t>(1), static_cast<uint8_t>(2),
                       static_cast<uint8_t>(4)}) {
        for (uint32_t w : {1u, 2u, 3u, 5u, 7u, 8u, 9u, 15u, 16u, 17u}) {
            Image in = makeImage(w, 3, bd, 1, ColorType::Grayscale, rng);
            Image out;
            CHECK(roundtrip(in, out));
            uint64_t stride = 0;
            CHECK(out.rowStride(stride));
            CHECK_EQ(stride, (static_cast<uint64_t>(w) * bd + 7u) / 8u);
        }
    }
    // 单行/单列大图。
    Image tall = makeImage(1, 5000, 16, 4, ColorType::Grayscale, rng);
    Image out;
    CHECK(roundtrip(tall, out));
    Image wide = makeImage(5000, 1, 8, 3, ColorType::RGB, rng);
    CHECK(roundtrip(wide, out));
}

void testEncoderRejectsBadInput() {
    Image img;
    EncodeOptions opts;
    std::vector<uint8_t> blob;

    img.width = 0; img.height = 10;
    CHECK(!encode(img, opts, blob).ok());
    img = Image{};
    img.width = 10; img.height = 10; img.bitDepth = 3; // 非法色深
    CHECK(!encode(img, opts, blob).ok());

    img = makeImage(10, 10, 8, 3, ColorType::RGB, Rng(1));
    img.channels = 4; // RGB 必须 3 通道
    CHECK(!encode(img, opts, blob).ok());

    img = makeImage(10, 10, 8, 1, ColorType::Grayscale, Rng(2));
    img.pixels.pop_back(); // 像素缓冲与几何不符
    CHECK(!encode(img, opts, blob).ok());

    Image pal = makeImage(10, 10, 8, 1, ColorType::Palette, Rng(3));
    // 无调色板
    CHECK(!encode(pal, opts, blob).ok());
}

void testLimits() {
    Rng rng(7007);
    Image in = makeImage(64, 64, 8, 3, ColorType::RGB, rng);
    std::vector<uint8_t> blob;
    CHECK(encode(in, EncodeOptions{}, blob).ok());

    DecodeLimits tight;
    tight.maxPixels = 100; // 64*64=4096 超限
    Image out;
    Result r = decode(blob, out, tight);
    CHECK_EQ(r.status, Status::AllocLimitExceeded);

    tight = DecodeLimits{};
    tight.maxChunks = 1; // 连 IHDR 都不够
    r = decode(blob, out, tight);
    CHECK_EQ(r.status, Status::TooManyChunks);

    tight = DecodeLimits{};
    tight.timeBudgetMs = 1; // 极紧时限（小图通常仍能过，不能保证，仅检查不崩溃）
    (void)decode(blob, out, tight);
}

void testCrcHardwareEquivalence() {
    // 硬件加速路径必须与软件表驱动逐位等价（含非对齐、分块增量更新）。
    Rng rng(9191);
    const uint32_t known = 0xCBF43926u; // "123456789" 的标准 CRC-32
    const char* check = "123456789";
    CHECK_EQ(Crc32::compute(reinterpret_cast<const uint8_t*>(check), 9), known);

    for (int t = 0; t < 200; ++t) {
        size_t n = rng.bounded(2000);
        std::vector<uint8_t> buf(n);
        for (size_t i = 0; i < n; ++i) buf[i] = rng.next8();

        // 一次性计算（可能走硬件）。
        uint32_t fast = Crc32::compute(buf.data(), n);
        // 纯软件参考（逐表单步）。
        uint32_t sw = 0xFFFFFFFFu;
        for (uint8_t b : buf) sw = Crc32::swStep(sw, b);
        sw ^= 0xFFFFFFFFu;
        CHECK_EQ(fast, sw);

        // 增量更新 + 非对齐偏移的结果也必须一致。
        if (n > 3) {
            Crc32 inc;
            size_t cut = 1 + rng.bounded(static_cast<uint32_t>(n - 1));
            inc.update(buf.data(), cut);
            inc.update(buf.data() + cut, n - cut);
            CHECK_EQ(inc.finish(), fast);
        }
    }
}

void testPerformance2048() {
    // 2048x2048 RGB8 编解码性能基线（要求几十毫秒量级）。
    Rng rng(8008);
    Image in = makeImage(2048, 2048, 8, 3, ColorType::RGB, rng);
    EncodeOptions opts; // 默认 Paeth 自适应 + RLE
    opts.rowsPerBlock = 64;

    constexpr int kIters = 5;
    double bestMs = 1e9, sumMs = 0;
    std::vector<uint8_t> blob;
    for (int i = 0; i < kIters; ++i) {
        auto t0 = std::chrono::steady_clock::now();
        Result er = encode(in, opts, blob);
        Image out;
        Result dr = decode(blob, out);
        auto t1 = std::chrono::steady_clock::now();
        CHECK(er.ok());
        CHECK(dr.ok());
        CHECK(out.pixels == in.pixels);
        double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
        bestMs = std::min(bestMs, ms);
        sumMs += ms;
    }
    std::printf("  2048x2048 RGB8 roundtrip: best=%.2f ms avg=%.2f ms, blob=%zu bytes\n",
                bestMs, sumMs / kIters, blob.size());
    CHECK(bestMs < 200.0); // 宽松 CI 上限；本机 -O2 实测远低于此
}

} // namespace

int main() {
    return runAll({
        {"basic roundtrips (all bitdepth/filter/compression combos)", testBasicRoundtrips},
        {"palette roundtrips + expansion", testPaletteRoundtrips},
        {"metadata roundtrip", testMetadataRoundtrip},
        {"nested EXTC metadata", testNestedExtc},
        {"RLE effectiveness on compressible image", testRleEffectivenessAndCompressible},
        {"per-block CRC catches corruption", testBlockChecksums},
        {"sub-byte geometry boundaries", testGeometryBoundaries},
        {"encoder rejects bad input", testEncoderRejectsBadInput},
        {"decode circuit breakers (limits)", testLimits},
        {"hardware/software CRC equivalence", testCrcHardwareEquivalence},
        {"2048x2048 performance baseline", testPerformance2048},
    });
}
