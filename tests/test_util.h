#pragma once
// Minimal test helpers shared by the unit test binaries' translation units.
#include <cstdio>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace testutil {

struct Counts {
    int checks = 0;
    int failures = 0;
};

inline Counts& counts() {
    static Counts c;
    return c;
}

inline void check_fail(const char* file, int line, const char* expr) {
    ++counts().failures;
    std::printf("    FAIL %s:%d: %s\n", file, line, expr);
}

} // namespace testutil

#define CHECK(cond)                                                            \
    do {                                                                       \
        ++testutil::counts().checks;                                           \
        if (!(cond)) testutil::check_fail(__FILE__, __LINE__, #cond);          \
    } while (0)

#define CHECK_EQ(a, b)                                                         \
    do {                                                                       \
        ++testutil::counts().checks;                                           \
        if (!((a) == (b))) {                                                   \
            std::printf("    FAIL %s:%d: %s != %s\n", __FILE__, __LINE__, #a,  \
                        #b);                                                   \
            ++testutil::counts().failures;                                    \
        }                                                                      \
    } while (0)

namespace testutil {

inline std::string temp_dir(const std::string& prefix = "txnlog-test") {
    std::string tmpl = "/tmp/" + prefix + "-XXXXXX";
    std::vector<char> buf(tmpl.begin(), tmpl.end());
    buf.push_back('\0');
    char* d = ::mkdtemp(buf.data());
    return d ? std::string(d) : std::string();
}

inline void rm_rf(const std::string& path) {
    if (path.empty() || path == "/") return;
    std::string cmd = "/bin/rm -rf -- '" + path + "'";
    (void)std::system(cmd.c_str());
}

inline std::vector<uint8_t> read_file(const std::string& path) {
    FILE* f = std::fopen(path.c_str(), "rb");
    if (!f) return {};
    std::fseek(f, 0, SEEK_END);
    long sz = std::ftell(f);
    std::fseek(f, 0, SEEK_SET);
    std::vector<uint8_t> out(static_cast<size_t>(sz));
    if (sz > 0) std::fread(out.data(), 1, out.size(), f);
    std::fclose(f);
    return out;
}

inline void append_bytes(const std::string& path, const void* data, size_t n) {
    FILE* f = std::fopen(path.c_str(), "ab");
    if (!f) return;
    std::fwrite(data, 1, n, f);
    std::fflush(f);
    int fd = fileno(f);
    if (fd >= 0) ::fsync(fd);
    std::fclose(f);
}

inline void write_file(const std::string& path, const std::vector<uint8_t>& data) {
    FILE* f = std::fopen(path.c_str(), "wb");
    if (!f) return;
    std::fwrite(data.data(), 1, data.size(), f);
    std::fflush(f);
    int fd = fileno(f);
    if (fd >= 0) ::fsync(fd);
    std::fclose(f);
}

inline void truncate_file(const std::string& path, size_t new_size) {
    int fd = ::open(path.c_str(), 2 /*O_RDWR*/, 0);
    if (fd < 0) return;
    ::ftruncate(fd, static_cast<off_t>(new_size));
    ::fsync(fd);
    ::close(fd);
}

inline void flip_byte(const std::string& path, size_t offset) {
    int fd = ::open(path.c_str(), 2, 0);
    if (fd < 0) return;
    uint8_t b = 0;
    ::pread(fd, &b, 1, static_cast<off_t>(offset));
    b ^= 0xFFu;
    ::pwrite(fd, &b, 1, static_cast<off_t>(offset));
    ::fsync(fd);
    ::close(fd);
}

inline std::vector<std::string> list_dir(const std::string& dir) {
    std::vector<std::string> out;
    DIR* d = ::opendir(dir.c_str());
    if (!d) return out;
    struct dirent* e;
    while ((e = ::readdir(d)) != nullptr) {
        std::string n = e->d_name;
        if (n != "." && n != "..") out.push_back(n);
    }
    ::closedir(d);
    return out;
}

// Find the segments/seg-*.log file with the largest base sequence.
inline std::string latest_segment(const std::string& root) {
    std::string dir = root + "/segments";
    std::string best;
    uint64_t bestBase = 0;
    for (const auto& n : list_dir(dir)) {
        if (n.rfind("seg-", 0) != 0 || n.size() < 4 || n.substr(n.size() - 4) != ".log")
            continue;
        // Extract the first zero-padded sequence from the file name.
        std::vector<uint64_t> nums;
        size_t i = 0;
        while (i < n.size()) {
            if (n[i] >= '0' && n[i] <= '9') {
                size_t j = i;
                uint64_t v = 0;
                while (j < n.size() && n[j] >= '0' && n[j] <= '9') {
                    v = v * 10 + (n[j] - '0');
                    ++j;
                }
                nums.push_back(v);
                i = j;
            } else ++i;
        }
        if (!nums.empty() && nums[0] >= bestBase) {
            bestBase = nums[0];
            best = dir + "/" + n;
        }
    }
    return best;
}

} // namespace testutil
