#include "tilestore/tilestore.h"

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <set>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "encoding.h"
#include "format.h"

namespace tilestore {

using namespace encoding;
using namespace format;

namespace {

std::string coordMsg(const char* what, uint32_t level, uint32_t x, uint32_t y) {
    char buf[160];
    std::snprintf(buf, sizeof(buf), "%s (level=%u x=%u y=%u)", what, level, x, y);
    return buf;
}

Status ioStatus(const std::string& path, const char* op) {
    char buf[256];
    std::snprintf(buf, sizeof(buf), "%s %s: %s", op, path.c_str(), std::strerror(errno));
    return Status(StatusCode::IoError, buf);
}

// 目录项（索引加载后的内存形态）。
struct IndexEntry {
    uint32_t x, y;
    uint64_t offset, length;
    uint32_t dataCrc;
};

struct LevelState {
    LevelInfo info;
    std::vector<IndexEntry> entries; // 按 (x,y) 升序
    ChunkLocation indexChunk{};
    bool loadAttempted = false;
    enum State { Loaded, Missing, Failed } state = Missing;
    std::string loadError;
};

// 精确 pread，短读即 Truncated。
Status readAt(int fd, void* dst, size_t n, uint64_t off, const std::string& path) {
    auto* p = static_cast<uint8_t*>(dst);
    size_t done = 0;
    while (done < n) {
        ssize_t r = ::pread(fd, p + done, n - done, static_cast<off_t>(off + done));
        if (r > 0) {
            done += size_t(r);
        } else if (r == 0) {
            return Status(StatusCode::Truncated,
                          "unexpected end of file at offset " + std::to_string(off + done) +
                          " in " + path);
        } else if (errno != EINTR) {
            return ioStatus(path, "read");
        }
    }
    return Status::success();
}

uint64_t fileSize(int fd) {
    struct stat st;
    if (::fstat(fd, &st) != 0) return 0;
    return uint64_t(st.st_size);
}

} // namespace

struct TileReader::Impl {
    int fd = -1;
    std::string path;
    OpenOptions opts;
    uint64_t fsize = 0;
    bool salvaged = false;
    std::vector<std::string> warnings;
    std::vector<ChunkLocation> rootChunks; // 根目录登记的全部 chunk
    std::vector<LevelState> levels;        // 按 level 升序
    struct MetaRec { std::string name; std::vector<uint8_t> value; };
    std::vector<MetaRec> metadata;
    uint64_t dataRegionEnd = HEADER_SIZE;

    ~Impl() { if (fd >= 0) ::close(fd); }

    LevelState* findLevel(uint32_t level) {
        auto it = std::lower_bound(levels.begin(), levels.end(), level,
            [](const LevelState& s, uint32_t l) { return s.info.level < l; });
        if (it == levels.end() || it->info.level != level) return nullptr;
        return &*it;
    }

    static Status parseEnvelope(const std::vector<uint8_t>& buf, uint32_t& type,
                                uint64_t& length, uint32_t& crc) {
        if (buf.size() < CHUNK_ENVELOPE_SIZE)
            return Status(StatusCode::Truncated, "short chunk envelope");
        if (getU32(buf.data()) != CHUNK_SYNC)
            return Status(StatusCode::Corruption, "chunk sync marker mismatch");
        type = getU32(buf.data() + 4);
        // flags @8 保留，当前不校验
        length = getU64(buf.data() + 12);
        crc = getU32(buf.data() + 20);
        return Status::success();
    }

    Status readChunk(uint64_t offset, uint32_t expectType,
                     std::vector<uint8_t>& payloadOut, ChunkLocation* locOut = nullptr) {
        uint8_t env[CHUNK_ENVELOPE_SIZE];
        Status st = readAt(fd, env, sizeof(env), offset, path);
        if (!st.ok()) return st;
        if (getU32(env) != CHUNK_SYNC)
            return Status(StatusCode::Corruption,
                          "chunk sync marker mismatch at offset " + std::to_string(offset));
        uint32_t type = getU32(env + 4);
        uint64_t length = getU64(env + 12);
        uint32_t crc = getU32(env + 20);
        if (length > fsize || offset + CHUNK_ENVELOPE_SIZE + length > fsize)
            return Status(StatusCode::Truncated,
                          "chunk payload extends past end of file at offset " +
                          std::to_string(offset));
        if (type != expectType)
            return Status(StatusCode::Corruption,
                          "chunk type " + std::to_string(type) + " where " +
                          std::to_string(expectType) + " expected at offset " +
                          std::to_string(offset));
        payloadOut.resize(size_t(length));
        if (length > 0) {
            st = readAt(fd, payloadOut.data(), size_t(length),
                        offset + CHUNK_ENVELOPE_SIZE, path);
            if (!st.ok()) return st;
        }
        if (crc32(payloadOut.data(), payloadOut.size()) != crc)
            return Status(StatusCode::Corruption,
                          "crc mismatch in chunk type " + std::to_string(type) +
                          " at offset " + std::to_string(offset));
        if (locOut) {
            locOut->type = type;
            locOut->offset = offset;
            locOut->length = CHUNK_ENVELOPE_SIZE + length;
            locOut->crc = crc;
        }
        return Status::success();
    }

