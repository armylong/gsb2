/*
 * wire.c — RUGA v1 帧编解码、元数据 CRC、TLV 流、各记录类型头体解析/编码
 *
 * 二进制布局见 docs/FORMAT.md。所有整数小端显式读写。
 */
#include "ruga_internal.h"

/* ---------------- 帧 ---------------- */

void ruga_frame_decode(const uint8_t raw[RUGA_FRAME_HEADER_SIZE],
                       ruga_frame_info *fi, int *magic_ok) {
    memset(fi, 0, sizeof(*fi));
    *magic_ok = (memcmp(raw, RUGA_FRAME_MAGIC, 4) == 0);
    fi->type        = raw[4];
    fi->flags       = raw[5];
    fi->hdr_len     = ruga_get_u16le(raw + 6);
    fi->payload_len = ruga_get_u32le(raw + 8);
    fi->meta_crc    = ruga_get_u32le(raw + 12);
    fi->payload_crc = ruga_get_u32le(raw + 16);
    /* [20..24) reserved */
    fi->rec_id      = ruga_get_u64le(raw + 24);
}

uint32_t ruga_frame_meta_crc(const uint8_t frame_raw[RUGA_FRAME_HEADER_SIZE],
                             const uint8_t *hdr, uint32_t hdr_len) {
    uint8_t tmp[RUGA_FRAME_HEADER_SIZE];
    memcpy(tmp, frame_raw, sizeof(tmp));
    ruga_put_u32le(tmp + 12, 0); /* meta_crc 字段自身清零后参与计算 */
    uint32_t r = ruga_crc32_stream(0xffffffffu, tmp, sizeof(tmp));
    if (hdr_len && hdr) r = ruga_crc32_stream(r, hdr, hdr_len);
    return r ^ 0xffffffffu;
}

void ruga_frame_encode(const ruga_frame_info *fi, uint8_t raw[RUGA_FRAME_HEADER_SIZE]) {
    memcpy(raw, RUGA_FRAME_MAGIC, 4);
    raw[4] = fi->type;
    raw[5] = fi->flags;
    ruga_put_u16le(raw + 6, fi->hdr_len);
    ruga_put_u32le(raw + 8, fi->payload_len);
    ruga_put_u32le(raw + 12, fi->meta_crc);
    ruga_put_u32le(raw + 16, fi->payload_crc);
    ruga_put_u32le(raw + 20, 0);
    ruga_put_u64le(raw + 24, fi->rec_id);
}

/* ---------------- TLV 流 ---------------- */

int ruga_tlv_parse_block(const uint8_t *buf, size_t len, ruga_tlv_list *out) {
    size_t pos = 0;
    while (pos < len) {
        if (len - pos < 8) return RUGA_ERR_FORMAT;
        uint16_t tag   = ruga_get_u16le(buf + pos);
        uint16_t flags = ruga_get_u16le(buf + pos + 2);
        uint32_t tlen  = ruga_get_u32le(buf + pos + 4);
        pos += 8;
        if ((uint64_t)pos + tlen > len) return RUGA_ERR_FORMAT;
        if (ruga_tlv_add(out, tag, flags, buf + pos, tlen) != RUGA_OK)
            return RUGA_ERR_NOMEM;
        pos += tlen;
    }
    return RUGA_OK;
}

int ruga_tlv_encode_list(const ruga_tlv_list *l, uint8_t **out, uint32_t *out_len) {
    size_t total = 0;
    for (size_t i = 0; i < l->count; ++i) total += 8 + l->items[i].len;
    if (total > UINT32_MAX) return RUGA_ERR_ARG;
    uint8_t *buf = (uint8_t *)ruga_xmalloc(total ? total : 1);
    size_t pos = 0;
    for (size_t i = 0; i < l->count; ++i) {
        const ruga_tlv *t = &l->items[i];
        ruga_put_u16le(buf + pos, t->tag);
        ruga_put_u16le(buf + pos + 2, t->flags);
        ruga_put_u32le(buf + pos + 4, t->len);
        pos += 8;
        if (t->len) { memcpy(buf + pos, t->data, t->len); pos += t->len; }
    }
    *out = buf;
    *out_len = (uint32_t)total;
    return RUGA_OK;
}

