// SPDX-License-Identifier: MIT
// 畸形样本生成器 + 数千轮变异模糊测试。
// 不变量：任何输入（任意字节序列）解码都必须返回 Ok 或明确错误码，
// 绝不崩溃、绝不挂死、绝不申请超出熔断阈值的内存。
#include "test_util.hpp"

#include <chrono>

using namespace sif;
using namespace siftest;

namespace {

// 构造一个最小可用的调色板图像编码，返回 blob 与几何参数，便于定向篡改。
struct PaletteBlob {
    std::vector<uint8_t> blob;
    uint32_t w = 16, h = 8;
};

PaletteBlob makePaletteBlob() {
    Rng rng(9090);
    Image img = makePaletteImage(16, 8, 8, 4, 3, rng);
    EncodeOptions opts;
    opts.filter = Filter::Sub;
    opts.compression = Compression::RLE;
    opts.adaptiveFilter = false;
    opts.rowsPerBlock = 4;
    PaletteBlob pb;
    if (!encode(img, opts, pb.blob).ok()) std::abort();
    return pb;
}

std::vector<uint8_t> makeGrayBlob(Filter f, Compression cm, uint32_t rpb = 8) {
    Rng rng(9091);
    Image img = makeImage(24, 16, 8, 1, ColorType::Grayscale, rng);
    EncodeOptions opts;
    opts.filter = f;
    opts.compression = cm;
    opts.adaptiveFilter = false;
    opts.rowsPerBlock = rpb;
    std::vector<uint8_t> blob;
    if (!encode(img, opts, blob).ok()) std::abort();
    return blob;
}

// 找第一个给定类型分块的起始位置（长度字段处）。
size_t findChunk(const std::vector<uint8_t>& blob, uint32_t tag) {
    size_t pos = 9;
    while (pos + 8 <= blob.size()) {
        uint32_t len = (uint32_t(blob[pos]) << 24) | (uint32_t(blob[pos + 1]) << 16) |
                       (uint32_t(blob[pos + 2]) << 8) | uint32_t(blob[pos + 3]);
        uint32_t t = (uint32_t(blob[pos + 4]) << 24) | (uint32_t(blob[pos + 5]) << 16) |
                     (uint32_t(blob[pos + 6]) << 8) | uint32_t(blob[pos + 7]);
        if (t == tag) return pos;
        pos += 8 + static_cast<size_t>(len) + 4;
    }
    return std::string::npos;
}

// 解码必须失败；可选要求特定状态码集合中的一个。
bool mustFail(const std::vector<uint8_t>& blob, std::initializer_list<Status> expect,
              const DecodeLimits& lim = DecodeLimits{}) {
    Image out;
    Result r = decode(blob, out, lim);
    if (r.ok()) return false;
    if (expect.size() == 0) return true;
    for (Status s : expect)
        if (r.status == s) return true;
    std::fprintf(stderr, "  unexpected status %s (%s)\n",
                 statusMessage(r.status), r.detail.c_str());
    return false;
}

// ---------------- 定向畸形样本（题目点名的每一类） ----------------

void tBadMagic() {
    std::vector<uint8_t> blob = makeGrayBlob(Filter::None, Compression::None);
    blob[0] = 'X';
    CHECK(mustFail(blob, {Status::InvalidMagic}));
    blob = makeGrayBlob(Filter::None, Compression::None);
    blob.resize(4); // 短于魔数
    CHECK(mustFail(blob, {Status::InvalidMagic}));
    std::vector<uint8_t> empty;
    CHECK(mustFail(empty, {Status::InvalidMagic}));
    std::vector<uint8_t> one(1, 'S');
    CHECK(mustFail(one, {Status::InvalidMagic}));
}

void tBadChecksum() {
    std::vector<uint8_t> blob = makeGrayBlob(Filter::Paeth, Compression::RLE);
    // 翻转最后一个分块(IEND)的 CRC 字节。
    blob[blob.size() - 1] ^= 0xFFu;
    CHECK(mustFail(blob, {Status::BadChecksum}));

    // 翻转 IHDR 载荷字节（CRC 必然不匹配）。
    blob = makeGrayBlob(Filter::Paeth, Compression::RLE);
    blob[9 + 8 + 2] ^= 0x80u;
    CHECK(mustFail(blob, {Status::BadChecksum}));
}

void tIllegalFilterType() {
    // 手工构造：IHDR + 含非法滤波字节(=7)的 IDAT + IEND。
    std::vector<uint8_t> blob = magicBytes();
    blob.emplace_back(); // 占位，下面拼
    blob.pop_back();
    auto ihdr = makeChunk(kTagIHDR,
                          ihdrPayload(4, 2, 8, 1, ColorType::Grayscale,
                                      Compression::None, Filter::None, 8));
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());