    // 不校验类型/CRC，仅按信封读取（salvage 与原始转存用）。
    Status readRawChunk(const ChunkLocation& loc, std::vector<uint8_t>& out) {
        if (loc.offset + loc.length > fsize)
            return Status(StatusCode::Truncated, "raw chunk past end of file");
        out.resize(size_t(loc.length));
        return readAt(fd, out.data(), out.size(), loc.offset, path);
    }

    // ---------- 打开与根目录 ----------

    Status openFile(const std::string& p, const OpenOptions& o) {
        path = p;
        opts = o;
        fd = ::open(path.c_str(), O_RDONLY);
        if (fd < 0) return ioStatus(path, "open");
        fsize = fileSize(fd);
        if (fsize < HEADER_SIZE)
            return Status(StatusCode::Truncated, "file smaller than 64-byte header: " + path);

        uint8_t hdr[HEADER_SIZE];
        Status st = readAt(fd, hdr, HEADER_SIZE, 0, path);
        if (!st.ok()) return st;
        if (getU32(hdr) != FILE_MAGIC)
            return Status(StatusCode::Corruption, "bad file magic (not a GTIL file)");
        uint16_t major = getU16(hdr + 4);
        uint16_t minor = getU16(hdr + 6);
        (void)minor;
        if (getU16(hdr + 8) != HEADER_SIZE)
            return Status(StatusCode::Corruption, "unexpected header size");
        if (crc32(hdr, HEADER_SIZE - 4) != getU32(hdr + 60))
            return Status(StatusCode::Corruption, "file header crc mismatch");
        if (major > uint16_t(opts.compatibleMajorVersion))
            return Status(StatusCode::Unsupported,
                          "file format version " + std::to_string(major) +
                          " newer than compatible version " +
                          std::to_string(opts.compatibleMajorVersion));

        uint64_t rootOffset = getU64(hdr + 12);
        uint64_t rootLength = getU64(hdr + 20);
        uint32_t rootCrc = getU32(hdr + 28);

        st = tryLoadRoot(rootOffset, rootLength, rootCrc);
        if (!st.ok()) {
            warnings.push_back("primary root invalid: " + st.message);
            // 备份 ROOT 接管属正常容错，不计 salvaged；只有全文件扫描重建才计。
            bool usedSalvageScan = false;
            st = recoverRoot(usedSalvageScan);
            if (!st.ok()) return st;
            salvaged = usedSalvageScan;
        }
        return Status::success();
    }

    Status tryLoadRoot(uint64_t offset, uint64_t envelopeLength, uint32_t expectedCrc) {
        if (envelopeLength < CHUNK_ENVELOPE_SIZE || offset + envelopeLength > fsize)
            return Status(StatusCode::Truncated, "root location outside file");
        uint8_t env[CHUNK_ENVELOPE_SIZE];
        Status st = readAt(fd, env, sizeof(env), offset, path);
        if (!st.ok()) return st;
        if (getU32(env) != CHUNK_SYNC)
            return Status(StatusCode::Corruption, "root sync marker mismatch");
        if (getU32(env + 4) != CHUNK_ROOT)
            return Status(StatusCode::Corruption, "root chunk type mismatch");
        uint64_t payloadLen = getU64(env + 12);
        uint32_t payloadCrc = getU32(env + 20);
        if (CHUNK_ENVELOPE_SIZE + payloadLen != envelopeLength)
            return Status(StatusCode::Corruption, "root length mismatch");
        if (payloadCrc != expectedCrc)
            return Status(StatusCode::Corruption, "root crc mismatch vs header");
        std::vector<uint8_t> payload;
        payload.resize(size_t(payloadLen));
        if (payloadLen > 0) {
            st = readAt(fd, payload.data(), payload.size(),
                        offset + CHUNK_ENVELOPE_SIZE, path);
            if (!st.ok()) return st;
        }
        if (crc32(payload.data(), payload.size()) != payloadCrc)
            return Status(StatusCode::Corruption, "root payload crc mismatch");
        return parseRootPayload(payload, offset);
    }

