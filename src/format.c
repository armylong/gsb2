/* Archive header, footer, record and page codecs. */
#include "lb_internal.h"

#include <stdio.h>

static const uint8_t ARCH_MAGIC[8] = { 'L', 'B', 'A', 'R', 'C', 'H', '0', '1' };
static const uint8_t FOOT_MAGIC[8] = { 'L', 'B', 'F', 'T', 'R', '0', '0', '1' };

void lb_archive_encode_record(uint8_t *p, const lb_record *r)
{
    memset(p, 0, LB_ARCHIVE_REC_SIZE);
    wr64(p, r->segment);
    wr64(p + 8, (uint64_t)r->distance_mm);
    wr64(p + 16, (uint64_t)r->abs_time);
    wr64(p + 24, r->handover_epoch);
    wr64(p + 32, r->handover_id);
    wr32(p + 40, r->raw_local_secs);
    wr32(p + 44, r->raw_day_index);
    wr32(p + 48, (uint32_t)r->day_index);
    wr32(p + 52, (uint32_t)r->tz_off_min);
    p[56] = (uint8_t)r->direction;
    p[57] = r->source_version;
    p[58] = (uint8_t)(r->source_index > 255 ? 255 : r->source_index);
    p[59] = (uint8_t)(r->flags & 0xFF);
    wr16(p + 60, r->dup_group);
    wr16(p + 62, r->source_index);
    wr32(p + 64, r->source_page);
}

int lb_archive_decode_record(const uint8_t *p, lb_record *r)
{
    memset(r, 0, sizeof(*r));
    r->segment = rd64(p);
    r->distance_mm = (int64_t)rd64(p + 8);
    r->abs_time = (int64_t)rd64(p + 16);
    r->handover_epoch = rd64(p + 24);
    r->handover_id = rd64(p + 32);
    r->raw_local_secs = rd32(p + 40);
    r->raw_day_index = rd32(p + 44);
    r->day_index = rd32(p + 48);
    r->tz_off_min = (int32_t)rd32(p + 52);
    r->direction = (int8_t)p[56];
    r->source_version = p[57];
    r->legacy_rec_slot = p[58];
    /* legacy_rec_slot is the canonical ordering key; the 8-bit field above
     * is a convenience copy for readers that only print a slot. */
    r->flags = p[59];
    r->dup_group = rd16(p + 60);
    r->source_index = rd16(p + 62);
    r->legacy_rec_slot = r->source_index;
    r->source_page = rd32(p + 64);
    return 0;
}

void lb_archive_encode_header(uint8_t *hdr, const lb_archive_header *h)
{
    memset(hdr, 0, LB_ARCHIVE_HEADER_SIZE);
    memcpy(hdr, ARCH_MAGIC, 8);
    wr32(hdr + 8, h->version);
    wr32(hdr + 12, h->page_size);
    wr32(hdr + 16, h->record_size);
    wr32(hdr + 20, h->flags);
    wr64(hdr + 24, LB_ARCHIVE_HEADER_SIZE);
    wr64(hdr + 32, h->data_page_count);
    wr64(hdr + 40, h->record_count);
    wr64(hdr + 48, h->index_offset);
    wr64(hdr + 56, h->index_entries);
    wr64(hdr + 64, h->damage_offset);
    wr64(hdr + 72, h->damage_entries);
    wr64(hdr + 80, h->footer_offset);
    wr64(hdr + 88, h->source_size);
    wr64(hdr + 96, h->source_pages);
    wr64(hdr + 104, h->source_pages_good);
    wr64(hdr + 112, h->source_pages_bad);
    wr64(hdr + 120, h->dup_groups);
    wr64(hdr + 128, (uint64_t)h->created_epoch);
    wr64(hdr + 136, 0);
    memcpy(hdr + 200, h->uuid, 16);
    wr32(hdr + 232, 0);
    wr32(hdr + 232, lb_crc32c_zero_u32(hdr, 236, 232));
}

