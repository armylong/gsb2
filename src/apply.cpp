// Applying a validated batch to the in-memory state.  Shared by live commits
// and crash replay so the two paths cannot diverge.
#include "impl.h"

#include <map>

namespace calibdb {
namespace {

constexpr u32 kNoVer = internal::kNoVersion;

[[noreturn]] void corrupt(const std::string& msg) {
  throw Error("store state is inconsistent: " + msg);
}

}  // namespace

void Store::Impl::apply_delta(u64 seq, u64 batch_id, u64 fp,
                              const std::vector<RecordInput>& records) {
  // Targets resolve by record id, exactly as validate() did: either a record
  // added earlier in this batch, or a record live at head.  Replay follows
  // WAL order, so those ids are live exactly as they were originally.
  std::map<u64, std::pair<u32, u32>> created;  // batch id -> (device, ver)
  std::map<u64, char> retired;

  auto resolve_target = [&](u32 device, u64 target) -> u32 {
    auto c = created.find(target);
    if (c != created.end()) {
      if (c->second.first != device) corrupt("target device mismatch");
      if (c->second.second == kNoVer) corrupt("target owns no interval");
      return c->second.second;
    }
    u64 loc = 0;
    if (!record_locations.get(target, loc)) {
      corrupt("target not found: " + std::to_string(target));
    }
    if (location_device(loc) != device) corrupt("target device mismatch");
    u32 ver = location_version(loc);
    if (ver == kNoVer) corrupt("target owns no interval");
    auto dev_it = devices.find(device);
    if (dev_it == devices.end() || ver >= dev_it->second.versions.size()) {
      corrupt("target version out of range");
    }
    if (dev_it->second.versions[ver].retire_seq != internal::kNoEnd) {
      corrupt("target already retired: " + std::to_string(target));
    }
    return ver;
  };

  for (const RecordInput& in : records) {
    internal::DeviceData& dev = devices[in.device];

    if (in.op == Op::Supersede || in.op == Op::Revoke) {
      u32 tv = resolve_target(in.device, in.target);
      dev.versions[tv].retire_seq = seq;
      internal::live_erase(dev.live, dev.versions, tv);
      dev.sorted.dirty = true;
      retired[in.target] = 1;
      if (in.op == Op::Revoke) {
        record_locations.put(in.id, pack_location(in.device, kNoVer));
        created[in.id] = {in.device, kNoVer};
        continue;
      }
    }

    u32 ver = static_cast<u32>(dev.versions.size());
    internal::Version v;
    v.id = in.id;
    v.vt_start = in.vt_start;
    v.vt_end = in.vt_end;
    v.txn_time = in.txn_time;
    v.create_seq = seq;
    dev.versions.push_back(v);
    internal::live_insert(dev.live, dev.versions, ver);
    dev.sorted.dirty = true;
    record_locations.put(in.id, pack_location(in.device, ver));
    created[in.id] = {in.device, ver};
  }

  batches.put(batch_id, internal::BatchStamp{seq, fp});
  head = seq;
}

}  // namespace calibdb