    // 按 FORMAT §3.4 的顺序解析；尾部允许有未来版本追加的多余字节。
    Status parseRootPayload(const std::vector<uint8_t>& pl, uint64_t rootOffset) {
        const uint8_t* p = pl.data();
        size_t n = pl.size();
        size_t pos = 0;
        auto need = [&](size_t k) -> bool { return pos + k <= n; };
        if (!need(8)) return Status(StatusCode::Corruption, "root payload too short");
        uint32_t formatVersion = getU32(p + pos);
        uint32_t rootFlags = getU32(p + pos + 4);
        pos += 8;
        (void)formatVersion;
        (void)rootFlags;

        if (!need(4)) return Status(StatusCode::Corruption, "root: truncated level count");
        uint32_t levelCount = getU32(p + pos);
        pos += 4;
        if (!need(size_t(levelCount) * ROOT_LEVEL_ENTRY_SIZE))
            return Status(StatusCode::Corruption, "root: truncated level table");
        levels.clear();
        for (uint32_t i = 0; i < levelCount; ++i) {
            const uint8_t* e = p + pos + size_t(i) * ROOT_LEVEL_ENTRY_SIZE;
            LevelState ls;
            ls.info.level = getU32(e);
            ls.indexChunk.offset = getU64(e + 4);
            ls.indexChunk.length = getU64(e + 12);
            ls.indexChunk.crc = getU32(e + 20);
            ls.indexChunk.type = CHUNK_LEVEL_INDEX;
            levels.push_back(std::move(ls));
        }
        pos += size_t(levelCount) * ROOT_LEVEL_ENTRY_SIZE;
        std::sort(levels.begin(), levels.end(),
                  [](const LevelState& a, const LevelState& b) {
                      return a.info.level < b.info.level;
                  });

        if (!need(4)) return Status(StatusCode::Corruption, "root: truncated metadata count");
        uint32_t metaCount = getU32(p + pos);
        pos += 4;
        if (!need(size_t(metaCount) * ROOT_META_ENTRY_SIZE))
            return Status(StatusCode::Corruption, "root: truncated metadata table");
        std::vector<ChunkLocation> metaLocs;
        metaLocs.reserve(metaCount);
        for (uint32_t i = 0; i < metaCount; ++i) {
            const uint8_t* e = p + pos + size_t(i) * ROOT_META_ENTRY_SIZE;
            ChunkLocation loc{CHUNK_METADATA, getU64(e), getU64(e + 8), getU32(e + 16)};
            metaLocs.push_back(loc);
        }
        pos += size_t(metaCount) * ROOT_META_ENTRY_SIZE;

        if (!need(4)) {
            // 旧版次版本追加字段缺失：元数据仍可用，未知 chunk 列表视为空。
            dataRegionEnd = HEADER_SIZE;
            return loadMetadata(metaLocs);
        }
        uint32_t unknownCount = getU32(p + pos);
        pos += 4;
        if (!need(size_t(unknownCount) * ROOT_UNKNOWN_ENTRY_SIZE))
            return Status(StatusCode::Corruption, "root: truncated unknown table");
        rootChunks.clear();
        for (auto& ls : levels) rootChunks.push_back(ls.indexChunk);
        rootChunks.insert(rootChunks.end(), metaLocs.begin(), metaLocs.end());
        for (uint32_t i = 0; i < unknownCount; ++i) {
            const uint8_t* e = p + pos + size_t(i) * ROOT_UNKNOWN_ENTRY_SIZE;
            ChunkLocation loc;
            loc.offset = getU64(e);
            loc.length = getU64(e + 8);
            loc.crc = getU32(e + 16);
            loc.type = getU32(e + 20);
            rootChunks.push_back(loc);
        }
        pos += size_t(unknownCount) * ROOT_UNKNOWN_ENTRY_SIZE;

        dataRegionEnd = HEADER_SIZE;
        if (need(16)) {
            uint64_t rootCopyOffset = getU64(p + pos);
            (void)rootCopyOffset;
            dataRegionEnd = getU64(p + pos + 8);
            pos += 16;
        }
        if (dataRegionEnd == 0 || dataRegionEnd > fsize) dataRegionEnd = HEADER_SIZE;
        (void)rootOffset;
        return loadMetadata(metaLocs);
    }

    Status loadMetadata(const std::vector<ChunkLocation>& metaLocs) {
        metadata.clear();
        for (const auto& loc : metaLocs) {
            std::vector<uint8_t> payload;
            Status st = readChunk(loc.offset, CHUNK_METADATA, payload);
            if (!st.ok()) {
                warnings.push_back("metadata chunk unreadable at offset " +
                                   std::to_string(loc.offset) + ": " + st.message);
                continue;
            }
            if (payload.size() < 4) {
                warnings.push_back("malformed metadata chunk at offset " +
                                   std::to_string(loc.offset));
                continue;
            }
            uint32_t nameLen = getU32(payload.data());
            size_t pos = 4;
            if (pos + nameLen + 4 > payload.size()) {
                warnings.push_back("truncated metadata name at offset " +
                                   std::to_string(loc.offset));
                continue;
            }
            MetaRec rec;
            rec.name.assign(reinterpret_cast<const char*>(payload.data() + pos), nameLen);
            pos += nameLen;
            uint32_t valLen = getU32(payload.data() + pos);
            pos += 4;
            if (pos + valLen != payload.size()) {
                warnings.push_back("truncated metadata value for " + rec.name);
                continue;
            }
            rec.value.assign(payload.begin() +
                                 std::vector<uint8_t>::difference_type(pos),
                             payload.end());
            metadata.push_back(std::move(rec));
        }
        return Status::success();
    }

    // ---------- 根目录恢复 ----------

    Status recoverRoot(bool& usedSalvageScan) {
        usedSalvageScan = false;
        // 先尝试备份 ROOT：扫描文件中的另一个 ROOT chunk。
        Status st = recoverFromBackupRoot();
        if (st.ok()) return st; // 备份接管，不算 salvage
        warnings.push_back("backup root unusable: " + st.message);
        // 再全文件 salvage 扫描。
        st = salvageScan();
        if (st.ok()) usedSalvageScan = true;
        return st;
    }

