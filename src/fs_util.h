#pragma once
// POSIX filesystem + segment scan helpers used by TxnLog recovery/archival.
#include "frame_codec.h"

#include <dirent.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace txnlog::fsutil {

inline std::string errno_str() { return std::string(std::strerror(errno)); }

inline bool mkdir_p(const std::string& path) {
    if (path.empty()) return true;
    struct stat st;
    if (::stat(path.c_str(), &st) == 0) return S_ISDIR(st.st_mode);
    if (::mkdir(path.c_str(), 0755) == 0) return true;
    if (errno == EEXIST) return true;
    // Create parents recursively.
    std::string cur;
    for (size_t i = 0; i < path.size(); ++i) {
        cur.push_back(path[i]);
        if (path[i] == '/' && cur.size() > 1) {
            if (::mkdir(cur.c_str(), 0755) != 0 && errno != EEXIST) return false;
        }
    }
    return ::mkdir(path.c_str(), 0755) == 0 || errno == EEXIST;
}

inline void fsync_dir(const std::string& dir) {
    int fd = ::open(dir.c_str(), O_RDONLY | O_CLOEXEC | O_DIRECTORY);
    if (fd < 0) return;
    ::fsync(fd);
    ::close(fd);
}

inline bool write_all_fd(int fd, const void* buf, size_t n) {
    const uint8_t* p = static_cast<const uint8_t*>(buf);
    while (n) {
        ssize_t w = ::write(fd, p, n);
        if (w < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        p += static_cast<size_t>(w);
        n -= static_cast<size_t>(w);
    }
    return true;
}

// Durably write `data` to path via tmp + fsync + rename + directory fsync.
inline bool atomic_write_file(const std::string& path,
                             const std::vector<uint8_t>& data) {
    std::string tmp = path + ".tmp";
    int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd < 0) return false;
    bool ok = write_all_fd(fd, data.data(), data.size());
    if (ok) ok = (::fsync(fd) == 0);
    if (::close(fd) != 0) ok = false;
    if (!ok) {
        ::unlink(tmp.c_str());
        return false;
    }
    if (::rename(tmp.c_str(), path.c_str()) != 0) {
        ::unlink(tmp.c_str());
        return false;
    }
    size_t slash = path.find_last_of('/');
    fsync_dir(slash == std::string::npos ? "." : path.substr(0, slash));
    return true;
}

inline std::vector<std::string> list_names(const std::string& dir) {
    std::vector<std::string> out;
    DIR* d = ::opendir(dir.c_str());
    if (!d) return out;
    struct dirent* e;
    while ((e = ::readdir(d)) != nullptr) {
        std::string name = e->d_name;
        if (name == "." || name == "..") continue;
        out.push_back(name);
    }
    ::closedir(d);
    std::sort(out.begin(), out.end());
    return out;
}

inline bool exists(const std::string& path) {
    struct stat st;
    return ::stat(path.c_str(), &st) == 0;
}

inline bool files_equal(const std::string& a, const std::string& b) {
    struct stat sa, sb;
    if (::stat(a.c_str(), &sa) != 0 || ::stat(b.c_str(), &sb) != 0) return false;
    if (sa.st_size != sb.st_size) return false;
    int fa = ::open(a.c_str(), O_RDONLY | O_CLOEXEC);
    int fb = ::open(b.c_str(), O_RDONLY | O_CLOEXEC);
    if (fa < 0 || fb < 0) {
        if (fa >= 0) ::close(fa);
        if (fb >= 0) ::close(fb);
        return false;
    }
    constexpr size_t kChunk = 1 << 16;
    std::vector<uint8_t> ba(kChunk), bb(kChunk);
    bool eq = true;
    for (;;) {
        ssize_t ra = ::read(fa, ba.data(), kChunk);
        ssize_t rb = ::read(fb, bb.data(), kChunk);
        if (ra <= 0 || rb <= 0) {
            if (ra != rb) eq = false;
            break;
        }
        if (ra != rb || std::memcmp(ba.data(), bb.data(), static_cast<size_t>(ra)) != 0) {
            eq = false;
            break;
        }
    }
    ::close(fa);
    ::close(fb);
    return eq;
}

