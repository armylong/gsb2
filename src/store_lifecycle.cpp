// Store lifecycle: open, checkpoint load, WAL replay, atomic checkpoint.
//
// Recovery: load the checkpoint (an atomically replaced snapshot), then replay
// WAL entries with seq > checkpoint seq.  The WAL is reset only after the
// checkpoint that subsumes its prefix has been renamed into place, so a crash
// at any point leaves a consistent (possibly slightly older) store.  A batch
// that was committed-but-not-checkpointed is replayed exactly once; a
// checkpointed batch in the WAL prefix is skipped (it is already in memory).
#include "impl.h"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace calibdb {
namespace {

constexpr u64 kCkptMagic = 0x434C444232303033ull;  // "CLDB2003"
constexpr u32 kCkptVersion = 3;

[[noreturn]] void corrupt(const std::string& msg) {
  throw Error("checkpoint is corrupt: " + msg);
}

}  // namespace

void Store::Impl::open() {
  io::ensure_dir(dir);
  io::ensure_dir(dir + "/checkpoints");
  lock_path = dir + "/LOCK";
  lock.acquire(lock_path);

  ckpt_path = dir + "/checkpoints/current.ckpt";
  ckpt_tmp_path = dir + "/checkpoints/current.ckpt.tmp";
  wal_path = dir + "/WAL";

  load_checkpoint();
  open_wal();
  replay_wal(wal_bytes());
  // A crash during a previous checkpoint may leave a stale temp file.
  ::unlink(ckpt_tmp_path.c_str());
}

// ---- checkpoint write -----------------------------------------------------
//
// Streaming snapshot; layout in FORMAT.md.  Versions are written in creation
// order per device, so replaying them rebuilds the same sequence numbers.

void Store::Impl::write_checkpoint_locked() {
  io::AtomicWriter w(ckpt_path, ckpt_tmp_path);

  u64 n_devices = devices.size();
  u64 n_records = record_count_locked();
  u64 n_reports = reports.size();
  // Tombstones (Revoke operation ids) own no interval but must keep their id
  // reserved across checkpoints, otherwise a later Assert could reuse it and
  // break the "old records keep their original identity" rule.
  u64 n_tombstones = 0;
  record_locations.for_each([&](u64, u64 loc) {
    if (location_version(loc) == internal::kNoVersion) ++n_tombstones;
  });

  w.put_u64(kCkptMagic);
  w.put_u32(kCkptVersion);
  w.put_u64(head);
  w.put_u64(batches.size());
  w.put_u64(n_devices);
  w.put_u64(n_records);
  w.put_u64(n_reports);
  w.put_u64(n_tombstones);
  w.put_u64(report_generation);

  for (const auto& [device, data] : devices) {
    w.put_u32(device);
    w.put_u64(data.versions.size());
    for (const internal::Version& v : data.versions) {
      w.put_u64(v.id);
      w.put_i64(v.vt_start);
      w.put_i64(v.vt_end);
      w.put_i64(v.txn_time);
      w.put_u64(v.create_seq);
      w.put_u64(v.retire_seq);
    }
  }

  batches.for_each([&](u64 id, internal::BatchStamp s) {
    w.put_u64(id);
    w.put_u64(s.seq);
    w.put_u64(s.fingerprint);
  });

  for (const auto& [id, pin] : reports) {
    w.put_u64(id);
    w.put_u64(pin.seq);
    w.put_u64(pin.generation);
  }

  record_locations.for_each([&](u64 id, u64 loc) {
    if (location_version(loc) == internal::kNoVersion) {
      w.put_u64(id);
      w.put_u32(location_device(loc));
    }
  });

  w.put_u32(w.content_crc());
  w.commit();
  if (g_checkpoint_fault_hook) g_checkpoint_fault_hook();

  ckpt_seq = head;
  batches_since_ckpt = 0;
  // A crash before this truncation replays entries already folded into the
  // checkpoint; replay skips those, so the outcome is unchanged.
  reset_wal_locked();
}

// ---- checkpoint load ------------------------------------------------------