    Status recoverFromBackupRoot() {
        // 主 ROOT 之外，文件中还可能有另一个 ROOT chunk。
        // 顺序扫描全部 chunk（信封定位 + CRC 确认），收集 ROOT 与其他 chunk。
        std::vector<ChunkLocation> roots;
        std::vector<ChunkLocation> all;
        Status st = scanChunks(/*stopAtRoot=*/false, &roots, &all);
        if (!st.ok()) return st;
        for (const auto& r : roots) {
            std::vector<uint8_t> payload;
            Status rs = readChunk(r.offset, CHUNK_ROOT, payload);
            if (!rs.ok()) continue;
            rs = parseRootPayload(payload, r.offset);
            if (rs.ok()) return Status::success();
        }
        return Status(StatusCode::Corruption, "no valid root chunk found");
    }

    // 从 offset 64 起顺序扫描。正常文件中 chunk 连续对齐，直接按信封跳块，
    // 每块只读一次载荷做 CRC，整体 O(n)；只有遇到坏块/假 sync 才逐字节滑动
    // 重新定位，损坏区域之外仍保持线性。
    Status scanChunks(bool stopAtRoot, std::vector<ChunkLocation>* roots,
                      std::vector<ChunkLocation>* all) {
        uint64_t pos = HEADER_SIZE;
        std::vector<uint8_t> envBuf(CHUNK_ENVELOPE_SIZE);
        while (pos + CHUNK_ENVELOPE_SIZE <= fsize) {
            Status st = readAt(fd, envBuf.data(), envBuf.size(), pos, path);
            if (!st.ok()) return st;
            if (getU32(envBuf.data()) != CHUNK_SYNC) {
                // 对齐位置不是块起点：在 1 MiB 窗口内逐字节找下一个 sync。
                uint64_t found = 0;
                st = findNextSync(pos + 1, found);
                if (!st.ok()) return st;
                if (found == 0) return Status::success(); // 扫到文件尾
                pos = found;
                continue;
            }
            uint32_t type = getU32(envBuf.data() + 4);
            uint64_t len = getU64(envBuf.data() + 12);
            uint32_t crc = getU32(envBuf.data() + 20);
            uint64_t total = CHUNK_ENVELOPE_SIZE + len;
            if (len > fsize || pos + total > fsize) {
                // 尾部截断块或假信封：滑动找下一个 sync。
                uint64_t found = 0;
                st = findNextSync(pos + 1, found);
                if (!st.ok()) return st;
                if (found == 0) return Status::success();
                pos = found;
                continue;
            }
            std::vector<uint8_t> payload;
            payload.resize(size_t(len));
            if (len > 0) {
                st = readAt(fd, payload.data(), payload.size(),
                            pos + CHUNK_ENVELOPE_SIZE, path);
                if (!st.ok()) return st;
            }
            if (crc32(payload.data(), payload.size()) != crc) {
                uint64_t found = 0;
                st = findNextSync(pos + 1, found);
                if (!st.ok()) return st;
                if (found == 0) return Status::success();
                pos = found;
                continue;
            }
            ChunkLocation loc{type, pos, total, crc};
            if (type == CHUNK_ROOT) roots->push_back(loc);
            if (all) all->push_back(loc);
            if (type == CHUNK_ROOT && stopAtRoot) return Status::success();
            pos += total; // 快路径：直接跳到下一块
        }
        return Status::success();
    }

    // 从 fromOff 起在窗口内逐字节找下一个 sync 标记；到文件尾返回 found=0。
    // 只做标记匹配，真伪由调用方读信封+CRC 确认，故这里不校验。
    // 严格保证每次推进至少 1 字节，杜绝尾部小窗口死循环。
    Status findNextSync(uint64_t fromOff, uint64_t& found) {
        constexpr size_t WINDOW = SALVAGE_BUFFER_SIZE;
        std::vector<uint8_t> buf(WINDOW);
        uint64_t pos = fromOff;
        while (pos < fsize) {
            size_t want = std::min(uint64_t(WINDOW), fsize - pos);
            Status st = readAt(fd, buf.data(), want, pos, path);
            if (!st.ok()) return st;
            for (size_t i = 0; i + 4 <= want; ++i) {
                if (getU32(buf.data() + i) == CHUNK_SYNC) {
                    found = pos + i;
                    return Status::success();
                }
            }
            // 推进到本窗“倒数第 3 字节”之后，保留 3 字节重叠捕获跨窗 sync；
            // 窗口不足 4 字节时直接推进 want，保证前进且最终越过 fsize。
            size_t overlap = want >= 4 ? size_t(3) : want;
            uint64_t next = pos + want - overlap;
            if (next <= pos) next = pos + 1;
            pos = next;
        }
        found = 0;
        return Status::success();
    }

