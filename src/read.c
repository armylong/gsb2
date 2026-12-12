/* read.c — sequential decoder for offline packages. */
#include "tape_internal.h"
#include <stdio.h>

void archive_free_contents(TapeArchive *a)
{
    if (!a)
        return;
    for (uint32_t i = 0; i < a->seg_count; i++) {
        free(a->segs[i].serials);
        for (uint32_t j = 0; j < a->segs[i].block_n; j++)
            free(a->segs[i].blocks[j].body);
        free(a->segs[i].blocks);
        free(a->segs[i].anns);
    }
    free(a->segs);
    for (uint32_t i = 0; i < a->all_ann_count; i++)
        free(a->all_anns[i].text);
    free(a->all_anns);
    free(a->all_serials);
    free(a->dups);
    memset(a, 0, sizeof *a);
}

void tape_free(TapeArchive *arch)
{
    if (!arch)
        return;
    archive_free_contents(arch);
    free(arch);
}

TapeArchive *archive_new_internal(void)
{
    TapeArchive *a = calloc(1, sizeof *a);
    if (!a)
        return NULL;
    a->write_opts.strict_generations = 0;
    a->write_opts.emit_measured_ranges = 1;
    return a;
}

int tape_grow(void **p, uint32_t *cap, uint32_t need, size_t elem)
{
    if (need <= *cap)
        return 1;
    uint32_t ncap = *cap ? *cap : 8;
    while (ncap < need) {
        if (ncap > UINT32_MAX / 2u) {
            ncap = need;
            break;
        }
        ncap *= 2u;
    }
    void *np = realloc(*p, (size_t)ncap * elem);
    if (!np)
        return 0;
    *p = np;
    *cap = ncap;
    return 1;
}

TapeStatus tape_archive_add_segment(TapeArchive *a, const TapeSegment *desc,
                                    StoredSegment **out)
{
    if (!tape_grow((void **)&a->segs, &a->seg_cap, a->seg_count + 1,
                   sizeof *a->segs))
        return TAPE_ERR_NO_MEMORY;
    StoredSegment *s = &a->segs[a->seg_count];
    memset(s, 0, sizeof *s);
    s->desc = *desc;
    s->desc.index = a->seg_count;
    a->seg_count++;
    if (desc->rev >= 1 && desc->rev <= 31)
        a->info.revs_seen |= 1u << desc->rev;
    if (out)
        *out = s;
    return TAPE_OK;
}

TapeStatus tape_archive_add_serial(TapeArchive *a, uint32_t seg_index,
                                   const TapeSerial *s)
{
    if (!tape_grow((void **)&a->all_serials, &a->all_cap, a->all_count + 1,
                   sizeof *a->all_serials))
        return TAPE_ERR_NO_MEMORY;
    TapeSerial copy = *s;
    copy.segment_index = seg_index;
    copy.block_index = a->all_count;
    a->all_serials[a->all_count++] = copy;
    a->info.serial_count++;
    StoredSegment *seg = &a->segs[seg_index];
    if (!tape_grow((void **)&seg->serials, &seg->serial_cap,
                   seg->desc.serial_count + 1, sizeof *seg->serials))
        return TAPE_ERR_NO_MEMORY;
    seg->serials[seg->desc.serial_count++] = copy;
    return TAPE_OK;
}

TapeStatus tape_archive_add_annotation(TapeArchive *a, uint32_t seg_index,
                                       const TapeAnnotation *ann)
{
    TapeAnnotation copy = *ann;
    copy.segment_index = seg_index;
    if (!tape_grow((void **)&a->all_anns, &a->all_ann_cap, a->all_ann_count + 1,
                   sizeof *a->all_anns))
        return TAPE_ERR_NO_MEMORY;
    a->all_anns[a->all_ann_count++] = copy;
    a->info.annotation_count++;
    StoredSegment *seg = &a->segs[seg_index];
    if (!tape_grow((void **)&seg->anns, &seg->ann_cap,
                   seg->desc.annotation_count + 1, sizeof *seg->anns))
        return TAPE_ERR_NO_MEMORY;
    seg->anns[seg->desc.annotation_count++] = copy;
    return TAPE_OK;
}

