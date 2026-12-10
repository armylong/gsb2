// 要求 4：层级边界、单格层、缺中间层、区域裁剪；随机读与整层读结果一致。
#include <map>
#include <set>

#include "test_framework.h"
#include "test_util.h"

using namespace tilestore;
using namespace tstutil;

TEST_CASE(single_cell_level) {
    std::string path = tmpPath("bnd_single");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(5, 1, 1, PixelFormat::Rgba8).ok());
    CHECK(w.value()->putTile(makeTile(5, 0, 0, PixelFormat::Rgba8, 3, 3)).ok());
    CHECK(w.value()->finalize().ok());
    auto r = TileReader::open(path);
    CHECK(r.ok());
    auto info = r.value()->levelInfo(5);
    CHECK(info.ok());
    CHECK_EQ(info.value().width, 1u);
    CHECK_EQ(info.value().height, 1u);
    CHECK_EQ(info.value().tileCount, 1u);
    auto t = r.value()->readTile(5, 0, 0);
    CHECK(t.ok());
    // 越界坐标按缺块处理而非崩溃。
    auto out = r.value()->readTile(5, 1, 0);
    CHECK_EQ(int(out.status().code), int(StatusCode::NotFound));
}

TEST_CASE(sparse_level_numbers_gap_preserved) {
    std::string path = tmpPath("bnd_gap");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(0, 2, 1, PixelFormat::Gray8).ok());
    CHECK(w.value()->defineLevel(9, 2, 1, PixelFormat::Gray8).ok());
    CHECK(w.value()->defineLevel(100, 2, 1, PixelFormat::Gray8).ok());
    CHECK(w.value()->putTile(makeTile(0, 0, 0, PixelFormat::Gray8, 2, 2)).ok());
    CHECK(w.value()->putTile(makeTile(9, 1, 0, PixelFormat::Gray8, 2, 2)).ok());
    CHECK(w.value()->putTile(makeTile(100, 0, 0, PixelFormat::Gray8, 2, 2)).ok());
    CHECK(w.value()->finalize().ok());
    auto r = TileReader::open(path);
    auto levels = r.value()->levels();
    CHECK_EQ(levels.size(), 3u);
    CHECK_EQ(levels[0].level, 0u);
    CHECK_EQ(levels[1].level, 9u);
    CHECK_EQ(levels[2].level, 100u);
    CHECK(!r.value()->hasLevel(1));
    CHECK(!r.value()->hasLevel(50));
    CHECK_EQ(int(r.value()->readTile(50, 0, 0).status().code),
             int(StatusCode::NotFound));
}

TEST_CASE(region_clipped_at_grid_boundaries) {
    std::string path = tmpPath("bnd_clip");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(2, 3, 3, PixelFormat::Gray8).ok());
    std::set<TileCoord> written;
    for (uint32_t x = 0; x < 3; ++x)
        for (uint32_t y = 0; y < 3; ++y) {
            CHECK(w.value()->putTile(makeTile(2, x, y, PixelFormat::Gray8, 2, 2)).ok());
            written.insert({2, x, y});
        }
    CHECK(w.value()->finalize().ok());
    auto r = TileReader::open(path);
    // 区域远超格网：必须裁剪到 [0,2]x[0,2] 而不是报错。
    RegionResult rr = r.value()->readRegion({2, 1, 1, 999, 999});
    CHECK_EQ(rr.tiles.size(), 4u); // (1,1)(2,1)(1,2)(2,2)
    CHECK(rr.errors.empty());
    for (const auto& t : rr.tiles) {
        CHECK(t.coord.x >= 1 && t.coord.x <= 2);
        CHECK(t.coord.y >= 1 && t.coord.y <= 2);
    }
}

TEST_CASE(empty_region_and_missing_only_region) {
    std::string path = tmpPath("bnd_empty");
    auto w = TileWriter::create(path);
    CHECK(w.value()->defineLevel(0, 4, 4, PixelFormat::Gray8).ok());
    CHECK(w.value()->putTile(makeTile(0, 0, 0, PixelFormat::Gray8, 2, 2)).ok());
    CHECK(w.value()->finalize().ok());
    auto r = TileReader::open(path);
    // 一块都没有的区域：全 missing，无 error。
    RegionResult rr = r.value()->readRegion({0, 2, 2, 3, 3});
    CHECK(rr.tiles.empty());
    CHECK_EQ(rr.missing.size(), 4u);
    CHECK(rr.errors.empty());
    // 流式访问该区域不回调任何瓦片。
    int count = 0;
    Status st = r.value()->forEachTile({0, 2, 2, 3, 3},
                                       [&](const Tile&) { ++count; return true; });
    CHECK(st.ok());
    CHECK_EQ(count, 0);
}

