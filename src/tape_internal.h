/* tape_internal.h — shared internals (not installed). */
#ifndef TAPE_INTERNAL_H
#define TAPE_INTERNAL_H

#include "tape.h"
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* ---- on-disk layout v1 -------------------------------------------------
 *
 * Little-endian throughout.
 *
 * Segment header (56 bytes):
 *   0  u32 magic       'T','A','P','E'
 *   4  u16 version     1
 *   6  u8  rev         1..4
 *   7  u8  density     0 coarse / 1 fine
 *   8  u16 flags       TAPE_SEG_*
 *  10  u16 header_len  56
 *  12  u32 serial_count
 *  16  u32 block_count
 *  20  u32 annotation_count
 *  24  u32 payload_len
 *  28  u16 source_len
 *  30  u16 note_len
 *  32  u64 segment_seq
 *  40  u64 preamble_len
 *  48  u32 header_crc32 (CRC32 of bytes [0,48))
 *  52  u32 payload_crc32
 *  payload: source[source_len] note[note_len] block*
 *
 * Block header (8 bytes): u8 tag, u8 flags, u16 reserved, u32 body_len.
 * 'S' body (28 + digits + check):
 *   u8  digits_len, u8 reserved, u16 sflags,
 *   u64 bit_start, u64 bit_end, u32 check_len, u32 pad_len,
 *   digits[digits_len], check[check_len]
 * 'A' body: u8 kind (0 text / 1 opaque), u8 reserved, u16 reserved,
 *           then payload_len = body_len - 4 bytes of text/raw.
 *
 * There is no trailing index in v1; random access scans fixed headers with
 * pread and never decodes payload of skipped segments.
 */
#define TAPE_MAGIC 0x45504154u /* "TAPE" */
#define TAPE_VERSION 1u
#define TAPE_SEG_HEADER_LEN 56u
#define TAPE_BLOCK_HEADER_LEN 8u
#define TAPE_SERIAL_BODY_FIXED 28u

#define SEG_FLAG_KNOWN \
    (TAPE_SEG_RETAINED_MARKS | TAPE_SEG_MANUAL_REVIEW | \
     TAPE_SEG_PADDED_END | TAPE_SEG_DAMAGED)

/* bit density: coarse samples 1 bit per tape cell (8 bits per byte),
 * fine samples with a guard bit so each data bit spans 16 physical bits. */
static inline uint64_t tape_density_bits_per_byte(int density)
{
    return (density == TAPE_DENSITY_FINE) ? 16u : 8u;
}

/* ---- little-endian helpers ------------------------------------------- */
static inline uint16_t rd_u16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}
static inline uint32_t rd_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}
static inline uint64_t rd_u64(const uint8_t *p)
{
    return (uint64_t)rd_u32(p) | ((uint64_t)rd_u32(p + 4) << 32);
}
static inline void wr_u16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v & 0xff);
    p[1] = (uint8_t)(v >> 8);
}
static inline void wr_u32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v & 0xff);
    p[1] = (uint8_t)((v >> 8) & 0xff);
    p[2] = (uint8_t)((v >> 16) & 0xff);
    p[3] = (uint8_t)(v >> 24);
}
static inline void wr_u64(uint8_t *p, uint64_t v)
{
    wr_u32(p, (uint32_t)(v & 0xffffffffu));
    wr_u32(p + 4, (uint32_t)(v >> 32));
}

/* CRC-32 (IEEE 802.3, reflected, poly 0xEDB88320). */
uint32_t tape_crc32(const void *data, size_t len);
uint32_t tape_crc32_cont(uint32_t crc, const void *data, size_t len);

/* ---- generation rules ------------------------------------------------- */
typedef struct {
    uint8_t  rev;
    uint8_t  width;        /* canonical digit count */
    uint16_t check_base;   /* modulus used by the check marks */
    uint8_t  allow_leading_zero;
    uint8_t  allow_end_padding;
} TapeRevRule;

const TapeRevRule *tape_rev_rule(int rev);

/* Classify a serial against a generation.
 *  returns 0 when legal, or one of TAPE_SERIAL_* flag bits describing the
 *  violation (LEADING_ZERO / PADDED / 最高位 width mismatch reported as
 *  TAPE_ERR_FORMAT by caller). */
int tape_rev_check_serial(int rev, const char *digits, uint32_t len,
                          uint32_t pad_len, char *why, size_t why_len);

/* Numeric value of a digit string, saturating at UINT64_MAX. */
uint64_t tape_digits_value(const char *digits, uint32_t len);

