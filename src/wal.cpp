// wal.cpp — checksummed append-only log with prefix-on-corruption replay.
#include "tsdb/wal.h"

#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>

namespace tsdb::detail {

namespace {
constexpr uint32_t kFrameMagic = 0x524D5246;  // "FRMR"
constexpr size_t kFrameHeader = 12;

void P32(std::string* s, uint32_t v) {
  char b[4];
  std::memcpy(b, &v, 4);
  s->append(b, 4);
}

std::string WalName(uint64_t start_lsn) {
  char buf[48];
  std::snprintf(buf, sizeof(buf), "WAL-%016llx",
                static_cast<unsigned long long>(start_lsn));
  return buf;
}

uint64_t ParseWalStart(const std::string& name) {
  const std::string prefix = "WAL-";
  if (name.size() != prefix.size() + 16 || name.rfind(prefix, 0) != 0) return UINT64_MAX;
  uint64_t v = 0;
  for (size_t i = prefix.size(); i < name.size(); ++i) {
    char c = name[i];
    if (c >= '0' && c <= '9') v = v * 16 + static_cast<uint64_t>(c - '0');
    else if (c >= 'a' && c <= 'f') v = v * 16 + static_cast<uint64_t>(c - 'a' + 10);
    else return UINT64_MAX;
  }
  return v;
}

}  // namespace

Wal::~Wal() { Close(); }

bool Wal::Open(uint64_t start_lsn, CrashHooks* hooks, std::string* err) {
  hooks_ = hooks;
  start_lsn_ = start_lsn;
  path_ = dir_ + "/" + WalName(start_lsn);
  int fd = ::open(path_.c_str(), O_WRONLY | O_CREAT | O_APPEND, 0644);
  if (fd < 0) {
    if (err) *err = "wal open failed: " + path_;
    return false;
  }
  fd_ = fd;
  size_ = fs::Size(path_);
  if (size_ > 0) return true;  // reopening an existing log
  // Fresh file: a header frame marks the epoch. If it is not durable, the
  // file is indistinguishable from an empty one and replay ignores it.
  std::string hdr;
  P32(&hdr, kFrameMagic);
  P32(&hdr, 0);  // zero-length payload marks the epoch opening
  P32(&hdr, Crc32c(""));  // crc of the empty payload
  if (!fs::WriteAll(fd_, hdr.data(), hdr.size())) {
    if (err) *err = "wal header write failed";
    return false;
  }
  if (sync_) ::fsync(fd_);
  size_ = hdr.size();
  return true;
}

bool Wal::Append(const std::vector<Rec>& recs, std::string* err) {
  std::string frame_payload;
  for (const auto& r : recs) frame_payload.append(EncodeRec(r));
  std::string frame;
  P32(&frame, kFrameMagic);
  P32(&frame, static_cast<uint32_t>(frame_payload.size()));
  P32(&frame, Crc32c(frame_payload));
  frame.append(frame_payload);
  const uint64_t old_size = size_;
  std::string to_write = frame;
  bool short_write = false;
  if (hooks_ && hooks_->before_write) {
    int64_t n = hooks_->before_write(path_, old_size, &to_write);
    if (n < 0) {
      if (err) *err = "simulated crash during wal append";
      RollBack(old_size);
      return false;
    }
    if (n > static_cast<int64_t>(to_write.size()))
      n = static_cast<int64_t>(to_write.size());
    short_write = static_cast<size_t>(n) < to_write.size();
    to_write.resize(static_cast<size_t>(n));
  }
  if (!to_write.empty() && !fs::WriteAll(fd_, to_write.data(), to_write.size())) {
    if (err) *err = "wal append failed";
    RollBack(old_size);
    return false;
  }
  if (sync_ && ::fsync(fd_) != 0) {
    if (err) *err = "wal fsync failed";
    RollBack(old_size);
    return false;
  }
  if (short_write) {
    if (err) *err = "simulated torn wal write";
    RollBack(old_size);  // never leave a partial frame in the log
    return false;
  }
  size_ = old_size + frame.size();
  if (hooks_ && hooks_->after_sync) {
    // Model a power loss that truncates the just-written frame. Only bytes
    // within this append may be lost: durable earlier frames are never
    // destroyed by an interrupted append.
    uint64_t truncate_to = UINT64_MAX;
    hooks_->after_sync(path_, &truncate_to);
    if (truncate_to != UINT64_MAX) {
      uint64_t cut = truncate_to < old_size ? old_size : truncate_to;
      if (cut < old_size + frame.size()) {
        // Torn tail: leave the partial frame on disk and report a crash. The
        // next recovery discards anything after the last complete frame.
        ::ftruncate(fd_, static_cast<off_t>(cut));
        if (sync_) ::fsync(fd_);
        size_ = cut;
        if (err) *err = "simulated torn wal write (after-sync)";
        return false;
      }
    }
  }
  if (verify_) {
    // Compare the bytes now on disk with the pristine, CRC-correct frame. A
    // bit flip injected before the data landed fails here, and the append is
    // rolled back so the log remains an exact prefix of acknowledged writes.
    std::string check(frame.size(), '\0');
    int rfd = ::open(path_.c_str(), O_RDONLY);
    if (rfd < 0) {
      if (err) *err = "wal verify open failed";
      RollBack(old_size);
      return false;
    }
    bool ok = fs::PReadAll(rfd, check.data(), check.size(),
                           static_cast<off_t>(old_size));
    ::close(rfd);
    if (!ok || check != frame) {
      if (err) *err = "wal verify readback mismatch";
      RollBack(old_size);
      return false;
    }
  }
  return true;
}

void Wal::RollBack(uint64_t old_size) {
  // Remove whatever part of the failed append reached the file, so a restart
  // cannot see a frame that was never acknowledged.
  ::ftruncate(fd_, static_cast<off_t>(old_size));
  if (sync_) ::fsync(fd_);
  size_ = old_size;
}

void Wal::Close() {
  if (fd_ >= 0) {
    if (sync_) ::fsync(fd_);
    ::close(fd_);
    fd_ = -1;
  }
}

WalReplay ReplayWal(const std::string& wal_dir, uint64_t skip_leq) {
  WalReplay out;
  std::vector<std::string> names;
  fs::List(wal_dir, &names);
  std::vector<std::pair<uint64_t, std::string>> files;
  for (const auto& n : names) {
    uint64_t start = ParseWalStart(n);
    if (start != UINT64_MAX) files.emplace_back(start, wal_dir + "/" + n);
  }
  std::sort(files.begin(), files.end());
  for (size_t fi = 0; fi < files.size(); ++fi) {
    const uint64_t start = files[fi].first;
    const std::string& path = files[fi].second;
    // If the next epoch starts at or below the manifest floor, every record
    // in this file has lsn <= floor and is already represented in segments.
    // Damage to such a file cannot lose acknowledged state.
    const bool fully_covered =
        fi + 1 < files.size() && files[fi + 1].first <= skip_leq;
    out.files++;
    std::string data;
    if (!fs::ReadAll(path, &data)) {
      if (!fully_covered) out.corrupt.push_back(path + " (unreadable)");
      continue;
    }
    size_t off = 0;
    bool torn = false, corrupt = false;
    while (off < data.size()) {
      if (data.size() - off < kFrameHeader) {
        torn = true;  // trailing partial header: a crash mid-append
        break;
      }
      uint32_t magic = 0, len = 0, crc = 0;
      std::memcpy(&magic, data.data() + off, 4);
      std::memcpy(&len, data.data() + off + 4, 4);
      std::memcpy(&crc, data.data() + off + 8, 4);
      if (magic != kFrameMagic) {
        // A bad magic on a complete-sized region is corruption, unless this
        // is the very last (possibly zero-filled) partial region.
        corrupt = true;
        break;
      }
      if (len > data.size() - off - kFrameHeader) {
        torn = true;  // payload not fully on disk
        break;
      }
      std::string payload = data.substr(off + kFrameHeader, len);
      if (Crc32c(payload) != crc) {
        // A complete frame with a bad checksum is corruption; do not silently
        // drop records that were acknowledged.
        corrupt = true;
        break;
      }
      size_t p = 0;
      bool frame_bad = false;
      while (p < payload.size()) {
        if (payload.size() - p < 8) { frame_bad = true; break; }
        uint32_t blen = 0;
        std::memcpy(&blen, payload.data() + p, 4);
        if (static_cast<size_t>(blen) + 8 > payload.size() - p) {
          frame_bad = true;
          break;
        }
        Rec r;
        if (!DecodeRec(payload.data() + p, static_cast<size_t>(blen) + 8, &r)) {
          frame_bad = true;
          break;
        }
        p += static_cast<size_t>(blen) + 8;
        if (r.lsn > out.max_lsn) out.max_lsn = r.lsn;
        if (r.lsn > skip_leq) out.records.push_back(std::move(r));
      }
      if (frame_bad) {
        corrupt = true;
        break;
      }
      out.good_frames++;
      off += kFrameHeader + len;
    }
    if (corrupt && !fully_covered) out.corrupt.push_back(path);
    else if (torn && !fully_covered) out.torn.push_back(path);
    (void)start;
  }
  return out;
}

std::vector<std::string> CollectWalGarbage(const std::string& wal_dir,
                                           uint64_t min_floor,
                                           const std::string& keep_path) {
  std::vector<std::string> removed;
  std::vector<std::string> names;
  fs::List(wal_dir, &names);
  std::vector<std::pair<uint64_t, std::string>> files;
  for (const auto& n : names) {
    uint64_t start = ParseWalStart(n);
    if (start != UINT64_MAX) files.emplace_back(start, wal_dir + "/" + n);
  }
  std::sort(files.begin(), files.end());
  for (size_t i = 0; i + 1 < files.size(); ++i) {
    // A WAL file may be removed only when its successor starts at or below
    // the floor guaranteed by the oldest retained manifest: every record in
    // the older file is then represented in a segment set that any retained
    // manifest can be combined with.
    if (files[i + 1].first <= min_floor && files[i].second != keep_path) {
      if (fs::Remove(files[i].second)) removed.push_back(files[i].second);
    }
  }
  return removed;
}

}  // namespace tsdb::detail
