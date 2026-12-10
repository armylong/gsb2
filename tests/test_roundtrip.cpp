// 要求 1、4：读写往返像素/缺块一致；区域读取与逐块读取一致。
#include <set>

#include "test_framework.h"
#include "test_util.h"

using namespace tilestore;
using namespace tstutil;

namespace {

// 构造一个含三层（含缺块）的文件，返回路径与期望瓦片集合。
struct Sample {
    std::string path;
    std::set<TileCoord> present;
};

Sample buildSample(const char* tag) {
    std::string path = tmpPath(tag);
    auto w = TileWriter::create(path);
    CHECK_MSG(w.ok(), w.status().message);
    // 三层：2x2、4x3、1x1，层级编号不连续（缺中间层）。
    CHECK(w.value()->defineLevel(1, 2, 2, PixelFormat::Gray8).ok());
    CHECK(w.value()->defineLevel(3, 4, 3, PixelFormat::Rgba8).ok());
    CHECK(w.value()->defineLevel(7, 1, 1, PixelFormat::Gray8).ok());

    Sample s;
    s.path = path;
    auto put = [&](uint32_t l, uint32_t x, uint32_t y, PixelFormat f,
                   uint32_t wdt, uint32_t hgt) {
        Tile t = makeTile(l, x, y, f, wdt, hgt);
        CHECK(w.value()->putTile(t).ok());
        s.present.insert(t.coord);
    };
    // level 1：3/4 块，缺 (1,1)。
    put(1, 0, 0, PixelFormat::Gray8, 8, 8);
    put(1, 1, 0, PixelFormat::Gray8, 8, 8);
    put(1, 0, 1, PixelFormat::Gray8, 8, 8);
    // level 3：稀疏若干块，尺寸不统一。
    put(3, 0, 0, PixelFormat::Rgba8, 4, 4);
    put(3, 3, 2, PixelFormat::Rgba8, 4, 4);   // 右上角边界
    put(3, 2, 1, PixelFormat::Rgba8, 6, 2);
    put(3, 1, 0, PixelFormat::Rgba8, 4, 4);
    // level 7：单格。
    put(7, 0, 0, PixelFormat::Gray8, 16, 16);

    CHECK(w.value()->putMetadata("producer",
          std::vector<uint8_t>{'g', 's', 'b', '2'}).ok());
    CHECK(w.value()->finalize().ok());
    return s;
}

} // namespace

TEST_CASE(roundtrip_single_tiles_pixel_exact) {
    Sample s = buildSample("rt_single");
    auto r = TileReader::open(s.path);
    CHECK_MSG(r.ok(), r.status().message);
    for (const auto& c : s.present) {
        auto t = r.value()->readTile(c.level, c.x, c.y);
        CHECK_MSG(t.ok(), t.status().message);
        Tile expect = makeTile(c.level, c.x, c.y, t.value().pixelFormat,
                               t.value().width, t.value().height);
        CHECK(sameBytes(t.value().data, expect.data));
        CHECK_EQ(t.value().coord.level, c.level);
        CHECK_EQ(t.value().coord.x, c.x);
        CHECK_EQ(t.value().coord.y, c.y);
    }
}

TEST_CASE(roundtrip_missing_positions_preserved) {
    Sample s = buildSample("rt_missing");
    auto r = TileReader::open(s.path);
    CHECK(r.ok());
    // level 1 格网 2x2，缺 (1,1)。
    auto missing = r.value()->readTile(1, 1, 1);
    CHECK_EQ(int(missing.status().code), int(StatusCode::NotFound));
    // 区域读取：缺块进 missing，且坐标精确。
    RegionResult rr = r.value()->readRegion({1, 0, 0, 1, 1});
    CHECK_EQ(rr.tiles.size(), 3u);
    CHECK_EQ(rr.missing.size(), 1u);
    CHECK_EQ(rr.missing[0].level, 1u);
    CHECK_EQ(rr.missing[0].x, 1u);
    CHECK_EQ(rr.missing[0].y, 1u);
    CHECK(rr.errors.empty());
}

TEST_CASE(region_matches_individual_reads) {
    Sample s = buildSample("rt_region");
    auto r = TileReader::open(s.path);
    CHECK(r.ok());
    Region region{3, 0, 0, 3, 2};
    RegionResult rr = r.value()->readRegion(region);
    std::set<TileCoord> regionSeen;
    for (const auto& t : rr.tiles) regionSeen.insert(t.coord);

    for (uint32_t x = 0; x <= 3; ++x) {
        for (uint32_t y = 0; y <= 2; ++y) {
            auto one = r.value()->readTile(3, x, y);
            bool expectPresent = s.present.count({3, x, y}) != 0;
            if (expectPresent) {
                CHECK(one.ok());
                CHECK(regionSeen.count({3, x, y}) == 1);
                auto it = std::find_if(rr.tiles.begin(), rr.tiles.end(),
                    [&](const Tile& t) { return t.coord == TileCoord{3, x, y}; });
                CHECK(it != rr.tiles.end());
                if (it != rr.tiles.end())
                    CHECK(sameBytes(it->data, one.value().data));
            } else {
                CHECK_EQ(int(one.status().code), int(StatusCode::NotFound));
            }
        }
    }
    // 缺块总数 = 格网 16 - 实有 4。
    CHECK_EQ(rr.tiles.size() + rr.missing.size(), 12u);
}

TEST_CASE(streaming_full_layer_matches_random_reads) {
    Sample s = buildSample("rt_stream");
    auto r = TileReader::open(s.path);
    CHECK(r.ok());
    std::set<TileCoord> streamed;
    std::vector<std::vector<uint8_t>> streamedBytes;
    Status st = r.value()->forEachLevelTile(3, [&](const Tile& t) {
        streamed.insert(t.coord);
        streamedBytes.push_back(t.data);
        return true;
    });
    CHECK(st.ok());
    // 流式结果应恰好覆盖该层全部实有瓦片。
    std::set<TileCoord> expectLevel;
    for (const auto& c : s.present)
        if (c.level == 3) expectLevel.insert(c);
    CHECK(streamed == expectLevel);
    // 每块再随机读一次，字节一致。
    size_t idx = 0;
    for (const auto& c : expectLevel) {
        auto t = r.value()->readTile(c.level, c.x, c.y);
        CHECK(t.ok());
        CHECK(sameBytes(t.value().data, streamedBytes[idx++]));
    }
}

TEST_CASE(duplicate_and_out_of_domain_rejected) {
    std::string path = tmpPath("rt_reject");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(0, 2, 2, PixelFormat::Gray8).ok());
    Tile t = makeTile(0, 0, 0, PixelFormat::Gray8, 4, 4);
    CHECK(w.value()->putTile(t).ok());
    CHECK_EQ(int(w.value()->putTile(t).code), int(StatusCode::DuplicateTile));
    Tile bad = makeTile(0, 5, 0, PixelFormat::Gray8, 4, 4);
    CHECK_EQ(int(w.value()->putTile(bad).code), int(StatusCode::OutOfDomain));
}

TEST_CASE(metadata_roundtrip) {
    Sample s = buildSample("rt_meta");
    auto r = TileReader::open(s.path);
    CHECK(r.ok());
    auto names = r.value()->metadataNames();
    CHECK(std::find(names.begin(), names.end(), "producer") != names.end());
    auto v = r.value()->getMetadata("producer");
    CHECK(v.ok());
    CHECK((v.value() == std::vector<uint8_t>{'g', 's', 'b', '2'}));
    CHECK_EQ(int(r.value()->getMetadata("nope").status().code),
             int(StatusCode::NotFound));
}
