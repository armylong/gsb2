/* load.c — file/byte loading, segment header parsing, info aggregation. */
#include "tape_internal.h"
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>
#include <errno.h>

/* Parse a segment header at `h` (must be at least 56 bytes). */
static TapeStatus parse_header(const uint8_t *h, TapeSegment *desc,
                               uint64_t payload_len_out[1],
                               uint64_t preamble_out[1],
                               uint32_t *hdr_crc_out, uint32_t *payload_crc_out,
                               const TapeReadOptions *opts, int seg_index,
                               uint64_t file_off)
{
    memset(desc, 0, sizeof *desc);
    desc->index = (uint32_t)seg_index;
    desc->file_offset = file_off;
    if (rd_u32(h) != TAPE_MAGIC) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, 0, -1, seg_index,
                  file_off, "header",
                  "bad segment magic 0x%08x at offset %llu", rd_u32(h),
                  (unsigned long long)file_off);
        return TAPE_ERR_FORMAT;
    }
    uint16_t ver = rd_u16(h + 4);
    if (ver != TAPE_VERSION) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, 0, -1, seg_index,
                  file_off, "header",
                  "unsupported segment version %u at offset %llu", ver,
                  (unsigned long long)file_off);
        return TAPE_ERR_FORMAT;
    }
    desc->rev = h[6];
    desc->density = h[7];
    desc->flags = rd_u16(h + 8);
    uint16_t header_len = rd_u16(h + 10);
    if (header_len < TAPE_SEG_HEADER_LEN)
        header_len = TAPE_SEG_HEADER_LEN;
    uint32_t serial_count = rd_u32(h + 12);
    uint32_t block_count = rd_u32(h + 16);
    uint32_t ann_count = rd_u32(h + 20);
    uint32_t payload_len = rd_u32(h + 24);
    uint16_t source_len = rd_u16(h + 28);
    uint16_t note_len = rd_u16(h + 30);
    uint64_t seq = rd_u64(h + 32);
    uint64_t preamble_len = rd_u64(h + 40);
    uint32_t hcrc = rd_u32(h + 48);
    uint32_t pcrc = rd_u32(h + 52);
    (void)seq;
    uint32_t want = tape_crc32(h, 48);
    if (hcrc != want) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, desc->rev,
                  desc->density, seg_index, file_off, "header_crc32",
                  "segment header CRC mismatch (stored 0x%08x computed 0x%08x, "
                  "segment %d)", hcrc, want, seg_index);
        /* keep going: a bad header CRC does not necessarily mean the payload
         * is unusable, and requirement 4 says never abort the archive. */
        desc->flags |= TAPE_SEG_DAMAGED;
    }
    if (preamble_len != (uint64_t)source_len + (uint64_t)note_len) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_WARN, desc->rev,
                  desc->density, seg_index, file_off, "preamble",
                  "preamble %llu != source+note %u (segment %d), trusting "
                  "declared preamble",
                  (unsigned long long)preamble_len,
                  (unsigned)(source_len + note_len), seg_index);
    }
    const TapeRevRule *r = tape_rev_rule(desc->rev);
    if (!r) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_WARN, desc->rev,
                  desc->density, seg_index, file_off, "rev",
                  "segment %d declares unknown generation %u; decoded as raw",
                  seg_index, desc->rev);
    }
    desc->data_offset = file_off + header_len;
    desc->length = (uint64_t)header_len + payload_len;
    desc->block_count = block_count;
    desc->serial_count = serial_count;      /* expected; reset by decoder */
    desc->annotation_count = ann_count;     /* expected */
    *payload_len_out = payload_len;
    *preamble_out = preamble_len;
    *hdr_crc_out = hcrc;
    *payload_crc_out = pcrc;
    return TAPE_OK;
}

/* Read source/note strings out of the preamble and store them in desc. */
static void assign_preamble(TapeSegment *desc, const uint8_t *payload,
                            uint64_t preamble_len, const TapeReadOptions *opts,
                            uint32_t seg_index)
{
    uint32_t src_len = (preamble_len >= 2) ? rd_u16(payload) : 0;
    uint32_t note_len = (preamble_len >= 4) ? rd_u16(payload + 2) : 0;
    if ((uint64_t)src_len + 4 > preamble_len) {
        src_len = 0;
        note_len = 0;
    }
    if (src_len > 63)
        src_len = 63;
    if (note_len > 127)
        note_len = 127;
    if ((uint64_t)4 + src_len + note_len > preamble_len) {
        note_len = 0;
    }
    if (preamble_len >= 4) {
        memcpy(desc->source, payload + 4, src_len);
        desc->source[src_len] = '\0';
        memcpy(desc->note, payload + 4 + src_len, note_len);
        desc->note[note_len] = '\0';
    }
    (void)opts;
    (void)seg_index;
}

/* ---- shared decoding loop ---------------------------------------------- */
/* `fetch(off,len,dst)` yields up to len bytes; returns bytes available or
 * (uint64_t)-1 on hard I/O error. */