    // 根目录彻底失效时：扫描全部 chunk，用 LEVEL_INDEX / METADATA 重建视图。
    Status salvageScan() {
        std::vector<ChunkLocation> roots;
        std::vector<ChunkLocation> all;
        Status st = scanChunks(/*stopAtRoot=*/false, &roots, &all);
        if (!st.ok()) return st;

        std::vector<ChunkLocation> indexLocs, metaLocs;
        rootChunks.clear();
        for (const auto& loc : all) {
            if (loc.type == CHUNK_LEVEL_INDEX) indexLocs.push_back(loc);
            else if (loc.type == CHUNK_METADATA) metaLocs.push_back(loc);
            else if (loc.type != CHUNK_TILE && loc.type != CHUNK_ROOT)
                rootChunks.push_back(loc); // 未知 chunk 仍可转存
        }
        if (indexLocs.empty() && metaLocs.empty())
            return Status(StatusCode::Corruption,
                          "salvage found no level index or metadata chunks");

        levels.clear();
        for (const auto& loc : indexLocs) {
            std::vector<uint8_t> payload;
            Status rs = readChunk(loc.offset, CHUNK_LEVEL_INDEX, payload);
            if (!rs.ok()) {
                warnings.push_back("salvage: unreadable index at offset " +
                                   std::to_string(loc.offset) + ": " + rs.message);
                continue;
            }
            LevelState ls;
            ls.indexChunk = loc;
            rs = parseIndexPayload(payload, ls);
            if (!rs.ok()) {
                warnings.push_back("salvage: bad index payload at offset " +
                                   std::to_string(loc.offset));
                continue;
            }
            levels.push_back(std::move(ls));
        }
        std::sort(levels.begin(), levels.end(),
                  [](const LevelState& a, const LevelState& b) {
                      return a.info.level < b.info.level;
                  });
        for (auto& ls : levels) rootChunks.push_back(ls.indexChunk);
        rootChunks.insert(rootChunks.end(), metaLocs.begin(), metaLocs.end());
        st = loadMetadata(metaLocs);
        if (!st.ok()) warnings.push_back("salvage metadata issue: " + st.message);
        return Status::success();
    }

    // ---------- 层级目录 ----------

    Status parseIndexPayload(const std::vector<uint8_t>& pl, LevelState& ls) {
        if (pl.size() < INDEX_HEADER_SIZE)
            return Status(StatusCode::Corruption, "level index payload too short");
        const uint8_t* p = pl.data();
        uint32_t level = getU32(p);
        uint32_t width = getU32(p + 4);
        uint32_t height = getU32(p + 8);
        uint32_t pixFmt = getU32(p + 12);
        uint32_t count = getU32(p + 16);
        if (pl.size() < INDEX_HEADER_SIZE + size_t(count) * INDEX_ENTRY_SIZE)
            return Status(StatusCode::Truncated, "level index entries truncated");
        if (ls.info.level != 0 && level != ls.info.level)
            return Status(StatusCode::Corruption,
                          "level index carries wrong level id " + std::to_string(level) +
                          " vs " + std::to_string(ls.info.level));
        ls.info.level = level;
        ls.info.width = width;
        ls.info.height = height;
        ls.info.pixelFormat = pixFmt == PIX_RGBA8 ? PixelFormat::Rgba8
                            : pixFmt == PIX_GRAY8 ? PixelFormat::Gray8
                            : PixelFormat::Unknown;
        ls.info.tileCount = count;
        ls.entries.clear();
        ls.entries.reserve(count);
        for (uint32_t i = 0; i < count; ++i) {
            const uint8_t* e = p + INDEX_HEADER_SIZE + size_t(i) * INDEX_ENTRY_SIZE;
            IndexEntry en;
            en.x = getU32(e);
            en.y = getU32(e + 4);
            en.offset = getU64(e + 8);
            en.length = getU64(e + 16);
            en.dataCrc = getU32(e + 24);
            uint32_t entryCrc = getU32(e + 28);
            if (crc32(e, 28) != entryCrc) {
                // 单项损坏：带坐标隔离，其余项继续可用。
                ls.loadError = coordMsg("index entry crc mismatch", level, en.x, en.y);
                continue;
            }
            if (en.x >= width || en.y >= height) {
                ls.loadError = coordMsg("index entry outside level grid", level, en.x, en.y);
                continue;
            }
            ls.entries.push_back(en);
        }
        // 检查排序与重复。
        for (size_t i = 1; i < ls.entries.size(); ++i) {
            if (!(ls.entries[i - 1].x < ls.entries[i].x ||
                  (ls.entries[i - 1].x == ls.entries[i].x &&
                   ls.entries[i - 1].y < ls.entries[i].y))) {
                return Status(StatusCode::Corruption,
                              coordMsg("level index not strictly sorted", level,
                                       ls.entries[i].x, ls.entries[i].y));
            }
        }
        ls.info.tileCount = ls.entries.size();
        ls.state = LevelState::Loaded;
        ls.loadAttempted = true;
        return Status::success();
    }

