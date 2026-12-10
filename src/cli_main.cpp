#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "av/fsutil.hpp"
#include "av/store.hpp"
#include "av/types.hpp"

using namespace av;

namespace {

void usage() {
  std::cerr <<
      "assetvault — local C++ asset version repository\n\n"
      "Usage:\n"
      "  av init <root>\n"
      "  av publish <root> --spec <spec-file> [--json]\n"
      "      spec lines: PUT|ADD|REPLACE <name> <content-path>\n"
      "                  RENAME <old-name> <new-name>\n"
      "                  DELETE <name>\n"
      "      (blank lines and lines starting with '#' are ignored)\n"
      "  av release <root> <id> [--entries] [--json]\n"
      "  av list <root> [--release <id>] [--prefix <p>] [--cursor <c>] [--limit <n>] [--json]\n"
      "  av get <root> <name> [--release <id>] [--json]\n"
      "  av cat <root> <name> [--release <id>]   # raw bytes to stdout\n"
      "  av gc <root> [--keep-recent <n>] [--pin-ttl-ms <ms>] [--json]\n"
      "  av stats <root> [--json]\n"
      "  av check <root>\n";
}

std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

// Find `--flag value` or `--flag=value`; returns default if absent.
std::string flag(const std::vector<std::string>& args, const std::string& name,
                 const std::string& def = "") {
  for (size_t i = 0; i < args.size(); ++i) {
    if (args[i] == name) {
      if (i + 1 < args.size()) return args[i + 1];
      return def;
    }
    if (args[i].rfind(name + "=", 0) == 0) return args[i].substr(name.size() + 1);
  }
  return def;
}

bool hasFlag(const std::vector<std::string>& args, const std::string& name) {
  for (const auto& a : args) if (a == name) return true;
  return false;
}

std::vector<std::string> positionals(const std::vector<std::string>& args) {
  std::vector<std::string> pos;
  for (size_t i = 0; i < args.size(); ++i) {
    const std::string& a = args[i];
    if (a.rfind("--", 0) == 0) {
      if (a.find('=') == std::string::npos && i + 1 < args.size() &&
          args[i + 1].rfind("--", 0) != 0) {
        ++i;  // skip flag value
      }
      continue;
    }
    pos.push_back(a);
  }
  return pos;
}

int exitFor(const Error& e) {
  switch (e.code()) {
    case ErrCode::NotFound: return 3;
    case ErrCode::Invalid: return 2;
    case ErrCode::Corrupt: return 4;
    case ErrCode::Locked: return 5;
    default: return 1;
  }
}

std::string readBinaryFile(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw Error(ErrCode::Io, "cannot open content file: " + path);
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

std::string trim(const std::string& s) {
  size_t b = 0, e = s.size();
  while (b < e && std::isspace(static_cast<unsigned char>(s[b]))) ++b;
  while (e > b && std::isspace(static_cast<unsigned char>(s[e - 1]))) --e;
  return s.substr(b, e - b);
}

std::vector<Op> parseSpec(const std::string& specPath) {
  std::ifstream in(specPath);
  if (!in) throw Error(ErrCode::Io, "cannot open spec file: " + specPath);
  std::vector<Op> ops;
  std::string line;
  uint64_t lineno = 0;
  while (std::getline(in, line)) {
    ++lineno;
    std::string t = trim(line);
    if (t.empty() || t[0] == '#') continue;

    // Split command and the rest; the content path may itself contain spaces,
    // so only the first two whitespace-delimited tokens are structural.
    size_t p1 = t.find_first_of(" \t");
    std::string cmd = p1 == std::string::npos ? t : trim(t.substr(0, p1));
    std::string rest = p1 == std::string::npos ? "" : trim(t.substr(p1 + 1));

    size_t p2 = rest.find_first_of(" \t");
    std::string a = p2 == std::string::npos ? rest : trim(rest.substr(0, p2));
    std::string b = p2 == std::string::npos ? "" : trim(rest.substr(p2 + 1));

    std::string cu = cmd;
    for (char& c : cu) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));

    if (cu == "PUT" || cu == "ADD" || cu == "REPLACE") {
      if (a.empty() || b.empty())
        throw Error(ErrCode::Invalid, "spec line " + std::to_string(lineno) +
                                          ": expected '<cmd> <name> <content-path>'");
      ops.push_back(makePut(a, readBinaryFile(b)));
    } else if (cu == "RENAME" || cu == "MOVE") {
      if (a.empty() || b.empty())
        throw Error(ErrCode::Invalid, "spec line " + std::to_string(lineno) +
                                          ": expected 'RENAME <old> <new>'");
      ops.push_back(makeRename(a, b));
    } else if (cu == "DELETE" || cu == "REMOVE") {
      if (a.empty())
        throw Error(ErrCode::Invalid, "spec line " + std::to_string(lineno) +
                                          ": expected 'DELETE <name>'");
      ops.push_back(makeDelete(a));
    } else {
      throw Error(ErrCode::Invalid, "spec line " + std::to_string(lineno) +
                                        ": unknown command '" + cmd + "'");
    }
  }
  if (ops.empty()) throw Error(ErrCode::Invalid, "spec contains no operations");
  return ops;
}

