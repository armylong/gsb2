#include "tilestore/tilestore.h"

namespace tilestore {

namespace {
uint32_t table_[256];
bool tableInit_ = [] {
    for (uint32_t i = 0; i < 256; ++i) {
        uint32_t c = i;
        for (int k = 0; k < 8; ++k)
            c = (c & 1) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
        table_[i] = c;
    }
    return true;
}();
} // namespace

uint32_t crc32(const uint8_t* data, size_t length, uint32_t seed) {
    uint32_t c = seed ^ 0xFFFFFFFFu;
    for (size_t i = 0; i < length; ++i)
        c = table_[(c ^ data[i]) & 0xFFu] ^ (c >> 8);
    return c ^ 0xFFFFFFFFu;
}

} // namespace tilestore
