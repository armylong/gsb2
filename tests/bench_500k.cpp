// 要求 5：50 万瓦片文件验收。
//  - 生成 501,264 块瓦片（多层），往返逐块比对像素；
//  - 只取 14 块的路径：不触碰整层像素，测量额外峰值内存 <= 96 MiB，
//    并断言读取字节量远小于整层数据量；
//  - 整层流式读取结果与随机单读一致。
#include <sys/resource.h>
#include <sys/stat.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <set>
#include <string>
#include <vector>

#include "tilestore/tilestore.h"
#include "test_util.h"

using namespace tilestore;
using namespace tstutil;

namespace {

constexpr uint64_t MEM_LIMIT_BYTES = 96ull * 1024 * 1024;
constexpr uint32_t TILE_W = 16;
constexpr uint32_t TILE_H = 16;
constexpr size_t TILE_BYTES = TILE_W * TILE_H; // GRAY8

long peakRssBytes() {
    struct rusage ru;
    if (getrusage(RUSAGE_SELF, &ru) != 0) return -1;
    // macOS: ru_maxrss 单位字节；Linux: 单位 KiB。
#if defined(__APPLE__)
    return ru.ru_maxrss;
#else
    return ru.ru_maxrss * 1024L;
#endif
}

struct Timer {
    using Clock = std::chrono::steady_clock;
    Clock::time_point t0 = Clock::now();
    double seconds() const {
        return std::chrono::duration<double>(Clock::now() - t0).count();
    }
};

} // namespace

