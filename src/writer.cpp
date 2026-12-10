#include "tilestore/tilestore.h"

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <set>
#include <sys/stat.h>
#include <unistd.h>

#include "encoding.h"
#include "format.h"

namespace tilestore {

using namespace encoding;
using namespace format;

namespace {

Status pwriteAll(int fd, const uint8_t* p, size_t n, uint64_t off, const std::string& path) {
    size_t done = 0;
    while (done < n) {
        ssize_t w = ::pwrite(fd, p + done, n - done,
                             static_cast<off_t>(off + done));
        if (w > 0) {
            done += size_t(w);
        } else if (w < 0 && errno == EINTR) {
            continue;
        } else {
            return Status(StatusCode::IoError,
                          std::string("write ") + path + ": " + std::strerror(errno));
        }
    }
    return Status::success();
}

uint32_t pixelFormatValue(PixelFormat f) {
    switch (f) {
        case PixelFormat::Rgba8: return PIX_RGBA8;
        case PixelFormat::Gray8: return PIX_GRAY8;
        default: return 0;
    }
}

std::vector<uint8_t> makeEnvelope(uint32_t type, const std::vector<uint8_t>& payload) {
    std::vector<uint8_t> env(CHUNK_ENVELOPE_SIZE);
    putU32(env, 0, CHUNK_SYNC);
    putU32(env, 4, type);
    putU32(env, 8, 0);
    putU64(env, 12, payload.size());
    putU32(env, 20, crc32(payload.data(), payload.size()));
    return env;
}

} // namespace

struct TileWriter::Impl {
    std::string finalPath;
    std::string tmpPath;
    int fd = -1;
    bool finalized = false;

    struct LevelDef {
        uint32_t level, width, height;
        PixelFormat pixelFormat;
    };
    std::vector<LevelDef> levelDefs; // 按 define 顺序

    struct StoredEntry {
        uint32_t level, x, y;
        uint64_t offset, length;
        uint32_t dataCrc;
    };
    std::vector<StoredEntry> entries; // 瓦片到达顺序
    std::set<TileCoord> usedCoords;

    struct MetaDef {
        std::string name;
        std::vector<uint8_t> value;
    };
    std::vector<MetaDef> metas;
    std::set<std::string> metaNames;

    struct UnknownDef {
        uint32_t type;
        std::vector<uint8_t> payload;
    };
    std::vector<UnknownDef> unknowns;

    uint64_t cursor = HEADER_SIZE;

    ~Impl() {
        if (fd >= 0) ::close(fd);
        if (!finalized && !tmpPath.empty()) ::unlink(tmpPath.c_str());
    }

    LevelDef* findLevel(uint32_t level) {
        for (auto& d : levelDefs)
            if (d.level == level) return &d;
        return nullptr;
    }

    Status writeChunk(uint32_t type, const std::vector<uint8_t>& payload,
                      uint64_t& offsetOut, uint64_t& lengthOut) {
        auto env = makeEnvelope(type, payload);
        offsetOut = cursor;
        lengthOut = env.size() + payload.size();
        Status st = pwriteAll(fd, env.data(), env.size(), cursor, tmpPath);
        if (!st.ok()) return st;
        if (!payload.empty()) {
            st = pwriteAll(fd, payload.data(), payload.size(),
                           cursor + env.size(), tmpPath);
            if (!st.ok()) return st;
        }
        cursor += lengthOut;
        return Status::success();
    }

    Status putTile(const Tile& t) {
        LevelDef* def = findLevel(t.coord.level);
        if (!def)
            return Status(StatusCode::InvalidArgument,
                          "level not defined: " + std::to_string(t.coord.level));
        if (t.coord.x >= def->width || t.coord.y >= def->height)
            return Status(StatusCode::OutOfDomain,
                          coordMsgStatic("tile coordinate outside level grid",
                                         t.coord.level, t.coord.x, t.coord.y));
        if (t.pixelFormat != def->pixelFormat)
            return Status(StatusCode::InvalidArgument,
                          "tile pixel format differs from level default");
        uint32_t pfv = pixelFormatValue(t.pixelFormat);
        if (pfv == 0)
            return Status(StatusCode::InvalidArgument, "unknown pixel format");
        uint64_t expectLen = t.pixelFormat == PixelFormat::Rgba8
                                 ? uint64_t(t.width) * t.height * 4
                                 : uint64_t(t.width) * t.height;
        if (t.data.size() != expectLen)
            return Status(StatusCode::InvalidArgument,
                          "pixel byte length disagrees with width/height/format");
        if (t.width == 0 || t.height == 0)
            return Status(StatusCode::InvalidArgument, "zero-sized tile");
        if (!usedCoords.insert(t.coord).second)
            return Status(StatusCode::DuplicateTile,
                          coordMsgStatic("duplicate tile write",
                                         t.coord.level, t.coord.x, t.coord.y));

        std::vector<uint8_t> payload(TILE_HEADER_SIZE);
        putU32(payload, 0, t.coord.level);
        putU32(payload, 4, t.coord.x);
        putU32(payload, 8, t.coord.y);
        putU32(payload, 12, pfv);
        putU32(payload, 16, t.width);
        putU32(payload, 20, t.height);
        putU32(payload, 24, uint32_t(t.data.size()));
        appendBytes(payload, t.data.data(), t.data.size());

        uint64_t off, len;
        Status st = writeChunk(CHUNK_TILE, payload, off, len);
        if (!st.ok()) return st;
        entries.push_back({t.coord.level, t.coord.x, t.coord.y, off, len,
                           crc32(payload.data(), payload.size())});
        return Status::success();
    }