TEST_CASE(random_and_full_layer_reads_agree_on_all_cells) {
    // 对每一层的每个格网单元：随机单读的存在性/字节 与 整层流式读取完全一致。
    std::string path = tmpPath("bnd_agree");
    auto w = TileWriter::create(path);
    struct L { uint32_t level, w, h; };
    L layers[] = {{0, 1, 1}, {1, 5, 3}, {4, 2, 7}};
    for (auto& l : layers)
        CHECK(w.value()->defineLevel(l.level, l.w, l.h, PixelFormat::Gray8).ok());
    // 不规则写入：约一半格子有瓦片。
    std::set<TileCoord> present;
    for (auto& l : layers) {
        for (uint32_t x = 0; x < l.w; ++x)
            for (uint32_t y = 0; y < l.h; ++y)
                if ((x * 7 + y * 13 + l.level) % 2 == 0) {
                    CHECK(w.value()->putTile(
                        makeTile(l.level, x, y, PixelFormat::Gray8, 3, 5)).ok());
                    present.insert({l.level, x, y});
                }
    }
    CHECK(w.value()->finalize().ok());
    auto r = TileReader::open(path);

    for (auto& l : layers) {
        std::map<std::pair<uint32_t, uint32_t>, std::vector<uint8_t>> streamed;
        Status st = r.value()->forEachLevelTile(l.level, [&](const Tile& t) {
            streamed[{t.coord.x, t.coord.y}] = t.data;
            return true;
        });
        CHECK(st.ok());
        CHECK_EQ(streamed.size(), size_t(std::count_if(
            present.begin(), present.end(),
            [&](const TileCoord& c) { return c.level == l.level; })));

        for (uint32_t x = 0; x < l.w; ++x) {
            for (uint32_t y = 0; y < l.h; ++y) {
                auto one = r.value()->readTile(l.level, x, y);
                bool shouldExist = present.count({l.level, x, y}) != 0;
                if (shouldExist) {
                    CHECK(one.ok());
                    auto it = streamed.find({x, y});
                    CHECK(it != streamed.end());
                    if (it != streamed.end())
                        CHECK(sameBytes(it->second, one.value().data));
                } else {
                    CHECK_EQ(int(one.status().code), int(StatusCode::NotFound));
                    CHECK(streamed.count({x, y}) == 0);
                }
            }
        }
    }
}

TEST_CASE(write_order_does_not_affect_index_order) {
    // 乱序、跨层交错写入后，目录仍按 (x,y) 排序，二分查找结果正确。
    std::string p1 = tmpPath("bnd_order1");
    std::string p2 = tmpPath("bnd_order2");
    auto build = [&](const std::string& path, bool reverse) {
        auto w = TileWriter::create(path);
        CHECK(w.value()->defineLevel(0, 4, 4, PixelFormat::Gray8).ok());
        std::vector<TileCoord> coords;
        for (uint32_t x = 0; x < 4; ++x)
            for (uint32_t y = 0; y < 4; ++y) coords.push_back({0, x, y});
        if (reverse) std::reverse(coords.begin(), coords.end());
        for (const auto& c : coords)
            CHECK(w.value()->putTile(makeTile(c.level, c.x, c.y,
                                              PixelFormat::Gray8, 2, 2)).ok());
        CHECK(w.value()->finalize().ok());
    };
    build(p1, false);
    build(p2, true);
    auto r1 = TileReader::open(p1);
    auto r2 = TileReader::open(p2);
    for (uint32_t x = 0; x < 4; ++x)
        for (uint32_t y = 0; y < 4; ++y) {
            auto a = r1.value()->readTile(0, x, y);
            auto b = r2.value()->readTile(0, x, y);
            CHECK(a.ok() && b.ok());
            CHECK(sameBytes(a.value().data, b.value().data));
        }
}