static int tlv_has_tag(const ruga_tlv_list *l, uint16_t tag) {
    for (size_t i = 0; i < l->count; ++i)
        if (l->items[i].tag == tag) return 1;
    return 0;
}

/* 把 ruga_rec 中便捷文本字段补成 TLV（仅当显式 TLV 未提供同标签） */
static int append_text_tlvs(const ruga_rec *r, ruga_tlv_list *dst) {
    struct { uint16_t tag; const char *s; } texts[] = {
        { RUGA_TLV_NAME,   r->name },
        { RUGA_TLV_DESC,   r->desc },
        { RUGA_TLV_NOTE,   r->note },
        { RUGA_TLV_AUTHOR, r->author },
    };
    for (size_t i = 0; i < sizeof(texts) / sizeof(texts[0]); ++i) {
        if (texts[i].s && !tlv_has_tag(&r->tlvs, texts[i].tag)) {
            size_t n = strlen(texts[i].s);
            if (n > UINT32_MAX) return RUGA_ERR_ARG;
            if (ruga_tlv_add(dst, texts[i].tag, 0, texts[i].s, (uint32_t)n) != RUGA_OK)
                return RUGA_ERR_NOMEM;
        }
    }
    return RUGA_OK;
}

/* ---------------- 头体解析 ---------------- */

static void copy_text_tlvs(ruga_rec *r) {
    r->name   = ruga_tlv_dup_string(&r->tlvs, RUGA_TLV_NAME);
    r->desc   = ruga_tlv_dup_string(&r->tlvs, RUGA_TLV_DESC);
    r->note   = ruga_tlv_dup_string(&r->tlvs, RUGA_TLV_NOTE);
    r->author = ruga_tlv_dup_string(&r->tlvs, RUGA_TLV_AUTHOR);
}