typedef uint64_t (*TapeFetchFn)(void *ctx, uint64_t off, uint64_t len,
                                uint8_t *dst);

static TapeStatus decode_all(TapeFetchFn fetch, void *ctx, uint64_t file_size,
                             const TapeReadOptions *opts, TapeArchive **out,
                             int only_segment, int32_t only_index,
                             int include_serials)
{
    uint8_t hdr[TAPE_SEG_HEADER_LEN];
    TapeArchive *a = archive_new_internal();
    if (!a)
        return TAPE_ERR_NO_MEMORY;
    a->info.file_size = file_size;
    uint64_t off = 0;
    int seg = 0;
    int have_partial = 0;
    uint64_t partial_off = 0, partial_bit = 0;
    uint32_t partial_seg = 0;
    TapeStatus rc = TAPE_OK;
    int saw_any = 0;

    while (off + TAPE_SEG_HEADER_LEN <= file_size) {
        uint64_t got = fetch(ctx, off, TAPE_SEG_HEADER_LEN, hdr);
        if (got == (uint64_t)-1) {
            rc = TAPE_ERR_IO;
            break;
        }
        if (got < TAPE_SEG_HEADER_LEN)
            break; /* partial header at tail */
        if (rd_u32(hdr) != TAPE_MAGIC) {
            tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, 0, -1, seg, off,
                      "header", "lost segment sync at offset %llu (magic "
                      "0x%08x); diagnostic only, continuing",
                      (unsigned long long)off, rd_u32(hdr));
            rc = TAPE_ERR_FORMAT;
            break; /* no reliable way to find the next header */
        }
        TapeSegment desc;
        uint64_t payload_len, preamble_len;
        uint32_t hcrc, pcrc;
        TapeStatus st = parse_header(hdr, &desc, &payload_len, &preamble_len,
                                     &hcrc, &pcrc, opts, seg, off);
        if (st != TAPE_OK && rd_u32(hdr) != TAPE_MAGIC)
            break; /* bad magic already handled above */
        (void)hcrc;
        uint64_t payload_off = off + TAPE_SEG_HEADER_LEN;
        uint64_t have = 0;
        if (payload_off < file_size)
            have = file_size - payload_off;
        if (have > payload_len)
            have = payload_len;

        int skip = only_segment && (int32_t)seg != only_index;
        StoredSegment *slot = NULL;
        TapeSegment stored = desc;
        /* decoder mutates serial_count/annotation_count as it appends */
        stored.serial_count = 0;
        stored.annotation_count = 0;
        if (!skip) {
            st = tape_archive_add_segment(a, &stored, &slot);
            if (st != TAPE_OK) {
                rc = st;
                break;
            }
        }
        if (payload_len > 0) {
            uint8_t *payload = NULL;
            if (!skip && payload_len > 0) {
                payload = malloc((size_t)payload_len);
                if (!payload) {
                    rc = TAPE_ERR_NO_MEMORY;
                    break;
                }
                uint64_t want = payload_len;
                uint64_t g = fetch(ctx, payload_off, want, payload);
                if (g == (uint64_t)-1) {
                    free(payload);
                    rc = TAPE_ERR_IO;
                    break;
                }
                have = g;
                uint32_t chk = tape_crc32(payload, (size_t)have);
                if (have == payload_len && chk != pcrc) {
                    tape_emit(opts, TAPE_ERR_DAMAGED, TAPE_DIAG_WARN,
                              desc.rev, desc.density, seg, payload_off,
                              "payload_crc32",
                              "segment %d payload CRC mismatch (stored 0x%08x "
                              "computed 0x%08x); decoding what is present",
                              seg, pcrc, chk);
                    a->segs[a->seg_count - 1].desc.flags |= TAPE_SEG_DAMAGED;
                }
            }
            if (!skip) {
                uint32_t sidx = a->seg_count - 1;
                assign_preamble(&a->segs[sidx].desc, payload, preamble_len,
                                opts, (uint32_t)seg);
                a->segs[sidx].desc.data_offset = payload_off;
                a->segs[sidx].desc.length = TAPE_SEG_HEADER_LEN + payload_len;
                uint64_t po = UINT64_MAX;
                int ok = 1;
                if (include_serials) {
                    TapeStatus dst = tape_decode_segment_payload(
                        a, sidx, payload, have, payload_len, off, preamble_len,
                        opts, &po, &ok);
                    if (dst != TAPE_OK && rc == TAPE_OK)
                        rc = dst;
                } else if (have < payload_len) {
                    po = payload_off + have;
                    ok = 0;
                }
                if (po != UINT64_MAX && !have_partial && !ok) {
                    have_partial = 1;
                    partial_off = po;
                    partial_bit = po * tape_density_bits_per_byte(desc.density);
                    partial_seg = (uint32_t)seg;
                }
                a->info.data_bits += payload_len * tape_density_bits_per_byte(desc.density);
            }
            free(payload);
        }
        if (have < payload_len) {
            if (have_partial && partial_off <= payload_off + have) {
                /* an earlier incomplete block inside the payload is the
                 * first incomplete position; keep it */
            } else if (!have_partial || partial_off > payload_off + have) {
                have_partial = 1;
                partial_off = payload_off + have;
                partial_bit = partial_off * tape_density_bits_per_byte(desc.density);
                partial_seg = (uint32_t)seg;
                tape_emit(opts, TAPE_ERR_TRUNCATED, TAPE_DIAG_ERROR, desc.rev,
                          desc.density, seg, partial_off, "payload",
                          "segment %d payload truncated at offset %llu "
                          "(%llu of %llu bytes present)",
                          seg, (unsigned long long)partial_off,
                          (unsigned long long)have,
                          (unsigned long long)payload_len);
            }
            off = file_size; /* nothing more can follow */
        } else {
            off += TAPE_SEG_HEADER_LEN + payload_len;
        }
        seg++;
        saw_any = 1;
        if (only_segment && (int32_t)seg > only_index && off >= file_size)
            break;
    }
    if (!saw_any && file_size >= TAPE_SEG_HEADER_LEN) {
        /* fell through without a valid first header */
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, 0, -1, 0, 0,
                  "header", "no decodable segment header at offset 0");
        rc = (rc == TAPE_OK) ? TAPE_ERR_FORMAT : rc;
    } else if (!saw_any && file_size > 0) {
        have_partial = 1;
        partial_off = 0;
        partial_bit = 0;
        partial_seg = 0;
        tape_emit(opts, TAPE_ERR_TRUNCATED, TAPE_DIAG_ERROR, 0, -1, 0, 0,
                  "header", "file is shorter than one segment header (%llu "
                  "bytes)", (unsigned long long)file_size);
    }
    if (only_segment) {
        if (only_index < 0 || (uint32_t)only_index >= (uint32_t)seg) {
            archive_free_contents(a);
            free(a);
            return TAPE_ERR_RANGE;
        }
    }
    if (include_serials)
        tape_link_duplicates(a);
    a->info.segment_count = a->seg_count;
    a->info.complete = !have_partial;
    a->info.has_partial_tail = have_partial;
    a->info.first_incomplete_offset = partial_off;
    a->info.first_incomplete_bit = partial_bit;
    a->info.first_incomplete_segment = partial_seg;
    if (have_partial) {
        a->info.reserved_tail_bytes = (file_size > partial_off)
                                          ? file_size - partial_off
                                          : 0;
    }
    *out = a;
    return rc;
}

