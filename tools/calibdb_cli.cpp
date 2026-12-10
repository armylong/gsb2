// calibdb_cli — operator tool for the calibration store.
//
//   calibdb_cli <dir> point    <device> <t> [--report RID]
//   calibdb_cli <dir> range    <device> <from> <to> [--report RID]
//   calibdb_cli <dir> pin      <report-id>
//   calibdb_cli <dir> reports
//   calibdb_cli <dir> apply    <batch-file>       # JSON-ish lines
//   calibdb_cli <dir> checkpoint
//   calibdb_cli <dir> stats
//
// batch-file format (one record per line, '#' comments):
//   id,device,op,vstart,vend,txn,target
// with op in {assert,supersede,revoke}.  The batch id comes from --batch N.
#include "calibdb/calibdb.h"

#include <cstdio>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

using namespace calibdb;

static i64 to_i64(const std::string& s) { return std::stoll(s); }
static u64 to_u64(const std::string& s) { return std::stoull(s); }

static Op parse_op(const std::string& s) {
  if (s == "assert" || s == "a") return Op::Assert;
  if (s == "supersede" || s == "s") return Op::Supersede;
  if (s == "revoke" || s == "r") return Op::Revoke;
  throw Error("unknown op: " + s);
}

static std::vector<Batch> load_batches(const std::string& path) {
  std::ifstream f(path);
  if (!f) throw Error("cannot open batch file: " + path);
  std::vector<Batch> out;
  Batch cur;
  std::string line;
  while (std::getline(f, line)) {
    if (line.empty() || line[0] == '#') continue;
    if (line.rfind("batch", 0) == 0) {
      if (!cur.records.empty() || cur.id != 0) out.push_back(std::move(cur));
      cur = Batch{};
      cur.id = to_u64(line.substr(5));
      continue;
    }
    std::stringstream ss(line);
    std::vector<std::string> fields;
    std::string tok;
    while (std::getline(ss, tok, ',')) fields.push_back(tok);
    if (fields.size() != 7) throw Error("bad record line: " + line);
    RecordInput r;
    r.id = to_u64(fields[0]);
    r.device = static_cast<u32>(to_u64(fields[1]));
    r.op = parse_op(fields[2]);
    r.vt_start = to_i64(fields[3]);
    r.vt_end = to_i64(fields[4]);
    r.txn_time = to_i64(fields[5]);
    r.target = to_u64(fields[6]);
    cur.records.push_back(r);
  }
  if (!cur.records.empty() || cur.id != 0) out.push_back(std::move(cur));
  return out;
}

int main(int argc, char** argv) {
  if (argc < 3) {
    std::fprintf(stderr, "usage: %s <dir> <command> ...\n", argv[0]);
    return 2;
  }
  std::string dir = argv[1];
  std::string cmd = argv[2];
  std::string report_arg;
  std::vector<std::string> pos;
  u64 batch_id = 0;
  for (int i = 3; i < argc; ++i) {
    std::string a = argv[i];
    if (a == "--report" && i + 1 < argc) {
      report_arg = argv[++i];
    } else if (a == "--batch" && i + 1 < argc) {
      batch_id = to_u64(argv[++i]);
    } else {
      pos.push_back(a);
    }
  }

  auto st = Store::open(dir);
  Snapshot snap = st->head();
  if (!report_arg.empty()) {
    u64 rid = to_u64(report_arg);
    if (rid != 0) snap = st->report_snapshot(rid);
  }

  try {
    if (cmd == "point") {
      auto h = st->point(snap, static_cast<u32>(to_u64(pos.at(0))), to_i64(pos.at(1)));
      if (!h) {
        std::printf("no owner for device %s at t=%s (seq %llu)\n", pos[0].c_str(),
                    pos[1].c_str(), (unsigned long long)snap.seq);
      } else {
        std::printf("record=%llu device=%u [%lld,%lld) txn=%lld\n",
                    (unsigned long long)h->record_id, h->device,
                    (long long)h->vt_start, (long long)h->vt_end,
                    (long long)h->txn_time);
      }
    } else if (cmd == "range") {
      st->range_each(
          snap, static_cast<u32>(to_u64(pos.at(0))), to_i64(pos.at(1)),
          to_i64(pos.at(2)),
          [](const Segment& s) {
            std::printf("[%lld,%lld) record=%llu txn=%lld\n", (long long)s.start,
                        (long long)s.end, (unsigned long long)s.record_id,
                        (long long)s.txn_time);
            return true;
          },
          true);
    } else if (cmd == "pin") {
      u64 rid = to_u64(pos.at(0));
      std::printf("report %llu pinned at seq %llu\n", (unsigned long long)rid,
                  (unsigned long long)st->pin_report(rid));
    } else if (cmd == "reports") {
      for (u64 rid : st->report_ids()) {
        std::printf("report %llu seq %llu\n", (unsigned long long)rid,
                    (unsigned long long)st->report_seq(rid));
      }
    } else if (cmd == "apply") {
      if (batch_id == 0) throw Error("--batch N is required for apply");
      auto batches = load_batches(pos.at(0));
      for (Batch& b : batches) {
        if (b.id == 0) b.id = batch_id++;
        auto o = st->apply_batch(b);
        std::printf("batch %llu %s seq %llu\n", (unsigned long long)b.id,
                    o.status == ApplyStatus::Applied ? "applied" : "already-applied",
                    (unsigned long long)o.seq);
      }
    } else if (cmd == "checkpoint") {
      st->checkpoint();
      std::printf("checkpointed at seq %llu\n",
                  (unsigned long long)st->head_seq());
    } else if (cmd == "stats") {
      std::printf("head_seq=%llu batches=%llu records=%llu reports=%zu\n",
                  (unsigned long long)st->head_seq(),
                  (unsigned long long)st->batch_count(),
                  (unsigned long long)st->record_count(),
                  st->report_ids().size());
    } else {
      std::fprintf(stderr, "unknown command: %s\n", cmd.c_str());
      return 2;
    }
  } catch (const Error& e) {
    std::fprintf(stderr, "error: %s\n", e.what());
    return 1;
  }
  return 0;
}
