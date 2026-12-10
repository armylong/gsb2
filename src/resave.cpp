#include "tilestore/tilestore.h"

#include "format.h"

namespace tilestore {

using namespace format;

Result<ResaveReport> resaveFile(const std::string& srcPath, const std::string& dstPath,
                                const OpenOptions& readerOpts) {
    auto opened = TileReader::open(srcPath, readerOpts);
    if (!opened.ok()) return opened.status();
    TileReader& reader = *opened.value();

    auto created = TileWriter::create(dstPath);
    if (!created.ok()) return created.status();
    TileWriter& writer = *created.value();

    ResaveReport report;
    auto levels = reader.levels();
    for (const auto& info : levels) {
        Status st = writer.defineLevel(info.level, info.width, info.height,
                                       info.pixelFormat);
        if (!st.ok()) return st;
    }

    // 按层级流式读取再写入；坏瓦片计入 skippedErrors 并跳过，其余内容照常转存。
    for (const auto& info : levels) {
        Region whole{info.level, 0, 0,
                     info.width ? info.width - 1 : 0,
                     info.height ? info.height - 1 : 0};
        bool writeFailed = false;
        Status st = reader.forEachTile(
            whole,
            [&](const Tile& t) {
                Status ps = writer.putTile(t);
                if (!ps.ok()) {
                    report.skippedErrors.push_back(
                        {t.coord, ps.code, "resave write failure: " + ps.message});
                    writeFailed = true;
                    return false;
                }
                ++report.tilesWritten;
                return true;
            },
            [&](const TileError& e) { report.skippedErrors.push_back(e); });
        if (!st.ok()) return st;
        if (writeFailed)
            return Status(StatusCode::IoError, "resave aborted on writer error");
    }

    // 元数据语义转存。
    for (const auto& name : reader.metadataNames()) {
        auto val = reader.getMetadata(name);
        if (val.ok()) writer.putMetadata(name, val.value());
    }

    // 未知类型 chunk 逐字节搬运（旧版保留自己不识别的说明）。
    for (const auto& loc : reader.chunks()) {
        if (loc.type == CHUNK_TILE || loc.type == CHUNK_LEVEL_INDEX ||
            loc.type == CHUNK_METADATA || loc.type == CHUNK_ROOT)
            continue;
        auto raw = reader.readRawChunk(loc);
        if (!raw.ok()) {
            report.skippedErrors.push_back(
                {{}, raw.status().code,
                 "unknown chunk unreadable at offset " + std::to_string(loc.offset)});
            continue;
        }
        // 剥掉信封，只把载荷交给 writer（writer 重新生成等价信封，CRC 不变）。
        if (raw.value().size() < CHUNK_ENVELOPE_SIZE) continue;
        std::vector<uint8_t> payload(raw.value().begin() + CHUNK_ENVELOPE_SIZE,
                                     raw.value().end());
        Status st = writer.putUnknownChunk(loc.type, payload);
        if (!st.ok()) return st;
        ++report.unknownChunksPreserved;
    }

    Status st = writer.finalize();
    if (!st.ok()) return st;
    return report;
}

} // namespace tilestore