TapeStatus tape_segment_keep_block(StoredSegment *seg, uint8_t tag,
                                   uint32_t body_len, const uint8_t *body)
{
    if (!tape_grow((void **)&seg->blocks, &seg->block_cap, seg->block_n + 1,
                   sizeof *seg->blocks))
        return TAPE_ERR_NO_MEMORY;
    BlockRef *b = &seg->blocks[seg->block_n];
    b->tag = tag;
    b->body_len = body_len;
    b->body = malloc(body_len ? body_len : 1);
    if (!b->body)
        return TAPE_ERR_NO_MEMORY;
    memcpy(b->body, body, body_len);
    seg->block_n++;
    return TAPE_OK;
}

TapeStatus tape_archive_add_duplicate(TapeArchive *a, const TapeDuplicate *d)
{
    if (!tape_grow((void **)&a->dups, &a->dup_cap, a->dup_count + 1,
                   sizeof *a->dups))
        return TAPE_ERR_NO_MEMORY;
    a->dups[a->dup_count++] = *d;
    a->info.duplicate_count = a->dup_count;
    return TAPE_OK;
}

/* ---- annotation block ------------------------------------------------- */
int tape_decode_annotation_block(TapeArchive *a, uint32_t seg_index,
                                   const uint8_t *body, uint32_t body_len,
                                   uint64_t avail, uint64_t body_file_off,
                                   uint8_t rev, uint8_t density,
                                   const TapeReadOptions *opts,
                                   uint64_t *block_len)
{
    if (body_len < 4u) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                  (int)seg_index, body_file_off, "annotation",
                  "annotation body too short (%u)", body_len);
        return -1;
    }
    if (body_len > avail)
        return -2;
    TapeAnnotation ann;
    memset(&ann, 0, sizeof ann);
    ann.segment_index = seg_index;
    ann.file_offset = body_file_off;
    ann.opaque = body[0] != 0;
    uint32_t n = body_len - 4u;
    const uint8_t *src = body + 4;
    ann.text_len = n;
    char *t = (char *)calloc((size_t)n + 1u, 1u);
    if (!t)
        return -1;
    memcpy(t, src, n);
    t[n] = '\0';
    ann.text = t;
    if (ann.opaque)
        a->opaque_annotations_seen = 1;
    TapeStatus st = tape_archive_add_annotation(a, seg_index, &ann);
    if (st != TAPE_OK) {
        free(t);
        return -1;
    }
    if (tape_segment_keep_block(&a->segs[seg_index], 'A', body_len, body) !=
        TAPE_OK) {
        /* annotation already added; body copy failed — still a memory issue */
    }
    *block_len = TAPE_BLOCK_HEADER_LEN + body_len;
    return 0;
}

