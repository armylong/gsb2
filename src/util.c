/*
 * util.c — 内存辅助、状态串、诊断/TLV 动态数组、诊断中文文案
 */
#include "ruga_internal.h"

/* ---------------- 内存 ---------------- */

void *ruga_xmalloc(size_t n) {
    void *p = malloc(n ? n : 1);
    if (!p) {
        fprintf(stderr, "ruga: 内存分配失败 (%zu 字节)\n", n);
        exit(2);
    }
    return p;
}

void *ruga_xcalloc(size_t n, size_t sz) {
    void *p = calloc(n ? n : 1, sz ? sz : 1);
    if (!p) {
        fprintf(stderr, "ruga: 内存分配失败 (%zu*%zu)\n", n, sz);
        exit(2);
    }
    return p;
}

void *ruga_xrealloc(void *p, size_t n) {
    void *q = realloc(p, n ? n : 1);
    if (!q) {
        fprintf(stderr, "ruga: 内存重分配失败 (%zu 字节)\n", n);
        exit(2);
    }
    return q;
}

char *ruga_xstrdup(const char *s) {
    if (!s) return NULL;
    size_t n = strlen(s) + 1;
    char *p = (char *)ruga_xmalloc(n);
    memcpy(p, s, n);
    return p;
}

/* ---------------- 状态 ---------------- */

const char *ruga_status_str(ruga_status st) {
    switch (st) {
        case RUGA_OK:             return "成功";
        case RUGA_ERR_ARG:        return "参数错误";
        case RUGA_ERR_NOMEM:      return "内存不足";
        case RUGA_ERR_IO:         return "文件读写失败";
        case RUGA_ERR_TRUNC:      return "数据不完整（截断）";
        case RUGA_ERR_FORMAT:     return "档格式损坏或魔数错误";
        case RUGA_ERR_CRC:        return "校验和不符";
        case RUGA_ERR_REF:        return "来源引用无法成立";
        case RUGA_ERR_RANGE:       return "范围非法";
    }
    return "未知错误";
}

/* ---------------- 诊断列表 ---------------- */

void ruga_diag_list_init(ruga_diag_list *l) {
    l->items = NULL; l->count = 0; l->cap = 0;
}

void ruga_diag_list_free(ruga_diag_list *l) {
    if (!l) return;
    free(l->items);
    l->items = NULL; l->count = l->cap = 0;
}

int ruga_diag_add(ruga_diag_list *l, int code, uint64_t off, uint64_t end,
                  uint64_t rec_id, uint64_t a0, uint64_t a1, uint64_t a2) {
    if (l->count == l->cap) {
        size_t nc = l->cap ? l->cap * 2 : 16;
        l->items = (ruga_diag *)ruga_xrealloc(l->items, nc * sizeof(ruga_diag));
        l->cap = nc;
    }
    ruga_diag *d = &l->items[l->count++];
    d->code = code; d->offset = off; d->end = end; d->rec_id = rec_id;
    d->arg0 = a0; d->arg1 = a1; d->arg2 = a2;
    return RUGA_OK;
}

int ruga_diag_addf(ruga_diag_list *l, int code, uint64_t off, uint64_t end,
                   uint64_t rec_id, uint64_t a0, uint64_t a1, uint64_t a2) {
    return ruga_diag_add(l, code, off, end, rec_id, a0, a1, a2);
}