std::shared_ptr<Snapshot> resolveSnapshot(const std::shared_ptr<Store>& store,
                                         const std::vector<std::string>& args) {
  std::string rid = flag(args, "--release");
  if (rid.empty()) return store->headSnapshot();
  uint64_t id = 0;
  try {
    size_t used = 0;
    unsigned long long v = std::stoull(rid, &used);
    if (used != rid.size()) throw std::invalid_argument("");
    id = static_cast<uint64_t>(v);
  } catch (...) {
    throw Error(ErrCode::Invalid, "bad --release id: " + rid);
  }
  return store->snapshot(id);
}

int cmdInit(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.empty()) { usage(); return 2; }
  auto store = Store::open(pos[0]);
  std::cout << "initialized assetvault at " << store->root() << "\n";
  return 0;
}

int cmdPublish(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.size() < 1) { usage(); return 2; }
  std::string spec = flag(args, "--spec");
  if (spec.empty()) throw Error(ErrCode::Invalid, "publish requires --spec <file>");
  auto ops = parseSpec(spec);
  auto store = Store::open(pos[0]);
  uint64_t id = store->publish(ops);
  if (hasFlag(args, "--json")) {
    std::cout << "{\"release\":" << id << ",\"ops\":" << ops.size() << "}\n";
  } else {
    std::cout << "release " << id << " committed (" << ops.size() << " operations)\n";
  }
  return 0;
}

int cmdRelease(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.size() < 2) { usage(); return 2; }
  uint64_t id = std::stoull(pos[1]);
  auto store = Store::open(pos[0]);
  auto m = store->loadManifest(id);
  bool json = hasFlag(args, "--json");
  if (json) {
    std::ostringstream o;
    o << "{\"id\":" << m->id << ",\"parent\":" << m->parentId
      << ",\"createdAtMs\":" << m->createdAtMs << ",\"ops\":[";
    for (size_t i = 0; i < m->ops.size(); ++i) {
      const Op& op = m->ops[i];
      if (i) o << ',';
      o << "{\"type\":" << static_cast<int>(op.type) << ",\"name\":\""
        << jsonEscape(op.name) << '"';
      if (op.type == OpType::Rename)
        o << ",\"newName\":\"" << jsonEscape(op.newName) << '"';
      if (op.type == OpType::Put)
        o << ",\"size\":" << op.size << ",\"blob\":\"" << op.blob << '"';
      o << '}';
    }
    o << "],\"entries\":" << m->entries.size() << '}';
    std::cout << o.str() << "\n";
  } else {
    std::cout << "release " << m->id << "\n";
    std::cout << "parent   : " << m->parentId << "\n";
    std::cout << "created  : " << m->createdAtMs << "\n";
    std::cout << "ops      : " << m->ops.size() << "\n";
    std::cout << "entries  : " << m->entries.size() << "\n";
    for (const Op& op : m->ops) {
      if (op.type == OpType::Put)
        std::cout << "  PUT    " << op.name << "  " << op.size << "B  " << op.blob << "\n";
      else if (op.type == OpType::Rename)
        std::cout << "  RENAME " << op.name << " -> " << op.newName << "\n";
      else
        std::cout << "  DELETE " << op.name << "\n";
    }
    if (hasFlag(args, "--entries")) {
      std::cout << "-- entries --\n";
      for (const Entry& e : m->entries)
        std::cout << e.name << "\t" << e.size << "\t" << e.blob << "\n";
    }
  }
  return 0;
}