/* ---- serial block ----------------------------------------------------- */
/* Returns 0 ok, -1 malformed, -2 incomplete. */
int tape_decode_serial_block(TapeArchive *a, uint32_t seg_index,
                               const uint8_t *body, uint32_t body_len,
                               uint64_t avail, uint64_t body_file_off,
                               uint64_t seg_off, uint8_t density, uint8_t rev,
                               const TapeReadOptions *opts, uint64_t *block_len)
{
    if (body_len < TAPE_SERIAL_BODY_FIXED) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                  (int)seg_index, body_file_off, "serial",
                  "serial block body too short (%u < %u)", body_len,
                  (unsigned)TAPE_SERIAL_BODY_FIXED);
        return -1;
    }
    if (body_len > avail)
        return -2;
    uint8_t dlen = body[0];
    uint16_t sflags = rd_u16(body + 2);
    uint32_t check_len = rd_u32(body + 20);
    uint32_t pad_len = rd_u32(body + 24);
    const uint8_t *digits = body + TAPE_SERIAL_BODY_FIXED;
    const uint8_t *check = digits + dlen;
    if (dlen == 0 || dlen > 15) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                  (int)seg_index, body_file_off, "serial",
                  "serial digit count %u out of range (segment %u)", dlen,
                  seg_index);
        return -1;
    }
    if ((uint32_t)dlen + check_len > body_len - TAPE_SERIAL_BODY_FIXED) {
        tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                  (int)seg_index, body_file_off, "serial",
                  "digits/check overrun body (dlen=%u check=%u body=%u)",
                  dlen, check_len, body_len);
        return -1;
    }
    TapeSerial s;
    memset(&s, 0, sizeof s);
    for (uint32_t i = 0; i < dlen; i++) {
        if (digits[i] < '0' || digits[i] > '9') {
            tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                      (int)seg_index, body_file_off, "serial",
                      "non-digit byte 0x%02x at digit %u (segment %u)",
                      digits[i], i, seg_index);
            return -1;
        }
        s.serial[i] = (char)digits[i];
    }
    s.serial[dlen] = '\0';
    s.rev = rev;
    s.density = density;
    s.flags = (uint16_t)sflags;
    s.length = dlen;
    s.file_offset = body_file_off;
    uint64_t bp = tape_density_bits_per_byte(density);
    s.bits.seg_start_bit = (body_file_off - seg_off) * bp;
    s.bits.seg_end_bit = s.bits.seg_start_bit + (uint64_t)dlen * bp;
    s.bits.start_bit = body_file_off * bp;
    s.bits.end_bit = s.bits.start_bit + (uint64_t)dlen * bp;
    if (pad_len && density == TAPE_DENSITY_FINE) {
        /* padding occupies physical bits before the digits in fine scans */
        uint64_t padbits = (uint64_t)pad_len * bp;
        if (s.bits.seg_start_bit >= padbits) {
            s.bits.seg_start_bit -= padbits;
            s.bits.start_bit -= padbits;
        }
    }
    uint32_t clen = check_len;
    if (clen >= sizeof s.checkmarks)
        clen = (uint32_t)sizeof s.checkmarks - 1;
    for (uint32_t i = 0; i < clen; i++)
        s.checkmarks[i] = (char)check[i];
    s.checkmarks[clen] = '\0';
    snprintf(s.source, sizeof s.source, "%s", a->segs[seg_index].desc.source);

    char why[128];
    int flag = tape_rev_check_serial(rev, s.serial, dlen, pad_len, why,
                                     sizeof why);
    if (flag) {
        s.flags |= (uint16_t)flag;
        TapeStatus code = (flag & TAPE_SERIAL_CHECK_FAIL) ? TAPE_ERR_FORMAT
                                                          : TAPE_ERR_DAMAGED;
        tape_emit(opts, code, TAPE_DIAG_WARN, rev, density, (int)seg_index,
                  body_file_off, "serial", "%s (segment %u, %s)", why,
                  seg_index, tape_rev_str(rev));
    }
    /* width collision with another generation = shared opening trap.  We
     * keep this segment's reading, and say which generation it used. */
    for (int other = TAPE_REV1; other <= TAPE_REV4; other++) {
        const TapeRevRule *r = tape_rev_rule(other);
        if (r && other != rev && r->width == dlen && !flag) {
            tape_emit(opts, TAPE_ERR_DAMAGED, TAPE_DIAG_WARN, rev, density,
                      (int)seg_index, body_file_off, "serial",
                      "'%.*s' looks like %s width; decoded as %s in segment %u "
                      "and not truncated to another generation",
                      (int)dlen, s.serial, tape_rev_str(other),
                      tape_rev_str(rev), seg_index);
        }
    }
    if (check_len) {
        uint32_t expect = tape_rev_expected_check(rev, s.serial, dlen);
        uint64_t got = tape_digits_value(s.checkmarks, clen);
        if (got != UINT64_MAX && got != expect) {
            s.flags |= TAPE_SERIAL_CHECK_FAIL;
            tape_emit(opts, TAPE_ERR_DAMAGED, TAPE_DIAG_WARN, rev, density,
                      (int)seg_index, body_file_off, "checkmarks",
                      "check '%s' != expected %u for %s (segment %u)",
                      s.checkmarks, expect, tape_rev_str(rev), seg_index);
        }
    }
    /* shared opening across the segment boundary */
    for (uint32_t prev = seg_index; prev > 0;) {
        prev--;
        StoredSegment *ps = &a->segs[prev];
        if (ps->desc.serial_count == 0)
            continue;
        TapeSerial *last = &ps->serials[ps->desc.serial_count - 1];
        size_t ll = strlen(last->serial);
        if (tape_is_prefix(last->serial, (uint32_t)ll, s.serial, dlen) ||
            tape_is_prefix(s.serial, dlen, last->serial, (uint32_t)ll)) {
            tape_emit(opts, TAPE_ERR_DAMAGED, TAPE_DIAG_WARN, rev, density,
                      (int)seg_index, body_file_off, "serial",
                      "'%.*s' (seg %u %s) shares an opening with '%.*s' "
                      "(seg %u %s); both kept whole",
                      (int)dlen, s.serial, seg_index, tape_rev_str(rev),
                      (int)ll, last->serial, ps->desc.index,
                      tape_rev_str(ps->desc.rev));
        }
        break;
    }
    if (tape_archive_add_serial(a, seg_index, &s) != TAPE_OK)
        return -1;
    if (tape_segment_keep_block(&a->segs[seg_index], 'S', body_len, body) !=
        TAPE_OK)
        return -1;
    *block_len = TAPE_BLOCK_HEADER_LEN + body_len;
    return 0;
}

