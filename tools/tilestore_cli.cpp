// tilestore CLI — 查看、校验与抽取瓦片。
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>

#include "tilestore/tilestore.h"

using namespace tilestore;

namespace {

int usage() {
    std::fprintf(stderr,
        "usage:\n"
        "  tilestore info <file>                 列出层级、瓦片数、说明与未知块\n"
        "  tilestore verify <file>               全文件校验，损坏项逐条报告\n"
        "  tilestore get <file> <l> <x> <y> <out>  抽一块瓦片原始像素到 out\n");
    return 2;
}

int cmdInfo(const std::string& path) {
    auto r = TileReader::open(path);
    if (!r.ok()) {
        std::fprintf(stderr, "open failed: [%d] %s\n", int(r.status().code),
                     r.status().message.c_str());
        return 1;
    }
    auto& reader = *r.value();
    std::printf("file: %s\nsalvaged: %s\n", path.c_str(),
                reader.salvaged() ? "yes" : "no");
    for (const auto& lv : reader.levels()) {
        const char* fmt = lv.pixelFormat == PixelFormat::Rgba8 ? "RGBA8"
                        : lv.pixelFormat == PixelFormat::Gray8 ? "GRAY8" : "?";
        std::printf("level %u: grid %ux%u, tiles %llu, format %s\n", lv.level,
                    lv.width, lv.height,
                    static_cast<unsigned long long>(lv.tileCount), fmt);
    }
    auto names = reader.metadataNames();
    if (!names.empty()) {
        std::printf("metadata:");
        for (const auto& n : names) std::printf(" %s", n.c_str());
        std::printf("\n");
    }
    unsigned unknown = 0;
    for (const auto& c : reader.chunks())
        if (c.type >= 5) ++unknown; // FORMAT §3：type>=5 为未来版本块
    if (unknown) std::printf("unknown chunks preserved: %u\n", unknown);
    return 0;
}

int cmdVerify(const std::string& path) {
    auto r = TileReader::open(path);
    if (!r.ok()) {
        std::fprintf(stderr, "open failed: [%d] %s\n", int(r.status().code),
                     r.status().message.c_str());
        return 1;
    }
    VerifyReport rep = r.value()->verifyAll();
    for (const auto& w : rep.warnings) std::printf("warning: %s\n", w.c_str());
    if (rep.errors.empty()) {
        std::printf("OK: %zu levels verified, salvaged=%s\n", rep.levels.size(),
                    rep.salvaged ? "yes" : "no");
        return 0;
    }
    for (const auto& e : rep.errors)
        std::printf("ERROR level=%u x=%u y=%u [%d] %s\n", e.coord.level, e.coord.x,
                    e.coord.y, int(e.code), e.message.c_str());
    return 3;
}

int cmdGet(const std::string& path, uint32_t level, uint32_t x, uint32_t y,
           const std::string& out) {
    auto r = TileReader::open(path);
    if (!r.ok()) {
        std::fprintf(stderr, "open failed: %s\n", r.status().message.c_str());
        return 1;
    }
    auto t = r.value()->readTile(level, x, y);
    if (!t.ok()) {
        std::fprintf(stderr, "read failed: [%d] %s\n", int(t.status().code),
                     t.status().message.c_str());
        return t.status().code == StatusCode::NotFound ? 4 : 1;
    }
    std::ofstream f(out, std::ios::binary);
    if (!f) {
        std::fprintf(stderr, "cannot open output %s\n", out.c_str());
        return 1;
    }
    f.write(reinterpret_cast<const char*>(t.value().data.data()),
            std::streamsize(t.value().data.size()));
    std::printf("wrote %zu pixel bytes (%ux%u) to %s\n", t.value().data.size(),
                t.value().width, t.value().height, out.c_str());
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 3) return usage();
    std::string cmd = argv[1];
    std::string path = argv[2];
    if (cmd == "info" && argc == 3) return cmdInfo(path);
    if (cmd == "verify" && argc == 3) return cmdVerify(path);
    if (cmd == "get" && argc == 7)
        return cmdGet(path, uint32_t(std::stoul(argv[3])),
                      uint32_t(std::stoul(argv[4])),
                      uint32_t(std::stoul(argv[5])), argv[6]);
    return usage();
}
