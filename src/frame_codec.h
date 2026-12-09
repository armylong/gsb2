#pragma once
// Internal framing + CRC primitives shared by the TxnLog implementation.
// Frame layout (little-endian), all multi-byte integers are explicit LE:
//
//   offset  size  field
//   0       4     magic = 0x474F4C54 ("TLOG" in memory order 'T','L','O','G')
//   4       2     version = 1
//   6       2     flags (reserved, 0)
//   8       8     global monotonic sequence number (uint64)
//   16      4     payload length (uint32)
//   20      4     header CRC32 over bytes [0,20)
//   24      N     payload
//   24+N    4     frame CRC32 over bytes [0,24) + payload
//
// A frame is self-validating: a torn tail fails length/CRC checks and the
// scanner stops at the last fully valid frame boundary.

#include <cstdint>
#include <cstddef>
#include <cstring>
#include <string>
#include <vector>

namespace txnlog::frame {

constexpr uint32_t kMagic = 0x474F4C54u;
constexpr uint16_t kVersion = 1;
constexpr size_t kHeaderSize = 24;
constexpr size_t kCrcSize = 4;
constexpr uint32_t kMaxPayload = 64u * 1024u * 1024u;

inline uint32_t crc32_update(uint32_t crc, const uint8_t* p, size_t n) {
    static uint32_t table[256];
    static bool init = false;
    if (!init) {
        for (uint32_t i = 0; i < 256; ++i) {
            uint32_t c = i;
            for (int k = 0; k < 8; ++k)
                c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
            table[i] = c;
        }
        init = true;
    }
    crc ^= 0xFFFFFFFFu;
    for (size_t i = 0; i < n; ++i)
        crc = table[(crc ^ p[i]) & 0xFFu] ^ (crc >> 8);
    return crc ^ 0xFFFFFFFFu;
}

inline uint32_t crc32(const uint8_t* p, size_t n) {
    return crc32_update(0u, p, n);
}

inline void put_le16(uint8_t* p, uint16_t v) {
    p[0] = static_cast<uint8_t>(v);
    p[1] = static_cast<uint8_t>(v >> 8);
}
inline void put_le32(uint8_t* p, uint32_t v) {
    for (int i = 0; i < 4; ++i) p[i] = static_cast<uint8_t>(v >> (8 * i));
}
inline void put_le64(uint8_t* p, uint64_t v) {
    for (int i = 0; i < 8; ++i) p[i] = static_cast<uint8_t>(v >> (8 * i));
}
inline uint16_t get_le16(const uint8_t* p) {
    return static_cast<uint16_t>(p[0] | (p[1] << 8));
}
inline uint32_t get_le32(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) |
           (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}
inline uint64_t get_le64(const uint8_t* p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v |= static_cast<uint64_t>(p[i]) << (8 * i);
    return v;
}

// Append one complete frame (header + payload + trailing CRC) to out.
inline void encode(std::vector<uint8_t>& out, uint64_t seq,
                   const uint8_t* payload, uint32_t payload_len) {
    size_t base = out.size();
    out.resize(base + kHeaderSize + payload_len + kCrcSize);
    uint8_t* h = out.data() + base;
    put_le32(h + 0, kMagic);
    put_le16(h + 4, kVersion);
    put_le16(h + 6, 0);
    put_le64(h + 8, seq);
    put_le32(h + 16, payload_len);
    put_le32(h + 20, crc32(h, 20));
    if (payload_len) std::memcpy(h + kHeaderSize, payload, payload_len);
    uint32_t tail = crc32(h, kHeaderSize);
    if (payload_len) tail = crc32_update(tail, h + kHeaderSize, payload_len);
    put_le32(h + kHeaderSize + payload_len, tail);
}

inline void encode(std::string& out, uint64_t seq,
                   const uint8_t* payload, uint32_t payload_len) {
    std::vector<uint8_t> tmp;
    encode(tmp, seq, payload, payload_len);
    out.append(reinterpret_cast<const char*>(tmp.data()), tmp.size());
}

// Result of validating one frame at offset `pos` inside a file image / buffer.
struct FrameCheck {
    bool ok = false;          // full frame present and all checks passed
    uint64_t seq = 0;
    uint32_t payload_len = 0;
    size_t frame_len = 0;     // total bytes consumed by the frame
    bool header_present = false;
    bool header_valid = false;
};

// Validate the frame at `pos` in a buffer of `size` bytes. Does not require
// the frame to be the last bytes; reports exactly why it failed.
inline FrameCheck check_at(const uint8_t* buf, size_t size, size_t pos) {
    FrameCheck fc;
    if (pos + kHeaderSize > size) return fc; // torn header
    fc.header_present = true;
    const uint8_t* h = buf + pos;
    if (get_le32(h + 0) != kMagic) return fc;
    if (get_le16(h + 4) != kVersion) return fc;
    uint32_t stored_hcrc = get_le32(h + 20);
    if (crc32(h, 20) != stored_hcrc) return fc;
    uint32_t plen = get_le32(h + 16);
    if (plen > kMaxPayload) return fc;
    fc.header_valid = true;
    fc.seq = get_le64(h + 8);
    fc.payload_len = plen;
    fc.frame_len = kHeaderSize + plen + kCrcSize;
    if (pos + fc.frame_len > size) return fc; // torn payload / tail CRC
    uint32_t tail = crc32(h, kHeaderSize);
    if (plen) tail = crc32_update(tail, h + kHeaderSize, plen);
    if (get_le32(h + kHeaderSize + plen) != tail) return fc;
    fc.ok = true;
    return fc;
}

// Zero-padded decimal sequence used in segment/archive file names.
inline std::string seq_name(uint64_t seq) {
    std::string s = std::to_string(seq);
    if (s.size() < 20) s.insert(0, 20 - s.size(), '0');
    return s;
}

} // namespace txnlog::frame
