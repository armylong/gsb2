// tilestore.h — GTIL 本地瓦片文件读写器（C++17，仅依赖 POSIX + 标准库）
//
// 设计保证见 docs/FORMAT.md。要点：
//  - 每个瓦片与目录项自带 (level,x,y) 与 CRC32，坐标/校验不符按损坏报告，
//    绝不静默返回其他层级的像素；
//  - 未知类型 chunk 与未来元数据可原样跳过、原样转存；
//  - 层级目录惰性加载，整层读取为流式接口，随机取几块不读整层数据。
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace tilestore {

// ---------- 基础类型 ----------

enum class PixelFormat : uint32_t {
    Unknown = 0,
    Rgba8 = 1,   // 每像素 4 字节，width*height*4
    Gray8 = 2,   // 每像素 1 字节，width*height
};

enum class StatusCode {
    Ok = 0,
    NotFound,        // 目标瓦片/层级不存在（缺块属正常结果，不算损坏）
    Corruption,      // CRC、坐标或结构校验失败（err 带坐标）
    Truncated,       // 文件在 chunk 中途结束
    Unsupported,     // 文件或字段版本不被本构建支持
    IoError,
    InvalidArgument,
    DuplicateTile,   // 写入时同一 (level,x,y) 重复
    OutOfDomain,     // 写入坐标超出层级格网
};

struct Status {
    StatusCode code = StatusCode::Ok;
    std::string message;

    Status() = default;
    Status(StatusCode c, std::string msg) : code(c), message(std::move(msg)) {}
    static Status success() { return {}; }
    static Status make(StatusCode c, std::string msg) { return Status(c, std::move(msg)); }
    bool ok() const { return code == StatusCode::Ok; }
    explicit operator bool() const { return ok(); }
};

template <typename T>
class Result {
public:
    Result(T value) : status_(Status::success()), value_(std::move(value)) {}
    Result(Status err) : status_(std::move(err)) {}
    bool ok() const { return status_.ok(); }
    explicit operator bool() const { return ok(); }
    const Status& status() const { return status_; }
    const T& value() const { return value_; }
    T& value() { return value_; }
    const T& operator*() const { return value_; }
    T& operator*() { return value_; }
    const T* operator->() const { return &value_; }

private:
    Status status_;
    T value_{};
};

struct TileCoord {
    uint32_t level = 0;
    uint32_t x = 0;
    uint32_t y = 0;
    bool operator==(const TileCoord& o) const {
        return level == o.level && x == o.x && y == o.y;
    }
    bool operator<(const TileCoord& o) const {
        if (level != o.level) return level < o.level;
        if (x != o.x) return x < o.x;
        return y < o.y;
    }
};

// 一块瓦片。data 为不透明像素字节，往返保持逐字节一致。
struct Tile {
    TileCoord coord;
    PixelFormat pixelFormat = PixelFormat::Unknown;
    uint32_t width = 0;
    uint32_t height = 0;
    std::vector<uint8_t> data;
};

struct Region {
    uint32_t level = 0;
    uint32_t x0 = 0, y0 = 0;   // 含
    uint32_t x1 = 0, y1 = 0;   // 含；调用方保证 x0<=x1, y0<=y1
};

// 层级格网信息。层级可以不连续（缺少中间层）。
struct LevelInfo {
    uint32_t level = 0;
    uint32_t width = 0;        // x 方向格网数
    uint32_t height = 0;       // y 方向格网数
    PixelFormat pixelFormat = PixelFormat::Unknown;
    uint64_t tileCount = 0;    // 实际存在的瓦片数（缺块不计）
};

// 瓦片层面的错误，带精确坐标。
struct TileError {
    TileCoord coord;
    StatusCode code = StatusCode::Corruption;
    std::string message;
};

struct RegionResult {
    std::vector<Tile> tiles;       // 成功读到的瓦片（含缺块？否：缺块不出现）
    std::vector<TileCoord> missing; // 格网内但文件中不存在的坐标
    std::vector<TileError> errors;  // 存在但内容损坏的坐标
};

struct VerifyReport {
    std::vector<LevelInfo> levels;
    std::vector<TileError> errors;     // 所有可定位的损坏
    bool salvaged = false;             // 根目录失效后经全文件扫描恢复
    std::vector<std::string> warnings;
};

// 根目录登记的 chunk 定位信息（测试与转存用）。
struct ChunkLocation {
    uint32_t type = 0;
    uint64_t offset = 0;
    uint64_t length = 0;   // 含 24 字节信封
    uint32_t crc = 0;
};

// ---------- 读取器 ----------

struct OpenOptions {
    // 兼容版本号：以某旧版本视角打开新版文件。
    // 未知类型 chunk 与该版本之后追加的字段被忽略，但可原样转存。
    int compatibleMajorVersion = 2;
};

class TileReader {
public:
    TileReader();
    ~TileReader();
    TileReader(const TileReader&) = delete;
    TileReader& operator=(const TileReader&) = delete;

    static Result<std::unique_ptr<TileReader>> open(const std::string& path,
                                                    const OpenOptions& opts = {});

    // 层级列表按 level 升序；层级编号可稀疏。
    std::vector<LevelInfo> levels() const;
    bool hasLevel(uint32_t level) const;

    // 层级信息（不存在返回 NotFound）。
    Result<LevelInfo> levelInfo(uint32_t level) const;

    // 单块读取。缺块 -> NotFound；损坏 -> Corruption/Truncated（status 消息含坐标）。
    Result<Tile> readTile(uint32_t level, uint32_t x, uint32_t y);

    // 读取一个矩形区域（端点均含，自动裁到格网边界）。
    // 缺块进 missing，损坏进 errors，绝不因单点失败中断整区读取。
    RegionResult readRegion(const Region& region);

    // 流式整层（或矩形）读取：每读到一块瓦片回调一次，内部只复用一块缓冲。
    // 回调返回 false 可提前停止。缺块不回调，损坏通过 onError 报告。
    using TileVisitor = std::function<bool(const Tile&)>;
    using ErrorVisitor = std::function<void(const TileError&)>;
    Status forEachTile(const Region& region, const TileVisitor& visit,
                       const ErrorVisitor& onError = {});
    Status forEachLevelTile(uint32_t level, const TileVisitor& visit,
                            const ErrorVisitor& onError = {});

    // 命名说明。未知类型的说明不在此出现，但会被转存保留。
    std::vector<std::string> metadataNames() const;
    Result<std::vector<uint8_t>> getMetadata(const std::string& name) const;

    // 全文件校验：扫描所有层级目录与瓦片，报告每个可定位的损坏，不中断。
    VerifyReport verifyAll();

    // 根目录登记的全部 chunk（含未知类型），转存与测试用。
    const std::vector<ChunkLocation>& chunks() const;
    bool salvaged() const;

    // 某瓦片 chunk 的物理定位（不存在返回 NotFound；目录项损坏仍可返回偏移）。
    struct TileLocation {
        uint64_t offset;
        uint64_t length;
        uint32_t crc;
        bool present;
    };
    Result<TileLocation> locateTile(uint32_t level, uint32_t x, uint32_t y);

    // 层级目录 chunk 的物理定位（损坏注入测试用）。
    Result<ChunkLocation> levelIndexLocation(uint32_t level);

    // 按根目录登记的定位信息原样读取整个 chunk（含 24 字节信封）。
    // 转存未知类型 chunk 时使用，保证不识别的说明逐字节保留。
    Result<std::vector<uint8_t>> readRawChunk(const ChunkLocation& loc);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

// ---------- 写入器 ----------

// 瓦片可按任意顺序、跨层级交错写入；同一 (level,x,y) 不允许重复。
// 析构前未 finalize() 的文件保持临时名，不会产生半截正式文件。
class TileWriter {
public:
    static Result<std::unique_ptr<TileWriter>> create(const std::string& path);
    ~TileWriter();
    TileWriter(const TileWriter&) = delete;
    TileWriter& operator=(const TileWriter&) = delete;

    // 定义层级。level 编号可任意、可不连续；width/height 为格网尺寸。
    Status defineLevel(uint32_t level, uint32_t width, uint32_t height,
                       PixelFormat pixelFormat);

    // 写入瓦片。坐标必须落在已定义层级的格网内，重复写入返回 DuplicateTile。
    // pixelFormat 与层级默认值不同时返回 InvalidArgument。
    Status putTile(const Tile& tile);

    // 命名说明（值按不透明字节保存）。
    Status putMetadata(const std::string& name, const std::vector<uint8_t>& value);

    // 登记一块自定义 chunk（未来版本的“说明”）。载荷由调用方拥有，
    // 转存时库使用此接口把未知 chunk 原样写回。type 必须 >=5。
    Status putUnknownChunk(uint32_t type, const std::vector<uint8_t>& payload);

    // 生成层级目录、根目录并原子替换为正式文件。finalize 后写入器失效。
    Status finalize();

private:
    TileWriter();
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

// ---------- 转存 ----------

// 以兼容模式打开 reader，再把其全部内容重写到 dstPath：
// 已知层级/瓦片/元数据语义保留，未知类型 chunk 逐字节搬运，
// 因此旧版本转存新版本文件时不会丢失它不认识的说明。
// 若 reader 处于 salvaged 状态，已损坏的瓦片按 errors 报告并跳过，
// 其余可读内容照常转存。
struct ResaveReport {
    uint64_t tilesWritten = 0;
    uint64_t unknownChunksPreserved = 0;
    std::vector<TileError> skippedErrors;
};
Result<ResaveReport> resaveFile(const std::string& srcPath,
                                const std::string& dstPath,
                                const OpenOptions& readerOpts = {});

// ---------- CRC32（IEEE 802.3，与 zlib 兼容） ----------
uint32_t crc32(const uint8_t* data, size_t length, uint32_t seed = 0);

} // namespace tilestore