/* ---- segment payload --------------------------------------------------- */
static int resync(const uint8_t *payload, uint64_t from, uint64_t end,
                  uint64_t *out)
{
    for (uint64_t scan = from; scan + TAPE_BLOCK_HEADER_LEN <= end; scan++) {
        uint8_t t2 = payload[scan];
        uint32_t bl2 = rd_u32(payload + scan + 4);
        uint32_t minb = (t2 == 'S') ? TAPE_SERIAL_BODY_FIXED
                        : (t2 == 'A') ? 4u : 0u;
        if (minb != 0u && bl2 >= minb && bl2 <= 65535u &&
            scan + TAPE_BLOCK_HEADER_LEN + (uint64_t)bl2 <= end) {
            *out = scan;
            return 1;
        }
    }
    return 0;
}

TapeStatus tape_decode_segment_payload(TapeArchive *a, uint32_t seg_index,
                                       const uint8_t *payload, uint64_t have,
                                       uint64_t payload_len,
                                       uint64_t seg_file_off,
                                       uint64_t preamble_len,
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
                  (int)seg_index, seg_file_off, "preamble",
                  "preamble %llu exceeds payload %llu (segment %u)",
                  (unsigned long long)preamble_len,
                  (unsigned long long)payload_len, seg_index);
        if (ok)
            *ok = 0;
        a->segs[seg_index].desc.flags |= TAPE_SEG_DAMAGED;
        return TAPE_ERR_FORMAT;
    }
    uint64_t end = payload_len < have ? payload_len : have;
    uint64_t pos = preamble_len;
    while (pos < end) {
        uint64_t remain = end - pos;
        if (remain < TAPE_BLOCK_HEADER_LEN) {
            if (partial_off)
                *partial_off = seg_file_off + pos;
            if (ok)
                *ok = 0;
            break;
        }
        const uint8_t *h = payload + pos;
        uint8_t tag = h[0];
        uint32_t body_len = rd_u32(h + 4);
        uint32_t minb = (tag == 'S') ? TAPE_SERIAL_BODY_FIXED
                       : (tag == 'A') ? 4u : 0u;
        if (minb == 0u || body_len < minb || body_len > 65535u) {
            tape_emit(opts, TAPE_ERR_FORMAT, TAPE_DIAG_ERROR, rev, density,
                      (int)seg_index, seg_file_off + pos, "block",
                      "bad block tag/length at payload+%llu (tag=0x%02x "
                      "len=%u, segment %u)",
                      (unsigned long long)pos, tag, body_len, seg_index);
            healthy = 0;
            uint64_t npos;
            if (!resync(payload, pos + 1, end, &npos)) {
                if (partial_off)
                    *partial_off = seg_file_off + pos;
                if (ok)
                    *ok = 0;
                break;
            }
            pos = npos;
            continue;
        }
        uint64_t avail = remain - TAPE_BLOCK_HEADER_LEN;
        uint64_t block_bytes = 0;
        int rc = (tag == 'S')
                     ? tape_decode_serial_block(a, seg_index, payload + pos + 8,
                                           body_len, avail,
                                           seg_file_off + pos + 8, seg_file_off,
                                           density, rev, opts, &block_bytes)
                     : tape_decode_annotation_block(a, seg_index, payload + pos + 8,
                                               body_len, avail,
                                               seg_file_off + pos + 8, rev,
                                               density, opts, &block_bytes);
        if (rc == -2) {
            if (partial_off)
                *partial_off = seg_file_off + pos;
            if (ok)
                *ok = 0;
            break;
        }
        if (rc < 0) {
            healthy = 0;
            pos += TAPE_BLOCK_HEADER_LEN + (uint64_t)body_len;
            if (opts && opts->stop_on_damage)
                break;
            continue;
        }
        pos += block_bytes;
    }
    if (pos >= end && have < payload_len) {
        if (ok)
            *ok = 0;
        if (partial_off && *partial_off == UINT64_MAX)
            *partial_off = seg_file_off + have;
        tape_emit(opts, TAPE_ERR_TRUNCATED, TAPE_DIAG_ERROR, rev, density,
                  (int)seg_index, seg_file_off + have, "payload",
                  "segment %u ends inside declared payload (%llu of %llu "
                  "bytes present)", seg_index, (unsigned long long)have,
                  (unsigned long long)payload_len);
    } else if (pos < payload_len) {
        /* bytes declared but not present: incomplete tail */
        if (partial_off && *partial_off == UINT64_MAX)
            *partial_off = seg_file_off + pos;
        if (ok)
            *ok = 0;
    }
    if (!healthy) {
        a->segs[seg_index].desc.flags |= TAPE_SEG_DAMAGED;
        if (ok)
            *ok = 0;
    }
    return TAPE_OK;
}

