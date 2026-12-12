/* stream.c — bounded-memory segment decode for oversized segments.
 *
 * Random access into a >1GB archive must not need the whole payload in
 * memory.  This decoder reads each 8-byte block header and its body with
 * one pread() at a time.  Live scratch is one block (<= 64KB plus the
 * fixed header), independent of payload size.  Three parallel reads of
 * different segments therefore stay well under the 48MB budget.
 */
#include "tape_internal.h"
#include <errno.h>
#include <stdio.h>
#include <unistd.h>

static ssize_t pread_exact2(int fd, void *buf, size_t len, uint64_t off)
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

TapeStatus tape_stream_segment_fd(TapeArchive *a, int fd, uint32_t seg_index,
                                  uint64_t payload_off, uint64_t payload_len,
                                  uint64_t preamble_len, uint64_t seg_off,
                                  const TapeReadOptions *opts,
                                  uint64_t *partial_off, int *ok)
{
    uint8_t rev = a->segs[seg_index].desc.rev;
    uint8_t density = a->segs[seg_index].desc.density;
    int healthy = 1;
    if (ok)
        *ok = 1;
    if (partial_off)
        *partial_off = UINT64_MAX;
    if (preamble_len > payload_len) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                  (int)seg_index, payload_off, "preamble",
                  "preamble %llu exceeds payload %llu (segment %u)",
                  (unsigned long long)preamble_len,
                  (unsigned long long)payload_len, seg_index);
        if (ok)
            *ok = 0;
        return TAPE_ERR_FORMAT;
    }
    uint64_t pos = preamble_len;
    while (pos < payload_len) {
        uint64_t remain = payload_len - pos;
        uint64_t abs_off = payload_off + pos;
        if (remain < TAPE_BLOCK_HEADER_LEN) {
            if (partial_off)
                *partial_off = abs_off;
            if (ok)
                *ok = 0;
            break;
        }
        uint8_t hdr[TAPE_BLOCK_HEADER_LEN];
        ssize_t g = pread_exact2(fd, hdr, sizeof hdr, abs_off);
        if (g < 0)
            return TAPE_ERR_IO;
        if ((size_t)g < sizeof hdr) {
            if (partial_off)
                *partial_off = abs_off;
            if (ok)
                *ok = 0;
            break;
        }
        uint8_t tag = hdr[0];
        uint32_t body_len = rd_u32(hdr + 4);
        uint32_t minb = (tag == 'S') ? TAPE_SERIAL_BODY_FIXED
                       : (tag == 'A') ? 4u : 0u;
        if (minb == 0u || body_len < minb || body_len > 65535u) {
            tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                      (int)seg_index, abs_off, "block",
                      "bad block tag/length at %llu (tag=0x%02x len=%u, "
                      "segment %u)",
                      (unsigned long long)abs_off, tag, body_len, seg_index);
            healthy = 0;
            if (ok)
                *ok = 0;
            if (opts && opts->stop_on_damage)
                break;
            /* cannot resync reliably over a stream; advance one byte */
            pos += 1;
            continue;
        }
        uint64_t need = TAPE_BLOCK_HEADER_LEN + (uint64_t)body_len;
        if (need > remain) {
            if (partial_off)
                *partial_off = abs_off;
            if (ok)
                *ok = 0;
            break;
        }
        uint8_t *body = malloc(body_len ? body_len : 1u);
        if (!body)
            return TAPE_ERR_NO_MEMORY;
        ssize_t g2 = pread_exact2(fd, body, body_len, abs_off + 8);
        if (g2 < 0) {
            free(body);
            return TAPE_ERR_IO;
        }
        if ((uint32_t)g2 < body_len) {
            free(body);
            if (partial_off)
                *partial_off = abs_off;
            if (ok)
                *ok = 0;
            break;
        }
        uint64_t bl = 0;
        int rc = (tag == 'S')
                     ? tape_decode_serial_block(a, seg_index, body, body_len,
                                                body_len, abs_off + 8,
                                                seg_off, density, rev, opts, &bl)
                     : tape_decode_annotation_block(a, seg_index, body,
                                                    body_len, body_len,
                                                    abs_off + 8, rev, density,
                                                    opts, &bl);
        free(body);
        if (rc < 0) {
            healthy = 0;
            if (ok)
                *ok = 0;
            if (opts && opts->stop_on_damage)
                break;
        }
        pos += need;
    }
    if (!healthy) {
        a->segs[seg_index].desc.flags |= TAPE_SEG_DAMAGED;
        if (ok)
            *ok = 0;
    }
    return TAPE_OK;
}
