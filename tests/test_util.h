#pragma once
// 测试辅助：确定性像素生成、临时目录、文件损坏注入。
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "tilestore/tilestore.h"

namespace tstutil {

inline std::string tmpDir() {
    const char* base = std::getenv("TILESTORE_TEST_TMP");
    std::string dir = base ? base : "/tmp/tilestore_tests";
    ::mkdir(dir.c_str(), 0755);
    return dir;
}

inline std::string tmpPath(const char* tag) {
    static int counter = 0;
    char buf[256];
    std::snprintf(buf, sizeof(buf), "%s/%s_%d_%d.gtil", tmpDir().c_str(), tag,
                  int(::getpid()), counter++);
    return buf;
}

// 确定性 LCG，种子由 (level,x,y,width,height) 派生，保证可重算。
inline uint32_t lcg(uint64_t& s) {
    s = s * 6364136223846793005ULL + 1442695040888963407ULL;
    return uint32_t(s >> 32);
}

inline tilestore::Tile makeTile(uint32_t level, uint32_t x, uint32_t y,
                                tilestore::PixelFormat fmt, uint32_t w, uint32_t h) {
    tilestore::Tile t;
    t.coord = {level, x, y};
    t.pixelFormat = fmt;
    t.width = w;
    t.height = h;
    size_t bpp = fmt == tilestore::PixelFormat::Rgba8 ? 4 : 1;
    t.data.resize(size_t(w) * h * bpp);
    uint64_t seed = (uint64_t(level) << 40) ^ (uint64_t(x) << 20) ^ uint64_t(y);
    seed ^= uint64_t(w) << 8;
    seed ^= h;
    for (auto& b : t.data) b = uint8_t(lcg(seed) & 0xFF);
    return t;
}

inline bool sameBytes(const std::vector<uint8_t>& a,
                      const std::vector<uint8_t>& b) {
    return a.size() == b.size() && std::memcmp(a.data(), b.data(), a.size()) == 0;
}

// 在指定文件偏移翻转一字节（损坏注入）。
inline bool flipByte(const std::string& path, uint64_t offset) {
    int fd = ::open(path.c_str(), O_RDWR);
    if (fd < 0) return false;
    uint8_t b = 0;
    if (::pread(fd, &b, 1, static_cast<off_t>(offset)) != 1) { ::close(fd); return false; }
    b = uint8_t(b ^ 0xA5);
    bool ok = ::pwrite(fd, &b, 1, static_cast<off_t>(offset)) == 1;
    ::close(fd);
    return ok;
}

// 截断文件到指定长度。
inline bool truncateAt(const std::string& path, uint64_t length) {
    int fd = ::open(path.c_str(), O_RDWR);
    if (fd < 0) return false;
    bool ok = ::ftruncate(fd, off_t(length)) == 0;
    ::close(fd);
    return ok;
}

inline uint64_t fileSize(const std::string& path) {
    int fd = ::open(path.c_str(), O_RDONLY);
    if (fd < 0) return 0;
    struct stat st;
    int rc = ::fstat(fd, &st);
    ::close(fd);
    return rc == 0 ? uint64_t(st.st_size) : 0;
}

} // namespace tstutil
