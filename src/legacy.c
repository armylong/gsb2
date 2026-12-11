/* Legacy supplier book page codec (V1 / V2). */
#include "lb_internal.h"

#include <stdio.h>

static const uint8_t LEGACY_MAGIC[4] = { 'L', 'B', 'P', 'G' };

static uint32_t rec_width_for_version(uint8_t v)
{
    switch (v) {
    case 1: return LB_LEGACY_REC_SIZE_V1;
    case 2: return LB_LEGACY_REC_SIZE_V2;
    default: return 0;
    }
}

int lb_legacy_parse_page(const uint8_t *page, size_t avail,
                         uint64_t page_offset, lb_legacy_page *out,
                         lb_diag_list *diags)
{
    uint8_t version, width;
    uint32_t rec_count, payload_len, want_width;
    uint32_t hdr_crc, page_crc, calc;
    uint32_t max_recs;

    memset(out, 0, sizeof(*out));

    if (avail < LB_LEGACY_HEADER_SIZE) {
        lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, page_offset,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1, 0, 0, 0,
                     "page header needs %u bytes, only %zu available",
                     LB_LEGACY_HEADER_SIZE, avail);
        return -1;
    }
    if (memcmp(page, LEGACY_MAGIC, 4) != 0) {
        lb_diags_add(diags, LB_DIAG_BAD_MAGIC, 1, page_offset,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1, 0, 0, 0,
                     "page magic is %02x%02x%02x%02x",
                     page[0], page[1], page[2], page[3]);
        return -1;
    }

    version = page[4];
    width = page[5];
    if (version == 0 && width == LB_LEGACY_REC_SIZE_V1)
        version = 1; /* a few early builds left the version byte at 0 */
    if (version == 0 && width == LB_LEGACY_REC_SIZE_V2)
        version = 2;

    want_width = rec_width_for_version(version);
    if (want_width == 0) {
        lb_diags_add(diags, LB_DIAG_UNSUPPORTED_VERSION, 1, page_offset + 4,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1, 0, 0, 0,
                     "supplier version byte %u (record width %u)", version,
                     width);
        return -1;
    }
    if (width != want_width) {
        lb_diags_add(diags, LB_DIAG_VERSION_CONFLICT, 1, page_offset + 4,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1, 0, 0, 0,
                     "version %u implies record width %u, page declares %u",
                     version, want_width, width);
        return -1;
    }

    out->version = version;
    out->rec_size = want_width;
    out->flags = rd16(page + 6);
    out->declared_page = rd32(page + 8);
    out->day_index = rd32(page + 12);
    out->handover_id = rd64(page + 16);
    out->handover_epoch = rd64(page + 24);
    out->tz_off_min = rdi32(page + 32);
    rec_count = rd32(page + 36);
    payload_len = rd32(page + 40);
    page_crc = rd32(page + 44);
    hdr_crc = rd32(page + 48);
    max_recs = (LB_LEGACY_PAGE_SIZE - LB_LEGACY_HEADER_SIZE) / want_width;

    /* Header CRC first: it tells us whether the header fields are sane. */
    calc = lb_crc32c_zero_u32(page, 48, 44);
    if (calc != hdr_crc) {
        lb_diags_add(diags, LB_DIAG_CHECKSUM, 1, page_offset + 44,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1,
                     out->declared_page, 0, 0,
                     "header crc %08x, computed %08x: page number and "
                     "handover fields cannot be trusted", hdr_crc, calc);
        return -1;
    }

    if (out->declared_page == 0) {
        lb_diags_add(diags, LB_DIAG_PAGE_UNKNOWN, 1, page_offset + 8,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1, 0, 0, 0,
                     "declared page number is zero");
        return -1;
    }
    if (out->tz_off_min < -14 * 60 || out->tz_off_min > 14 * 60) {
        lb_diags_add(diags, LB_DIAG_LENGTH_CONFLICT, 0, page_offset + 32,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1,
                     out->declared_page, 0, 0,
                     "utc offset %d minutes is out of range",
                     out->tz_off_min);
        return -1;
    }
    if (rec_count > max_recs) {
        lb_diags_add(diags, LB_DIAG_LENGTH_CONFLICT, 1, page_offset + 36,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1,
                     out->declared_page, 0, 0,
                     "record count %u exceeds %u slots for version %u",
                     rec_count, max_recs, version);
        return -1;
    }
    if (payload_len > LB_LEGACY_PAGE_SIZE - LB_LEGACY_HEADER_SIZE) {
        lb_diags_add(diags, LB_DIAG_LENGTH_CONFLICT, 1, page_offset + 40,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1,
                     out->declared_page, 0, 0,
                     "payload length %u exceeds the 960-byte payload window",
                     payload_len);
        return -1;
    }
    if (payload_len != rec_count * want_width) {
        /* Bytes before min() have a definite meaning; past it nothing does. */
        uint32_t useful = payload_len < rec_count * want_width
                              ? payload_len
                              : rec_count * want_width;
        lb_diags_add(diags, LB_DIAG_LENGTH_CONFLICT, 1,
                     page_offset + LB_LEGACY_HEADER_SIZE + useful,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1,
                     out->declared_page, 0, 0,
                     "payload length %u disagrees with %u records x %u bytes",
                     payload_len, rec_count, want_width);
        return -1;
    }

    if (avail < LB_LEGACY_PAGE_SIZE) {
        /* Tail page with missing bytes: individual record CRCs still stand,
         * but the page checksum cannot be verified. */
        lb_diags_add(diags, LB_DIAG_TRUNCATED, 1, page_offset + avail,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1,
                     out->declared_page, 0, 0,
                     "page ends after %zu of %u bytes", avail,
                     LB_LEGACY_PAGE_SIZE);
        out->record_count = rec_count;
        out->payload_len = payload_len;
        out->payload = page + LB_LEGACY_HEADER_SIZE;
        return 1; /* header valid, page checksum unverifiable */
    }

    calc = lb_crc32c_zero_u32(page, LB_LEGACY_PAGE_SIZE, 44);
    if (calc != page_crc) {
        lb_diags_add(diags, LB_DIAG_CHECKSUM, 1,
                     page_offset + LB_LEGACY_HEADER_SIZE,
                     page_offset / LB_LEGACY_PAGE_SIZE + 1,
                     out->declared_page, 0, 0,
                     "page crc %08x, computed %08x", page_crc, calc);
        return -1;
    }

    out->record_count = rec_count;
    out->payload_len = payload_len;
    out->payload = page + LB_LEGACY_HEADER_SIZE;
    return 0;
}