    static std::string coordMsgStatic(const char* what, uint32_t l, uint32_t x, uint32_t y) {
        char buf[160];
        std::snprintf(buf, sizeof(buf), "%s (level=%u x=%u y=%u)", what, l, x, y);
        return buf;
    }

    Status finalize() {
        if (finalized)
            return Status(StatusCode::IoError, "writer already finalized");

        // 1) 每层级一个 LEVEL_INDEX，条目按 (x,y) 排序。
        std::vector<std::pair<LevelDef, ChunkLocation>> indexChunks;
        uint64_t dataRegionEnd = cursor;
        for (const auto& def : levelDefs) {
            std::vector<const StoredEntry*> mine;
            for (const auto& e : entries)
                if (e.level == def.level) mine.push_back(&e);
            std::sort(mine.begin(), mine.end(),
                      [](const StoredEntry* a, const StoredEntry* b) {
                          if (a->x != b->x) return a->x < b->x;
                          return a->y < b->y;
                      });
            std::vector<uint8_t> payload(INDEX_HEADER_SIZE);
            putU32(payload, 0, def.level);
            putU32(payload, 4, def.width);
            putU32(payload, 8, def.height);
            putU32(payload, 12, pixelFormatValue(def.pixelFormat));
            putU32(payload, 16, uint32_t(mine.size()));
            for (const auto* e : mine) {
                size_t base = payload.size();
                payload.resize(base + INDEX_ENTRY_SIZE, 0);
                putU32(payload, base, e->x);
                putU32(payload, base + 4, e->y);
                putU64(payload, base + 8, e->offset);
                putU64(payload, base + 16, e->length);
                putU32(payload, base + 24, e->dataCrc);
                putU32(payload, base + 28, crc32(payload.data() + base, 28));
            }
            uint64_t off, len;
            Status st = writeChunk(CHUNK_LEVEL_INDEX, payload, off, len);
            if (!st.ok()) return st;
            ChunkLocation loc{CHUNK_LEVEL_INDEX, off, len,
                              crc32(payload.data(), payload.size())};
            indexChunks.push_back({def, loc});
        }

        // 2) METADATA chunk。
        std::vector<ChunkLocation> metaLocs;
        for (const auto& m : metas) {
            std::vector<uint8_t> payload;
            appendU32(payload, uint32_t(m.name.size()));
            appendString(payload, m.name);
            appendU32(payload, uint32_t(m.value.size()));
            appendBytes(payload, m.value.data(), m.value.size());
            uint64_t off, len;
            Status st = writeChunk(CHUNK_METADATA, payload, off, len);
            if (!st.ok()) return st;
            metaLocs.push_back({CHUNK_METADATA, off, len,
                                crc32(payload.data(), payload.size())});
        }

        // 3) 未知类型 chunk（原样载荷，信封重新生成但 CRC 不变）。
        std::vector<ChunkLocation> unknownLocs;
        for (const auto& u : unknowns) {
            uint64_t off, len;
            Status st = writeChunk(u.type, u.payload, off, len);
            if (!st.ok()) return st;
            unknownLocs.push_back({u.type, off, len,
                                   crc32(u.payload.data(), u.payload.size())});
        }

        // 4) ROOT 载荷（先写备份，再写主副本；两者内容相同）。
        auto buildRoot = [&](uint64_t copyOffset) {
            std::vector<uint8_t> root;
            appendU32(root, VERSION_MAJOR);       // formatVersion
            appendU32(root, 0);                   // flags
            appendU32(root, uint32_t(indexChunks.size()));
            for (const auto& ic : indexChunks) {
                const auto& loc = ic.second;
                appendU32(root, ic.first.level);
                appendU64(root, loc.offset);
                appendU64(root, loc.length);
                appendU32(root, loc.crc);
            }
            appendU32(root, uint32_t(metaLocs.size()));
            for (const auto& loc : metaLocs) {
                appendU64(root, loc.offset);
                appendU64(root, loc.length);
                appendU32(root, loc.crc);
            }
            appendU32(root, uint32_t(unknownLocs.size()));
            for (const auto& loc : unknownLocs) {
                appendU64(root, loc.offset);
                appendU64(root, loc.length);
                appendU32(root, loc.crc);
                appendU32(root, loc.type);
            }
            appendU64(root, copyOffset);
            appendU64(root, dataRegionEnd);
            return root;
        };

        std::vector<uint8_t> rootPayload = buildRoot(0);
        uint64_t backupOff = cursor;
        {
            uint64_t off, len;
            Status st = writeChunk(CHUNK_ROOT, rootPayload, off, len);
            if (!st.ok()) return st;
        }
        // 主副本载荷里登记备份偏移。
        rootPayload = buildRoot(backupOff);
        uint64_t rootOff, rootLen;
        Status st = writeChunk(CHUNK_ROOT, rootPayload, rootOff, rootLen);
        if (!st.ok()) return st;
        uint32_t rootCrc = crc32(rootPayload.data(), rootPayload.size());

        // 5) 文件头（最后写，带双根定位与自身 CRC）。
        uint8_t hdr[HEADER_SIZE] = {};
        hdr[0] = uint8_t(FILE_MAGIC);
        hdr[1] = uint8_t(FILE_MAGIC >> 8);
        hdr[2] = uint8_t(FILE_MAGIC >> 16);
        hdr[3] = uint8_t(FILE_MAGIC >> 24);
        hdr[4] = uint8_t(VERSION_MAJOR);
        hdr[5] = uint8_t(VERSION_MAJOR >> 8);
        hdr[6] = uint8_t(VERSION_MINOR);
        hdr[7] = uint8_t(VERSION_MINOR >> 8);
        hdr[8] = uint8_t(HEADER_SIZE);
        hdr[9] = uint8_t(HEADER_SIZE >> 8);
        for (int i = 0; i < 8; ++i) hdr[12 + i] = uint8_t(rootOff >> (8 * i));
        for (int i = 0; i < 8; ++i) hdr[20 + i] = uint8_t(rootLen >> (8 * i));
        for (int i = 0; i < 4; ++i) hdr[28 + i] = uint8_t(rootCrc >> (8 * i));
        uint32_t hcrc = crc32(hdr, HEADER_SIZE - 4);
        for (int i = 0; i < 4; ++i) hdr[60 + i] = uint8_t(hcrc >> (8 * i));
        st = pwriteAll(fd, hdr, HEADER_SIZE, 0, tmpPath);
        if (!st.ok()) return st;
        if (::fsync(fd) != 0)
            return Status(StatusCode::IoError,
                          std::string("fsync: ") + std::strerror(errno));
        ::close(fd);
        fd = -1;
        if (::rename(tmpPath.c_str(), finalPath.c_str()) != 0)
            return Status(StatusCode::IoError,
                          std::string("rename to ") + finalPath + ": " +
                          std::strerror(errno));
        finalized = true;
        tmpPath.clear();
        return Status::success();
    }
};

// ---------- 公开接口 ----------

TileWriter::TileWriter() : impl_(std::make_unique<Impl>()) {}
TileWriter::~TileWriter() = default;

Result<std::unique_ptr<TileWriter>> TileWriter::create(const std::string& path) {
    auto w = std::unique_ptr<TileWriter>(new TileWriter());
    auto& im = *w->impl_;
    im.finalPath = path;
    im.tmpPath = path + ".tmp." + std::to_string(::getpid());
    im.fd = ::open(im.tmpPath.c_str(), O_RDWR | O_CREAT | O_EXCL, 0644);
    if (im.fd < 0)
        return Status(StatusCode::IoError,
                      std::string("create ") + im.tmpPath + ": " + std::strerror(errno));
    // 占位文件头，避免文件在写入中途看起来有效。
    uint8_t zero[HEADER_SIZE] = {};
    Status st = pwriteAll(im.fd, zero, HEADER_SIZE, 0, im.tmpPath);
    if (!st.ok()) return st;
    return std::move(w);
}

Status TileWriter::defineLevel(uint32_t level, uint32_t width, uint32_t height,
                               PixelFormat pixelFormat) {
    if (width == 0 || height == 0)
        return Status(StatusCode::InvalidArgument, "level grid must be non-empty");
    if (pixelFormatValue(pixelFormat) == 0)
        return Status(StatusCode::InvalidArgument, "unknown pixel format");
    if (impl_->findLevel(level))
        return Status(StatusCode::InvalidArgument, "level already defined");
    impl_->levelDefs.push_back({level, width, height, pixelFormat});
    return Status::success();
}

Status TileWriter::putTile(const Tile& tile) { return impl_->putTile(tile); }

Status TileWriter::putMetadata(const std::string& name,
                               const std::vector<uint8_t>& value) {
    if (name.empty())
        return Status(StatusCode::InvalidArgument, "metadata name must be non-empty");
    if (!impl_->metaNames.insert(name).second)
        return Status(StatusCode::InvalidArgument, "metadata name already used: " + name);
    impl_->metas.push_back({name, value});
    return Status::success();
}

Status TileWriter::putUnknownChunk(uint32_t type, const std::vector<uint8_t>& payload) {
    if (type < CHUNK_UNKNOWN_MIN)
        return Status(StatusCode::InvalidArgument,
                      "unknown chunk type must be >= " +
                      std::to_string(CHUNK_UNKNOWN_MIN));
    impl_->unknowns.push_back({type, payload});
    return Status::success();
}

Status TileWriter::finalize() { return impl_->finalize(); }

} // namespace tilestore