const char *ruga_diag_code_name(int code) {
    switch (code) {
        case RUGA_DIAG_NONE:                 return "NONE";
        case RUGA_DIAG_FILE_HEADER_SHORT:    return "FILE_HEADER_SHORT";
        case RUGA_DIAG_FILE_HEADER_MAGIC:    return "FILE_HEADER_MAGIC";
        case RUGA_DIAG_FILE_HEADER_CRC:      return "FILE_HEADER_CRC";
        case RUGA_DIAG_FRAME_HEADER_SHORT:   return "FRAME_HEADER_SHORT";
        case RUGA_DIAG_FRAME_BAD_MAGIC:      return "FRAME_BAD_MAGIC";
        case RUGA_DIAG_FRAME_LENGTH_SANITY:  return "FRAME_LENGTH_SANITY";
        case RUGA_DIAG_FRAME_TRUNCATED:      return "FRAME_TRUNCATED";
        case RUGA_DIAG_FRAME_META_CRC:       return "FRAME_META_CRC";
        case RUGA_DIAG_FRAME_PAYLOAD_CRC:    return "FRAME_PAYLOAD_CRC";
        case RUGA_DIAG_HDR_PARSE:            return "HDR_PARSE";
        case RUGA_DIAG_INDEX_MISSING:        return "INDEX_MISSING";
        case RUGA_DIAG_INDEX_BAD_FRAME:      return "INDEX_BAD_FRAME";
        case RUGA_DIAG_INDEX_BAD_CRC:        return "INDEX_BAD_CRC";
        case RUGA_DIAG_INDEX_COUNT:          return "INDEX_COUNT";
        case RUGA_DIAG_INDEX_ENTRY_MISMATCH: return "INDEX_ENTRY_MISMATCH";
        case RUGA_DIAG_PATTERN_MISSING:      return "PATTERN_MISSING";
        case RUGA_DIAG_SOURCE_MISSING:       return "SOURCE_MISSING";
        case RUGA_DIAG_SOURCE_KIND:          return "SOURCE_KIND";
        case RUGA_DIAG_SOURCE_FINGERPRINT:  return "SOURCE_FINGERPRINT";
        case RUGA_DIAG_RECT_OUT_OF_BOUNDS:   return "RECT_OUT_OF_BOUNDS";
        case RUGA_DIAG_PIXEL_LENGTH:         return "PIXEL_LENGTH";
        case RUGA_DIAG_PALETTE_INVALID:      return "PALETTE_INVALID";
        case RUGA_DIAG_CHAIN_CYCLE:          return "CHAIN_CYCLE";
        case RUGA_DIAG_CHAIN_BROKEN:         return "CHAIN_BROKEN";
        case RUGA_DIAG_PATTERN_MISMATCH:     return "PATTERN_MISMATCH";
        case RUGA_DIAG_RECORD_DUPLICATE_ID:  return "RECORD_DUPLICATE_ID";
        case RUGA_DIAG_IO_ERROR:             return "IO_ERROR";
    }
    return "UNKNOWN_DIAG";
}

static void fmt_range(char *buf, size_t n, uint64_t off, uint64_t end) {
    snprintf(buf, n, "[%llu,%llu)", (unsigned long long)off,
             (unsigned long long)end);
}