int lb_legacy_decode_record(const lb_legacy_page *pg, uint32_t idx,
                            uint64_t record_offset, lb_record *out,
                            lb_diag_list *diags)
{
    const uint8_t *p;
    uint32_t crc, calc;

    memset(out, 0, sizeof(*out));
    if (idx >= pg->record_count) {
        lb_diags_add(diags, LB_DIAG_RECORD_INVALID, 1, record_offset, 0,
                     pg->declared_page, 0, 0, "record index %u out of range",
                     idx);
        return -1;
    }
    p = pg->payload + (size_t)idx * pg->rec_size;
    crc = rd32(p + (pg->version == 1 ? 12 : 28));
    calc = lb_crc32c(0, p, pg->version == 1 ? 12 : 28);
    if (crc != calc) {
        lb_diags_add(diags, LB_DIAG_RECORD_INVALID, 1, record_offset, 0,
                     pg->declared_page, 0, 0,
                     "record crc %08x, computed %08x", crc, calc);
        return -1;
    }

    if (pg->version == 1) {
        out->segment = rd32(p);
        out->distance_mm = rdi32(p + 4);
        out->raw_local_secs = rd32(p + 8);
        out->direction = 0;
    } else {
        out->segment = rd64(p);
        out->distance_mm = rdi64(p + 8);
        out->raw_local_secs = rd32(p + 16);
        out->direction = (int8_t)p[20];
    }

    if (out->segment == 0) {
        lb_diags_add(diags, LB_DIAG_RECORD_INVALID, 1, record_offset, 0,
                     pg->declared_page, 0, 0, "record has segment number 0");
        return -1;
    }
    if (out->direction < -1 || out->direction > 1) {
        lb_diags_add(diags, LB_DIAG_RECORD_INVALID, 1, record_offset, 0,
                     pg->declared_page, 0, 0,
                     "direction byte %d is not -1/0/1",
                     (int)out->direction);
        return -1;
    }
    if (out->raw_local_secs > 366u * 86400u) {
        lb_diags_add(diags, LB_DIAG_RECORD_INVALID, 1, record_offset, 0,
                     pg->declared_page, 0, 0,
                     "local offset %u seconds exceeds one year",
                     out->raw_local_secs);
        return -1;
    }

    out->source_version = pg->version;
    out->source_page = pg->declared_page;
    out->source_index = (uint16_t)idx;
    out->legacy_rec_slot = (uint32_t)idx;
    out->handover_epoch = pg->handover_epoch;
    out->handover_id = pg->handover_id;
    out->raw_day_index = pg->day_index;
    out->tz_off_min = pg->tz_off_min;
    out->abs_time = (int64_t)(pg->handover_epoch + out->raw_local_secs);
    out->day_index = (uint64_t)lb_floor_div(
        (int64_t)pg->handover_epoch + (int64_t)pg->tz_off_min * 60, 86400);
    return 0;
}