/* ---- byte source ------------------------------------------------------- */
typedef struct {
    const uint8_t *data;
    uint64_t len;
} ByteCtx;

static uint64_t byte_fetch(void *ctx, uint64_t off, uint64_t len, uint8_t *dst)
{
    ByteCtx *b = (ByteCtx *)ctx;
    if (off > b->len)
        return 0;
    uint64_t avail = b->len - off;
    if (avail > len)
        avail = len;
    memcpy(dst, b->data + off, (size_t)avail);
    return avail;
}

TapeStatus tape_load_bytes(const void *data, size_t len,
                           const TapeReadOptions *opts, TapeArchive **out)
{
    if (!out)
        return TAPE_ERR_ARG;
    *out = NULL;
    ByteCtx ctx = {(const uint8_t *)data, (uint64_t)len};
    return decode_all(byte_fetch, &ctx, (uint64_t)len, opts, out, 0, 0, 1);
}

/* ---- file source ------------------------------------------------------- */
typedef struct {
    FILE *fp;
} FileCtx;

static uint64_t file_fetch(void *ctx, uint64_t off, uint64_t len, uint8_t *dst)
{
    FileCtx *f = (FileCtx *)ctx;
    if (fseeko(f->fp, (off_t)off, SEEK_SET) != 0)
        return (uint64_t)-1;
    size_t got = fread(dst, 1, (size_t)len, f->fp);
    return (uint64_t)got;
}

TapeStatus tape_load_file(const char *path, const TapeReadOptions *opts,
                          TapeArchive **out)
{
    if (!path || !out)
        return TAPE_ERR_ARG;
    *out = NULL;
    FILE *fp = fopen(path, "rb");
    if (!fp)
        return TAPE_ERR_IO;
    if (fseeko(fp, 0, SEEK_END) != 0) {
        fclose(fp);
        return TAPE_ERR_IO;
    }
    off_t sz = ftello(fp);
    if (sz < 0) {
        fclose(fp);
        return TAPE_ERR_IO;
    }
    fclose(fp);
    fp = fopen(path, "rb");
    if (!fp)
        return TAPE_ERR_IO;
    FileCtx fc = {fp};
    TapeStatus st = decode_all(file_fetch, &fc, (uint64_t)sz, opts, out, 0, 0, 1);
    fclose(fp);
    return st;
}