    std::vector<uint8_t> block;
    putU32LE(block, 1);       // 1 行
    block.push_back(7);       // 非法滤波类型
    putU32LE(block, 4);       // 行字节数 = stride(4)
    block.insert(block.end(), {1, 2, 3, 4});
    auto idat = makeChunk(kTagIDAT, block);
    blob.insert(blob.end(), idat.begin(), idat.end());
    auto iend = iendChunk();
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::BadFilterType}));
}

void tTruncatedPixelStream() {
    std::vector<uint8_t> blob = makeGrayBlob(Filter::None, Compression::None, 4);

    // 1) 截断在 IDAT 分块中间（长度字段声称的载荷不完整）。
    std::vector<uint8_t> cut = blob;
    size_t idat = findChunk(cut, kTagIDAT);
    cut.resize(idat + 12); // 只剩头 + 4 字节载荷
    CHECK(mustFail(cut, {Status::TruncatedChunk}));

    // 2) 删掉 IEND -> 像素流不完整 / 缺少 IEND。
    cut = blob;
    size_t iend = findChunk(cut, kTagIEND);
    cut.resize(iend);
    CHECK(mustFail(cut, {Status::TruncatedChunk, Status::BlockTruncated}));

    // 3) IDAT 声明 2 行但只给 1 行数据。
    std::vector<uint8_t> b2 = magicBytes();
    auto ihdr = makeChunk(kTagIHDR,
                          ihdrPayload(4, 4, 8, 1, ColorType::Grayscale,
                                      Compression::None, Filter::None, 8));
    b2.insert(b2.end(), ihdr.begin(), ihdr.end());
    std::vector<uint8_t> block;
    putU32LE(block, 2);
    block.push_back(0);
    putU32LE(block, 4);
    block.insert(block.end(), {1, 2, 3, 4});
    b2.emplace_back();
    b2.pop_back();
    auto idat2 = makeChunk(kTagIDAT, block);
    b2.insert(b2.end(), idat2.begin(), idat2.end());
    auto iend2 = iendChunk();
    b2.insert(b2.end(), iend2.begin(), iend2.end());
    CHECK(mustFail(b2, {Status::BlockTruncated}));
}

void tOverflowDimensions() {
    // 1) width*height 32 位乘法溢出。
    std::vector<uint8_t> blob = magicBytes();
    auto ihdr = makeChunk(kTagIHDR,
                          ihdrPayload(0xFFFFFFFFu, 0xFFFFFFFFu, 8, 1,
                                      ColorType::Grayscale));
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());
    auto iend = iendChunk();
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::PixelCountOverflow, Status::AllocLimitExceeded,
                          Status::BlockTruncated}));

    // 2) 声称几百万像素宽、文件仅几百字节 -> 像素数熔断，且无巨量分配。
    std::vector<uint8_t> b2 = magicBytes();
    auto ihdr2 = makeChunk(kTagIHDR,
                           ihdrPayload(4'000'000u, 1u, 8, 1, ColorType::Grayscale));
    b2.insert(b2.end(), ihdr2.begin(), ihdr2.end());
    b2.insert(b2.end(), iend.begin(), iend.end());
    auto t0 = std::chrono::steady_clock::now();
    CHECK(mustFail(b2, {Status::AllocLimitExceeded, Status::BlockTruncated}));
    auto ms = std::chrono::duration<double, std::milli>(
                  std::chrono::steady_clock::now() - t0)
                  .count();
    CHECK(ms < 100.0);

    // 3) stride*height 溢出（16 通道 16bit = 32 字节/像素的极端组合）。
    std::vector<uint8_t> b3 = magicBytes();
    auto ihdr3 = makeChunk(kTagIHDR,
                           ihdrPayload(0x40000000u, 0x40000000u, 16, 16,
                                       ColorType::Grayscale));
    b3.insert(b3.end(), ihdr3.begin(), ihdr3.end());
    b3.insert(b3.end(), iend.begin(), iend.end());
    CHECK(mustFail(b3, {Status::PixelCountOverflow, Status::AllocLimitExceeded,
                        Status::BlockTruncated}));
}

