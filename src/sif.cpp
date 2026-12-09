// SPDX-License-Identifier: MIT
// SIF 编解码核心实现。所有外部输入均按不可信数据处理：
// 每次读取都做边界检查，每个乘法都做溢出检查，所有资源消耗都有熔断。
#include "sif/sif.hpp"
#include "sif/crc32.hpp"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <limits>
#include <new>

#if defined(__GNUC__) || defined(__clang__)
  #define SIF_HAS_BUILTIN_OVERFLOW 1
#else
  #define SIF_HAS_BUILTIN_OVERFLOW 0
#endif

namespace sif {

// ----------------------------- 小工具 -----------------------------

namespace {

constexpr size_t      kMagicSize = 9;
constexpr uint8_t     kMagic[kMagicSize] = {'S', 'I', 'F', 'I', 'M', 'G', '0', '1', '\n'};
constexpr size_t      kChunkCrcSize = 4;
constexpr uint8_t     kRleMaxRun = 128;      // 单个 RLE 包最大计数
constexpr uint32_t    kMaxRowsPerBlock = 65535u;

[[noreturn]] void unreachable() {
#if defined(__GNUC__) || defined(__clang__)
    __builtin_unreachable();
#else
    std::abort();
#endif
}

template <typename T>
bool mulOverflow(T a, T b, T& out) noexcept {
#if SIF_HAS_BUILTIN_OVERFLOW
    return __builtin_mul_overflow(a, b, &out);
#else
    if (a != 0 && b > std::numeric_limits<T>::max() / a) return true;
    out = a * b;
    return false;
#endif
}

template <typename T>
bool addOverflow(T a, T b, T& out) noexcept {
#if SIF_HAS_BUILTIN_OVERFLOW
    return __builtin_add_overflow(a, b, &out);
#else
    if (b > std::numeric_limits<T>::max() - a) return true;
    out = a + b;
    return false;
#endif
}

Result fail(Status s, std::string detail) { return Result{s, std::move(detail)}; }

// 边界检查型只读游标。任何越界读取都返回 false，绝不产生越界访问。
class Reader {
public:
    Reader(const uint8_t* data, size_t size) noexcept : p_(data), n_(size) {}

    size_t pos() const noexcept { return pos_; }
    size_t remaining() const noexcept { return n_ - pos_; }
    bool eof() const noexcept { return pos_ == n_; }
    bool seek(size_t p) noexcept {
        if (p > n_) return false;
        pos_ = p;
        return true;
    }

    bool u8(uint8_t& v) noexcept {
        if (pos_ + 1 > n_) return false;
        v = p_[pos_++];
        return true;
    }
    bool u16le(uint16_t& v) noexcept {
        if (pos_ + 2 > n_) return false;
        v = static_cast<uint16_t>(p_[pos_]) |
            static_cast<uint16_t>(static_cast<uint16_t>(p_[pos_ + 1]) << 8);
        pos_ += 2;
        return true;
    }
    bool u32le(uint32_t& v) noexcept {
        if (pos_ + 4 > n_) return false;
        v = static_cast<uint32_t>(p_[pos_]) |
            (static_cast<uint32_t>(p_[pos_ + 1]) << 8) |
            (static_cast<uint32_t>(p_[pos_ + 2]) << 16) |
            (static_cast<uint32_t>(p_[pos_ + 3]) << 24);
        pos_ += 4;
        return true;
    }
    bool u32be(uint32_t& v) noexcept {
        if (pos_ + 4 > n_) return false;
        v = (static_cast<uint32_t>(p_[pos_]) << 24) |
            (static_cast<uint32_t>(p_[pos_ + 1]) << 16) |
            (static_cast<uint32_t>(p_[pos_ + 2]) << 8) |
            static_cast<uint32_t>(p_[pos_ + 3]);
        pos_ += 4;
        return true;
    }
    bool bytes(size_t len, const uint8_t*& out) noexcept {
        if (len > n_ - pos_) return false;
        out = p_ + pos_;
        pos_ += len;
        return true;
    }
    bool skip(size_t len) noexcept {
        if (len > n_ - pos_) return false;
        pos_ += len;
        return true;
    }

private:
    const uint8_t* p_;
    size_t n_;
    size_t pos_ = 0;
};

// 增长型字节缓冲，全部使用小端序写入整数。
class Writer {
public:
    explicit Writer(size_t reserve = 0) { if (reserve) buf_.reserve(reserve); }

    void reserve(size_t n) { buf_.reserve(n); }
    size_t size() const noexcept { return buf_.size(); }

    void u8(uint8_t v) { buf_.push_back(v); }
    void u16le(uint16_t v) {
        buf_.push_back(static_cast<uint8_t>(v & 0xFFu));
        buf_.push_back(static_cast<uint8_t>((v >> 8) & 0xFFu));
    }
    void u32le(uint32_t v) {
        buf_.push_back(static_cast<uint8_t>(v & 0xFFu));
        buf_.push_back(static_cast<uint8_t>((v >> 8) & 0xFFu));
        buf_.push_back(static_cast<uint8_t>((v >> 16) & 0xFFu));
        buf_.push_back(static_cast<uint8_t>((v >> 24) & 0xFFu));
    }
    void u32be(uint32_t v) {
        buf_.push_back(static_cast<uint8_t>((v >> 24) & 0xFFu));
        buf_.push_back(static_cast<uint8_t>((v >> 16) & 0xFFu));
        buf_.push_back(static_cast<uint8_t>((v >> 8) & 0xFFu));
        buf_.push_back(static_cast<uint8_t>(v & 0xFFu));
    }
    void raw(const uint8_t* p, size_t n) {
        buf_.insert(buf_.end(), p, p + n);
    }
    void tag(uint32_t fourcc) { u32be(fourcc); }

