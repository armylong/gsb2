// format.cpp — fs primitives, crash-hooked persistence, manifest selection.
#include "tsdb/internal.h"

#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <functional>

namespace tsdb::detail {

namespace fs {

bool WriteAll(int fd, const void* buf, size_t len) {
  const char* p = static_cast<const char*>(buf);
  size_t off = 0;
  while (off < len) {
    ssize_t n = ::write(fd, p + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    if (n == 0) return false;
    off += static_cast<size_t>(n);
  }
  return true;
}

bool PReadAll(int fd, void* buf, size_t len, off_t base) {
  char* p = static_cast<char*>(buf);
  size_t off = 0;
  while (off < len) {
    ssize_t n = ::pread(fd, p + off, len - off, base + static_cast<off_t>(off));
    if (n < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    if (n == 0) return false;
    off += static_cast<size_t>(n);
  }
  return true;
}

bool FsyncDir(const std::string& dir) {
  int fd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY);
  if (fd < 0) return false;
  bool ok = ::fsync(fd) == 0;
  ::close(fd);
  return ok;
}

bool Mkdirs(const std::string& path, std::string* err) {
  std::string cur;
  size_t i = 0;
  while (i <= path.size()) {
    if (i == path.size() || path[i] == '/') {
      if (!cur.empty() && cur != ".") {
        if (::mkdir(cur.c_str(), 0755) != 0 && errno != EEXIST) {
          if (err) *err = "mkdir failed: " + cur;
          return false;
        }
      }
    }
    if (i < path.size()) cur.push_back(path[i]);
    ++i;
  }
  return true;
}

bool Remove(const std::string& path) { return ::unlink(path.c_str()) == 0; }

bool Rename(const std::string& from, const std::string& to) {
  return ::rename(from.c_str(), to.c_str()) == 0;
}

bool Exists(const std::string& path) { return ::access(path.c_str(), F_OK) == 0; }

uint64_t Size(const std::string& path) {
  struct stat st {};
  if (::stat(path.c_str(), &st) != 0) return 0;
  return st.st_size < 0 ? 0 : static_cast<uint64_t>(st.st_size);
}

bool List(const std::string& dir, std::vector<std::string>* out) {
  DIR* d = ::opendir(dir.c_str());
  if (!d) return false;
  while (dirent* e = ::readdir(d)) {
    std::string name = e->d_name;
    if (name == "." || name == "..") continue;
    out->push_back(name);
  }
  ::closedir(d);
  std::sort(out->begin(), out->end());
  return true;
}

bool ReadAll(const std::string& path, std::string* out) {
  int fd = ::open(path.c_str(), O_RDONLY);
  if (fd < 0) return false;
  struct stat st {};
  if (::fstat(fd, &st) != 0 || st.st_size < 0) {
    ::close(fd);
    return false;
  }
  out->assign(static_cast<size_t>(st.st_size), '\0');
  bool ok = st.st_size == 0 || PReadAll(fd, out->data(), out->size(), 0);
  ::close(fd);
  return ok;
}

std::vector<std::string> SplitSuffix(const std::vector<std::string>& names,
                                     const std::string& suffix) {
  std::vector<std::string> out;
  for (const auto& n : names) {
    if (n.size() > suffix.size() &&
        n.compare(n.size() - suffix.size(), suffix.size(), suffix) == 0)
      out.push_back(n.substr(0, n.size() - suffix.size()));
  }
  return out;
}

std::vector<std::string> SplitPrefix(const std::vector<std::string>& names,
                                     const std::string& prefix) {
  std::vector<std::string> out;
  for (const auto& n : names)
    if (n.rfind(prefix, 0) == 0) out.push_back(n.substr(prefix.size()));
  return out;
}

uint64_t NowNs() {
  struct timespec ts {};
  ::clock_gettime(CLOCK_MONOTONIC, &ts);
  return static_cast<uint64_t>(ts.tv_sec) * 1000000000ull +
         static_cast<uint64_t>(ts.tv_nsec);
}

}  // namespace fs

bool PersistFile(const std::string& final_path, const std::string& tmp_path,
                 const std::string& data, bool sync, const CrashHooks& hooks,
                 std::string* err) {
  int fd = ::open(tmp_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (fd < 0) {
    if (err) *err = "open temp failed: " + tmp_path;
    return false;
  }
  uint64_t off = 0;
  bool crashed = false;
  while (off < data.size()) {
    std::string chunk = data.substr(off, 4096);
    if (hooks.before_write) {
      int64_t n = hooks.before_write(tmp_path, off, &chunk);
      if (n > static_cast<int64_t>(chunk.size()))
        n = static_cast<int64_t>(chunk.size());
      if (n < static_cast<int64_t>(chunk.size())) {
        // A short chunk means the hook chose a truncation point: write that
        // prefix, then stop the whole operation with a crash. Continuing
        // would let a half-written file be renamed into place.
        if (n > 0) chunk.resize(static_cast<size_t>(n));
        crashed = true;
      }
    }
    if (crashed) {
      if (!chunk.empty() && !fs::WriteAll(fd, chunk.data(), chunk.size())) {
        ::close(fd);
        if (err) *err = "write failed: " + tmp_path;
        return false;
      }
      break;
    }
    if (!chunk.empty() && !fs::WriteAll(fd, chunk.data(), chunk.size())) {
      ::close(fd);
      if (err) *err = "write failed: " + tmp_path;
      return false;
    }
    off += chunk.size();
  }
  if (sync) ::fsync(fd);
  ::close(fd);
  if (crashed) {
    // The temp file stays behind, torn at `off`. Startup cleanup deletes it.
    if (err) *err = "simulated crash at " + std::to_string(off);
    return false;
  }
  if (!fs::Rename(tmp_path, final_path)) {
    if (err) *err = "rename failed: " + tmp_path;
    return false;
  }
  if (sync) {
    std::string dir = final_path.substr(0, final_path.rfind('/'));
    if (!dir.empty()) fs::FsyncDir(dir);
  }
  if (hooks.after_sync) {
    uint64_t truncate_to = UINT64_MAX;
    hooks.after_sync(final_path, &truncate_to);
    if (truncate_to != UINT64_MAX) {
      int tfd = ::open(final_path.c_str(), O_RDWR);
      if (tfd >= 0) {
        ::ftruncate(tfd, static_cast<off_t>(truncate_to));
        ::fsync(tfd);
        ::close(tfd);
      }
    }
  }
  return true;
}

std::string SegDataName(const std::string& id) { return id + ".sst"; }
std::string SegIndexName(const std::string& id) { return id + ".idx"; }

std::string ManifestName(uint64_t gen) {
  char buf[40];
  std::snprintf(buf, sizeof(buf), "MANIFEST-%016llx",
                static_cast<unsigned long long>(gen));
  return buf;
}

uint64_t ManifestGenFromName(const std::string& name) {
  const std::string prefix = "MANIFEST-";
  if (name.size() != prefix.size() + 16) return 0;
  if (name.rfind(prefix, 0) != 0) return 0;
  uint64_t gen = 0;
  for (size_t i = prefix.size(); i < name.size(); ++i) {
    char c = name[i];
    if (c >= '0' && c <= '9') gen = gen * 16 + static_cast<uint64_t>(c - '0');
    else if (c >= 'a' && c <= 'f') gen = gen * 16 + static_cast<uint64_t>(c - 'a' + 10);
    else return 0;
  }
  return gen;
}

bool WriteSegmentFiles(const std::string& seg_dir, const std::string& id,
                       const std::vector<Rec>& recs, uint64_t min_lsn,
                       uint64_t max_lsn, bool sync, const CrashHooks& hooks,
                       uint64_t* size_out, std::string* err) {
  std::string data_name = SegDataName(id);
  std::string idx_name = SegIndexName(id);
  std::string data = EncodeSegment(recs, min_lsn, max_lsn);
  std::vector<IndexEntry> entries;
  std::string idx = EncodeIndex(recs, &entries);
  std::string final_data = seg_dir + "/" + data_name;
  std::string final_idx = seg_dir + "/" + idx_name;
  if (!PersistFile(final_data, final_data + ".tmp", data, sync, hooks, err))
    return false;
  if (!PersistFile(final_idx, final_idx + ".tmp", idx, sync, hooks, err))
    return false;
  // Read back what is actually on disk. If the hooks flipped bits, the CRC
  // check fails here and nothing references the files.
  std::string on_disk;
  if (!fs::ReadAll(final_data, &on_disk)) {
    if (err) *err = "readback failed: " + final_data;
    return false;
  }
  {
    std::vector<Rec> check;
    uint64_t a = 0, b = 0, n = 0;
    if (!DecodeSegment(on_disk, &check, &a, &b, &n, err)) {
      if (err) *err = "segment verify failed: " + std::string(err ? *err : "");
      return false;
    }
    if (a != min_lsn || b != max_lsn || n != recs.size()) {
      if (err) *err = "segment header mismatch after write";
      return false;
    }
  }
  if (!fs::ReadAll(final_idx, &on_disk)) {
    if (err) *err = "readback failed: " + final_idx;
    return false;
  }
  {
    std::vector<IndexEntry> check;
    if (!DecodeIndex(on_disk, &check, err)) {
      if (err) *err = "index verify failed";
      return false;
    }
    if (check.size() != entries.size()) {
      if (err) *err = "index entry count mismatch";
      return false;
    }
  }
  *size_out = data.size();
  return true;
}

bool ReadSegmentFiles(const std::string& seg_dir, const std::string& id,
                      std::vector<Rec>* recs, uint64_t* min_lsn,
                      uint64_t* max_lsn, std::string* err) {
  std::string data;
  if (!fs::ReadAll(seg_dir + "/" + SegDataName(id), &data)) {
    if (err) *err = "missing segment data: " + id;
    return false;
  }
  uint64_t n = 0;
  return DecodeSegment(data, recs, min_lsn, max_lsn, &n, err);
}

bool EnsureIndexFile(const std::string& seg_dir, const std::string& id,
                     const std::vector<Rec>& recs, bool sync,
                     const CrashHooks& hooks, std::string* err) {
  std::string idx_path = seg_dir + "/" + SegIndexName(id);
  std::string existing;
  if (fs::ReadAll(idx_path, &existing)) {
    std::vector<IndexEntry> entries;
    if (DecodeIndex(existing, &entries, err)) {
      // Validate the index actually points at series boundaries.
      bool ok = true;
      for (size_t i = 0; i < entries.size() && ok; ++i) {
        if (entries[i].ordinal >= recs.size()) ok = false;
        else if (recs[entries[i].ordinal].series != entries[i].series) ok = false;
        if (i > 0 && !(entries[i - 1].series < entries[i].series)) ok = false;
      }
      if (ok) return true;
    }
  }
  if (err) err->clear();
  std::string idx = EncodeIndex(recs, nullptr);
  if (!PersistFile(idx_path, idx_path + ".tmp", idx, sync, hooks, err))
    return false;
  return true;
}

bool WriteManifestFile(const std::string& meta_dir, const Manifest& m,
                       bool sync, const CrashHooks& hooks, std::string* err) {
  std::string name = ManifestName(m.generation);
  std::string final_path = meta_dir + "/" + name;
  std::string data = EncodeManifest(m);
  if (!PersistFile(final_path, final_path + ".tmp", data, sync, hooks, err))
    return false;
  std::string on_disk;
  if (!fs::ReadAll(final_path, &on_disk)) {
    if (err) *err = "manifest readback failed";
    return false;
  }
  Manifest check;
  if (!DecodeManifest(on_disk, &check, err)) {
    if (err) *err = "manifest verify failed";
    return false;
  }
  if (check.generation != m.generation) {
    if (err) *err = "manifest generation mismatch after write";
    return false;
  }
  return true;
}

VerifiedManifest ReadVerifiedManifest(const std::string& path) {
  VerifiedManifest v;
  std::string data;
  if (!fs::ReadAll(path, &data)) {
    v.error = "unreadable";
    return v;
  }
  if (!DecodeManifest(data, &v.manifest, &v.error)) return v;
  v.ok = true;
  return v;
}

std::string NewId(uint64_t seq) {
  static std::atomic<uint64_t> counter{0};
  uint64_t c = ++counter;
  char buf[64];
  std::snprintf(buf, sizeof(buf), "%llx-%llx", static_cast<unsigned long long>(seq),
                static_cast<unsigned long long>(c));
  return buf;
}

}  // namespace tsdb::detail