void tIllegalChannelAndHeader() {
    std::vector<uint8_t> blob = magicBytes();
    // channels = 0 非法
    auto ihdr = makeChunk(kTagIHDR,
                          ihdrPayload(4, 4, 8, 0, ColorType::Grayscale));
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());
    auto iend = iendChunk();
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::BadHeader}));

    // RGB 但 channels=1
    blob = magicBytes();
    ihdr = makeChunk(kTagIHDR, ihdrPayload(4, 4, 8, 1, ColorType::RGB));
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::BadHeader}));

    // 未知颜色类型 9（绕过 ihdrPayload 手工拼）。
    blob = magicBytes();
    auto p = ihdrPayload(4, 4, 8, 1, ColorType::Grayscale);
    p[10] = 9;
    ihdr = makeChunk(kTagIHDR, p);
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::BadHeader}));

    // 保留字段非 0。
    blob = magicBytes();
    p = ihdrPayload(4, 4, 8, 1, ColorType::Grayscale);
    p[13] = 1;
    ihdr = makeChunk(kTagIHDR, p);
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::BadHeader}));
}

void tPaletteIndexOOB() {
    PaletteBlob pb = makePaletteBlob();
    // 找到 IDAT 中一个像素字节并改成越界索引（调色板仅 4 项）。
    size_t idatPos = findChunk(pb.blob, kTagIDAT);
    uint32_t len = (uint32_t(pb.blob[idatPos]) << 24) |
                   (uint32_t(pb.blob[idatPos + 1]) << 16) |
                   (uint32_t(pb.blob[idatPos + 2]) << 8) |
                   uint32_t(pb.blob[idatPos + 3]);
    // 在载荷范围内挑一个靠后字节改成 200（避开块头/行头，直接命中数据区）。
    size_t target = idatPos + 8 + (len > 12 ? len - 4 : 8);
    if (target < pb.blob.size() - 4) pb.blob[target] = 200;
    CHECK(mustFail(pb.blob, {Status::PaletteIndexOOB, Status::BadChecksum}));

    // CRC 完全合法、仅索引越界：手工构造，证明索引检查独立于校验和路径。
    {
        std::vector<uint8_t> b = magicBytes();
        auto h = makeChunk(
            kTagIHDR, ihdrPayload(4, 1, 8, 1, ColorType::Palette,
                                  Compression::None, Filter::None, 8));
        b.insert(b.end(), h.begin(), h.end());
        std::vector<uint8_t> plte;
        putU32LE(plte, 2); // 仅 2 个调色板项
        plte.push_back(3);
        plte.push_back(0);
        plte.insert(plte.end(), {10, 20, 30, 40, 50, 60});
        auto plteChunk = makeChunk(kTagPLTE, plte);
        b.insert(b.end(), plteChunk.begin(), plteChunk.end());
        std::vector<uint8_t> block;
        putU32LE(block, 1);
        block.push_back(0);          // filter none
        putU32LE(block, 4);          // stride
        block.insert(block.end(), {0, 1, 200, 1}); // 200 越界
        auto idatChunk = makeChunk(kTagIDAT, block);
        b.insert(b.end(), idatChunk.begin(), idatChunk.end());
        auto endChunk = iendChunk();
        b.insert(b.end(), endChunk.begin(), endChunk.end());
        CHECK(mustFail(b, {Status::PaletteIndexOOB}));
    }

    // PLTE 缺失：调色板图像没有 PLTE 直接给 IDAT。
    std::vector<uint8_t> blob = magicBytes();
    auto ihdr = makeChunk(kTagIHDR,
                          ihdrPayload(2, 2, 8, 1, ColorType::Palette));
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());
    std::vector<uint8_t> block;
    putU32LE(block, 2);
    block.push_back(0);
    putU32LE(block, 2);
    block.insert(block.end(), {0, 1});
    block.push_back(0);
    putU32LE(block, 2);
    block.insert(block.end(), {1, 0});
    auto idat = makeChunk(kTagIDAT, block);
    blob.insert(blob.end(), idat.begin(), idat.end());
    auto iend = iendChunk();
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::BadPalette}));
}