int cmdList(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.empty()) { usage(); return 2; }
  std::string prefix = flag(args, "--prefix", "");
  std::string cursor = flag(args, "--cursor", "");
  size_t limit = 100;
  std::string lim = flag(args, "--limit");
  if (!lim.empty()) limit = static_cast<size_t>(std::stoull(lim));
  auto store = Store::open(pos[0]);
  auto snap = resolveSnapshot(store, args);
  Page page = snap->listPrefix(prefix, cursor, limit);
  if (hasFlag(args, "--json")) {
    std::cout << "{\"release\":" << snap->releaseId() << ",\"prefix\":\""
              << jsonEscape(prefix) << "\",\"hasMore\":" << (page.hasMore ? "true" : "false")
              << ",\"nextCursor\":\"" << jsonEscape(page.nextCursor) << "\",\"items\":[";
    for (size_t i = 0; i < page.items.size(); ++i) {
      const Entry& e = page.items[i];
      if (i) std::cout << ',';
      std::cout << "{\"name\":\"" << jsonEscape(e.name) << "\",\"size\":" << e.size
                << ",\"blob\":\"" << e.blob << "\"}";
    }
    std::cout << "]}\n";
  } else {
    for (const Entry& e : page.items)
      std::cout << e.name << "\t" << e.size << "\t" << e.blob << "\n";
    if (page.hasMore) std::cerr << "next_cursor=" << page.nextCursor << "\n";
  }
  return 0;
}

int cmdGet(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.size() < 2) { usage(); return 2; }
  const std::string& name = pos[1];
  auto store = Store::open(pos[0]);
  auto snap = resolveSnapshot(store, args);
  auto e = snap->lookup(name);
  if (!e) throw Error(ErrCode::NotFound, "asset not found in release " +
                                             std::to_string(snap->releaseId()) + ": " + name);
  if (hasFlag(args, "--json")) {
    std::cout << "{\"release\":" << snap->releaseId() << ",\"name\":\"" << jsonEscape(e->name)
              << "\",\"size\":" << e->size << ",\"blob\":\"" << e->blob << "\"}\n";
  } else {
    std::cout << e->name << "\t" << e->size << "\t" << e->blob << "\n";
  }
  return 0;
}

int cmdCat(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.size() < 2) { usage(); return 2; }
  const std::string& name = pos[1];
  auto store = Store::open(pos[0]);
  auto snap = resolveSnapshot(store, args);
  std::string bytes = snap->readContent(name);
  std::fwrite(bytes.data(), 1, bytes.size(), stdout);
  if (std::ferror(stdout)) throw Error(ErrCode::Io, "stdout write failed");
  return 0;
}