void ruga_diag_message(const ruga_diag *d, char *buf, size_t buflen) {
    char rng[64];
    fmt_range(rng, sizeof rng, d->offset, d->end);
    unsigned long long r = (unsigned long long)d->rec_id;
    unsigned long long a0 = (unsigned long long)d->arg0;
    unsigned long long a1 = (unsigned long long)d->arg1;
    unsigned long long a2 = (unsigned long long)d->arg2;
    switch (d->code) {
        case RUGA_DIAG_FILE_HEADER_SHORT:
            snprintf(buf, buflen, "档头不足 %u 字节：实际只有 %llu 字节，范围 %s",
                     RUGA_FILE_HEADER_SIZE, a0, rng);
            break;
        case RUGA_DIAG_FILE_HEADER_MAGIC:
            snprintf(buf, buflen, "不是 RUGA 退样档：档头魔数应为 \"%s\"，范围 %s",
                     RUGA_MAGIC, rng);
            break;
        case RUGA_DIAG_FILE_HEADER_CRC:
            snprintf(buf, buflen, "档头校验和不符（记录范围 %s）", rng);
            break;
        case RUGA_DIAG_FRAME_HEADER_SHORT:
            snprintf(buf, buflen, "记录帧固定头没收完：位置 %s 后仅剩 %llu 字节（至少需 %u）",
                     rng, a0, RUGA_FRAME_HEADER_SIZE);
            break;
        case RUGA_DIAG_FRAME_BAD_MAGIC:
            snprintf(buf, buflen, "记录帧魔数损坏：%s 处未找到 \"%s\"，已重同步到 %llu",
                     rng, RUGA_FRAME_MAGIC, a0);
            break;
        case RUGA_DIAG_FRAME_LENGTH_SANITY:
            snprintf(buf, buflen, "记录长度字段非法（hdr=%u payload=%llu），范围 %s",
                     (unsigned)a0, a1, rng);
            break;
        case RUGA_DIAG_FRAME_TRUNCATED: {
            /* 约定: range=[帧起点, 文件大小) 为实际可见范围;
             * arg0=声明记录终点(绝对偏移); arg1=声明载荷长度; arg2=实到载荷字节 */
            snprintf(buf, buflen,
                     "记录 #%llu 头部齐全但像素尾部没收完：实际可见范围 %s；"
                     "帧声明记录应到 %llu（帧总长 %llu 字节）；载荷声明 %llu 字节、实到 %llu 字节",
                     r, rng, a0,
                     (unsigned long long)(d->arg0 - d->offset), a1, a2);
            break;
        }
        case RUGA_DIAG_FRAME_META_CRC:
            snprintf(buf, buflen, "记录 #%llu 帧元数据/头体 CRC 不符，记录范围 %s", r, rng);
            break;
        case RUGA_DIAG_FRAME_PAYLOAD_CRC:
            snprintf(buf, buflen, "记录 #%llu 像素/载荷 CRC 不符（内容可能被改动），范围 %s",
                     r, rng);
            break;
        case RUGA_DIAG_HDR_PARSE:
            snprintf(buf, buflen, "记录 #%llu 头体无法按类型解析：%s", r, rng);
            break;
        case RUGA_DIAG_INDEX_MISSING:
            snprintf(buf, buflen, "尾部索引缺失或档头未指向索引（将按记录流逐帧核对）");
            break;
        case RUGA_DIAG_INDEX_BAD_FRAME:
            snprintf(buf, buflen, "索引记录帧损坏/截断，范围 %s（已改用物理扫描）", rng);
            break;
        case RUGA_DIAG_INDEX_BAD_CRC:
            snprintf(buf, buflen, "索引记录 CRC 不符，范围 %s（已改用物理扫描）", rng);
            break;
        case RUGA_DIAG_INDEX_COUNT:
            snprintf(buf, buflen,
                     "索引条目数与载荷长度不符：声明 %llu 条，载荷 %llu 字节（应为 40 的倍数）",
                     a0, a1);
            break;
        case RUGA_DIAG_INDEX_ENTRY_MISMATCH:
            snprintf(buf, buflen,
                     "索引条目 #%llu 与物理记录不一致（索引偏移 %llu / 扫描偏移 %llu），范围 %s",
                     r, a0, a1, rng);
            break;
        case RUGA_DIAG_PATTERN_MISSING:
            snprintf(buf, buflen, "记录 #%llu 引用的花样 #%llu 不存在", r, a0);
            break;
        case RUGA_DIAG_SOURCE_MISSING:
            snprintf(buf, buflen,
                     "补版 #%llu 声明的来源版本 #%llu 找不到（底样丢失，不能凭同档其它底样替代）",
                     r, a0);
            break;
        case RUGA_DIAG_SOURCE_KIND:
            snprintf(buf, buflen, "补版 #%llu 的来源 #%llu 类型不是原样/补版", r, a0);
            break;
        case RUGA_DIAG_SOURCE_FINGERPRINT:
            snprintf(buf, buflen,
                     "补版 #%llu 锁定的来源 #%llu 内容指纹不符（记录内 CRC=%08llx，"
                     "来源帧 CRC=%08llx）：疑似拿了另一版底样",
                     r, a0, a1, a2);
            break;
        case RUGA_DIAG_RECT_OUT_OF_BOUNDS: {
            /* arg0=(x<<32)|y, arg1=(w<<32)|h, arg2=(cw<<32)|ch */
            uint32_t rx = (uint32_t)(d->arg0 >> 32), ry = (uint32_t)d->arg0;
            uint32_t rw = (uint32_t)(d->arg1 >> 32), rh = (uint32_t)d->arg1;
            uint32_t cw = (uint32_t)(d->arg2 >> 32), ch = (uint32_t)d->arg2;
            snprintf(buf, buflen,
                     "补版 #%llu 矩形 (%u,%u,%u,%u) 超出画布 %ux%u",
                     r, rx, ry, rw, rh, cw, ch);
            break;
        }
        case RUGA_DIAG_PIXEL_LENGTH:
            snprintf(buf, buflen,
                     "记录 #%llu 像素长度不符：应为 %llu 字节，帧载荷声明 %u 字节",
                     r, a0, (unsigned)d->arg1);
            break;
        case RUGA_DIAG_PALETTE_INVALID:
            snprintf(buf, buflen, "记录 #%llu 调色表非法（条目数 %llu）", r, a0);
            break;
        case RUGA_DIAG_CHAIN_CYCLE:
            snprintf(buf, buflen, "补版 #%llu 的来源链出现环（涉及 #%llu）", r, a0);
            break;
        case RUGA_DIAG_CHAIN_BROKEN:
            snprintf(buf, buflen, "补版 #%llu 的来源链在节点 #%llu 处断裂：%s",
                     r, a0, ruga_diag_code_name((int)a1));
            break;
        case RUGA_DIAG_PATTERN_MISMATCH:
            snprintf(buf, buflen,
                     "补版 #%llu 属于花样 #%llu，但其来源 #%llu 属于花样 #%llu",
                     r, a0, a1, a2);
            break;
        case RUGA_DIAG_RECORD_DUPLICATE_ID:
            snprintf(buf, buflen, "记录 id #%llu 重复出现（范围 %s）", r, rng);
            break;
        case RUGA_DIAG_IO_ERROR:
            snprintf(buf, buflen, "记录 #%llu 所在范围 %s 发生底层 IO 错误", r, rng);
            break;
        case RUGA_DIAG_NONE:
        default:
            snprintf(buf, buflen, "诊断 %s 范围 %s", ruga_diag_code_name(d->code), rng);
            break;
    }
}