void tRleOverrunAndUnderrun() {
    // 4x1 灰度，行打包字节数 = 4。
    auto buildWithRow = [&](const std::vector<uint8_t>& rlePayload) {
        std::vector<uint8_t> blob = magicBytes();
        auto ihdr = makeChunk(kTagIHDR,
                              ihdrPayload(4, 1, 8, 1, ColorType::Grayscale,
                                          Compression::RLE, Filter::None, 8));
        blob.insert(blob.end(), ihdr.begin(), ihdr.end());
        std::vector<uint8_t> block;
        putU32LE(block, 1);
        block.push_back(0); // filter none
        putU32LE(block, static_cast<uint32_t>(rlePayload.size()));
        block.insert(block.end(), rlePayload.begin(), rlePayload.end());
        auto idat = makeChunk(kTagIDAT, block);
        blob.insert(blob.end(), idat.begin(), idat.end());
        auto iend = iendChunk();
        blob.insert(blob.end(), iend.begin(), iend.end());
        return blob;
    };

    // overrun：字面包声明 5 字节，行只有 4 字节。
    auto over = buildWithRow({4, 1, 2, 3, 4, 5}); // c=4 -> 5 literal
    CHECK(mustFail(over, {Status::RleOverrun}));

    // overrun：重复包复制 128 字节。
    auto over2 = buildWithRow({129, 0xAB}); // c=129 -> 128 repeats
    CHECK(mustFail(over2, {Status::RleOverrun}));

    // underrun：只填满 2 字节流就结束。
    auto under = buildWithRow({1, 0xAA, 0xBB}); // c=1 -> 2 literal
    CHECK(mustFail(under, {Status::RleUnderrun}));

    // 截断：控制字节声明 3 字面但只跟 1 字节。
    auto trunc = buildWithRow({2, 0xAA});
    CHECK(mustFail(trunc, {Status::RleUnderrun}));

    // 保留控制字节 128。
    auto reserved = buildWithRow({128});
    CHECK(mustFail(reserved, {Status::BadInput}));

    // 合法 RLE 恰好填满：对照（4 字面）。
    auto good = buildWithRow({3, 1, 2, 3, 4});
    Image out;
    CHECK(decode(good, out).ok());
    CHECK((out.pixels == std::vector<uint8_t>{1, 2, 3, 4}));
}

