// SPDX-License-Identifier: MIT
// SIF: Scientific Image Format —— 无损位图 / 多通道科学栅格图像二进制编解码
// 纯 C++17 标准库实现，无任何外部依赖。
//
// 设计要点（详见 README.md）：
//   魔数 + 类型化分块(IHDR/PLTE/META/EXTC/IDAT/IEND)，每块带 CRC32；
//   多色深(1/2/4/8/16 bit)、灰度/真彩/调色板三种颜色类型；
//   三种行预测滤波(NONE/SUB/UP/PAETH)、两种压缩模式(NONE/RLE)、分块校验；
//   解码端全程边界检查、整数溢出检查、资源熔断（像素数/字节数/块数/嵌套深度/时间）。
#ifndef SIF_SIF_HPP
#define SIF_SIF_HPP

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace sif {

// ----------------------------- 枚举定义 -----------------------------

// 颜色类型。
enum class ColorType : uint8_t {
    Grayscale = 0, // 单通道灰度（科学栅格可带多通道，见 channels）
    RGB       = 1, // 真彩色（channels 固定 3）
    Palette   = 2, // 调色板索引图像（像素存索引，真彩值在 PLTE 中）
};

// 行预测滤波器（PNG 风格，字节域无损可逆）。
enum class Filter : uint8_t {
    None  = 0, // 不滤波
    Sub   = 1, // 左邻预测:   cur = raw - left
    Up    = 2, // 上邻预测:   cur = raw - above
    Paeth = 3, // Paeth 预测: cur = raw - paeth(left, above, upperLeft)
};

// 像素数据压缩方式。
enum class Compression : uint8_t {
    None = 0, // 原始滤波后字节直接存储
    RLE  = 1, // 包式游程编码（严格按扫描行边界解码，越界即报错）
};

// 解码 / 编码结果状态码。任何畸形输入都必须返回错误码而非崩溃。
enum class Status : int {
    Ok = 0,
    InvalidMagic,        // 魔数错误
    TruncatedChunk,      // 分块被截断（长度字段/载荷/CRC 不完整）
    BadChecksum,         // CRC32 校验失败
    BadChunkOrder,       // 分块顺序非法（如 IDAT 后出现 PLTE）
    DuplicateChunk,      // 关键分块重复
    IllegalChunk,        // 不认识的关键分块 / 非法分块类型
    BadHeader,           // IHDR 字段非法（色深/通道/滤波/压缩组合等）
    DimensionsOutOfRange,// 宽高为 0 或超过限制
    PixelCountOverflow,  // width*height*stride 整数溢出
    BadPalette,          // 调色板缺失 / 条目数非法 / 条目字节不足
    PaletteIndexOOB,     // 调色板索引越界
    BadFilterType,       // 遇到未知滤波类型字节
    RleOverrun,          // 游程解码冲出当前扫描行末尾
    RleUnderrun,         // 游程数据在扫描行填满前耗尽（压缩块截断）
    BlockTruncated,      // IDAT 块长度/行数与声明不符
    MetadataTooLarge,    // 元信息扩展块超过熔断阈值
    TooManyChunks,       // 分块数量超过熔断阈值（含 EXTC 嵌套内部分块）
    NestingTooDeep,      // EXTC 嵌套深度超过熔断阈值
    AllocLimitExceeded,  // 解码像素总字节数超过熔断阈值
    Timeout,             // 解码耗时超过熔断时限
    BadInput,            // 其他输入校验失败
    EncodeError,         // 编码侧参数错误
    IoError,             // 内存读写内部错误（理论上不可达）
};

// 返回状态码的可读描述。
const char* statusMessage(Status s) noexcept;

// ----------------------------- 数据结构 -----------------------------

// 一条元信息（键值均为原始字节，允许二进制值；同名键允许重复）。
struct Metadata {
    std::string key;
    std::vector<uint8_t> value;
};

// 解码后的图像 / 待编码的图像。
// 像素布局：自上而下逐扫描行，行内从左到右，每像素 channels 个采样，
// 每个采样 ceil(bitDepth/8) 字节（小端序）；亚字节色深(1/2/4)按高位在前打包，
// 每行字节数 = ceil(width * channels * bitDepth / 8)，行尾不足一字节补 0。
struct Image {
    uint32_t width  = 0;
    uint32_t height = 0;
    uint8_t  bitDepth = 8;                 // 每采样位数: 1,2,4,8,16
    uint8_t  channels = 1;                 // 灰度: 1..16; RGB: 3; 调色板: 1
    ColorType colorType = ColorType::Grayscale;

    std::vector<uint8_t> pixels;           // 打包后的像素字节
    std::vector<uint8_t> palette;          // 调色板条目，每条 entrySize 字节
    uint8_t  paletteEntrySize = 3;         // PLTE 每条目字节数（RGB=3 或 RGBA=4）
    uint32_t paletteCount = 0;             // 调色板条目数
    std::vector<Metadata> metadata;        // 元信息（含 EXTC 嵌套中解出的）

    // 每行打包字节数；参数非法时返回 false。
    bool rowStride(uint64_t& out) const noexcept;
    // 整图像素总字节数；溢出时返回 false。
    bool totalSize(uint64_t& out) const noexcept;
};

// 编码选项。
struct EncodeOptions {
    Filter filter = Filter::Paeth;
    Compression compression = Compression::RLE;
    uint32_t rowsPerBlock = 64; // 每个 IDAT 块包含的扫描行数（最后一块可更少）
    // 自动选择每行最优滤波器（逐行尝试四种滤波取最小估计长度），覆盖 filter。
    bool adaptiveFilter = true;
};

// 解码熔断限制。所有阈值均有保守默认值，畸形文件无法绕过。
struct DecodeLimits {
    uint64_t maxPixels      = 256ULL * 1024ULL * 1024ULL; // 最大像素数 width*height
    uint64_t maxDecodedBytes = 768ULL * 1024ULL * 1024ULL; // 最大像素总字节
    uint64_t maxChunks       = 1ULL << 20;   // 全部分块数（含 EXTC 内部，递归共享预算）
    uint64_t maxMetadataBytes = 64ULL * 1024ULL * 1024ULL;
    uint32_t maxNestingDepth  = 16;          // EXTC 最大嵌套深度
    uint32_t maxExtChunks     = 4096;        // 元信息/扩展块总数
    uint32_t maxPaletteEntries = 1U << 16;
    uint64_t maxPaletteBytes  = 64ULL * 1024ULL * 1024ULL;
    uint64_t timeBudgetMs     = 5000;        // 墙钟时间熔断（0 表示不检查时间）
};

struct Result {
    Status status = Status::Ok;
    std::string detail; // 出错时的人类可读诊断（不影响控制流）

    bool ok() const noexcept { return status == Status::Ok; }
    explicit operator bool() const noexcept { return ok(); }
};

// ----------------------------- 主接口 -----------------------------

// 编码：image + opts -> out（完整 SIF 字节流）。
Result encode(const Image& image, const EncodeOptions& opts,
              std::vector<uint8_t>& out);

// 解码：输入字节流 -> image。任何畸形都通过返回值报告，不抛异常、不崩溃。
Result decode(const uint8_t* data, size_t size, Image& image,
              const DecodeLimits& limits = DecodeLimits{});

// 便捷重载。
inline Result decode(const std::vector<uint8_t>& data, Image& image,
                     const DecodeLimits& limits = DecodeLimits{}) {
    return decode(data.data(), data.size(), image, limits);
}

// 将调色板索引图像展开为真彩图像（RGB 或 RGBA，取决于 paletteEntrySize）。
// 非调色板图像返回 BadInput。
Result expandPalette(const Image& indexed, Image& rgb);

// ----------------------------- 分块标签（测试/工具用） -----------------------------

constexpr uint32_t kTagIHDR = 0x49484452u; // 'IHDR'
constexpr uint32_t kTagPLTE = 0x504C5445u; // 'PLTE'
constexpr uint32_t kTagMETA = 0x4D455441u; // 'META'
constexpr uint32_t kTagEXTC = 0x45585443u; // 'EXTC'（嵌套扩展容器）
constexpr uint32_t kTagIDAT = 0x49444154u; // 'IDAT'
constexpr uint32_t kTagIEND = 0x49454E44u; // 'IEND'

} // namespace sif

#endif // SIF_SIF_HPP