/* Expected check residue for a serial under a generation; 0 = no checks. */
uint32_t tape_rev_expected_check(int rev, const char *digits, uint32_t len);

/* True when `shorter` is a proper prefix of `longer` (shared opening). */
int tape_is_prefix(const char *shorter, uint32_t slen, const char *longer,
                   uint32_t llen);

/* ---- diagnostic emission --------------------------------------------- */
void tape_emit(const TapeReadOptions *opts, TapeStatus code,
               TapeSeverity sev, int rev, int density, int segment_index,
               uint64_t offset, const char *field, const char *fmt, ...);

/* ---- archive object --------------------------------------------------- */
typedef struct {
    uint8_t tag;      /* 'S' or 'A' */
    uint32_t body_len;
    uint8_t *body;    /* owned raw body bytes (byte-exact replay) */
} BlockRef;

typedef struct {
    TapeSegment desc;
    TapeSerial *serials;      /* owned copy */
    uint32_t serial_cap;
    TapeAnnotation *anns;     /* owned copy (text may point to allocation) */
    uint32_t ann_cap;
    BlockRef *blocks;         /* physical order for byte-exact replay */
    uint32_t block_n, block_cap;
} StoredSegment;

struct TapeArchive {
    StoredSegment *segs;
    uint32_t seg_count, seg_cap;
    TapeSerial *all_serials;  /* flattened view, in physical order */
    uint32_t all_count, all_cap;
    TapeAnnotation *all_anns;
    uint32_t all_ann_count, all_ann_cap;
    TapeDuplicate *dups;
    uint32_t dup_count, dup_cap;
    TapeInfo info;
    int opaque_annotations_seen;
    TapeWriteOptions write_opts;
    /* cached diagnostics count is kept by caller's sink */
};

/* Internal helpers shared between read/write. */
TapeStatus tape_archive_add_segment(TapeArchive *a, const TapeSegment *desc,
                                    StoredSegment **out);
TapeArchive *archive_new_internal(void);
void archive_free_contents(TapeArchive *a);
int tape_grow(void **p, uint32_t *cap, uint32_t need, size_t elem);
TapeStatus tape_archive_add_serial(TapeArchive *a, uint32_t seg_index,
                                   const TapeSerial *s);
TapeStatus tape_archive_add_annotation(TapeArchive *a, uint32_t seg_index,
                                       const TapeAnnotation *ann);
TapeStatus tape_archive_add_duplicate(TapeArchive *a, const TapeDuplicate *d);
TapeStatus tape_segment_keep_block(StoredSegment *seg, uint8_t tag,
                                   uint32_t body_len, const uint8_t *body);

/* Decode one segment payload; `have` bytes are available of `payload_len`.
 * Decodes every fully present block; trailing partial block sets
 * *partial_off when non-NULL.  Never aborts because of a damaged block. */
TapeStatus tape_decode_segment_payload(TapeArchive *a, uint32_t seg_index,
                                       const uint8_t *payload, uint64_t have,
                                       uint64_t payload_len,
                                       uint64_t seg_file_off,
                                       uint64_t preamble_len,
                                       const TapeReadOptions *opts,
                                       uint64_t *partial_off, int *ok);

/* Link adjacent same-serial blocks into TapeDuplicate records. */
void tape_link_duplicates(TapeArchive *a);

/* Block decoders shared with the random-access path. */
int tape_decode_serial_block(TapeArchive *a, uint32_t seg_index,
                             const uint8_t *body, uint32_t body_len,
                             uint64_t avail, uint64_t body_file_off,
                             uint64_t seg_off, uint8_t density, uint8_t rev,
                             const TapeReadOptions *opts, uint64_t *block_len);
int tape_decode_annotation_block(TapeArchive *a, uint32_t seg_index,
                                 const uint8_t *body, uint32_t body_len,
                                 uint64_t avail, uint64_t body_file_off,
                                 uint8_t rev, uint8_t density,
                                 const TapeReadOptions *opts,
                                 uint64_t *block_len);

/* Streaming segment decoder used for oversized segments in random access.
 * Reads block headers and bodies directly from fd, keeping one block at a
 * time.  Sets `*partial_off` to the first byte that is present but belongs
 * to an incomplete block. */
TapeStatus tape_stream_segment_fd(TapeArchive *a, int fd, uint32_t seg_index,
                                  uint64_t payload_off, uint64_t payload_len,
                                  uint64_t preamble_len, uint64_t seg_off,
                                  const TapeReadOptions *opts,
                                  uint64_t *partial_off, int *ok);

#endif /* TAPE_INTERNAL_H */