/* ---------------- TLV 列表 ---------------- */

void ruga_tlv_list_init(ruga_tlv_list *l) {
    l->items = NULL; l->count = 0; l->cap = 0;
}

void ruga_tlv_list_free(ruga_tlv_list *l) {
    if (!l) return;
    for (size_t i = 0; i < l->count; ++i) free(l->items[i].data);
    free(l->items);
    l->items = NULL; l->count = l->cap = 0;
}

int ruga_tlv_add(ruga_tlv_list *l, uint16_t tag, uint16_t flags,
                 const void *data, uint32_t len) {
    if (l->count == l->cap) {
        size_t nc = l->cap ? l->cap * 2 : 8;
        l->items = (ruga_tlv *)ruga_xrealloc(l->items, nc * sizeof(ruga_tlv));
        l->cap = nc;
    }
    ruga_tlv *t = &l->items[l->count++];
    t->tag = tag; t->flags = flags; t->len = len;
    t->data = NULL;
    if (len) {
        t->data = (uint8_t *)ruga_xmalloc(len);
        memcpy(t->data, data, len);
    }
    return RUGA_OK;
}

char *ruga_tlv_dup_string(const ruga_tlv_list *l, uint16_t tag) {
    for (size_t i = 0; i < l->count; ++i) {
        if (l->items[i].tag == tag) {
            uint32_t len = l->items[i].len;
            char *s = (char *)ruga_xmalloc((size_t)len + 1);
            if (len) memcpy(s, l->items[i].data, len);
            s[len] = '\0';
            return s;
        }
    }
    return NULL;
}

/* ---------------- ruga_rec 生命周期 ---------------- */

void ruga_rec_init(ruga_rec *r) {
    memset(r, 0, sizeof(*r));
    ruga_tlv_list_init(&r->tlvs);
    r->pixel_format = RUGA_PF_INDEX8;
    r->palette_entries = RUGA_PALETTE_ENTRIES;
}

void ruga_rec_free(ruga_rec *r) {
    if (!r) return;
    ruga_tlv_list_free(&r->tlvs);
    free(r->name); free(r->desc); free(r->note); free(r->author);
    memset(r, 0, sizeof(*r));
}
