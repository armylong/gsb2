// 要求 2：旧版读取新版共有图层；转存保留不识别的说明（未知 chunk）。
#include "test_framework.h"
#include "test_util.h"

using namespace tilestore;
using namespace tstutil;

namespace {

// “新版”文件：常规内容 + 两个旧版不认识的 chunk 类型。
std::string buildV2WithUnknown(std::vector<uint8_t>& payload5,
                               std::vector<uint8_t>& payload9) {
    std::string path = tmpPath("compat_v2");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(0, 2, 2, PixelFormat::Gray8).ok());
    CHECK(w.value()->defineLevel(2, 1, 1, PixelFormat::Rgba8).ok());
    CHECK(w.value()->putTile(makeTile(0, 0, 0, PixelFormat::Gray8, 4, 4)).ok());
    CHECK(w.value()->putTile(makeTile(0, 1, 1, PixelFormat::Gray8, 4, 4)).ok());
    CHECK(w.value()->putTile(makeTile(2, 0, 0, PixelFormat::Rgba8, 2, 2)).ok());
    payload5 = {0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x11, 0x22};
    payload9 = std::vector<uint8_t>(4096, 0x7E);
    for (size_t i = 0; i < payload9.size(); ++i) payload9[i] = uint8_t(i * 7 + 3);
    CHECK(w.value()->putUnknownChunk(5, payload5).ok());
    CHECK(w.value()->putUnknownChunk(9, payload9).ok());
    CHECK(w.value()->putMetadata("note", std::vector<uint8_t>{'h', 'i'}).ok());
    CHECK(w.value()->finalize().ok());
    return path;
}

} // namespace

TEST_CASE(old_reader_sees_common_layers_and_skips_unknown) {
    std::vector<uint8_t> p5, p9;
    std::string path = buildV2WithUnknown(p5, p9);
    OpenOptions oldView{2}; // 当前即 v2；未知块通过 chunks() 可见但不影响常规 API
    auto r = TileReader::open(path, oldView);
    CHECK_MSG(r.ok(), r.status().message);
    auto levels = r.value()->levels();
    CHECK_EQ(levels.size(), 2u);
    CHECK_EQ(levels[0].level, 0u);
    CHECK_EQ(levels[1].level, 2u);
    // 常规读取不受未知块影响。
    auto t = r.value()->readTile(0, 0, 0);
    CHECK(t.ok());
    Tile expect = makeTile(0, 0, 0, PixelFormat::Gray8, 4, 4);
    CHECK(sameBytes(t.value().data, expect.data));
    // 未知块在 chunk 清单中按原类型登记。
    unsigned found5 = 0, found9 = 0;
    for (const auto& c : r.value()->chunks()) {
        if (c.type == 5) ++found5;
        if (c.type == 9) ++found9;
    }
    CHECK_EQ(found5, 1u);
    CHECK_EQ(found9, 1u);
}

TEST_CASE(resave_preserves_unknown_chunks_byte_for_byte) {
    std::vector<uint8_t> p5, p9;
    std::string src = buildV2WithUnknown(p5, p9);
    std::string dst = tmpPath("compat_resaved");
    auto report = resaveFile(src, dst);
    CHECK_MSG(report.ok(), report.status().message);
    CHECK_EQ(report.value().tilesWritten, 3u);
    CHECK_EQ(report.value().unknownChunksPreserved, 2u);
    CHECK(report.value().skippedErrors.empty());

    auto r = TileReader::open(dst);
    CHECK(r.ok());
    // 图层与像素完整。
    CHECK_EQ(r.value()->levels().size(), 2u);
    auto t = r.value()->readTile(2, 0, 0);
    CHECK(t.ok());
    Tile expect = makeTile(2, 0, 0, PixelFormat::Rgba8, 2, 2);
    CHECK(sameBytes(t.value().data, expect.data));
    // 未知说明逐字节保留（含信封整体一致）。
    for (const auto& c : r.value()->chunks()) {
        if (c.type != 5 && c.type != 9) continue;
        auto raw = r.value()->readRawChunk(c);
        CHECK(raw.ok());
        const auto& expectPayload = c.type == 5 ? p5 : p9;
        std::vector<uint8_t> payload(raw.value().begin() + 24, raw.value().end());
        CHECK(sameBytes(payload, expectPayload));
    }
    // 已知元数据同样保留。
    auto note = r.value()->getMetadata("note");
    CHECK(note.ok());
    CHECK((note.value() == std::vector<uint8_t>{'h', 'i'}));
}