ruga_status ruga_parse_record(const ruga_frame_info *fi,
                             const uint8_t *hdr, size_t hdr_len,
                             ruga_rec *out, ruga_diag_list *diags) {
    ruga_rec_init(out);
    out->rec_id = fi->rec_id;
    out->type   = fi->type;

    int ok = 1;
    uint32_t fixed = 0;

    switch (fi->type) {
    case RUGA_REC_INFO:
        fixed = 8;
        if (hdr_len < fixed) ok = 0;
        break;

    case RUGA_REC_PATTERN:
        fixed = 8;
        if (hdr_len < fixed) ok = 0;
        break;

    case RUGA_REC_BASE: {
        fixed = 24;
        if (hdr_len < fixed) { ok = 0; break; }
        out->pattern_ref    = ruga_get_u64le(hdr + 0);
        out->width          = ruga_get_u32le(hdr + 8);
        out->height         = ruga_get_u32le(hdr + 12);
        out->pixel_format   = hdr[16];
        out->palette_entries = ruga_get_u32le(hdr + 20);
        if (out->palette_entries == 0 || out->palette_entries > RUGA_PALETTE_ENTRIES) {
            ok = 0; break;
        }
        size_t pal_bytes = (size_t)out->palette_entries * 3u;
        if (fixed + pal_bytes > hdr_len) { ok = 0; break; }
        memcpy(out->palette, hdr + 24, pal_bytes);
        fixed += (uint32_t)pal_bytes;
        break;
    }

    case RUGA_REC_CHANGE:
        fixed = 24;
        if (hdr_len < fixed) { ok = 0; break; }
        out->pattern_ref  = ruga_get_u64le(hdr + 0);
        out->seq          = ruga_get_u32le(hdr + 8);
        out->created_unix = ruga_get_u64le(hdr + 16);
        break;

    case RUGA_REC_PATCH: {
        fixed = 52;
        if (hdr_len < fixed) { ok = 0; break; }
        out->pattern_ref        = ruga_get_u64le(hdr + 0);
        out->change_ref         = ruga_get_u64le(hdr + 8);
        out->underlay_ref       = ruga_get_u64le(hdr + 16);
        out->underlay_kind      = hdr[24];
        out->pixel_format       = hdr[25];
        out->rect_x             = ruga_get_u32le(hdr + 28);
        out->rect_y             = ruga_get_u32le(hdr + 32);
        out->rect_w             = ruga_get_u32le(hdr + 36);
        out->rect_h             = ruga_get_u32le(hdr + 40);
        out->underlay_payload_crc = ruga_get_u32le(hdr + 44);
        out->palette_entries    = ruga_get_u32le(hdr + 48);
        if (out->palette_entries == 0 || out->palette_entries > RUGA_PALETTE_ENTRIES) {
            ok = 0; break;
        }
        size_t pal_bytes = (size_t)out->palette_entries * 3u;
        if (fixed + pal_bytes > hdr_len) { ok = 0; break; }
        memcpy(out->palette, hdr + 52, pal_bytes);
        fixed += (uint32_t)pal_bytes;
        if (out->underlay_kind != RUGA_UNDERLAY_BASE &&
            out->underlay_kind != RUGA_UNDERLAY_PATCH) ok = 0;
        if (out->pixel_format != RUGA_PF_INDEX8) ok = 0;
        if (out->rect_w == 0 || out->rect_h == 0) ok = 0;
        break;
    }

    case RUGA_REC_NOTE:
        fixed = 16;
        if (hdr_len < fixed) { ok = 0; break; }
        out->pattern_ref = ruga_get_u64le(hdr + 0); /* scope_ref */
        out->pixel_format = hdr[8];                /* NOTE 时复用为 note_kind */
        break;

    case RUGA_REC_INDEX:
        fixed = RUGA_INDEX_HDR_FIXED;
        if (hdr_len < fixed) ok = 0;
        break;

    default:
        /* 未知类型：帧本身完整时打包层仍可按原始字节搬运；语义解析判失败 */
        ok = 0;
        break;
    }

    if (ok && hdr_len > fixed) {
        if (ruga_tlv_parse_block(hdr + fixed, hdr_len - fixed, &out->tlvs) != RUGA_OK)
            ok = 0;
    }

    if (!ok) {
        if (diags)
            ruga_diag_add(diags, RUGA_DIAG_HDR_PARSE, fi->offset, fi->declared_end,
                          fi->rec_id, 0, 0, 0);
        ruga_rec_free(out);
        return RUGA_ERR_FORMAT;
    }

    copy_text_tlvs(out);
    return RUGA_OK;
}

/* ---------------- 头体编码 ---------------- */