/* ---- duplicates across adjacent segments ------------------------------- */
void tape_link_duplicates(TapeArchive *a)
{
    for (uint32_t i = 0; i + 1 < a->seg_count; i++) {
        StoredSegment *sa = &a->segs[i];
        StoredSegment *sb = &a->segs[i + 1];
        for (uint32_t x = 0; x < sa->desc.serial_count; x++) {
            for (uint32_t y = 0; y < sb->desc.serial_count; y++) {
                if (strcmp(sa->serials[x].serial, sb->serials[y].serial) != 0)
                    continue;
                TapeDuplicate d;
                memset(&d, 0, sizeof d);
                snprintf(d.serial, sizeof d.serial, "%s", sa->serials[x].serial);
                d.segment_a = i;
                d.block_a = sa->serials[x].block_index;
                d.segment_b = i + 1;
                d.block_b = sb->serials[y].block_index;
                d.file_offset_a = sa->serials[x].file_offset;
                d.file_offset_b = sb->serials[y].file_offset;
                snprintf(d.source_a, sizeof d.source_a, "%s",
                         sa->serials[x].source);
                snprintf(d.source_b, sizeof d.source_b, "%s",
                         sb->serials[y].source);
                tape_archive_add_duplicate(a, &d);
                sa->serials[x].flags |= TAPE_SERIAL_DUPLICATE;
                sb->serials[y].flags |= TAPE_SERIAL_DUPLICATE;
            }
        }
    }
}
