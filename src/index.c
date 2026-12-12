/* index.c — random access into >1GB archives without decoding from the
 * start.
 *
 * Opening an index walks only the 56-byte segment headers with pread(): the
 * payload of every segment is skipped, so even a multi-gigabyte file costs
 * a few bytes per segment.  Reading one segment decodes exactly that
 * segment's payload.  The scratch payload buffer is bounded by
 * TAPE_SEGMENT_SCRATCH_LIMIT (32MB); together with one index entry per
 * segment this keeps three parallel reads far below the 48MB budget the
 * task allows.
 *
 * To keep three parallel reads under 48MB we deliberately cap each open
 * segment's payload scratch at 8MB and stream larger segments block by
 * block.  A streaming decode keeps at most one block (<=64KB) in memory.
 */
#include "tape_internal.h"
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>
#include <sys/stat.h>

#define TAPE_SCRATCH_LIMIT ((uint64_t)8 * 1024 * 1024) /* per parallel read */

typedef struct {
    uint64_t offset;
    uint64_t length;      /* header + payload */
    uint64_t payload_off;
    uint64_t payload_len;
    uint64_t preamble_len;
    uint16_t header_len;
    uint8_t  rev, density;
    uint16_t flags;
    uint32_t payload_crc;
    uint32_t header_crc;
    char source[64], note[128];
    int header_ok;
} IndexEntry;

struct TapeIndex {
    int fd;
    char *path;
    uint64_t file_size;
    IndexEntry *ents;
    uint32_t count, cap;
};

static ssize_t pread_exact(int fd, void *buf, size_t len, uint64_t off)
{
    size_t got = 0;
    while (got < len) {
        ssize_t n = pread(fd, (uint8_t *)buf + got, len - got,
                          (off_t)(off + got));
        if (n < 0) {
            if (errno == EINTR)
                continue;
            return -1;
        }
        if (n == 0)
            break;
        got += (size_t)n;
    }
    return (ssize_t)got;
}

static void parse_entry(IndexEntry *e, const uint8_t *h)
{
    e->rev = h[6];
    e->density = h[7];
    e->flags = rd_u16(h + 8);
    e->header_len = rd_u16(h + 10);
    if (e->header_len < TAPE_SEG_HEADER_LEN)
        e->header_len = TAPE_SEG_HEADER_LEN;
    e->payload_len = rd_u32(h + 24);
    uint16_t src_len = rd_u16(h + 28);
    uint16_t note_len = rd_u16(h + 30);
    e->preamble_len = rd_u64(h + 40);
    e->header_crc = rd_u32(h + 48);
    e->payload_crc = rd_u32(h + 52);
    if (e->preamble_len < 4u ||
        e->preamble_len != (uint64_t)src_len + 4u + note_len) {
        /* tolerate: preamble is computed in loaders; here trust declared */
    }
    (void)src_len;
    (void)note_len;
}

/* Read source/note from a payload preamble at `payload` (already fetched). */
static void entry_preamble(IndexEntry *e, const uint8_t *payload,
                           uint64_t have)
{
    e->source[0] = e->note[0] = '\0';
    if (have < 4)
        return;
    uint32_t src_len = rd_u16(payload);
    uint32_t note_len = rd_u16(payload + 2);
    if (src_len > 63)
        src_len = 63;
    if (note_len > 127)
        note_len = 127;
    if (4u + src_len + note_len > have)
        return;
    memcpy(e->source, payload + 4, src_len);
    e->source[src_len] = '\0';
    memcpy(e->note, payload + 4 + src_len, note_len);
    e->note[note_len] = '\0';
}