ruga_status ruga_encode_header(const ruga_rec *r, uint8_t **out, uint32_t *out_len) {
    ruga_tlv_list all;
    ruga_tlv_list_init(&all);
    /* 先复制显式 TLV（含未知扩展），再补便捷文本 */
    for (size_t i = 0; i < r->tlvs.count; ++i)
        if (ruga_tlv_add(&all, r->tlvs.items[i].tag, r->tlvs.items[i].flags,
                         r->tlvs.items[i].data, r->tlvs.items[i].len) != RUGA_OK) {
            ruga_tlv_list_free(&all);
            return RUGA_ERR_NOMEM;
        }
    if (append_text_tlvs(r, &all) != RUGA_OK) {
        ruga_tlv_list_free(&all);
        return RUGA_ERR_NOMEM;
    }
    uint8_t *tlv_buf = NULL;
    uint32_t tlv_len = 0;
    if (ruga_tlv_encode_list(&all, &tlv_buf, &tlv_len) != RUGA_OK) {
        ruga_tlv_list_free(&all);
        return RUGA_ERR_ARG;
    }
    ruga_tlv_list_free(&all);

    uint32_t fixed = 0;
    switch (r->type) {
    case RUGA_REC_INFO:
        fixed = 8; break;
    case RUGA_REC_PATTERN:
        fixed = 8; break;
    case RUGA_REC_CHANGE:
        fixed = 24; break;
    case RUGA_REC_NOTE:
        fixed = 16; break;
    case RUGA_REC_INDEX:
        fixed = RUGA_INDEX_HDR_FIXED; break;
    case RUGA_REC_BASE:
    case RUGA_REC_PATCH:
        if (r->palette_entries == 0 || r->palette_entries > RUGA_PALETTE_ENTRIES) {
            free(tlv_buf);
            return RUGA_ERR_ARG;
        }
        fixed = (r->type == RUGA_REC_BASE ? 24u : 52u) +
                r->palette_entries * 3u;
        break;
    default:
        free(tlv_buf);
        return RUGA_ERR_ARG;
    }
    uint64_t total64 = (uint64_t)fixed + tlv_len;
    if (total64 > UINT16_MAX) { /* 帧头 hdr_len 为 u16 */
        free(tlv_buf);
        return RUGA_ERR_ARG;
    }
    uint32_t total = (uint32_t)total64;
    uint8_t *buf = (uint8_t *)ruga_xmalloc(total ? total : 1);
    memset(buf, 0, total);

    switch (r->type) {
    case RUGA_REC_INFO:
        ruga_put_u32le(buf + 4, 1); /* schema version */
        break;
    case RUGA_REC_PATTERN:
        break;
    case RUGA_REC_BASE:
        ruga_put_u64le(buf + 0, r->pattern_ref);
        ruga_put_u32le(buf + 8, r->width);
        ruga_put_u32le(buf + 12, r->height);
        buf[16] = r->pixel_format ? r->pixel_format : RUGA_PF_INDEX8;
        ruga_put_u32le(buf + 20, r->palette_entries);
        memcpy(buf + 24, r->palette, (size_t)r->palette_entries * 3u);
        break;
    case RUGA_REC_CHANGE:
        ruga_put_u64le(buf + 0, r->pattern_ref);
        ruga_put_u32le(buf + 8, r->seq);
        ruga_put_u64le(buf + 16, r->created_unix);
        break;
    case RUGA_REC_PATCH:
        ruga_put_u64le(buf + 0, r->pattern_ref);
        ruga_put_u64le(buf + 8, r->change_ref);
        ruga_put_u64le(buf + 16, r->underlay_ref);
        buf[24] = r->underlay_kind;
        buf[25] = r->pixel_format ? r->pixel_format : RUGA_PF_INDEX8;
        ruga_put_u16le(buf + 26, 0);
        ruga_put_u32le(buf + 28, r->rect_x);
        ruga_put_u32le(buf + 32, r->rect_y);
        ruga_put_u32le(buf + 36, r->rect_w);
        ruga_put_u32le(buf + 40, r->rect_h);
        ruga_put_u32le(buf + 44, r->underlay_payload_crc);
        ruga_put_u32le(buf + 48, r->palette_entries);
        memcpy(buf + 52, r->palette, (size_t)r->palette_entries * 3u);
        break;
    case RUGA_REC_NOTE:
        ruga_put_u64le(buf + 0, r->pattern_ref); /* scope_ref */
        buf[8] = (uint8_t)(r->pixel_format ? r->pixel_format : 1); /* note_kind */
        break;
    case RUGA_REC_INDEX:
        ruga_put_u32le(buf + 0, 1); /* index version */
        /* entry count 由 writer 直接写头体时另行构造；这里 r 不带 count，
         * 故 INDEX 头体不走本函数。 */
        break;
    }
    if (tlv_len) memcpy(buf + fixed, tlv_buf, tlv_len);
    free(tlv_buf);
    *out = buf;
    *out_len = total;
    return RUGA_OK;
}