int lb_archive_decode_header(const uint8_t *hdr, lb_archive_header *h,
                             lb_diag_list *diags)
{
    uint32_t crc;
    memset(h, 0, sizeof(*h));
    if (memcmp(hdr, ARCH_MAGIC, 8) != 0) {
        lb_diags_add(diags, LB_DIAG_BAD_MAGIC, 1, 0, 0, 0, 0, 0,
                     "not a linebook archive");
        return -1;
    }
    crc = rd32(hdr + 232);
    if (crc != lb_crc32c_zero_u32(hdr, 236, 232)) {
        lb_diags_add(diags, LB_DIAG_CHECKSUM, 1, 232, 0, 0, 0, 0,
                     "archive header crc mismatch");
        return -1;
    }
    h->version = rd32(hdr + 8);
    h->page_size = rd32(hdr + 12);
    h->record_size = rd32(hdr + 16);
    h->flags = rd32(hdr + 20);
    h->data_page_count = rd64(hdr + 32);
    h->record_count = rd64(hdr + 40);
    h->index_offset = rd64(hdr + 48);
    h->index_entries = rd64(hdr + 56);
    h->damage_offset = rd64(hdr + 64);
    h->damage_entries = rd64(hdr + 72);
    h->footer_offset = rd64(hdr + 80);
    h->source_size = rd64(hdr + 88);
    h->source_pages = rd64(hdr + 96);
    h->source_pages_good = rd64(hdr + 104);
    h->source_pages_bad = rd64(hdr + 112);
    h->dup_groups = rd64(hdr + 120);
    h->created_epoch = (int64_t)rd64(hdr + 128);
    memcpy(h->uuid, hdr + 200, 16);
    if (h->version != 1) {
        lb_diags_add(diags, LB_DIAG_UNSUPPORTED_VERSION, 1, 8, 0, 0, 0, 0,
                     "archive format version %u", h->version);
        return -1;
    }
    if (h->page_size != LB_ARCHIVE_PAGE_SIZE ||
        h->record_size != LB_ARCHIVE_REC_SIZE) {
        lb_diags_add(diags, LB_DIAG_LENGTH_CONFLICT, 1, 12, 0, 0, 0, 0,
                     "page size %u / record size %u not supported",
                     h->page_size, h->record_size);
        return -1;
    }
    return 0;
}

void lb_footer_encode(uint8_t *out, const lb_archive_header *h,
                      uint64_t index_hash, uint64_t damage_hash)
{
    memset(out, 0, LB_FOOTER_SIZE);
    memcpy(out, FOOT_MAGIC, 8);
    wr64(out + 8, h->index_offset);
    wr64(out + 16, h->index_entries);
    wr64(out + 24, h->damage_offset);
    wr64(out + 32, h->damage_entries);
    wr64(out + 40, h->data_page_count);
    wr64(out + 48, h->record_count);
    wr64(out + 56, index_hash);
    wr64(out + 64, damage_hash);
    wr32(out + 72, lb_crc32c(0, out, 72));
}

int lb_footer_decode(const uint8_t *in, lb_archive_header *h,
                     uint64_t *index_hash, uint64_t *damage_hash,
                     lb_diag_list *diags)
{
    if (memcmp(in, FOOT_MAGIC, 8) != 0) {
        lb_diags_add(diags, LB_DIAG_BAD_MAGIC, 1, h->footer_offset, 0, 0, 0, 0,
                     "archive footer magic missing");
        return -1;
    }
    if (rd32(in + 72) != lb_crc32c(0, in, 72)) {
        lb_diags_add(diags, LB_DIAG_CHECKSUM, 1, h->footer_offset, 0, 0, 0, 0,
                     "archive footer crc mismatch");
        return -1;
    }
    *index_hash = rd64(in + 56);
    *damage_hash = rd64(in + 64);
    if (rd64(in + 8) != h->index_offset ||
        rd64(in + 16) != h->index_entries ||
        rd64(in + 24) != h->damage_offset ||
        rd64(in + 32) != h->damage_entries ||
        rd64(in + 40) != h->data_page_count ||
        rd64(in + 48) != h->record_count) {
        lb_diags_add(diags, LB_DIAG_INDEX_MISMATCH, 1, h->footer_offset, 0, 0,
                     0, 0, "footer disagrees with archive header");
        return -1;
    }
    return 0;
}