    // 信封 CRC 已失效时的降级读取：仍信任信封里的长度定位（长度本身可被
    // fsize 边界检查约束），读出载荷后只依赖逐项 entryCrc 做隔离。
    Status readIndexPayloadTolerant(LevelState& ls) {
        uint8_t env[CHUNK_ENVELOPE_SIZE];
        Status st = readAt(fd, env, sizeof(env), ls.indexChunk.offset, path);
        if (!st.ok()) return st;
        if (getU32(env) != CHUNK_SYNC || getU32(env + 4) != CHUNK_LEVEL_INDEX)
            return Status(StatusCode::Corruption, "index envelope marker/type bad");
        uint64_t len = getU64(env + 12);
        uint64_t off = ls.indexChunk.offset + CHUNK_ENVELOPE_SIZE;
        if (len > fsize || off + len > fsize)
            return Status(StatusCode::Truncated, "index payload past end of file");
        std::vector<uint8_t> payload;
        payload.resize(size_t(len));
        if (len > 0) {
            st = readAt(fd, payload.data(), payload.size(), off, path);
            if (!st.ok()) return st;
        }
        return parseIndexPayload(payload, ls);
    }

    Status ensureLevel(LevelState*& lsOut, uint32_t level) {
        LevelState* ls = findLevel(level);
        if (!ls) return Status(StatusCode::NotFound, "no such level " + std::to_string(level));
        lsOut = ls;
        if (ls->loadAttempted) {
            return ls->state == LevelState::Loaded
                       ? Status::success()
                       : Status(StatusCode::Corruption, ls->loadError);
        }
        ls->loadAttempted = true;
        std::vector<uint8_t> payload;
        ChunkLocation loc;
        Status st = readChunk(ls->indexChunk.offset, CHUNK_LEVEL_INDEX, payload, &loc);
        if (!st.ok()) {
            // 信封/整体 CRC 失败：不放弃整层。直接按信封里的长度把载荷读出来，
            // 交给 parseIndexPayload 做逐项 entryCrc 隔离——好项继续可用，
            // 坏项按坐标丢弃。这是“目录项局部损坏可隔离”契约的关键路径。
            Status tolerant = readIndexPayloadTolerant(*ls);
            if (tolerant.ok()) return Status::success();
            ls->state = LevelState::Failed;
            ls->loadError = st.message;
            // 再尝试全文件 salvage 找同层级的另一份 LEVEL_INDEX。
            Status ss = salvageSingleLevel(*ls);
            if (!ss.ok()) return st;
            return Status::success();
        }
        st = parseIndexPayload(payload, *ls);
        if (!st.ok()) {
            ls->state = LevelState::Failed;
            ls->loadError = st.message;
            return st;
        }
        return Status::success();
    }

    Status salvageSingleLevel(LevelState& ls) {
        std::vector<ChunkLocation> roots, all;
        Status st = scanChunks(false, &roots, &all);
        if (!st.ok()) return st;
        for (const auto& loc : all) {
            if (loc.type != CHUNK_LEVEL_INDEX) continue;
            std::vector<uint8_t> payload;
            Status rs = readChunk(loc.offset, CHUNK_LEVEL_INDEX, payload);
            if (!rs.ok() || payload.size() < 4) continue;
            if (getU32(payload.data()) != ls.info.level) continue;
            LevelState candidate;
            candidate.info.level = ls.info.level;
            rs = parseIndexPayload(payload, candidate);
            if (!rs.ok()) continue;
            ls = std::move(candidate);
            ls.indexChunk = loc;
            return Status::success();
        }
        return Status(StatusCode::Corruption,
                      "no salvageable index for level " + std::to_string(ls.info.level));
    }

    const IndexEntry* findEntry(const LevelState& ls, uint32_t x, uint32_t y) {
        auto it = std::lower_bound(ls.entries.begin(), ls.entries.end(),
                                   std::make_pair(x, y),
            [](const IndexEntry& e, const std::pair<uint32_t, uint32_t>& key) {
                return e.x < key.first || (e.x == key.first && e.y < key.second);
            });
        if (it == ls.entries.end() || it->x != x || it->y != y) return nullptr;
        return &*it;
    }

    // ---------- 瓦片读取 ----------

    Result<Tile> readTile(uint32_t level, uint32_t x, uint32_t y) {
        LevelState* ls = nullptr;
        Status st = ensureLevel(ls, level);
        if (!st.ok()) return st;
        if (x >= ls->info.width || y >= ls->info.height)
            return Status(StatusCode::NotFound, coordMsg("coordinate outside grid", level, x, y));
        const IndexEntry* en = findEntry(*ls, x, y);
        if (!en)
            return Status(StatusCode::NotFound, coordMsg("tile missing", level, x, y));
        return materialize(*ls, *en);
    }

