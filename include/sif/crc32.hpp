// SPDX-License-Identifier: MIT
// CRC32 (IEEE 802.3, 多项式 0xEDB88320 反射形式)，与 PNG/zlib 的 CRC-32 相同。
// 纯标准库、表驱动的可移植实现为基线；在支持硬件 CRC 指令的平台上
// (ARMv8 CRC 扩展 / x86 SSE4.2) 自动启用加速，运行时检测、结果逐位等价。
#ifndef SIF_CRC32_HPP
#define SIF_CRC32_HPP

#include <cstdint>
#include <cstddef>

namespace sif {

class Crc32 {
public:
    Crc32() noexcept { reset(); }

    void reset() noexcept { state_ = 0xFFFFFFFFu; }

    void update(const uint8_t* data, size_t len) noexcept;

    uint32_t finish() const noexcept { return state_ ^ 0xFFFFFFFFu; }

    // 一次性计算便捷接口。
    static uint32_t compute(const uint8_t* data, size_t len) noexcept {
        Crc32 crc;
        crc.update(data, len);
        return crc.finish();
    }

    // 软件表单步（硬件回退路径与测试复用）。
    static uint32_t swStep(uint32_t c, uint8_t b) noexcept {
        return table_[(c ^ b) & 0xFFu] ^ (c >> 8);
    }

private:
    static const uint32_t table_[256];
    uint32_t state_;
};

} // namespace sif

#endif // SIF_CRC32_HPP