int lb_legacy_build_page(uint8_t page[LB_LEGACY_PAGE_SIZE], uint8_t version,
                         uint32_t declared_page, uint32_t day_index,
                         uint64_t handover_id, uint64_t handover_epoch,
                         int32_t tz_off_min, const lb_record *records,
                         size_t nrecords)
{
    uint32_t width = rec_width_for_version(version);
    uint32_t max_recs;
    size_t i;
    uint32_t hdr_crc, page_crc;

    if (width == 0)
        return -1;
    max_recs = (LB_LEGACY_PAGE_SIZE - LB_LEGACY_HEADER_SIZE) / width;
    if (nrecords > max_recs)
        return -1;

    memset(page, 0, LB_LEGACY_PAGE_SIZE);
    memcpy(page, LEGACY_MAGIC, 4);
    page[4] = version;
    page[5] = (uint8_t)width;
    wr16(page + 6, 0);
    wr32(page + 8, declared_page);
    wr32(page + 12, day_index);
    wr64(page + 16, handover_id);
    wr64(page + 24, handover_epoch);
    wr32(page + 32, (uint32_t)tz_off_min);
    wr32(page + 36, (uint32_t)nrecords);
    wr32(page + 40, (uint32_t)(nrecords * width));

    for (i = 0; i < nrecords; i++) {
        const lb_record *r = &records[i];
        uint8_t *p = page + LB_LEGACY_HEADER_SIZE + i * width;
        if (version == 1) {
            if (r->segment > 0xffffffffull || r->distance_mm < INT32_MIN ||
                r->distance_mm > INT32_MAX)
                return -1;
            wr32(p, (uint32_t)r->segment);
            wr32(p + 4, (uint32_t)(int32_t)r->distance_mm);
            wr32(p + 8, r->raw_local_secs);
            wr32(p + 12, lb_crc32c(0, p, 12));
        } else {
            wr64(p, r->segment);
            wr64(p + 8, (uint64_t)r->distance_mm);
            wr32(p + 16, r->raw_local_secs);
            p[20] = (uint8_t)r->direction;
            p[21] = 0;
            wr16(p + 22, 0);
            wr32(p + 24, 0);
            wr32(p + 28, lb_crc32c(0, p, 28));
        }
    }

    hdr_crc = lb_crc32c_zero_u32(page, 48, 44);
    wr32(page + 48, hdr_crc);
    page_crc = lb_crc32c_zero_u32(page, LB_LEGACY_PAGE_SIZE, 44);
    wr32(page + 44, page_crc);
    return 0;
}