    Result<Tile> materialize(const LevelState& ls, const IndexEntry& en) {
        if (en.offset + en.length > fsize)
            return Status(StatusCode::Truncated,
                          coordMsg("tile chunk past end of file", ls.info.level, en.x, en.y));
        std::vector<uint8_t> raw(size_t(en.length));
        Status st = readAt(fd, raw.data(), raw.size(), en.offset, path);
        if (!st.ok()) {
            TileError te{{ls.info.level, en.x, en.y}, st.code, st.message};
            (void)te;
            return Status(st.code, coordMsg(st.message.c_str(), ls.info.level, en.x, en.y));
        }
        if (raw.size() < CHUNK_ENVELOPE_SIZE + TILE_HEADER_SIZE)
            return Status(StatusCode::Truncated,
                          coordMsg("tile chunk too short", ls.info.level, en.x, en.y));
        if (getU32(raw.data()) != CHUNK_SYNC ||
            getU32(raw.data() + 4) != CHUNK_TILE)
            return Status(StatusCode::Corruption,
                          coordMsg("tile chunk marker/type bad", ls.info.level, en.x, en.y));
        uint64_t payloadLen = getU64(raw.data() + 12);
        uint32_t envCrc = getU32(raw.data() + 20);
        if (CHUNK_ENVELOPE_SIZE + payloadLen != en.length)
            return Status(StatusCode::Corruption,
                          coordMsg("tile length disagrees with index", ls.info.level, en.x, en.y));
        const uint8_t* payload = raw.data() + CHUNK_ENVELOPE_SIZE;
        uint32_t actualCrc = crc32(payload, size_t(payloadLen));
        if (actualCrc != envCrc || actualCrc != en.dataCrc)
            return Status(StatusCode::Corruption,
                          coordMsg("tile crc mismatch", ls.info.level, en.x, en.y));
        uint32_t tLevel = getU32(payload);
        uint32_t tx = getU32(payload + 4);
        uint32_t ty = getU32(payload + 8);
        // 事故对策：目录项坐标与瓦片内嵌坐标必须逐字段一致。
        if (tLevel != ls.info.level || tx != en.x || ty != en.y)
            return Status(StatusCode::Corruption,
                          coordMsg("tile embedded coordinate disagrees with index",
                                   ls.info.level, en.x, en.y));
        uint32_t pixFmt = getU32(payload + 12);
        uint32_t w = getU32(payload + 16);
        uint32_t h = getU32(payload + 20);
        uint32_t dataLen = getU32(payload + 24);
        if (TILE_HEADER_SIZE + uint64_t(dataLen) != payloadLen)
            return Status(StatusCode::Corruption,
                          coordMsg("tile pixel length field bad", ls.info.level, en.x, en.y));
        Tile tile;
        tile.coord = {ls.info.level, en.x, en.y};
        tile.pixelFormat = pixFmt == PIX_RGBA8 ? PixelFormat::Rgba8
                         : pixFmt == PIX_GRAY8 ? PixelFormat::Gray8
                         : PixelFormat::Unknown;
        tile.width = w;
        tile.height = h;
        tile.data.assign(payload + TILE_HEADER_SIZE,
                         payload + TILE_HEADER_SIZE + dataLen);
        return tile;
    }

    RegionResult readRegion(const Region& r) {
        RegionResult out;
        LevelState* ls = nullptr;
        Status st = ensureLevel(ls, r.level);
        if (!st.ok()) {
            out.errors.push_back({{r.level, 0, 0}, st.code, st.message});
            return out;
        }
        uint32_t x0 = std::min(r.x0, ls->info.width ? ls->info.width - 1 : 0);
        uint32_t y0 = std::min(r.y0, ls->info.height ? ls->info.height - 1 : 0);
        uint32_t x1 = std::min(r.x1, ls->info.width ? ls->info.width - 1 : 0);
        uint32_t y1 = std::min(r.y1, ls->info.height ? ls->info.height - 1 : 0);
        if (ls->info.width == 0 || ls->info.height == 0 || x0 > x1 || y0 > y1)
            return out;
        for (uint32_t x = x0; x <= x1; ++x) {
            for (uint32_t y = y0; y <= y1; ++y) {
                const IndexEntry* en = findEntry(*ls, x, y);
                if (!en) {
                    out.missing.push_back({r.level, x, y});
                    continue;
                }
                auto t = materialize(*ls, *en);
                if (t.ok()) out.tiles.push_back(std::move(t.value()));
                else out.errors.push_back({{r.level, x, y}, t.status().code, t.status().message});
            }
        }
        return out;
    }

    Status forEachTile(const Region& r, const TileVisitor& visit,
                       const ErrorVisitor& onError) {
        LevelState* ls = nullptr;
        Status st = ensureLevel(ls, r.level);
        if (!st.ok()) {
            if (onError) onError({{r.level, 0, 0}, st.code, st.message});
            return st;
        }
        uint32_t x0 = std::min(r.x0, ls->info.width - 1);
        uint32_t y0 = std::min(r.y0, ls->info.height - 1);
        uint32_t x1 = std::min(r.x1, ls->info.width - 1);
        uint32_t y1 = std::min(r.y1, ls->info.height - 1);
        if (ls->info.width == 0 || ls->info.height == 0 || x0 > x1 || y0 > y1)
            return Status::success();
        for (uint32_t x = x0; x <= x1; ++x) {
            for (uint32_t y = y0; y <= y1; ++y) {
                const IndexEntry* en = findEntry(*ls, x, y);
                if (!en) continue; // 缺块不回调
                auto t = materialize(*ls, *en);
                if (!t.ok()) {
                    if (onError)
                        onError({{r.level, x, y}, t.status().code, t.status().message});
                    continue;
                }
                if (!visit(t.value())) return Status::success();
            }
        }
        return Status::success();
    }

