#pragma once
// 磁盘格式常量，与 docs/FORMAT.md 对应。
#include <cstdint>

namespace tilestore::format {

constexpr uint32_t FILE_MAGIC = 0x4C495447u; // 字节序 'G','T','I','L'
constexpr uint32_t CHUNK_SYNC = 0x54534947u; // 字节序 'G','I','S','T'

constexpr uint16_t VERSION_MAJOR = 2;
constexpr uint16_t VERSION_MINOR = 0;

constexpr uint32_t HEADER_SIZE = 64;
constexpr uint32_t CHUNK_ENVELOPE_SIZE = 24;
constexpr uint32_t TILE_HEADER_SIZE = 28;
constexpr uint32_t INDEX_ENTRY_SIZE = 36;
constexpr uint32_t INDEX_HEADER_SIZE = 20;
constexpr uint32_t ROOT_LEVEL_ENTRY_SIZE = 24;
constexpr uint32_t ROOT_META_ENTRY_SIZE = 20;
constexpr uint32_t ROOT_UNKNOWN_ENTRY_SIZE = 24;

enum ChunkType : uint32_t {
    CHUNK_TILE = 1,
    CHUNK_LEVEL_INDEX = 2,
    CHUNK_METADATA = 3,
    CHUNK_ROOT = 4,
    CHUNK_UNKNOWN_MIN = 5,
};

enum PixelFormatValue : uint32_t {
    PIX_RGBA8 = 1,
    PIX_GRAY8 = 2,
};

constexpr size_t SALVAGE_BUFFER_SIZE = 1u << 20; // 1 MiB 顺序读缓冲

} // namespace tilestore::format