void tChunkLengthLies() {
    std::vector<uint8_t> blob = makeGrayBlob(Filter::None, Compression::None);
    // 让 IHDR 的长度字段撒谎（声明比实际大），分块读取必然越界截断。
    blob[9 + 2] = 0xFF;
    blob[9 + 3] = 0xFF;
    CHECK(mustFail(blob, {Status::TruncatedChunk, Status::BadChecksum}));

    // 未知关键分块（构造一个 'ZZZZ'）。
    std::vector<uint8_t> b2 = magicBytes();
    auto ihdr = makeChunk(kTagIHDR,
                          ihdrPayload(2, 2, 8, 1, ColorType::Grayscale));
    b2.insert(b2.end(), ihdr.begin(), ihdr.end());
    std::vector<uint8_t> zz = makeChunk(0x5A5A5A5A /*ZZZZ*/, {1, 2, 3});
    b2.insert(b2.end(), zz.begin(), zz.end());
    auto iend = iendChunk();
    b2.insert(b2.end(), iend.begin(), iend.end());
    CHECK(mustFail(b2, {Status::IllegalChunk, Status::BadChunkOrder}));

    // 重复 IHDR。
    std::vector<uint8_t> b3 = magicBytes();
    b3.insert(b3.end(), ihdr.begin(), ihdr.end());
    b3.insert(b3.end(), ihdr.begin(), ihdr.end());
    b3.insert(b3.end(), iend.begin(), iend.end());
    CHECK(mustFail(b3, {Status::DuplicateChunk}));

    // IEND 后尾随垃圾。
    std::vector<uint8_t> b4 = magicBytes();
    b4.insert(b4.end(), ihdr.begin(), ihdr.end());
    b4.insert(b4.end(), iend.begin(), iend.end());
    b4.insert(b4.end(), {0x00, 0x11, 0x22});
    CHECK(mustFail(b4, {Status::BadChunkOrder, Status::TruncatedChunk,
                        Status::BlockTruncated}));
}

void tExtBombs() {
    // 1) 深度炸弹：递归 EXTC 套 40 层（默认深度熔断 16）。
    std::vector<uint8_t> inner; // 最内层一个 META
    {
        std::vector<uint8_t> mp;
        putU16LE(mp, 1);
        putU32LE(mp, 1);
        mp.push_back('k');
        mp.push_back('v');
        inner = makeChunk(kTagMETA, mp);
    }
    for (int i = 0; i < 40; ++i) {
        std::vector<uint8_t> payload;
        putU32LE(payload, static_cast<uint32_t>(inner.size()));
        payload.insert(payload.end(), inner.begin(), inner.end());
        inner = makeChunk(kTagEXTC, payload);
    }
    std::vector<uint8_t> blob = magicBytes();
    auto ihdr = makeChunk(kTagIHDR,
                          ihdrPayload(2, 2, 8, 1, ColorType::Grayscale));
    blob.insert(blob.end(), ihdr.begin(), ihdr.end());
    blob.insert(blob.end(), inner.begin(), inner.end());
    auto iend = iendChunk();
    blob.insert(blob.end(), iend.begin(), iend.end());
    CHECK(mustFail(blob, {Status::NestingTooDeep, Status::TooManyChunks}));

    // 2) 重复 META 轰炸：2 万个 META 块，受 extChunks / chunk 预算拦截。
    std::vector<uint8_t> b2 = magicBytes();
    b2.insert(b2.end(), ihdr.begin(), ihdr.end());
    std::vector<uint8_t> mp;
    putU16LE(mp, 1);
    putU32LE(mp, 1);
    mp.push_back('k');
    mp.push_back('v');
    auto meta = makeChunk(kTagMETA, mp);
    for (int i = 0; i < 20000; ++i)
        b2.insert(b2.end(), meta.begin(), meta.end());
    b2.insert(b2.end(), iend.begin(), iend.end());
    DecodeLimits lim;
    lim.maxChunks = 50000;
    CHECK(mustFail(b2, {Status::TooManyChunks, Status::MetadataTooLarge}, lim));

    // 3) EXTC innerLength 撒谎。
    std::vector<uint8_t> b3 = magicBytes();
    b3.insert(b3.end(), ihdr.begin(), ihdr.end());
    std::vector<uint8_t> ext;
    putU32LE(ext, 999999); // 实际内部为空
    auto extc = makeChunk(kTagEXTC, ext);
    b3.insert(b3.end(), extc.begin(), extc.end());
    b3.insert(b3.end(), iend.begin(), iend.end());
    CHECK(mustFail(b3, {Status::BlockTruncated}));
}