    VerifyReport verifyAll() {
        VerifyReport rep;
        rep.salvaged = salvaged;
        rep.warnings = warnings;
        // 复制层级快照（verify 不改变对外状态）。
        for (auto& lsRef : levels) {
            LevelState* ls = nullptr;
            Status st = ensureLevel(ls, lsRef.info.level);
            if (!st.ok()) {
                rep.errors.push_back({{lsRef.info.level, 0, 0}, st.code, st.message});
                continue;
            }
            LevelInfo info = ls->info;
            rep.levels.push_back(info);
            for (const auto& en : ls->entries) {
                auto t = materialize(*ls, en);
                if (!t.ok())
                    rep.errors.push_back({{ls->info.level, en.x, en.y},
                                          t.status().code, t.status().message});
            }
        }
        return rep;
    }
};

// ---------- 公开接口桥接 ----------

TileReader::TileReader() : impl_(std::make_unique<Impl>()) {}
TileReader::~TileReader() = default;

Result<std::unique_ptr<TileReader>> TileReader::open(const std::string& path,
                                                     const OpenOptions& opts) {
    auto reader = std::unique_ptr<TileReader>(new TileReader());
    Status st = reader->impl_->openFile(path, opts);
    if (!st.ok()) return st;
    return std::move(reader);
}

std::vector<LevelInfo> TileReader::levels() const {
    // 格网尺寸存于层级目录，根目录只有定位信息；首次查询时触发惰性加载。
    std::vector<LevelInfo> out;
    out.reserve(impl_->levels.size());
    for (auto& lsRef : impl_->levels) {
        LevelState* ls = nullptr;
        Status st = impl_->ensureLevel(ls, lsRef.info.level);
        if (st.ok()) out.push_back(ls->info);
    }
    return out;
}

bool TileReader::hasLevel(uint32_t level) const {
    return impl_->findLevel(level) != nullptr;
}

Result<LevelInfo> TileReader::levelInfo(uint32_t level) const {
    LevelState* ls = nullptr;
    Status st = impl_->ensureLevel(ls, level);
    if (!st.ok()) return st;
    return ls->info;
}

Result<Tile> TileReader::readTile(uint32_t level, uint32_t x, uint32_t y) {
    return impl_->readTile(level, x, y);
}

RegionResult TileReader::readRegion(const Region& region) {
    return impl_->readRegion(region);
}

Status TileReader::forEachTile(const Region& region, const TileVisitor& visit,
                               const ErrorVisitor& onError) {
    return impl_->forEachTile(region, visit, onError);
}

Status TileReader::forEachLevelTile(uint32_t level, const TileVisitor& visit,
                                    const ErrorVisitor& onError) {
    LevelState* ls = nullptr;
    Status st = impl_->ensureLevel(ls, level);
    if (!st.ok()) {
        if (onError) onError({{level, 0, 0}, st.code, st.message});
        return st;
    }
    Region r{level, 0, 0, ls->info.width ? ls->info.width - 1 : 0,
             ls->info.height ? ls->info.height - 1 : 0};
    return impl_->forEachTile(r, visit, onError);
}

std::vector<std::string> TileReader::metadataNames() const {
    std::vector<std::string> out;
    for (const auto& m : impl_->metadata) out.push_back(m.name);
    return out;
}

Result<std::vector<uint8_t>> TileReader::getMetadata(const std::string& name) const {
    for (const auto& m : impl_->metadata)
        if (m.name == name) return m.value;
    return Status(StatusCode::NotFound, "metadata not found: " + name);
}

VerifyReport TileReader::verifyAll() { return impl_->verifyAll(); }

const std::vector<ChunkLocation>& TileReader::chunks() const { return impl_->rootChunks; }
bool TileReader::salvaged() const { return impl_->salvaged; }

Result<TileReader::TileLocation> TileReader::locateTile(uint32_t level, uint32_t x, uint32_t y) {
    LevelState* ls = nullptr;
    Status st = impl_->ensureLevel(ls, level);
    if (!st.ok()) return st;
    const auto* en = impl_->findEntry(*ls, x, y);
    if (!en) return Status(StatusCode::NotFound, "tile missing");
    return TileLocation{en->offset, en->length, en->dataCrc, true};
}

Result<ChunkLocation> TileReader::levelIndexLocation(uint32_t level) {
    auto* ls = impl_->findLevel(level);
    if (!ls) return Status(StatusCode::NotFound, "no such level");
    return ls->indexChunk;
}

Result<std::vector<uint8_t>> TileReader::readRawChunk(const ChunkLocation& loc) {
    std::vector<uint8_t> raw;
    Status st = impl_->readRawChunk(loc, raw);
    if (!st.ok()) return st;
    return raw;
}

} // namespace tilestore