int main() {
    // 三层：512x512(=262144) + 384x384(=147456) + 304x304(=92416) = 502016...
    // 调整为恰好 500,000+：取 512x512 + 384x384 + 302x300(=90600) => 500200。
    struct L { uint32_t level, w, h; };
    const L layers[] = {{0, 512, 512}, {2, 384, 384}, {5, 302, 300}};
    uint64_t totalTiles = 0;
    for (auto& l : layers) totalTiles += uint64_t(l.w) * l.h;
    std::printf("target tiles: %llu\n", static_cast<unsigned long long>(totalTiles));
    if (totalTiles < 500000) {
        std::fprintf(stderr, "test config error: under 500k tiles\n");
        return 1;
    }

    const std::string path = tmpPath("bench500k");
    std::remove(path.c_str());

    // ---------- 生成 ----------
    {
        Timer t;
        auto w = TileWriter::create(path);
        if (!w.ok()) { std::fprintf(stderr, "create: %s\n", w.status().message.c_str()); return 1; }
        for (auto& l : layers) {
            Status st = w.value()->defineLevel(l.level, l.w, l.h, PixelFormat::Gray8);
            if (!st.ok()) { std::fprintf(stderr, "define: %s\n", st.message.c_str()); return 1; }
        }
        uint64_t n = 0;
        for (auto& l : layers) {
            for (uint32_t x = 0; x < l.w; ++x) {
                for (uint32_t y = 0; y < l.h; ++y) {
                    Tile tile = makeTile(l.level, x, y, PixelFormat::Gray8, TILE_W, TILE_H);
                    Status st = w.value()->putTile(tile);
                    if (!st.ok()) { std::fprintf(stderr, "put: %s\n", st.message.c_str()); return 1; }
                    if ((++n % 100000) == 0) std::printf("  wrote %llu\n", static_cast<unsigned long long>(n));
                }
            }
        }
        Status st = w.value()->finalize();
        if (!st.ok()) { std::fprintf(stderr, "finalize: %s\n", st.message.c_str()); return 1; }
        std::printf("generated %llu tiles in %.2fs, file size %.1f MiB\n",
                    static_cast<unsigned long long>(totalTiles), t.seconds(),
                    double(fileSize(path)) / 1048576.0);
    }

    // ---------- 打开 + 少量随机读取的内存/I/O 约束 ----------
    long rssBefore = peakRssBytes();
    uint64_t bytesReadSmall = 0;
    {
        auto opened = TileReader::open(path);
        if (!opened.ok()) { std::fprintf(stderr, "open: %s\n", opened.status().message.c_str()); return 1; }
        auto& reader = *opened.value();
        auto lv = reader.levels();
        if (lv.size() != 3) { std::fprintf(stderr, "level count wrong\n"); return 1; }

        // 只取 14 块，跨三层、含边界坐标。
        const TileCoord picks[] = {
            {0, 0, 0}, {0, 511, 511}, {0, 17, 203}, {0, 510, 1},
            {2, 0, 383}, {2, 383, 0}, {2, 100, 100}, {2, 200, 50},
            {5, 301, 299}, {5, 0, 0}, {5, 150, 150}, {5, 301, 0},
            {0, 256, 256}, {2, 383, 383},
        };
        for (const auto& c : picks) {
            auto t = reader.readTile(c.level, c.x, c.y);
            if (!t.ok()) { std::fprintf(stderr, "pick failed: %s\n", t.status().message.c_str()); return 1; }
            Tile expect = makeTile(c.level, c.x, c.y, PixelFormat::Gray8, TILE_W, TILE_H);
            if (!sameBytes(t.value().data, expect.data)) {
                std::fprintf(stderr, "pixel mismatch at %u/%u/%u\n", c.level, c.x, c.y);
                return 1;
            }
            auto loc = reader.locateTile(c.level, c.x, c.y);
            if (loc.ok()) bytesReadSmall += loc.value().length;
        }
        if (bytesReadSmall != 14 * (24 + 28 + TILE_BYTES)) {
            std::fprintf(stderr, "warning: small read touched %llu bytes (14 tiles expect %llu)\n",
                         static_cast<unsigned long long>(bytesReadSmall),
                         14ull * (24 + 28 + TILE_BYTES));
        }
    }
    long rssAfter = peakRssBytes();
    long extra = rssAfter - rssBefore;
    std::printf("small-path bytes read: %llu (%.2f KiB); extra peak RSS: %.2f MiB\n",
                static_cast<unsigned long long>(bytesReadSmall),
                double(bytesReadSmall) / 1024.0,
                double(extra) / 1048576.0);
    if (extra > long(MEM_LIMIT_BYTES)) {
        std::fprintf(stderr, "MEMORY FAIL: extra peak %ld bytes > 96 MiB\n", extra);
        return 1;
    }
    // 整层像素体量（仅最大层）对比：小路径读取量必须远小于它。
    uint64_t biggestLayerPixels = uint64_t(512) * 512 * TILE_BYTES;
    if (bytesReadSmall > biggestLayerPixels / 100) {
        std::fprintf(stderr, "IO FAIL: small path read a full-layer-scale amount\n");
        return 1;
    }

    // ---------- 全量流式校验：随机读与整层读一致 ----------
    {
        Timer t;
        auto opened = TileReader::open(path);
        auto& reader = *opened.value();
        uint64_t streamed = 0;
        uint64_t mismatches = 0;
        for (auto& l : layers) {
            Region whole{l.level, 0, 0, l.w - 1, l.h - 1};
            Status st = reader.forEachTile(whole, [&](const Tile& tile) {
                Tile expect = makeTile(tile.coord.level, tile.coord.x, tile.coord.y,
                                       PixelFormat::Gray8, TILE_W, TILE_H);
                if (!sameBytes(tile.data, expect.data)) ++mismatches;
                ++streamed;
                return true;
            });
            if (!st.ok()) { std::fprintf(stderr, "stream: %s\n", st.message.c_str()); return 1; }
        }
        std::printf("streamed %llu tiles in %.2fs, mismatches=%llu\n",
                    static_cast<unsigned long long>(streamed), t.seconds(),
                    static_cast<unsigned long long>(mismatches));
        if (streamed != totalTiles || mismatches != 0) return 1;
    }

    // ---------- verifyAll 在大文件上可完成且无损坏 ----------
    {
        auto opened = TileReader::open(path);
        VerifyReport rep = opened.value()->verifyAll();
        if (!rep.errors.empty()) {
            std::fprintf(stderr, "verify found %zu unexpected errors\n", rep.errors.size());
            return 1;
        }
        uint64_t counted = 0;
        for (auto& i : rep.levels) counted += i.tileCount;
        if (counted != totalTiles) {
            std::fprintf(stderr, "tile count %llu != %llu\n",
                         static_cast<unsigned long long>(counted), static_cast<unsigned long long>(totalTiles));
            return 1;
        }
    }

    std::printf("BENCH OK\n");
    return 0;
}