struct FileScan {
    std::string path;
    uint64_t first_seq = 0;
    uint64_t last_seq = 0;
    uint64_t valid_frames = 0;
    size_t valid_end = 0;   // offset right after the last valid frame
    size_t file_size = 0;
    bool clean = true;      // every byte belongs to a valid, consecutive frame
    bool mmap_ok = false;
};

// Validate every frame of a segment/archive file by mmap. Scanning stops at
// the first invalid/truncated frame; valid_end marks the last legal boundary.
inline FileScan scan_file(const std::string& path) {
    FileScan fs;
    fs.path = path;
    int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        fs.clean = false;
        return fs;
    }
    struct stat st;
    if (::fstat(fd, &st) != 0) {
        ::close(fd);
        fs.clean = false;
        return fs;
    }
    fs.file_size = static_cast<size_t>(st.st_size);
    if (fs.file_size == 0) {
        ::close(fd);
        fs.clean = true;
        return fs;
    }
    void* map = ::mmap(nullptr, fs.file_size, PROT_READ, MAP_PRIVATE, fd, 0);
    if (map == MAP_FAILED) {
        ::close(fd);
        fs.clean = false;
        return fs;
    }
    fs.mmap_ok = true;
    const uint8_t* buf = static_cast<const uint8_t*>(map);
    size_t pos = 0;
    uint64_t expected = 0;
    while (pos < fs.file_size) {
        frame::FrameCheck fc = frame::check_at(buf, fs.file_size, pos);
        if (!fc.ok) {
            fs.clean = false;
            break;
        }
        if (fs.valid_frames == 0) {
            fs.first_seq = fc.seq;
            expected = fc.seq;
        } else if (fc.seq != expected) {
            // Duplicate / gap / out-of-order sequence inside one file.
            fs.clean = false;
            break;
        }
        ++expected;
        fs.last_seq = fc.seq;
        ++fs.valid_frames;
        pos += fc.frame_len;
        fs.valid_end = pos;
    }
    if (pos != fs.file_size) fs.clean = false;
    ::munmap(map, fs.file_size);
    ::close(fd);
    return fs;
}

// Truncate a scanned file to its last valid frame boundary. Returns true if
// a truncation happened (or the file was already clean).
inline bool repair_tail(const FileScan& fs) {
    if (fs.clean) return true;
    if (fs.valid_end == 0) return false; // caller should quarantine instead
    int fd = ::open(fs.path.c_str(), O_RDWR | O_CLOEXEC);
    if (fd < 0) return false;
    bool ok = (::ftruncate(fd, static_cast<off_t>(fs.valid_end)) == 0);
    if (ok) ok = (::fsync(fd) == 0);
    ::close(fd);
    if (ok) fsync_dir(fs.path.substr(0, fs.path.find_last_of('/')));
    return ok;
}

// Parse the base sequence from names:
//   seg-<20digits>.log
//   arc-<20digits>-<20digits>.log
inline bool parse_seq_name(const std::string& name, uint64_t& base, uint64_t& last) {
    // Find digit runs.
    std::vector<uint64_t> nums;
    size_t i = 0;
    while (i < name.size()) {
        if (name[i] >= '0' && name[i] <= '9') {
            size_t j = i;
            uint64_t v = 0;
            while (j < name.size() && name[j] >= '0' && name[j] <= '9') {
                v = v * 10 + static_cast<uint64_t>(name[j] - '0');
                ++j;
            }
            nums.push_back(v);
            i = j;
        } else {
            ++i;
        }
    }
    if (nums.empty()) return false;
    base = nums.front();
    last = nums.size() >= 2 ? nums[1] : base;
    return true;
}

} // namespace txnlog::fsutil