    std::vector<uint8_t>& take() noexcept { return buf_; }
    const std::vector<uint8_t>& data() const noexcept { return buf_; }

private:
    std::vector<uint8_t> buf_;
};

// uint8 域的模 256 加减，显式截断，杜绝隐式提升相关的 UB 争议。
inline uint8_t add8(uint8_t a, uint8_t b) noexcept {
    return static_cast<uint8_t>(static_cast<unsigned>(a) + static_cast<unsigned>(b));
}
inline uint8_t sub8(uint8_t a, uint8_t b) noexcept {
    return static_cast<uint8_t>(static_cast<unsigned>(a) - static_cast<unsigned>(b));
}

// PNG Paeth 预测器（输入 0..255，全程 int 运算，无 UB）。
inline uint8_t paeth(int a, int b, int c) noexcept {
    int p = a + b - c;
    int pa = std::abs(p - a);
    int pb = std::abs(p - b);
    int pc = std::abs(p - c);
    if (pa <= pb && pa <= pc) return static_cast<uint8_t>(a);
    if (pb <= pc) return static_cast<uint8_t>(b);
    return static_cast<uint8_t>(c);
}

// ----------------------------- 图像几何 -----------------------------

bool validBitDepth(uint8_t bd) noexcept {
    return bd == 1 || bd == 2 || bd == 4 || bd == 8 || bd == 16;
}

} // namespace

bool Image::rowStride(uint64_t& out) const noexcept {
    if (!validBitDepth(bitDepth) || channels == 0) return false;
    // bitsPerPixel 最大 16*16=256，绝不会溢出 uint32。
    uint32_t bpp = 0u;
    if (mulOverflow<uint32_t>(channels, bitDepth, bpp)) return false;
    uint64_t totalBits = 0;
    if (mulOverflow<uint64_t>(static_cast<uint64_t>(width),
                              static_cast<uint64_t>(bpp), totalBits)) {
        return false;
    }
    out = (totalBits + 7u) / 8u;
    return true;
}

bool Image::totalSize(uint64_t& out) const noexcept {
    uint64_t stride = 0;
    if (!rowStride(stride)) return false;
    return !mulOverflow<uint64_t>(stride, static_cast<uint64_t>(height), out);
}

namespace {

// 滤波上下文中的“每像素字节数”；亚字节打包图像退化为 1（与 PNG 做法一致）。
uint32_t filterBpp(const Image& img) noexcept {
    if (img.bitDepth < 8) return 1;
    return static_cast<uint32_t>(img.channels) * (static_cast<uint32_t>(img.bitDepth) / 8u);
}

// ----------------------------- 头校验（编码/解码共用） -----------------------------

Status validateHeader(uint32_t width, uint32_t height, uint8_t bitDepth,
                      uint8_t channels, ColorType ct, Compression comp,
                      Filter filt, uint32_t rowsPerBlock) noexcept {
    if (width == 0 || height == 0) return Status::DimensionsOutOfRange;
    if (!validBitDepth(bitDepth)) return Status::BadHeader;
    if (channels == 0 || channels > 16) return Status::BadHeader;
    if (static_cast<uint8_t>(comp) > 1) return Status::BadHeader;
    if (static_cast<uint8_t>(filt) > 3) return Status::BadHeader;
    if (rowsPerBlock == 0 || rowsPerBlock > kMaxRowsPerBlock) return Status::BadHeader;

    switch (ct) {
    case ColorType::Grayscale:
        // 科学栅格：1..16 通道，任意支持色深。
        break;
    case ColorType::RGB:
        if (channels != 3) return Status::BadHeader;
        if (bitDepth != 8 && bitDepth != 16) return Status::BadHeader;
        break;
    case ColorType::Palette:
        if (channels != 1) return Status::BadHeader;
        break;
    default:
        return Status::BadHeader;
    }
    return Status::Ok;
}

// ----------------------------- 行预测滤波 / 反滤波 -----------------------------

void filterRow(Filter f, uint32_t bpp, const uint8_t* cur, const uint8_t* prev,
               uint8_t* out, size_t n) noexcept {
    switch (f) {
    case Filter::None:
        std::memcpy(out, cur, n);
        break;
    case Filter::Sub: {
        // 前 bpp 字节左邻视为 0，主循环无边界分支。
        size_t k = std::min<size_t>(bpp, n);
        for (size_t i = 0; i < k; ++i) out[i] = cur[i];
        for (size_t i = k; i < n; ++i) out[i] = sub8(cur[i], cur[i - bpp]);
        break;
    }
    case Filter::Up: {
        if (!prev) {
            std::memcpy(out, cur, n);
            break;
        }
        for (size_t i = 0; i < n; ++i) out[i] = sub8(cur[i], prev[i]);
        break;
    }
    case Filter::Paeth: {
        size_t k = std::min<size_t>(bpp, n);
        if (!prev) {
            for (size_t i = 0; i < k; ++i) out[i] = cur[i];
            for (size_t i = k; i < n; ++i)
                out[i] = sub8(cur[i], paeth(cur[i - bpp], 0, 0));
        } else {
            for (size_t i = 0; i < k; ++i)
                out[i] = sub8(cur[i], paeth(0, prev[i], 0));
            for (size_t i = k; i < n; ++i)
                out[i] = sub8(cur[i],
                              paeth(cur[i - bpp], prev[i], prev[i - bpp]));
        }
        break;
    }
    default:
        unreachable();
    }
}

// 反滤波直接写入目标行；prev 为上一*已还原*行（首行为 nullptr）。
void unfilterRow(Filter f, uint32_t bpp, const uint8_t* in, uint8_t* prev,
                 uint8_t* out, size_t n) noexcept {
    switch (f) {
    case Filter::None:
        std::memcpy(out, in, n);
        break;
    case Filter::Sub: {
        size_t k = std::min<size_t>(bpp, n);
        for (size_t i = 0; i < k; ++i) out[i] = in[i];
        for (size_t i = k; i < n; ++i) out[i] = add8(in[i], out[i - bpp]);
        break;
    }
    case Filter::Up: {
        if (!prev) {
            std::memcpy(out, in, n);
            break;
        }
        for (size_t i = 0; i < n; ++i) out[i] = add8(in[i], prev[i]);
        break;
    }
    case Filter::Paeth: {
        size_t k = std::min<size_t>(bpp, n);
        if (!prev) {
            for (size_t i = 0; i < k; ++i) out[i] = in[i];
            for (size_t i = k; i < n; ++i)
                out[i] = add8(in[i], paeth(out[i - bpp], 0, 0));
        } else {
            for (size_t i = 0; i < k; ++i)
                out[i] = add8(in[i], paeth(0, prev[i], 0));
            for (size_t i = k; i < n; ++i)
                out[i] = add8(in[i],
                              paeth(out[i - bpp], prev[i], prev[i - bpp]));
        }
        break;
    }
    default:
        unreachable();
    }
}

// 单遍滤波并同时累计字节和（RLE 友好性的廉价代价估计），避免额外扫描。
// 热循环无前导边界判断；代价在主循环内用宽累加器求和，无溢出风险（n < 2^64/255）。
uint64_t filterRowCost(Filter f, uint32_t bpp, const uint8_t* cur,
                       const uint8_t* prev, uint8_t* out, size_t n) noexcept {
    uint64_t cost = 0;
    auto sum = [&](size_t from) {
        for (size_t i = from; i < n; ++i) cost += out[i];
    };
    switch (f) {
    case Filter::None:
        std::memcpy(out, cur, n);
        sum(0);
        break;
    case Filter::Sub: {
        size_t k = std::min<size_t>(bpp, n);
        for (size_t i = 0; i < k; ++i) out[i] = cur[i];
        for (size_t i = k; i < n; ++i) out[i] = sub8(cur[i], cur[i - bpp]);
        sum(0);
        break;
    }
    case Filter::Up: {
        if (!prev) {
            std::memcpy(out, cur, n);
        } else {
            for (size_t i = 0; i < n; ++i) out[i] = sub8(cur[i], prev[i]);
        }
        sum(0);
        break;
    }
    case Filter::Paeth: {
        size_t k = std::min<size_t>(bpp, n);
        if (!prev) {
            for (size_t i = 0; i < k; ++i) out[i] = cur[i];
            for (size_t i = k; i < n; ++i)
                out[i] = sub8(cur[i], paeth(cur[i - bpp], 0, 0));
        } else {
            for (size_t i = 0; i < k; ++i)
                out[i] = sub8(cur[i], paeth(0, prev[i], 0));
            for (size_t i = k; i < n; ++i)
                out[i] = sub8(cur[i],
                              paeth(cur[i - bpp], prev[i], prev[i - bpp]));
        }
        sum(0);
        break;
    }
    default:
        unreachable();
    }
    return cost;
}

// 自适应选滤波器：4 个候选各单遍产出滤波字节+代价，最优结果直接留在 out。
Filter chooseBestFilter(uint32_t bpp, const uint8_t* cur, const uint8_t* prev,
                        size_t n, std::vector<uint8_t>& scratch,
                        std::vector<uint8_t>& out) {
    uint64_t bestCost = std::numeric_limits<uint64_t>::max();
    Filter best = Filter::None;
    for (uint8_t f = 0; f <= 3; ++f) {
        uint64_t cost =
            filterRowCost(static_cast<Filter>(f), bpp, cur, prev,
                          scratch.data(), n);
        if (cost < bestCost) {
            bestCost = cost;
            best = static_cast<Filter>(f);
            std::memcpy(out.data(), scratch.data(), n);
        }
    }
    return best;
}

// ----------------------------- 包式 RLE -----------------------------
// 控制字节 c：
//   c < 128  -> 字面包，随后 c+1 个原始字节
//   c > 128  -> 重复包，随后 1 字节，复制 257-c 次
//   c == 128 -> 保留，非法

// 写入可增长缓冲的 RLE 编码（复用调用方缓冲，避免逐行堆分配）。
void rleEncodeInto(const uint8_t* src, size_t n, std::vector<uint8_t>& out) {
    out.clear();
    // 最坏情况：每个字节都单独成包，2 字节/输入字节 + 1，一次性预留杜绝扩容。
    out.reserve(n * 2 + 2);
    size_t i = 0;
    while (i < n) {
        // 统计从 i 开始的等值游程。
        size_t run = 1;
        while (i + run < n && run < kRleMaxRun && src[i + run] == src[i]) ++run;
        if (run >= 3) {
            out.push_back(static_cast<uint8_t>(257u - run)); // 257-run ∈ [129,254]
            out.push_back(src[i]);
            i += run;
            continue;
        }
        // 字面包：最多 128 字节，遇到可编码游程（>=3 等值）则提前断开。
        size_t start = i;
        size_t j = i;
        while (j < n && (j - start) < kRleMaxRun) {
            if (j + 2 < n && src[j] == src[j + 1] && src[j] == src[j + 2]) break;
            ++j;
        }
        size_t lit = j - start; // 1..128
        out.push_back(static_cast<uint8_t>(lit - 1u));
        out.insert(out.end(), src + start, src + start + lit);
        i = j;
    }
}

// 严格按定长输出缓冲解码：超出报 overrun，不足报 underrun，绝不越界写。
Result rleDecode(const uint8_t* src, size_t srcLen, uint8_t* out, size_t outLen) {
    size_t inPos = 0, outPos = 0;
    while (inPos < srcLen) {
        uint8_t c = src[inPos++];
        if (c == 128) return fail(Status::BadInput, "reserved RLE control byte 128");
        if (c < 128) {
            size_t cnt = static_cast<size_t>(c) + 1u;
            if (outPos + cnt > outLen)
                return fail(Status::RleOverrun, "RLE literal run exceeds scanline end");
            if (inPos + cnt > srcLen)
                return fail(Status::RleUnderrun, "RLE literal payload truncated");
            std::memcpy(out + outPos, src + inPos, cnt);
            outPos += cnt;
            inPos += cnt;
        } else {
            size_t cnt = static_cast<size_t>(257u - c); // 1..128
            if (outPos + cnt > outLen)
                return fail(Status::RleOverrun, "RLE repeat run exceeds scanline end");
            if (inPos >= srcLen)
                return fail(Status::RleUnderrun, "RLE repeat value truncated");
            uint8_t v = src[inPos++];
            std::memset(out + outPos, v, cnt);
            outPos += cnt;
        }
    }
    if (outPos != outLen)
        return fail(Status::RleUnderrun, "RLE stream ended before scanline was filled");
    return Result{};
}

// ----------------------------- 分块写出 -----------------------------

void writeChunk(Writer& w, uint32_t type, const uint8_t* payload, size_t len) {
    w.u32be(static_cast<uint32_t>(len));
    size_t crcPos = w.data().size();
    (void)crcPos;
    uint8_t typeBytes[4] = {
        static_cast<uint8_t>((type >> 24) & 0xFFu),
        static_cast<uint8_t>((type >> 16) & 0xFFu),
        static_cast<uint8_t>((type >> 8) & 0xFFu),
        static_cast<uint8_t>(type & 0xFFu)};
    w.raw(typeBytes, 4);
    Crc32 crc;
    crc.update(typeBytes, 4);
    if (len) {
        w.raw(payload, len);
        crc.update(payload, len);
    }
    w.u32be(crc.finish());
}

inline void writeChunk(Writer& w, uint32_t type, const std::vector<uint8_t>& payload) {
    writeChunk(w, type, payload.data(), payload.size());
}

// ----------------------------- 调色板索引检查 -----------------------------

// 从打包像素中逐采样提取索引并核对 < count；亚字节高位在前。
Result checkPaletteIndices(const Image& img) {
    const uint32_t count = img.paletteCount;
    const uint64_t stride64 = [&] {
        uint64_t s = 0;
        img.rowStride(s);
        return s;
    }();
    const size_t stride = static_cast<size_t>(stride64);

    for (uint32_t y = 0; y < img.height; ++y) {
        const uint8_t* row = img.pixels.data() + static_cast<size_t>(y) * stride;
        switch (img.bitDepth) {
        case 1:
            for (uint32_t x = 0; x < img.width; ++x) {
                uint32_t idx = (row[x >> 3] >> (7 - (x & 7u))) & 1u;
                if (idx >= count) return fail(Status::PaletteIndexOOB, "1-bit index OOB");
            }
            break;
        case 2:
            for (uint32_t x = 0; x < img.width; ++x) {
                uint32_t idx = (row[x >> 2] >> (6 - (x & 3u) * 2u)) & 3u;
                if (idx >= count) return fail(Status::PaletteIndexOOB, "2-bit index OOB");
            }
            break;
        case 4:
            for (uint32_t x = 0; x < img.width; ++x) {
                uint32_t idx = (x & 1u) ? (row[x >> 1] & 0x0Fu)
                                        : (row[x >> 1] >> 4);
                if (idx >= count) return fail(Status::PaletteIndexOOB, "4-bit index OOB");
            }
            break;
        case 8:
            for (uint32_t x = 0; x < img.width; ++x) {
                if (static_cast<uint32_t>(row[x]) >= count)
                    return fail(Status::PaletteIndexOOB, "8-bit index OOB");
            }
            break;
        case 16:
            for (uint32_t x = 0; x < img.width; ++x) {
                uint32_t idx = static_cast<uint32_t>(row[2 * x]) |
                               (static_cast<uint32_t>(row[2 * x + 1]) << 8);
                if (idx >= count) return fail(Status::PaletteIndexOOB, "16-bit index OOB");
            }
            break;
        default:
            return fail(Status::BadHeader, "bad palette bit depth");
        }
    }
    return Result{};
}

// =====================================================================
//                                编码器
// =====================================================================

Result encodeImpl(const Image& img, const EncodeOptions& opts,
                  std::vector<uint8_t>& out) {
    if (static_cast<uint8_t>(opts.filter) > 3)
        return fail(Status::EncodeError, "invalid filter type");
    if (static_cast<uint8_t>(opts.compression) > 1)
        return fail(Status::EncodeError, "invalid compression");
    if (opts.rowsPerBlock == 0 || opts.rowsPerBlock > kMaxRowsPerBlock)
        return fail(Status::EncodeError, "rowsPerBlock out of range");

    Status hv = validateHeader(img.width, img.height, img.bitDepth, img.channels,
                               img.colorType, opts.compression, opts.filter,
                               opts.rowsPerBlock);
    if (hv != Status::Ok) return fail(hv, "image header fields invalid");

    uint64_t stride64 = 0, total64 = 0;
    if (!img.rowStride(stride64) || !img.totalSize(total64))
        return fail(Status::PixelCountOverflow, "image geometry overflow");
    if (total64 > img.pixels.size())
        return fail(Status::EncodeError, "pixels buffer smaller than declared geometry");
    size_t stride = static_cast<size_t>(stride64);
    if (img.pixels.size() != total64)
        return fail(Status::EncodeError, "pixels buffer size mismatch");

    // 调色板图像的额外约束与索引预检。
    if (img.colorType == ColorType::Palette) {
        if (img.paletteCount == 0)
            return fail(Status::EncodeError, "palette image without palette entries");
        if (img.paletteEntrySize != 3 && img.paletteEntrySize != 4)
            return fail(Status::EncodeError, "palette entry size must be 3 or 4");
        uint64_t need = 0;
        if (mulOverflow<uint64_t>(img.paletteCount, img.paletteEntrySize, need) ||
            need != img.palette.size())
            return fail(Status::EncodeError, "palette buffer size mismatch");
        Result pr = checkPaletteIndices(img);
        if (!pr.ok()) return pr;
    }

    // 最坏输出上界：RLE 每字节膨胀为 2 字节，每行另加 5 字节头，
    // 每块加 4 字节行数，每个分块 12 字节封装；据此一次性预留，杜绝反复扩容。
    uint64_t blocks = (static_cast<uint64_t>(img.height) + opts.rowsPerBlock - 1) /
                      opts.rowsPerBlock;
    uint64_t worstPerRow = stride * 2 + 5;
    uint64_t worst = 0;
    uint64_t rowPart = 0;
    if (mulOverflow<uint64_t>(worstPerRow, img.height, rowPart) ||
        addOverflow<uint64_t>(rowPart, blocks * (4 + 12), worst) ||
        addOverflow<uint64_t>(worst, static_cast<uint64_t>(total64) / 64 + 256,
                              worst)) {
        return fail(Status::PixelCountOverflow, "output size estimate overflow");
    }
    Writer w(static_cast<size_t>(worst) + 64);
    w.raw(kMagic, kMagicSize);

    // IHDR（16 字节定长载荷，小端序）。
    {
        Writer p;
        p.u32le(img.width);
        p.u32le(img.height);
        p.u8(img.bitDepth);
        p.u8(img.channels);
        p.u8(static_cast<uint8_t>(img.colorType));
        p.u8(static_cast<uint8_t>(opts.compression));
        p.u8(static_cast<uint8_t>(opts.filter));
        p.u8(0); // reserved
        p.u16le(static_cast<uint16_t>(opts.rowsPerBlock));
        writeChunk(w, kTagIHDR, p.data());
    }

    // PLTE
    if (img.colorType == ColorType::Palette) {
        Writer p;
        p.u32le(img.paletteCount);
        p.u8(img.paletteEntrySize);
        p.u8(0); // reserved
        p.raw(img.palette.data(), img.palette.size());
        writeChunk(w, kTagPLTE, p.data());
    }

    // META（元信息扩展块）。
    for (const auto& m : img.metadata) {
        if (m.key.size() > std::numeric_limits<uint16_t>::max() ||
            m.value.size() > std::numeric_limits<uint32_t>::max())
            return fail(Status::EncodeError, "metadata field too large");
        Writer p;
        p.u16le(static_cast<uint16_t>(m.key.size()));
        p.u32le(static_cast<uint32_t>(m.value.size()));
        p.raw(reinterpret_cast<const uint8_t*>(m.key.data()), m.key.size());
        p.raw(m.value.data(), m.value.size());
        writeChunk(w, kTagMETA, p.data());
    }

    const uint32_t bpp = filterBpp(img);
    std::vector<uint8_t> filtered(stride), scratch(stride);
    std::vector<uint8_t> rleBuf;
    rleBuf.reserve(stride * 2 + 2);
    // 块缓冲复用：最坏情况下每行 (stride*2+5) 字节，按块内行数上界预留一次。
    std::vector<uint8_t> blockBuf;
    blockBuf.reserve(static_cast<size_t>(opts.rowsPerBlock) * (stride * 2 + 10) + 8);

    uint32_t row = 0;
    while (row < img.height) {
        uint32_t rows = std::min<uint32_t>(opts.rowsPerBlock, img.height - row);
        blockBuf.clear();
        auto appendU8 = [&](uint8_t v) { blockBuf.push_back(v); };
        auto appendU32 = [&](uint32_t v) {
            blockBuf.push_back(static_cast<uint8_t>(v & 0xFFu));
            blockBuf.push_back(static_cast<uint8_t>((v >> 8) & 0xFFu));
            blockBuf.push_back(static_cast<uint8_t>((v >> 16) & 0xFFu));
            blockBuf.push_back(static_cast<uint8_t>((v >> 24) & 0xFFu));
        };
        appendU32(rows);

        for (uint32_t r = 0; r < rows; ++r) {
            uint32_t y = row + r;
            const uint8_t* cur = img.pixels.data() + static_cast<size_t>(y) * stride;
            const uint8_t* prev = (y == 0) ? nullptr
                                           : img.pixels.data() +
                                                 static_cast<size_t>(y - 1) * stride;

            Filter f = opts.filter;
            if (opts.adaptiveFilter) {
                f = chooseBestFilter(bpp, cur, prev, stride, scratch, filtered);
            } else {
                filterRow(f, bpp, cur, prev, filtered.data(), stride);
            }

            appendU8(static_cast<uint8_t>(f));
            if (opts.compression == Compression::None) {
                appendU32(static_cast<uint32_t>(stride));
                blockBuf.insert(blockBuf.end(), filtered.begin(),
                                filtered.begin() +
                                    static_cast<std::ptrdiff_t>(stride));
            } else {
                rleEncodeInto(filtered.data(), stride, rleBuf);
                if (rleBuf.size() > std::numeric_limits<uint32_t>::max())
                    return fail(Status::EncodeError, "RLE block too large");
                appendU32(static_cast<uint32_t>(rleBuf.size()));
                blockBuf.insert(blockBuf.end(), rleBuf.begin(), rleBuf.end());
            }
        }
        writeChunk(w, kTagIDAT, blockBuf.data(), blockBuf.size());
        row += rows;
    }

    writeChunk(w, kTagIEND, nullptr, 0);
    out = std::move(w.take());
    return Result{};
}

// =====================================================================
//                                解码器
// =====================================================================

struct DecodeCtx {
    DecodeCtx(const DecodeLimits& lim)
        : limits(lim),
          start(std::chrono::steady_clock::now()) {}