void Store::Impl::load_checkpoint() {
  if (!io::file_exists(ckpt_path)) return;

  struct stat st{};
  if (::stat(ckpt_path.c_str(), &st) != 0) {
    throw Error("stat checkpoint: " + ckpt_path);
  }
  u64 size = static_cast<u64>(st.st_size);
  if (size < 8 + 4 + 8 * 6 + 4) corrupt("truncated header");

  // Verify the whole-content CRC before trusting any field.
  u32 stored = 0;
  {
    std::FILE* f = std::fopen(ckpt_path.c_str(), "rb");
    if (!f) throw Error("open checkpoint: " + ckpt_path);
    std::uint8_t b[4];
    if (std::fseek(f, static_cast<long>(size - 4), SEEK_SET) != 0 ||
        std::fread(b, 1, 4, f) != 4) {
      std::fclose(f);
      corrupt("short tail");
    }
    for (int i = 0; i < 4; ++i) stored |= static_cast<u32>(b[i]) << (8 * i);
    std::fclose(f);
  }
  if (io::crc_range(ckpt_path, 0, size - 4) != stored) corrupt("crc mismatch");

  io::CheckpointReader r(ckpt_path);
  auto u32v = [&]() {
    u32 v = 0;
    if (!r.u32(v)) corrupt("short read");
    return v;
  };
  auto u64v = [&]() {
    u64 v = 0;
    if (!r.u64(v)) corrupt("short read");
    return v;
  };
  auto i64v = [&]() {
    i64 v = 0;
    if (!r.i64(v)) corrupt("short read");
    return v;
  };

  u64 magic = u64v();
  if (magic != kCkptMagic) corrupt("bad magic");
  u32 version = u32v();
  if (version != kCkptVersion) corrupt("unsupported version");
  u64 head_seq = u64v();
  u64 batch_count = u64v();
  u64 n_devices = u64v();
  u64 n_records = u64v();
  u64 n_reports = u64v();
  u64 n_tombstones = u64v();
  u64 gen = u64v();

  devices.clear();
  record_locations.clear_and_reserve(
      static_cast<std::size_t>(n_records + n_tombstones));
  batches.clear_and_reserve(static_cast<std::size_t>(batch_count));
  reports.clear();
  report_generation = gen;

  for (u64 d = 0; d < n_devices; ++d) {
    u32 device = u32v();
    u64 count = u64v();
    internal::DeviceData& data = devices[device];
    data.versions.resize(static_cast<std::size_t>(count));
    for (u64 i = 0; i < count; ++i) {
      internal::Version& v = data.versions[i];
      v.id = u64v();
      v.vt_start = i64v();
      v.vt_end = i64v();
      v.txn_time = i64v();
      v.create_seq = u64v();
      v.retire_seq = u64v();
    }
    for (u32 i = 0; i < data.versions.size(); ++i) {
      const internal::Version& v = data.versions[i];
      if (v.create_seq <= head_seq &&
          (v.retire_seq == internal::kNoEnd || v.retire_seq > head_seq)) {
        internal::live_insert(data.live, data.versions, i);
      }
      record_locations.put(v.id, pack_location(device, i));
    }
    data.sorted.dirty = true;
  }

  for (u64 i = 0; i < batch_count; ++i) {
    u64 id = u64v();
    u64 seq = u64v();
    u64 fp = u64v();
    batches.put(id, internal::BatchStamp{seq, fp});
  }

  for (u64 i = 0; i < n_reports; ++i) {
    u64 id = u64v();
    u64 seq = u64v();
    u64 rgen = u64v();
    reports[id] = internal::ReportPin{seq, rgen};
    report_generation = std::max(report_generation, rgen);
  }

  for (u64 i = 0; i < n_tombstones; ++i) {
    u64 id = u64v();
    u32 device = u32v();
    record_locations.put(id, pack_location(device, internal::kNoVersion));
  }

  if (r.offset() != size - 4) corrupt("trailing bytes");

  head = head_seq;
  ckpt_seq = head_seq;
}

// ---- WAL replay -----------------------------------------------------------

void Store::Impl::replay_wal(u64 wal_size) {
  if (wal_size == 0) return;
  // Entries at or below the checkpoint are already folded into memory.  Their
  // batch stamps are rebuilt above from the checkpoint; skip their payloads
  // but still honour pin/retire entries, because report pins are not part of
  // a batch's sequence and may have been appended after the checkpoint.
  io::FileReader reader(wal_path);
  u64 offset = 0;
  u64 good = 0;  // last complete entry boundary

  while (offset + wal_header_bytes() <= wal_size) {
    std::uint8_t head[36];
    if (!reader.read_exact(head, wal_header_bytes())) break;

    codec::Reader r(head, wal_header_bytes());
    u32 magic = 0, n = 0;
    u8 type = 0, r1 = 0, r2 = 0, r3 = 0;
    u64 a = 0, b = 0, c = 0;
    if (!(r.u32(magic) && magic == 0x574C4531u && r.u8(type) && r.u8(r1) &&
          r.u8(r2) && r.u8(r3) && r.u64(a) && r.u64(b) && r.u64(c) &&
          r.u32(n))) {
      break;
    }
    std::size_t body = wal_body_bytes(type, n);
    if (body == ~std::size_t{0}) break;  // unknown type => torn
    if (n > (1u << 22)) break;

    std::vector<std::uint8_t> payload(wal_header_bytes() + body);
    std::memcpy(payload.data(), head, wal_header_bytes());
    if (body > 0 && !reader.read_exact(payload.data() + wal_header_bytes(), body)) {
      break;
    }
    std::uint8_t tail[4];
    if (!reader.read_exact(tail, 4)) break;
    u32 stored = 0;
    for (int i = 0; i < 4; ++i) stored |= static_cast<u32>(tail[i]) << (8 * i);
    if (codec::crc32(payload.data(), payload.size()) != stored) break;

    u64 entry_end = offset + wal_header_bytes() + body + 4;

    if (wal_is_batch(type)) {
      std::vector<RecordInput> records(n);
      codec::Reader rec(payload.data() + wal_header_bytes(), body);
      bool ok = true;
      for (u32 i = 0; i < n; ++i) {
        if (!decode_wal_record(rec, records[i])) {
          ok = false;
          break;
        }
      }
      if (!ok) break;

      internal::BatchStamp stamp;
      if (!batches.get(b, stamp)) {
        if (a > ckpt_seq) {
          apply_delta(a, b, c, records);
        } else {
          // WAL reset happens only after the checkpoint is in place, so a
          // pre-checkpoint entry must already be in the checkpoint's batch
          // table.  If it is not, the checkpoint and WAL disagree.
          throw Error("WAL entry at seq " + std::to_string(a) +
                      " is missing from the checkpoint");
        }
      }
    } else if (wal_is_pin(type)) {
      reports[a] = internal::ReportPin{b, c};
      report_generation = std::max(report_generation, c);
    } else if (wal_is_retire(type)) {
      reports.erase(a);
    }
    offset = entry_end;
    good = offset;
  }

  if (good < wal_size) truncate_wal(good);
}

}  // namespace calibdb