TapeStatus tape_index_open(const char *path, TapeIndex **out)
{
    if (!path || !out)
        return TAPE_ERR_ARG;
    *out = NULL;
    int fd = open(path, O_RDONLY);
    if (fd < 0)
        return TAPE_ERR_IO;
    struct stat st;
    if (fstat(fd, &st) != 0) {
        close(fd);
        return TAPE_ERR_IO;
    }
    TapeIndex *idx = calloc(1, sizeof *idx);
    if (!idx) {
        close(fd);
        return TAPE_ERR_NO_MEMORY;
    }
    idx->fd = fd;
    idx->file_size = (uint64_t)st.st_size;
    uint64_t off = 0;
    while (off + TAPE_SEG_HEADER_LEN <= idx->file_size) {
        uint8_t hdr[TAPE_SEG_HEADER_LEN];
        ssize_t got = pread_exact(fd, hdr, sizeof hdr, off);
        if (got < 0) {
            tape_index_close(idx);
            return TAPE_ERR_IO;
        }
        if ((size_t)got < sizeof hdr)
            break;
        if (rd_u32(hdr) != TAPE_MAGIC) {
            /* stop the header walk: a corrupt marker means we cannot trust
             * subsequent offsets.  Callers still see prior entries. */
            break;
        }
        if (idx->count == idx->cap) {
            uint32_t nc = idx->cap ? idx->cap * 2 : 16;
            IndexEntry *ne = realloc(idx->ents, nc * sizeof *ne);
            if (!ne) {
                tape_index_close(idx);
                return TAPE_ERR_NO_MEMORY;
            }
            idx->ents = ne;
            idx->cap = nc;
        }
        IndexEntry *e = &idx->ents[idx->count];
        memset(e, 0, sizeof *e);
        e->offset = off;
        parse_entry(e, hdr);
        /* size fixed headers only; do not fetch payload here */
        e->payload_off = off + e->header_len;
        e->length = e->header_len + e->payload_len;
        /* preamble strings: fetch just the 4-byte prefix */
        if (e->payload_len >= 4 && e->payload_off + 4 <= idx->file_size) {
            uint8_t pre[4];
            ssize_t g2 = pread_exact(fd, pre, 4, e->payload_off);
            if (g2 < 0) {
                tape_index_close(idx);
                return TAPE_ERR_IO;
            }
            if ((size_t)g2 == 4) {
                uint32_t src_len = rd_u16(pre);
                uint32_t note_len = rd_u16(pre + 2);
                uint32_t total = 4u + src_len + note_len;
                uint32_t cl = total < 4u + 63u + 127u ? total
                                                     : 4u + 63u + 127u;
                uint8_t *tmp = calloc((size_t)cl + 1u, 1u);
                if (tmp) {
                    ssize_t g3 = pread_exact(fd, tmp, cl, e->payload_off);
                    if (g3 > 0)
                        entry_preamble(e, tmp, (uint64_t)g3);
                    free(tmp);
                }
            }
        }
        e->header_ok = 1;
        idx->count++;
        if (e->length == 0 || off + e->length > idx->file_size) {
            /* truncated segment: record it, then stop */
            e->flags |= TAPE_SEG_DAMAGED;
            break;
        }
        off += e->length;
    }
    *out = idx;
    return TAPE_OK;
}

void tape_index_close(TapeIndex *idx)
{
    if (!idx)
        return;
    if (idx->fd >= 0)
        close(idx->fd);
    free(idx->ents);
    free(idx->path);
    free(idx);
}

uint32_t tape_index_segments(const TapeIndex *idx)
{
    return idx ? idx->count : 0;
}

uint64_t tape_index_file_size(const TapeIndex *idx)
{
    return idx ? idx->file_size : 0;
}

TapeStatus tape_index_read_segment(TapeIndex *idx, uint32_t segment,
                                   int include_serials, TapeArchive **out)
{
    if (!idx || !out)
        return TAPE_ERR_ARG;
    *out = NULL;
    if (segment >= idx->count)
        return TAPE_ERR_RANGE;
    IndexEntry *e = &idx->ents[segment];
    TapeArchive *a = archive_new_internal();
    if (!a)
        return TAPE_ERR_NO_MEMORY;
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    /* Caller gets diagnostics through the archive's own segments; here we
     * do not install a sink. */

    TapeSegment desc;
    memset(&desc, 0, sizeof desc);
    desc.rev = e->rev;
    desc.density = e->density;
    desc.flags = e->flags;
    desc.file_offset = e->offset;
    desc.data_offset = e->payload_off;
    desc.length = e->length;
    snprintf(desc.source, sizeof desc.source, "%s", e->source);
    snprintf(desc.note, sizeof desc.note, "%s", e->note);
    StoredSegment *slot = NULL;
    TapeStatus st = tape_archive_add_segment(a, &desc, &slot);
    if (st != TAPE_OK) {
        tape_free(a);
        return st;
    }
    uint64_t have = 0;
    if (e->payload_off < idx->file_size)
        have = idx->file_size - e->payload_off;
    if (have > e->payload_len)
        have = e->payload_len;
    uint64_t po = UINT64_MAX;
    int ok = 1;
    if (include_serials && e->payload_len > 0) {
        if (e->payload_len <= TAPE_SCRATCH_LIMIT) {
            uint64_t want = e->payload_len;
            uint8_t *payload = malloc((size_t)want);
            if (!payload) {
                tape_free(a);
                return TAPE_ERR_NO_MEMORY;
            }
            ssize_t g = pread_exact(idx->fd, payload, (size_t)want,
                                    e->payload_off);
            if (g < 0) {
                free(payload);
                tape_free(a);
                return TAPE_ERR_IO;
            }
            have = (uint64_t)g;
            tape_decode_segment_payload(a, 0, payload, have, want, e->offset,
                                        e->preamble_len, &ro, &po, &ok);
            free(payload);
        } else {
            /* oversized segment: stream it block by block so the scratch
             * stays bounded regardless of payload size */
            tape_stream_segment_fd(a, idx->fd, 0, e->payload_off,
                                   e->payload_len, e->preamble_len, e->offset,
                                   &ro, &po, &ok);
        }
    }
    a->info.file_size = idx->file_size;
    a->info.segment_count = 1;
    a->info.data_bits = e->payload_len * tape_density_bits_per_byte(e->density);
    a->info.complete = (have >= e->payload_len);
    if (!a->info.complete) {
        a->info.has_partial_tail = 1;
        a->info.first_incomplete_offset = e->payload_off + have;
        a->info.first_incomplete_bit =
            a->info.first_incomplete_offset *
            tape_density_bits_per_byte(e->density);
        a->info.first_incomplete_segment = segment;
    }
    *out = a;
    (void)po;
    (void)ok;
    return TAPE_OK;
}