    const DecodeLimits& limits;
    std::chrono::steady_clock::time_point start;

    uint64_t chunksUsed = 0;
    uint64_t metadataBytes = 0;
    uint32_t extChunks = 0;
    uint32_t depth = 0;

    bool timeExpired() const noexcept {
        if (limits.timeBudgetMs == 0) return false;
        auto el = std::chrono::steady_clock::now() - start;
        return std::chrono::duration_cast<std::chrono::milliseconds>(el).count() >=
               static_cast<int64_t>(limits.timeBudgetMs);
    }
};

// 前向：EXTC 递归解析。
Result parseExtContainer(const uint8_t* data, size_t size, uint32_t depth,
                         DecodeCtx& ctx, Image& img);

// 判定关键分块（首字母大写）还是辅助分块（首字母小写）。
bool isCritical(uint32_t tag) noexcept {
    return (static_cast<uint32_t>(tag >> 24) & 0x20u) == 0;
}

Result parseMetaPayload(const uint8_t* p, size_t n, DecodeCtx& ctx, Image& img) {
    Reader r(p, n);
    uint16_t kLen = 0;
    uint32_t vLen = 0;
    if (!r.u16le(kLen) || !r.u32le(vLen))
        return fail(Status::TruncatedChunk, "META header truncated");
    const uint8_t* kp = nullptr;
    const uint8_t* vp = nullptr;
    if (!r.bytes(kLen, kp) || !r.bytes(vLen, vp))
        return fail(Status::TruncatedChunk, "META field truncated");
    if (!r.eof())
        return fail(Status::BadInput, "META trailing bytes");
    uint64_t total = 0;
    if (addOverflow<uint64_t>(kLen, vLen, total) ||
        addOverflow<uint64_t>(ctx.metadataBytes, total, ctx.metadataBytes) ||
        ctx.metadataBytes > ctx.limits.maxMetadataBytes)
        return fail(Status::MetadataTooLarge, "metadata budget exceeded");

    Metadata m;
    m.key.assign(reinterpret_cast<const char*>(kp), kLen);
    m.value.assign(vp, vp + vLen);
    img.metadata.push_back(std::move(m));
    return Result{};
}

// 解析一个 IHDR 载荷并填充 img 头部字段。
Result parseIhdr(const uint8_t* p, size_t n, Image& img, Compression& comp,
                 Filter& filt, uint32_t& rowsPerBlock) {
    if (n != 16) return fail(Status::BadHeader, "IHDR payload must be 16 bytes");
    Reader r(p, n);
    uint32_t width = 0, height = 0;
    uint8_t bd = 0, ch = 0, ct = 0, cm = 0, ft = 0, reserved = 0;
    uint16_t rpb = 0;
    if (!r.u32le(width) || !r.u32le(height) || !r.u8(bd) || !r.u8(ch) ||
        !r.u8(ct) || !r.u8(cm) || !r.u8(ft) || !r.u8(reserved) || !r.u16le(rpb))
        return fail(Status::TruncatedChunk, "IHDR truncated");
    if (reserved != 0) return fail(Status::BadHeader, "IHDR reserved field nonzero");
    if (ct > 2) return fail(Status::BadHeader, "unknown color type");
    auto colorType = static_cast<ColorType>(ct);
    if (cm > 1) return fail(Status::BadHeader, "unknown compression method");
    if (ft > 3) return fail(Status::BadFilterType, "unknown filter type");
    comp = static_cast<Compression>(cm);
    filt = static_cast<Filter>(ft);
    rowsPerBlock = rpb;

    Status hv = validateHeader(width, height, bd, ch, colorType, comp, filt, rpb);
    if (hv != Status::Ok) return fail(hv, "IHDR field validation failed");

    img.width = width;
    img.height = height;
    img.bitDepth = bd;
    img.channels = ch;
    img.colorType = colorType;
    return Result{};
}

Result parsePlte(const uint8_t* p, size_t n, const DecodeLimits& lim, Image& img) {
    Reader r(p, n);
    uint32_t count = 0;
    uint8_t entrySize = 0, reserved = 0;
    if (!r.u32le(count) || !r.u8(entrySize) || !r.u8(reserved))
        return fail(Status::TruncatedChunk, "PLTE header truncated");
    if (reserved != 0) return fail(Status::BadPalette, "PLTE reserved nonzero");
    if (count == 0) return fail(Status::BadPalette, "empty palette");
    if (count > lim.maxPaletteEntries)
        return fail(Status::AllocLimitExceeded, "palette entry count over limit");
    if (entrySize != 3 && entrySize != 4)
        return fail(Status::BadPalette, "palette entry size must be 3 or 4");
    uint64_t need = 0;
    if (mulOverflow<uint64_t>(count, entrySize, need))
        return fail(Status::BadPalette, "palette size overflow");
    if (need > lim.maxPaletteBytes)
        return fail(Status::AllocLimitExceeded, "palette bytes over limit");
    const uint8_t* entries = nullptr;
    if (!r.bytes(static_cast<size_t>(need), entries))
        return fail(Status::TruncatedChunk, "PLTE entries truncated");
    if (!r.eof())
        return fail(Status::BadPalette, "PLTE trailing bytes");
    img.paletteCount = count;
    img.paletteEntrySize = entrySize;
    img.palette.assign(entries, entries + need);
    return Result{};
}

// 解码单个 IDAT 块。rowsDecoded 为已处理行数，块内逐行严格定长。
Result decodeIdat(const uint8_t* p, size_t n, Image& hdr, Compression comp,
                  uint32_t rowsPerBlock, uint32_t& rowsDecoded,
                  std::vector<uint8_t>& rowRle, DecodeCtx& ctx) {
    (void)rowsPerBlock;
    Reader r(p, n);
    uint32_t rows = 0;
    if (!r.u32le(rows))
        return fail(Status::BlockTruncated, "IDAT row count truncated");
    if (rows == 0)
        return fail(Status::BlockTruncated, "IDAT declares zero rows");
    uint64_t after = 0;
    if (addOverflow<uint64_t>(rowsDecoded, rows, after) || after > hdr.height)
        return fail(Status::BlockTruncated, "IDAT row count exceeds image height");

    uint64_t stride64 = 0;
    if (!hdr.rowStride(stride64))
        return fail(Status::BadHeader, "row stride overflow");
    size_t stride = static_cast<size_t>(stride64);
    uint32_t bpp = filterBpp(hdr);

    for (uint32_t i = 0; i < rows; ++i) {
        if (ctx.timeExpired()) return fail(Status::Timeout, "decode time budget");
        uint8_t fb = 0;
        if (!r.u8(fb))
            return fail(Status::BlockTruncated, "filter byte missing");
        if (fb > 3)
            return fail(Status::BadFilterType, "invalid row filter byte");
        uint32_t len = 0;
        if (!r.u32le(len))
            return fail(Status::BlockTruncated, "row payload length missing");

        uint8_t* outRow = hdr.pixels.data() +
                          static_cast<size_t>(rowsDecoded + i) * stride;
        uint8_t* prevRow = (rowsDecoded + i == 0)
                               ? nullptr
                               : hdr.pixels.data() +
                                     static_cast<size_t>(rowsDecoded + i - 1) * stride;

        if (comp == Compression::None) {
            if (static_cast<uint64_t>(len) != stride64)
                return fail(Status::BlockTruncated, "uncompressed row length mismatch");
            const uint8_t* rp = nullptr;
            if (!r.bytes(len, rp))
                return fail(Status::BlockTruncated, "row payload truncated");
            unfilterRow(static_cast<Filter>(fb), bpp, rp, prevRow, outRow, stride);
        } else {
            const uint8_t* rp = nullptr;
            if (!r.bytes(len, rp))
                return fail(Status::BlockTruncated, "RLE row payload truncated");
            // RLE 先解入独立缓冲，任何越界都发生在定长缓冲边界检查内。
            rowRle.assign(stride, 0);
            Result rr = rleDecode(rp, len, rowRle.data(), stride);
            if (!rr.ok()) return rr;
            unfilterRow(static_cast<Filter>(fb), bpp, rowRle.data(), prevRow,
                        outRow, stride);
        }
    }
    if (!r.eof())
        return fail(Status::BlockTruncated, "IDAT trailing bytes in block");
    rowsDecoded = static_cast<uint32_t>(after);
    return Result{};
}

// EXTC：载荷 = u32le innerLength + 一串完整子分块。
Result parseExtContainer(const uint8_t* data, size_t size, uint32_t depth,
                         DecodeCtx& ctx, Image& img) {
    Reader r(data, size);
    uint32_t innerLen = 0;
    if (!r.u32le(innerLen))
        return fail(Status::TruncatedChunk, "EXTC inner length truncated");
    if (static_cast<uint64_t>(innerLen) != r.remaining())
        return fail(Status::BlockTruncated, "EXTC inner length mismatch");
    const uint8_t* inner = nullptr;
    if (!r.bytes(innerLen, inner))
        return fail(Status::TruncatedChunk, "EXTC inner data truncated");

    if (depth + 1 > ctx.limits.maxNestingDepth)
        return fail(Status::NestingTooDeep, "EXTC nesting depth exceeded");

    Reader sr(inner, innerLen);
    while (!sr.eof()) {
        if (ctx.timeExpired()) return fail(Status::Timeout, "decode time budget");
        if (ctx.chunksUsed >= ctx.limits.maxChunks)
            return fail(Status::TooManyChunks, "chunk budget exhausted in EXTC");

        size_t headPos = sr.pos();
        uint32_t len = 0, tag = 0;
        if (!sr.u32be(len) || !sr.u32be(tag))
            return fail(Status::TruncatedChunk, "nested chunk header truncated");
        // 嵌套内部分块同样受整体载荷大小约束，天然不会越过外层缓冲。
        if (static_cast<uint64_t>(len) + kChunkCrcSize > sr.remaining())
            return fail(Status::TruncatedChunk, "nested chunk payload truncated");
        const uint8_t* payload = nullptr;
        if (!sr.bytes(len, payload))
            return fail(Status::TruncatedChunk, "nested chunk payload read failed");
        const uint8_t* crcP = nullptr;
        if (!sr.bytes(kChunkCrcSize, crcP))
            return fail(Status::TruncatedChunk, "nested chunk CRC truncated");
        ++ctx.chunksUsed;

        // CRC 覆盖类型 + 载荷。
        Crc32 crc;
        const uint8_t* chunkStart = inner + headPos;
        crc.update(chunkStart + 4, 4);
        crc.update(payload, len);
        uint32_t expect = static_cast<uint32_t>(crcP[0]) << 24 |
                          static_cast<uint32_t>(crcP[1]) << 16 |
                          static_cast<uint32_t>(crcP[2]) << 8 |
                          static_cast<uint32_t>(crcP[3]);
        if (crc.finish() != expect)
            return fail(Status::BadChecksum, "nested chunk CRC mismatch");

        if (tag == kTagMETA) {
            if (++ctx.extChunks > ctx.limits.maxExtChunks)
                return fail(Status::TooManyChunks, "extension chunk budget exceeded");
            Result mr = parseMetaPayload(payload, len, ctx, img);
            if (!mr.ok()) return mr;
        } else if (tag == kTagEXTC) {
            if (++ctx.extChunks > ctx.limits.maxExtChunks)
                return fail(Status::TooManyChunks, "extension chunk budget exceeded");
            Result er = parseExtContainer(payload, len, depth + 1, ctx, img);
            if (!er.ok()) return er;
        } else {
            // EXTC 内只允许元信息类辅助分块。
            if (isCritical(tag))
                return fail(Status::IllegalChunk, "critical chunk inside EXTC");
            // 未知辅助分块：忽略（已完成 CRC 校验）。
        }
    }
    return Result{};
}

Result decodeImpl(const uint8_t* data, size_t size, Image& img,
                  const DecodeLimits& limits) {
    img = Image{};
    if (data == nullptr && size != 0)
        return fail(Status::BadInput, "null input with nonzero size");

    Reader r(data, size);
    const uint8_t* magic = nullptr;
    if (!r.bytes(kMagicSize, magic))
        return fail(Status::InvalidMagic, "file shorter than magic");
    if (std::memcmp(magic, kMagic, kMagicSize) != 0)
        return fail(Status::InvalidMagic, "bad magic signature");

    DecodeCtx ctx(limits);
    bool haveIhdr = false, havePlte = false, idatStarted = false, ended = false;
    Compression comp = Compression::None;
    Filter hdrFilter = Filter::None;
    uint32_t rowsPerBlock = 0, rowsDecoded = 0;
    std::vector<uint8_t> rowRle;

    while (!r.eof()) {
        if (ctx.timeExpired()) return fail(Status::Timeout, "decode time budget");
        if (ctx.chunksUsed >= limits.maxChunks)
            return fail(Status::TooManyChunks, "chunk budget exhausted");

        size_t chunkStart = r.pos();
        uint32_t len = 0, tag = 0;
        if (!r.u32be(len) || !r.u32be(tag))
            return fail(Status::TruncatedChunk, "chunk header truncated");

        // 单块载荷熔断：任何分块都不得显著超过解码输出预算。
        uint64_t maxChunk = limits.maxDecodedBytes + 1024 * 1024;
        if (static_cast<uint64_t>(len) > maxChunk)
            return fail(Status::AllocLimitExceeded, "chunk payload over limit");
        if (static_cast<uint64_t>(len) + kChunkCrcSize > r.remaining())
            return fail(Status::TruncatedChunk, "chunk payload/CRC truncated");

        const uint8_t* payload = nullptr;
        if (!r.bytes(len, payload))
            return fail(Status::TruncatedChunk, "chunk payload read failed");
        const uint8_t* crcP = nullptr;
        if (!r.bytes(kChunkCrcSize, crcP))
            return fail(Status::TruncatedChunk, "chunk CRC truncated");
        ++ctx.chunksUsed;

        Crc32 crc;
        crc.update(data + chunkStart + 4, 4); // 类型字节
        crc.update(payload, len);
        uint32_t expect = static_cast<uint32_t>(crcP[0]) << 24 |
                          static_cast<uint32_t>(crcP[1]) << 16 |
                          static_cast<uint32_t>(crcP[2]) << 8 |
                          static_cast<uint32_t>(crcP[3]);
        if (crc.finish() != expect)
            return fail(Status::BadChecksum, "chunk CRC mismatch");

        // 顺序状态机。
        if (tag != kTagIHDR && !haveIhdr)
            return fail(Status::BadChunkOrder, "first chunk must be IHDR");

        switch (tag) {
        case kTagIHDR: {
            if (haveIhdr) return fail(Status::DuplicateChunk, "duplicate IHDR");
            Result hr = parseIhdr(payload, len, img, comp, hdrFilter, rowsPerBlock);
            if (!hr.ok()) return hr;
            haveIhdr = true;

            // 几何 / 内存熔断：先查像素数，再查乘法溢出，最后查总字节。
            uint64_t pixels = 0, total = 0;
            if (mulOverflow<uint64_t>(img.width, img.height, pixels))
                return fail(Status::PixelCountOverflow, "width*height overflow");
            if (pixels > limits.maxPixels)
                return fail(Status::AllocLimitExceeded, "pixel count over limit");
            if (!img.totalSize(total))
                return fail(Status::PixelCountOverflow, "stride*height overflow");
            if (total > limits.maxDecodedBytes)
                return fail(Status::AllocLimitExceeded, "decoded byte budget exceeded");
            // 一次性定长分配，后续解码不再扩容。
            img.pixels.assign(static_cast<size_t>(total), 0);
            break;
        }
        case kTagPLTE: {
            if (idatStarted)
                return fail(Status::BadChunkOrder, "PLTE after IDAT");
            if (havePlte)
                return fail(Status::DuplicateChunk, "duplicate PLTE");
            if (img.colorType != ColorType::Palette)
                return fail(Status::BadPalette, "PLTE on non-palette image");
            Result pr = parsePlte(payload, len, limits, img);
            if (!pr.ok()) return pr;
            havePlte = true;
            break;
        }
        case kTagMETA: {
            if (idatStarted)
                return fail(Status::BadChunkOrder, "META after IDAT");
            if (++ctx.extChunks > limits.maxExtChunks)
                return fail(Status::TooManyChunks, "extension chunk budget exceeded");
            Result mr = parseMetaPayload(payload, len, ctx, img);
            if (!mr.ok()) return mr;
            break;
        }
        case kTagEXTC: {
            if (idatStarted)
                return fail(Status::BadChunkOrder, "EXTC after IDAT");
            if (++ctx.extChunks > limits.maxExtChunks)
                return fail(Status::TooManyChunks, "extension chunk budget exceeded");
            Result er = parseExtContainer(payload, len, ctx.depth, ctx, img);
            if (!er.ok()) return er;
            break;
        }
        case kTagIDAT: {
            if (img.colorType == ColorType::Palette && !havePlte)
                return fail(Status::BadPalette, "palette image missing PLTE");
            idatStarted = true;
            if (ended)
                return fail(Status::BadChunkOrder, "IDAT after IEND");
            Result dr = decodeIdat(payload, len, img, comp, rowsPerBlock,
                                   rowsDecoded, rowRle, ctx);
            if (!dr.ok()) return dr;
            break;
        }
        case kTagIEND: {
            if (len != 0)
                return fail(Status::BadInput, "IEND must be empty");
            ended = true;
            if (rowsDecoded != img.height)
                return fail(Status::BlockTruncated,
                            "IEND before all scanlines decoded");
            // IEND 之后若还有字节，循环下一轮会再次进入；强制拒绝尾随数据。
            if (!r.eof())
                return fail(Status::BadChunkOrder, "trailing bytes after IEND");
            break;
        }
        default:
            if (isCritical(tag))
                return fail(Status::IllegalChunk, "unknown critical chunk");
            if (idatStarted)
                return fail(Status::BadChunkOrder, "ancillary chunk after IDAT");
            // 未知辅助分块：CRC 已验证，安全跳过。
            break;
        }
    }

    if (!haveIhdr)
        return fail(Status::TruncatedChunk, "missing IHDR");
    if (!ended)
        return fail(Status::TruncatedChunk, "missing IEND");
    if (rowsDecoded != img.height)
        return fail(Status::BlockTruncated, "incomplete pixel stream");
    if (img.colorType == ColorType::Palette) {
        if (!havePlte) return fail(Status::BadPalette, "palette image missing PLTE");
        Result pr = checkPaletteIndices(img);
        if (!pr.ok()) return pr;
    }
    return Result{};
}

} // namespace（内部实现结束；expandPalette 属于公开 API，置于匿名命名空间之外）

// =====================================================================
//                           调色板展开
// =====================================================================

Result expandPalette(const Image& indexed, Image& rgb) {
    if (indexed.colorType != ColorType::Palette)
        return fail(Status::BadInput, "not a palette image");
    if (indexed.paletteCount == 0 || indexed.palette.size() == 0)
        return fail(Status::BadPalette, "missing palette");

    rgb = Image{};
    rgb.width = indexed.width;
    rgb.height = indexed.height;
    rgb.bitDepth = 8;
    rgb.channels = indexed.paletteEntrySize;
    rgb.colorType = ColorType::RGB;
    rgb.metadata = indexed.metadata;

    uint64_t stride = 0, total = 0;
    if (!rgb.rowStride(stride) || mulOverflow<uint64_t>(stride, rgb.height, total))
        return fail(Status::PixelCountOverflow, "expanded geometry overflow");
    rgb.pixels.assign(static_cast<size_t>(total), 0);

    uint64_t idxStride64 = 0;
    if (!indexed.rowStride(idxStride64))
        return fail(Status::BadHeader, "indexed stride overflow");
    size_t idxStride = static_cast<size_t>(idxStride64);
    const uint8_t es = indexed.paletteEntrySize;

    for (uint32_t y = 0; y < indexed.height; ++y) {
        const uint8_t* src = indexed.pixels.data() + static_cast<size_t>(y) * idxStride;
        uint8_t* dst = rgb.pixels.data() + static_cast<size_t>(y) * stride;
        for (uint32_t x = 0; x < indexed.width; ++x) {
            uint32_t idx = 0;
            switch (indexed.bitDepth) {
            case 1:  idx = (src[x >> 3] >> (7 - (x & 7u))) & 1u; break;
            case 2:  idx = (src[x >> 2] >> (6 - (x & 3u) * 2u)) & 3u; break;
            case 4:  idx = (x & 1u) ? (src[x >> 1] & 0x0Fu) : (src[x >> 1] >> 4); break;
            case 8:  idx = src[x]; break;
            case 16: idx = static_cast<uint32_t>(src[2 * x]) |
                               (static_cast<uint32_t>(src[2 * x + 1]) << 8); break;
            default: return fail(Status::BadHeader, "bad palette bit depth");
            }
            if (idx >= indexed.paletteCount)
                return fail(Status::PaletteIndexOOB, "palette index out of range");
            std::memcpy(dst + static_cast<size_t>(x) * es,
                        indexed.palette.data() + static_cast<size_t>(idx) * es, es);
        }
    }
    return Result{};
}

// ----------------------------- 公开接口（异常屏障） -----------------------------

Result encode(const Image& image, const EncodeOptions& opts,
              std::vector<uint8_t>& out) {
    try {
        return encodeImpl(image, opts, out);
    } catch (const std::bad_alloc&) {
        return Result{Status::AllocLimitExceeded, "out of memory in encoder"};
    } catch (const std::exception& e) {
        return Result{Status::EncodeError, e.what()};
    } catch (...) {
        return Result{Status::EncodeError, "unknown encoder exception"};
    }
}

Result decode(const uint8_t* data, size_t size, Image& image,
              const DecodeLimits& limits) {
    try {
        return decodeImpl(data, size, image, limits);
    } catch (const std::bad_alloc&) {
        return Result{Status::AllocLimitExceeded, "out of memory in decoder"};
    } catch (const std::exception& e) {
        return Result{Status::IoError, e.what()};
    } catch (...) {
        return Result{Status::IoError, "unknown decoder exception"};
    }
}

const char* statusMessage(Status s) noexcept {
    switch (s) {
    case Status::Ok: return "ok";
    case Status::InvalidMagic: return "invalid magic signature";
    case Status::TruncatedChunk: return "truncated chunk or stream";
    case Status::BadChecksum: return "checksum mismatch";
    case Status::BadChunkOrder: return "illegal chunk ordering";
    case Status::DuplicateChunk: return "duplicate critical chunk";
    case Status::IllegalChunk: return "illegal or unknown critical chunk";
    case Status::BadHeader: return "invalid header fields";
    case Status::DimensionsOutOfRange: return "dimensions out of range";
    case Status::PixelCountOverflow: return "pixel count integer overflow";
    case Status::BadPalette: return "invalid palette";
    case Status::PaletteIndexOOB: return "palette index out of bounds";
    case Status::BadFilterType: return "invalid filter type";
    case Status::RleOverrun: return "RLE run overran scanline boundary";
    case Status::RleUnderrun: return "RLE stream truncated before row end";
    case Status::BlockTruncated: return "compressed block truncated or length mismatch";
    case Status::MetadataTooLarge: return "metadata exceeds size limit";
    case Status::TooManyChunks: return "too many chunks";
    case Status::NestingTooDeep: return "extension nesting too deep";
    case Status::AllocLimitExceeded: return "allocation / resource limit exceeded";
    case Status::Timeout: return "decode time budget exceeded";
    case Status::BadInput: return "malformed input";
    case Status::EncodeError: return "encoder input error";
    case Status::IoError: return "internal I/O error";
    }
    return "unknown status";
}

} // namespace sif
