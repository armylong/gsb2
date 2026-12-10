#pragma once
// 小端序定宽整数编解码，避免结构体内存布局/对齐相关的未定义行为。
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace tilestore::encoding {

inline void putU16(std::vector<uint8_t>& b, size_t off, uint16_t v) {
    b[off] = uint8_t(v);
    b[off + 1] = uint8_t(v >> 8);
}
inline void putU32(std::vector<uint8_t>& b, size_t off, uint32_t v) {
    b[off] = uint8_t(v);
    b[off + 1] = uint8_t(v >> 8);
    b[off + 2] = uint8_t(v >> 16);
    b[off + 3] = uint8_t(v >> 24);
}
inline void putU64(std::vector<uint8_t>& b, size_t off, uint64_t v) {
    for (size_t i = 0; i < 8; ++i) b[off + i] = uint8_t(v >> (8 * i));
}
inline uint16_t getU16(const uint8_t* p) {
    return uint16_t(p[0]) | uint16_t(p[1] << 8);
}
inline uint32_t getU32(const uint8_t* p) {
    return uint32_t(p[0]) | (uint32_t(p[1]) << 8) | (uint32_t(p[2]) << 16) |
           (uint32_t(p[3]) << 24);
}
inline uint64_t getU64(const uint8_t* p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v |= uint64_t(p[i]) << (8 * i);
    return v;
}

inline void appendU16(std::vector<uint8_t>& b, uint16_t v) {
    b.push_back(uint8_t(v));
    b.push_back(uint8_t(v >> 8));
}
inline void appendU32(std::vector<uint8_t>& b, uint32_t v) {
    for (int i = 0; i < 4; ++i) b.push_back(uint8_t(v >> (8 * i)));
}
inline void appendU64(std::vector<uint8_t>& b, uint64_t v) {
    for (size_t i = 0; i < 8; ++i) b.push_back(uint8_t(v >> (8 * i)));
}
inline void appendBytes(std::vector<uint8_t>& b, const uint8_t* p, size_t n) {
    b.insert(b.end(), p, p + n);
}
inline void appendString(std::vector<uint8_t>& b, const std::string& s) {
    appendBytes(b, reinterpret_cast<const uint8_t*>(s.data()), s.size());
}

} // namespace tilestore::encoding