void tTightLimitsFuzz() {
    // 合法小图在收紧的熔断下被一致拒绝，且过程瞬时完成。
    Rng rng(9092);
    Image img = makeImage(96, 96, 8, 3, ColorType::RGB, rng);
    std::vector<uint8_t> blob;
    CHECK(encode(img, EncodeOptions{}, blob).ok());

    DecodeLimits lim;
    lim.maxPixels = 1000;
    lim.maxDecodedBytes = 1000;
    lim.maxChunks = 3;
    lim.maxExtChunks = 1;
    lim.maxMetadataBytes = 8;
    lim.timeBudgetMs = 50;
    Image out;
    Result r = decode(blob, out, lim);
    CHECK(!r.ok());
}

// ---------------- 变异模糊器 ----------------

// 变异算子：对合法 blob 做随机破坏。
void mutate(std::vector<uint8_t>& b, Rng& rng) {
    if (b.empty()) return;
    enum Op {
        FLIP_BYTE, ZERO_REGION, SET_FF, TRUNCATE, INSERT, DELETE,
        DUPLICATE_REGION, SCRAMBLE_LEN, FLIP_MAGIC, APPEND_JUNK, OP_COUNT
    };
    Op op = static_cast<Op>(rng.bounded(OP_COUNT));
    switch (op) {
    case FLIP_BYTE: {
        size_t p = rng.bounded(static_cast<uint32_t>(b.size()));
        b[p] = rng.next8();
        break;
    }
    case ZERO_REGION: {
        size_t p = rng.bounded(static_cast<uint32_t>(b.size()));
        size_t n = 1 + rng.bounded(8);
        for (size_t i = 0; i < n && p + i < b.size(); ++i) b[p + i] = 0;
        break;
    }
    case SET_FF: {
        size_t p = rng.bounded(static_cast<uint32_t>(b.size()));
        size_t n = 1 + rng.bounded(8);
        for (size_t i = 0; i < n && p + i < b.size(); ++i) b[p + i] = 0xFF;
        break;
    }
    case TRUNCATE: {
        if (b.size() <= 10) break;
        size_t cut = 9 + rng.bounded(static_cast<uint32_t>(b.size() - 9));
        b.resize(cut);
        break;
    }
    case INSERT: {
        size_t p = rng.bounded(static_cast<uint32_t>(b.size() + 1));
        size_t n = 1 + rng.bounded(16);
        b.insert(b.begin() + static_cast<std::ptrdiff_t>(p), n, rng.next8());
        break;
    }
    case DELETE: {
        if (b.size() <= 10) break;
        size_t p = rng.bounded(static_cast<uint32_t>(b.size()));
        size_t n = 1 + rng.bounded(8);
        b.erase(b.begin() + static_cast<std::ptrdiff_t>(p),
                b.begin() + static_cast<std::ptrdiff_t>(std::min(p + n, b.size())));
        break;
    }
    case DUPLICATE_REGION: {
        size_t p = rng.bounded(static_cast<uint32_t>(b.size()));
        size_t n = 1 + rng.bounded(32);
        n = std::min(n, b.size() - p);
        b.insert(b.begin() + static_cast<std::ptrdiff_t>(p),
                 b.begin() + static_cast<std::ptrdiff_t>(p),
                 b.begin() + static_cast<std::ptrdiff_t>(p + n));
        break;
    }
    case SCRAMBLE_LEN: {
        if (b.size() <= 13) break;
        // 挑一个分块长度字段位置（9 之后按分块步进随机化代价高，直接随机 4 字节窗口）。
        size_t p = 9 + rng.bounded(static_cast<uint32_t>(b.size() - 9));
        for (size_t i = 0; i < 4 && p + i < b.size(); ++i) b[p + i] = rng.next8();
        break;
    }
    case FLIP_MAGIC: {
        size_t p = rng.bounded(9);
        b[p] = rng.next8();
        break;
    }
    case APPEND_JUNK: {
        size_t n = rng.bounded(64);
        for (size_t i = 0; i < n; ++i) b.push_back(rng.next8());
        break;
    }
    case OP_COUNT:
        break;
    }
}