int cmdGc(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.empty()) { usage(); return 2; }
  GcOptions opts;
  std::string kr = flag(args, "--keep-recent");
  if (!kr.empty()) opts.keepRecent = std::stoull(kr);
  std::string ttl = flag(args, "--pin-ttl-ms");
  if (!ttl.empty()) opts.pinTtlMs = std::stoull(ttl);
  auto store = Store::open(pos[0]);
  GcReport r = store->gc(opts);
  if (hasFlag(args, "--json")) {
    std::cout << "{\"head\":" << r.headId << ",\"retained\":[";
    for (size_t i = 0; i < r.retainedReleases.size(); ++i) {
      if (i) std::cout << ',';
      std::cout << r.retainedReleases[i];
    }
    std::cout << "],\"manifestsRemoved\":" << r.manifestsRemoved
              << ",\"blobsRemoved\":" << r.blobFilesRemoved
              << ",\"stalePinsRemoved\":" << r.stalePinsRemoved
              << ",\"tempRemoved\":" << r.tempFilesRemoved
              << ",\"bytesFreedLogical\":" << r.bytesFreedLogical
              << ",\"diskBefore\":" << r.diskBeforeAllocated
              << ",\"diskAfter\":" << r.diskAfterAllocated
              << ",\"retainedContent\":" << r.retainedContentLogical
              << ",\"retainedContentAllocated\":" << r.retainedContentAllocated << "}\n";
  } else {
    std::cout << "gc: head=" << r.headId << " retained=" << r.retainedReleases.size() << "\n";
    std::cout << "  removed manifests=" << r.manifestsRemoved
              << " blobs=" << r.blobFilesRemoved
              << " stalePins=" << r.stalePinsRemoved
              << " temp=" << r.tempFilesRemoved << "\n";
    std::cout << "  disk allocated: " << r.diskBeforeAllocated << " -> "
              << r.diskAfterAllocated << " bytes\n";
    std::cout << "  retained unique content: " << r.retainedContentLogical
              << " logical / " << r.retainedContentAllocated << " allocated bytes\n";
  }
  return 0;
}

int cmdStats(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.empty()) { usage(); return 2; }
  auto store = Store::open(pos[0]);
  DiskUsage u = store->usage();
  auto ids = store->listReleaseIds();
  if (hasFlag(args, "--json")) {
    std::cout << "{\"root\":\"" << jsonEscape(store->root()) << "\",\"head\":" << store->headId()
              << ",\"releaseFiles\":" << ids.size()
              << ",\"files\":" << u.fileCount << ",\"logicalBytes\":" << u.logicalBytes
              << ",\"allocatedBytes\":" << u.allocatedBytes << "}\n";
  } else {
    std::cout << "root             : " << store->root() << "\n";
    std::cout << "head release     : " << store->headId() << "\n";
    std::cout << "release files     : " << ids.size() << "\n";
    std::cout << "files             : " << u.fileCount << "\n";
    std::cout << "disk logical bytes : " << u.logicalBytes << "\n";
    std::cout << "disk allocated    : " << u.allocatedBytes << "\n";
  }
  return 0;
}

int cmdCheck(const std::vector<std::string>& args) {
  auto pos = positionals(args);
  if (pos.empty()) { usage(); return 2; }
  auto store = Store::open(pos[0]);
  std::vector<std::string> errors;
  uint64_t checked = 0;
  bool ok = store->checkIntegrity(&errors, &checked);
  if (ok) {
    std::cout << "check OK: " << checked << " existing release manifest(s) verified "
              << "(head=" << store->headId() << "), all referenced blobs hashed\n";
    return 0;
  }
  std::cerr << "check FAILED with " << errors.size() << " problem(s):\n";
  for (const auto& e : errors) std::cerr << "  " << e << "\n";
  return 4;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    usage();
    return 2;
  }
  std::string cmd = argv[1];
  if (cmd == "--version" || cmd == "-v" || cmd == "version") {
    std::cout << "assetvault 1.0.0\n";
    return 0;
  }
  if (cmd == "-h" || cmd == "--help" || cmd == "help") {
    usage();
    return 0;
  }
  std::vector<std::string> args;
  for (int i = 2; i < argc; ++i) args.emplace_back(argv[i]);

  try {
    if (cmd == "init") return cmdInit(args);
    if (cmd == "publish") return cmdPublish(args);
    if (cmd == "release") return cmdRelease(args);
    if (cmd == "list") return cmdList(args);
    if (cmd == "get") return cmdGet(args);
    if (cmd == "cat") return cmdCat(args);
    if (cmd == "gc") return cmdGc(args);
    if (cmd == "stats") return cmdStats(args);
    if (cmd == "check") return cmdCheck(args);
    std::cerr << "av: unknown command '" << cmd << "'\n\n";
    usage();
    return 2;
  } catch (const Error& e) {
    std::cerr << "av: " << e.what() << "\n";
    return exitFor(e);
  } catch (const std::exception& e) {
    std::cerr << "av: unexpected error: " << e.what() << "\n";
    return 1;
  }
}