TEST_CASE(resave_roundtrip_is_idempotent) {
    std::vector<uint8_t> p5, p9;
    std::string src = buildV2WithUnknown(p5, p9);
    std::string dst1 = tmpPath("compat_rs1");
    std::string dst2 = tmpPath("compat_rs2");
    CHECK(resaveFile(src, dst1).ok());
    auto rep2 = resaveFile(dst1, dst2);
    CHECK(rep2.ok());
    CHECK_EQ(rep2.value().unknownChunksPreserved, 2u);
    auto r1 = TileReader::open(dst1);
    auto r2 = TileReader::open(dst2);
    CHECK(r1.ok() && r2.ok());
    for (uint32_t l : {0u, 2u}) {
        auto info1 = r1.value()->levelInfo(l);
        auto info2 = r2.value()->levelInfo(l);
        CHECK(info1.ok() && info2.ok());
        CHECK_EQ(info1.value().tileCount, info2.value().tileCount);
    }
    unsigned u2 = 0;
    for (const auto& c : r2.value()->chunks())
        if (c.type >= 5) ++u2;
    CHECK_EQ(u2, 2u);
}

TEST_CASE(forward_compat_unknown_type_does_not_break_open) {
    // 直接造一个类型号很大的块，读取器必须容忍。
    std::string path = tmpPath("compat_future");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(0, 1, 1, PixelFormat::Gray8).ok());
    CHECK(w.value()->putTile(makeTile(0, 0, 0, PixelFormat::Gray8, 2, 2)).ok());
    std::vector<uint8_t> weird(100, 0x33);
    CHECK(w.value()->putUnknownChunk(4242, weird).ok());
    CHECK(w.value()->finalize().ok());
    auto r = TileReader::open(path);
    CHECK(r.ok());
    auto t = r.value()->readTile(0, 0, 0);
    CHECK(t.ok());
    bool found = false;
    for (const auto& c : r.value()->chunks())
        if (c.type == 4242) found = true;
    CHECK(found);
}

TEST_CASE(resave_skips_corrupt_tiles_keeps_rest_and_unknown) {
    // 损坏文件转存：坏瓦片按坐标跳过，其余瓦片与未知说明完整保留。
    std::string path = tmpPath("compat_corrupt_src");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(0, 3, 3, PixelFormat::Gray8).ok());
    CHECK(w.value()->defineLevel(1, 2, 2, PixelFormat::Gray8).ok());
    for (uint32_t x = 0; x < 3; ++x)
        for (uint32_t y = 0; y < 3; ++y)
            CHECK(w.value()->putTile(makeTile(0, x, y, PixelFormat::Gray8, 4, 4)).ok());
    for (uint32_t x = 0; x < 2; ++x)
        for (uint32_t y = 0; y < 2; ++y)
            CHECK(w.value()->putTile(makeTile(1, x, y, PixelFormat::Gray8, 4, 4)).ok());
    std::vector<uint8_t> payload{1, 2, 3, 4};
    CHECK(w.value()->putUnknownChunk(7, payload).ok());
    CHECK(w.value()->finalize().ok());

    auto r = TileReader::open(path);
    auto loc = r.value()->locateTile(0, 0, 0);
    CHECK(flipByte(path, loc.value().offset + 24 + 30));

    std::string dst = tmpPath("compat_corrupt_dst");
    auto rep = resaveFile(path, dst);
    CHECK_MSG(rep.ok(), rep.status().message);
    CHECK_EQ(rep.value().tilesWritten, 12u); // 13 好，1 坏
    CHECK_EQ(rep.value().unknownChunksPreserved, 1u);
    CHECK_EQ(rep.value().skippedErrors.size(), 1u);
    CHECK_EQ(rep.value().skippedErrors[0].coord.x, 0u);
    CHECK_EQ(rep.value().skippedErrors[0].coord.y, 0u);

    auto r2 = TileReader::open(dst);
    CHECK(r2.ok());
    CHECK_EQ(r2.value()->levels().size(), 2u);
    // 好瓦片像素一致。
    auto t = r2.value()->readTile(0, 1, 0);
    CHECK(t.ok());
    Tile expect = makeTile(0, 1, 0, PixelFormat::Gray8, 4, 4);
    CHECK(sameBytes(t.value().data, expect.data));
    // 被跳过的坏瓦片在新文件里是缺块，而不是错误像素。
    auto gone = r2.value()->readTile(0, 0, 0);
    CHECK_EQ(int(gone.status().code), int(StatusCode::NotFound));
    // 未知说明仍在。
    bool hasUnknown = false;
    for (const auto& c : r2.value()->chunks())
        if (c.type == 7) hasUnknown = true;
    CHECK(hasUnknown);
}