// 完全随机字节流（从零构造，长度随机），覆盖最狂野的解析路径。
std::vector<uint8_t> randomBytes(Rng& rng) {
    size_t n = rng.bounded(512);
    std::vector<uint8_t> b(n);
    // 70% 概率带上正确魔数以深入解析器。
    if (n >= 9 && rng.bounded(10) < 7) {
        const uint8_t m[9] = {'S', 'I', 'F', 'I', 'M', 'G', '0', '1', '\n'};
        std::memcpy(b.data(), m, 9);
    }
    for (size_t i = (n >= 9 ? 9 : 0); i < n; ++i) b[i] = rng.next8();
    return b;
}

// 合法语料库（多种配置编码后的 blob）。
std::vector<std::vector<uint8_t>> makeCorpus() {
    std::vector<std::vector<uint8_t>> corpus;
    Rng rng(1111);
    const uint8_t bds[] = {1, 2, 4, 8, 16};
    for (uint8_t bd : bds) {
        Image img = makeImage(37, 23, bd, 1,
                              bd == 16 ? ColorType::Grayscale : ColorType::Grayscale,
                              rng);
        for (Filter f : {Filter::None, Filter::Sub, Filter::Up, Filter::Paeth}) {
            for (Compression cm : {Compression::None, Compression::RLE}) {
                EncodeOptions o;
                o.filter = f;
                o.compression = cm;
                o.adaptiveFilter = false;
                o.rowsPerBlock = 5;
                std::vector<uint8_t> b;
                if (encode(img, o, b).ok()) corpus.push_back(std::move(b));
            }
        }
    }
    Image rgb = makeImage(40, 30, 8, 3, ColorType::RGB, rng);
    std::vector<uint8_t> b;
    if (encode(rgb, EncodeOptions{}, b).ok()) corpus.push_back(std::move(b));
    Image pal = makePaletteImage(33, 21, 4, 16, 4, rng);
    if (encode(pal, EncodeOptions{}, b).ok()) corpus.push_back(std::move(b));
    Image multi = makeImage(16, 16, 16, 9, ColorType::Grayscale, rng);
    if (encode(multi, EncodeOptions{}, b).ok()) corpus.push_back(std::move(b));
    return corpus;
}

DecodeLimits tightLimits() {
    DecodeLimits l;
    l.maxPixels = 64 * 64;
    l.maxDecodedBytes = 64u * 64u * 16u * 2u;
    l.maxChunks = 16;
    l.maxMetadataBytes = 256;
    l.maxNestingDepth = 2;
    l.maxExtChunks = 4;
    l.timeBudgetMs = 200;
    return l;
}

void tMutationFuzzer(uint32_t rounds) {
    std::vector<std::vector<uint8_t>> corpus = makeCorpus();
    CHECK(!corpus.empty());
    Rng rng(0xC0FFEE);
    DecodeLimits tight = tightLimits();

    uint64_t accepted = 0, rejected = 0;
    auto tStart = std::chrono::steady_clock::now();

    for (uint32_t i = 0; i < rounds; ++i) {
        std::vector<uint8_t> sample;
        if (i % 3 == 0) {
            // 纯随机字节流
            sample = randomBytes(rng);
        } else {
            // 合法样本上施加 1..4 次变异
            sample = corpus[rng.bounded(static_cast<uint32_t>(corpus.size()))];
            uint32_t hits = 1 + rng.bounded(4);
            for (uint32_t h = 0; h < hits; ++h) mutate(sample, rng);
        }

        // 用两套限制各跑一次：默认（宽松）+ 收紧熔断。
        for (int mode = 0; mode < 2; ++mode) {
            Image out;
            Result r = mode == 0 ? decode(sample, out)
                                 : decode(sample, out, tight);
            if (r.ok()) {
                ++accepted;
                // 解码成功则几何/像素必须自洽。
                uint64_t total = 0;
                CHECK(out.totalSize(total));
                CHECK_EQ(out.pixels.size(), static_cast<size_t>(total));
                if (out.colorType == ColorType::Palette) {
                    // 索引检查已在解码器内完成，这里再独立复核一遍。
                    for (uint32_t y = 0; y < out.height; ++y) {
                        uint64_t st = 0;
                        out.rowStride(st);
                        const uint8_t* row = out.pixels.data() +
                                             static_cast<size_t>(y) * st;
                        for (uint32_t x = 0; x < out.width; ++x) {
                            uint32_t idx = 0;
                            switch (out.bitDepth) {
                            case 8: idx = row[x]; break;
                            case 4:
                                idx = (x & 1u) ? (row[x >> 1] & 0x0Fu)
                                               : (row[x >> 1] >> 4);
                                break;
                            default: idx = 0; // 其余位深抽样成本高，跳过
                            }
                            if (out.bitDepth <= 8)
                                CHECK(idx < out.paletteCount);
                        }
                    }
                }
            } else {
                ++rejected;
            }
        }
    }

    auto ms = std::chrono::duration<double, std::milli>(
                  std::chrono::steady_clock::now() - tStart)
                  .count();
    std::printf("  fuzz: %u rounds, %llu accepted, %llu rejected, %.1f ms\n",
                rounds, static_cast<unsigned long long>(accepted),
                static_cast<unsigned long long>(rejected), ms);
    CHECK(rejected > 0);
    CHECK(ms < rounds * 2.0); // 平均每轮 < 2ms，证明无显著耗时炸弹
}

