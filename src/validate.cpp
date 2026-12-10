// Batch validation: runs on a scratch copy of each touched device's
// live-at-head intervals, so a record earlier in the batch is visible to later
// records while committed state stays untouched.  Throws Error on invalid
// input.  Nothing durable is written and no state changes before it returns.
#include "impl.h"

#include <map>
#include <vector>

namespace calibdb {
namespace {

constexpr u32 kNoVer = internal::kNoVersion;

[[noreturn]] void bad(const std::string& msg) { throw Error(msg); }

struct DeviceScratch {
  std::vector<internal::Version> vers;  // live-at-head copy + pending adds
  internal::LiveIndex idx;
  std::map<u64, u32> by_id;  // live record id -> version; kNoVer = tombstone
};

}  // namespace

void Store::Impl::validate(const Batch& batch) const {
  if (batch.id == 0) bad("batch id must be non-zero");
  if (batch.records.empty()) bad("batch must contain at least one record");

  std::map<u32, DeviceScratch> scratch;
  std::map<u64, std::pair<u32, u32>> created;  // batch id -> (device, ver)
  std::map<u64, char> retired;                // ids retired by this batch

  auto scratch_for = [&](u32 device) -> DeviceScratch& {
    auto it = scratch.find(device);
    if (it != scratch.end()) return it->second;
    DeviceScratch ds;
    auto dev_it = devices.find(device);
    if (dev_it != devices.end()) {
      const internal::DeviceData& dev = dev_it->second;
      internal::live_for_each(dev.live, dev.versions,
                              [&](const internal::Version& v) {
                                u32 vi = static_cast<u32>(ds.vers.size());
                                ds.vers.push_back(v);
                                internal::live_insert(ds.idx, ds.vers, vi);
                                ds.by_id[v.id] = vi;
                              });
    }
    return scratch.emplace(device, std::move(ds)).first->second;
  };

  // Resolve a supersede/revoke target to a scratch version holding an
  // interval.  Throws unless the target is live (at head, or because an
  // earlier record in this batch just created it).
  auto resolve_target = [&](u32 device, u64 target) -> u32 {
    auto c = created.find(target);
    if (c != created.end()) {
      if (c->second.first != device) bad("target belongs to a different device");
      if (c->second.second == kNoVer) bad("target owns no interval");
      return c->second.second;
    }
    DeviceScratch& ds = scratch_for(device);
    auto it = ds.by_id.find(target);
    if (it == ds.by_id.end()) {
      bad("target record not known: " + std::to_string(target));
    }
    if (it->second == kNoVer) bad("target owns no interval");
    if (ds.vers[it->second].retire_seq != internal::kNoEnd) {
      bad("target record already retired: " + std::to_string(target));
    }
    return it->second;
  };

  auto id_exists = [&](u64 id) -> bool {
    if (created.count(id) || retired.count(id)) return true;
    u64 loc = 0;
    return record_locations.get(id, loc);
  };

  for (const RecordInput& in : batch.records) {
    if (in.id == 0) bad("record id must be non-zero");
    if (in.device == 0) bad("record device must be non-zero");
    if (created.count(in.id) || retired.count(in.id)) {
      bad("duplicate or reused record id in batch");
    }
    // Record ids are permanent: a retired id may never be re-asserted, so old
    // reports keep resolving under their original identity.
    if (id_exists(in.id)) {
      bad("record id already used: " + std::to_string(in.id));
    }
    if (in.op == Op::Supersede || in.op == Op::Revoke) {
      if (in.target == 0) bad("supersede/revoke requires a target");
      if (in.target == in.id) bad("record cannot target itself");
    }
    if (in.op == Op::Assert || in.op == Op::Supersede) {
      if (in.vt_end <= in.vt_start) {
        bad("invalid interval for record " + std::to_string(in.id));
      }
    } else if (in.op != Op::Revoke) {
      bad("unknown op");
    }

    DeviceScratch& ds = scratch_for(in.device);

    if (in.op == Op::Supersede || in.op == Op::Revoke) {
      u32 tv = resolve_target(in.device, in.target);
      internal::Version& v = ds.vers[tv];
      v.retire_seq = 1;  // marker: dead in this scratch
      internal::live_erase(ds.idx, ds.vers, tv);
      retired[in.target] = 1;
      if (in.op == Op::Revoke) {
        created[in.id] = {in.device, kNoVer};  // tombstone id
        ds.by_id[in.id] = kNoVer;
        continue;
      }
    }

    // The interval must be disjoint from every live interval of the device
    // remaining after the supersede above.  This is what makes point and
    // range ownership agree at the boundaries.
    if (internal::live_conflict(ds.idx, ds.vers, in.vt_start, in.vt_end,
                                kNoVer) != kNoVer) {
      bad("interval overlaps an existing calibration for device " +
          std::to_string(in.device));
    }

    u32 nv = static_cast<u32>(ds.vers.size());
    internal::Version version;
    version.id = in.id;
    version.vt_start = in.vt_start;
    version.vt_end = in.vt_end;
    version.txn_time = in.txn_time;
    ds.vers.push_back(version);
    internal::live_insert(ds.idx, ds.vers, nv);
    created[in.id] = {in.device, nv};
    ds.by_id[in.id] = nv;
  }
}

}  // namespace calibdb