// 针对尺寸头的专项变异（超大值轰炸），确保始终走熔断而非分配。
void tDimensionFuzzer(uint32_t rounds) {
    Rng rng(0xBADF00D);
    auto iend = iendChunk();
    for (uint32_t i = 0; i < rounds; ++i) {
        uint32_t w, h;
        switch (i % 5) {
        case 0: w = 0xFFFFFFFFu; h = rng.next32(); break;
        case 1: w = rng.next32() | 0x80000000u; h = rng.next32() | 0x80000000u; break;
        case 2: w = 8'000'000u; h = 8'000'000u; break;
        case 3: w = 0; h = rng.next32(); break; // 零宽
        default: w = rng.next32(); h = 0; break; // 零高
        }
        uint8_t bd = (i % 2) ? 16 : 8;
        uint8_t ch = (i % 3 == 0) ? 16 : 1;
        std::vector<uint8_t> blob = magicBytes();
        auto ihdr = makeChunk(kTagIHDR,
                              ihdrPayload(w, h, bd, ch, ColorType::Grayscale));
        blob.insert(blob.end(), ihdr.begin(), ihdr.end());
        blob.insert(blob.end(), iend.begin(), iend.end());

        Image out;
        Result r = decode(blob, out);
        CHECK(!r.ok());
        CHECK(out.pixels.empty()); // 失败时绝不能留下大分配
    }
}

} // namespace

int main(int argc, char** argv) {
    uint32_t rounds = 4000;
    if (argc >= 2)
        rounds = static_cast<uint32_t>(std::strtoul(argv[1], nullptr, 10));

    return runAll({
        {"malformed: bad magic", tBadMagic},
        {"malformed: bad checksum", tBadChecksum},
        {"malformed: illegal filter type", tIllegalFilterType},
        {"malformed: truncated pixel stream", tTruncatedPixelStream},
        {"malformed: overflow / huge dimensions", tOverflowDimensions},
        {"malformed: illegal channels / header", tIllegalChannelAndHeader},
        {"malformed: palette index OOB / missing PLTE", tPaletteIndexOOB},
        {"malformed: RLE overrun / underrun / truncation", tRleOverrunAndUnderrun},
        {"malformed: lying chunk lengths / order", tChunkLengthLies},
        {"malformed: EXTC depth & repetition bombs", tExtBombs},
        {"malformed: tight circuit breakers", tTightLimitsFuzz},
        {"mutation fuzzer (thousands of rounds)", [rounds] { tMutationFuzzer(rounds); }},
        {"dimension-header fuzzer", [rounds] { tDimensionFuzzer(rounds / 4 + 100); }},
    });
}
