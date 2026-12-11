/*
 * audit.c — 全档核对：物理扫描、CRC、索引交叉校验、逐版来源链信任判定
 */
#include "ruga_internal.h"

/* ---------------- 版本报告生命周期 ---------------- */

ruga_version_report *ruga_version_report_new(const ruga_rec *rec,
                                            const ruga_frame_info *fi) {
    ruga_version_report *vr = (ruga_version_report *)ruga_xcalloc(1, sizeof(*vr));
    ruga_diag_list_init(&vr->diags);
    vr->id = fi ? fi->rec_id : (rec ? rec->rec_id : 0);
    vr->kind = rec ? rec->type : (fi ? fi->type : 0);
    if (fi) { vr->range_off = fi->offset; vr->range_end = fi->declared_end; }
    if (rec) {
        vr->pattern_ref = rec->pattern_ref;
        vr->change_ref = (rec->type == RUGA_REC_PATCH) ? rec->change_ref : 0;
        vr->name = ruga_xstrdup(rec->name);
        vr->note = ruga_xstrdup(rec->note);
    }
    vr->trusted = 0;
    return vr;
}

void ruga_version_report_append_diags(ruga_version_report *vr,
                                     const ruga_diag_list *src) {
    for (size_t i = 0; i < src->count; ++i)
        ruga_diag_add(&vr->diags, src->items[i].code, src->items[i].offset,
                      src->items[i].end, src->items[i].rec_id,
                      src->items[i].arg0, src->items[i].arg1, src->items[i].arg2);
}

void ruga_version_report_free(ruga_version_report *vr) {
    if (!vr) return;
    free(vr->name);
    free(vr->note);
    free(vr->chain);
    ruga_diag_list_free(&vr->diags);
    memset(vr, 0, sizeof(*vr));
}

void ruga_report_free(ruga_report *rep) {
    if (!rep) return;
    ruga_diag_list_free(&rep->index_diags);
    ruga_diag_list_free(&rep->scan_diags);
    for (size_t i = 0; i < rep->version_count; ++i)
        ruga_version_report_free(&rep->versions[i]);
    free(rep->versions);
    memset(rep, 0, sizeof(*rep));
}

/* ---------------- 审计用扫描缓存 ---------------- */

typedef struct {
    ruga_frame_info fi;
    int meta_ok;
    int payload_ok;
    uint32_t payload_actual;
    uint8_t *hdr;
    size_t hdr_len;
    ruga_rec rec;
    int parse_ok;
    int index_matched;
} AuditRec;

typedef struct {
    ruga_frame_info fi;
    uint8_t *hdr;
    size_t hdr_len;
    ruga_rec rec;
    int parse_ok;
    int meta_ok;
} TruncRec;

typedef struct {
    ruga_archive *a;
    ruga_report *rep;
    AuditRec *recs;
    size_t nrec, cap;
    TruncRec *truncs;
    size_t ntrunc, tcap;
} AuditCtx;

static int audit_scan_cb(void *ctxv, const ruga_scan_event *ev) {
    AuditCtx *ac = (AuditCtx *)ctxv;
    ruga_report *rep = ac->rep;

    if (ev->kind == RUGA_SCAN_GAP) {
        ruga_diag_add(&rep->scan_diags, RUGA_DIAG_FRAME_BAD_MAGIC,
                      ev->offset, ev->end, 0, ev->resync_offset, 0, 0);
        return 0;
    }
    if (ev->kind == RUGA_SCAN_TAIL) {
        ruga_diag_add(&rep->scan_diags, RUGA_DIAG_FRAME_HEADER_SHORT,
                      ev->offset, ev->end, 0, ev->end - ev->offset, 0, 0);
        return 0;
    }
    if (ev->kind == RUGA_SCAN_TRUNC) {
        TruncRec t;
        memset(&t, 0, sizeof t);
        t.fi = *ev->frame;
        t.meta_ok = ev->meta_crc_ok;
        t.hdr_len = ev->hdr_len;
        if (ev->hdr && ev->hdr_len) {
            t.hdr = (uint8_t *)ruga_xmalloc(ev->hdr_len);
            memcpy(t.hdr, ev->hdr, ev->hdr_len);
            if (ruga_parse_record(ev->frame, ev->hdr, ev->hdr_len,
                                  &t.rec, NULL) == RUGA_OK)
                t.parse_ok = 1;
        }
        uint64_t have_payload = 0;
        if (ev->frame->payload_offset <= ev->end)
            have_payload = ev->end - ev->frame->payload_offset;
        ruga_diag_add(&rep->scan_diags, RUGA_DIAG_FRAME_TRUNCATED,
                      ev->offset, ev->end, ev->frame->rec_id,
                      ev->frame->declared_end, ev->frame->payload_len,
                      have_payload);
        if (ac->ntrunc == ac->tcap) {
            ac->tcap = ac->tcap ? ac->tcap * 2 : 16;
            ac->truncs = (TruncRec *)ruga_xrealloc(
                ac->truncs, ac->tcap * sizeof(*ac->truncs));
        }
        ac->truncs[ac->ntrunc++] = t;
        return 0;
    }

    /* RUGA_SCAN_RECORD */
    if (ac->nrec == ac->cap) {
        ac->cap = ac->cap ? ac->cap * 2 : 64;
        ac->recs = (AuditRec *)ruga_xrealloc(ac->recs, ac->cap * sizeof(*ac->recs));
    }
    AuditRec *ar = &ac->recs[ac->nrec++];
    memset(ar, 0, sizeof(*ar));
    ar->fi = *ev->frame;
    ar->meta_ok = ev->meta_crc_ok;
    ar->payload_ok = ev->payload_crc_ok;
    ar->payload_actual = ev->payload_crc_actual;
    ar->hdr_len = ev->hdr_len;
    if (ev->hdr && ev->hdr_len) {
        ar->hdr = (uint8_t *)ruga_xmalloc(ev->hdr_len);
        memcpy(ar->hdr, ev->hdr, ev->hdr_len);
    }
    if (ruga_parse_record(ev->frame, ev->hdr ? ev->hdr : (const uint8_t *)"",
                          ev->hdr_len, &ar->rec, NULL) == RUGA_OK) {
        ar->parse_ok = 1;
    } else {
        ruga_diag_add(&rep->scan_diags, RUGA_DIAG_HDR_PARSE,
                      ar->fi.offset, ar->fi.declared_end, ar->fi.rec_id, 0, 0, 0);
    }
    if (!ar->meta_ok)
        ruga_diag_add(&rep->scan_diags, RUGA_DIAG_FRAME_META_CRC,
                      ar->fi.offset, ar->fi.declared_end, ar->fi.rec_id, 0, 0, 0);
    if (ev->payload_present && !ar->payload_ok)
        ruga_diag_add(&rep->scan_diags, RUGA_DIAG_FRAME_PAYLOAD_CRC,
                      ar->fi.offset, ar->fi.declared_end, ar->fi.rec_id,
                      ar->payload_actual, ar->fi.payload_crc, 0);
    return 0;
}

/* 按 id 二分查找（order 为按 id 排序的下标数组） */
static AuditRec *audit_find(AuditCtx *ac, const size_t *order, size_t norder,
                            uint64_t id) {
    size_t lo = 0, hi = norder;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        uint64_t rid = ac->recs[order[mid]].fi.rec_id;
        if (rid == id) return &ac->recs[order[mid]];
        if (rid < id) lo = mid + 1; else hi = mid;
    }
    return NULL;
}

static AuditCtx *sort_ctx;
static int order_cmp(const void *a, const void *b) {
    size_t ia = *(const size_t *)a, ib = *(const size_t *)b;
    uint64_t x = sort_ctx->recs[ia].fi.rec_id;
    uint64_t y = sort_ctx->recs[ib].fi.rec_id;
    if (x < y) return -1;
    if (x > y) return 1;
    return (ia < ib) ? -1 : (ia > ib ? 1 : 0);
}

/* 索引交叉核对回调（文件级，避免嵌套函数） */
typedef struct { AuditCtx *ac; size_t *order; ruga_report *rep; } IndexXCtx;

static int index_x_cb(void *ctxv, const ruga_index_entry *e) {
    IndexXCtx *x = (IndexXCtx *)ctxv;
    AuditRec *ar = audit_find(x->ac, x->order, x->ac->nrec, e->rec_id);
    if (!ar) {
        ruga_diag_add(&x->rep->index_diags, RUGA_DIAG_INDEX_ENTRY_MISMATCH,
                      e->offset, e->offset + e->frame_bytes, e->rec_id,
                      e->offset, UINT64_MAX, 0);
        return 0;
    }
    ar->index_matched = 1;
    if (e->offset != ar->fi.offset ||
        e->frame_bytes != ar->fi.frame_bytes ||
        e->rec_type != ar->fi.type ||
        e->payload_len != ar->fi.payload_len ||
        e->payload_crc != ar->fi.payload_crc ||
        e->meta_crc != ar->fi.meta_crc) {
        ruga_diag_add(&x->rep->index_diags, RUGA_DIAG_INDEX_ENTRY_MISMATCH,
                      e->offset, e->offset + e->frame_bytes, e->rec_id,
                      e->offset, ar->fi.offset, 0);
    }
    return 0;
}

/* 审计节点提供者：复用扫描缓存中的头/CRC 结果 */
typedef struct { AuditCtx *ac; size_t *order; size_t norder; } audit_prov_ctx;

static ruga_status audit_prov_fetch(void *ctxv, uint64_t id, ruga_chain_node *out) {
    audit_prov_ctx *cx = (audit_prov_ctx *)ctxv;
    AuditRec *ar = audit_find(cx->ac, cx->order, cx->norder, id);
    if (!ar) return RUGA_ERR_REF;
    memset(out, 0, sizeof *out);
    out->fi = ar->fi;
    out->frame_complete = ar->meta_ok;
    out->payload_checked = 1;
    out->payload_crc_ok = ar->payload_ok;
    out->payload_crc_actual = ar->payload_actual;
    out->range_complete = 1;
    out->file_size = cx->ac->a->io.size;
    out->payload_have = ar->fi.payload_len;
    if (!ar->parse_ok) return RUGA_ERR_FORMAT;
    /* 从缓存头重新解析一份给链拥有 */
    if (ruga_parse_record(&ar->fi, ar->hdr ? ar->hdr : (const uint8_t *)"",
                          ar->hdr_len, &out->rec, NULL) != RUGA_OK)
        return RUGA_ERR_FORMAT;
    return RUGA_OK;
}

static ruga_version_report *make_vr_from_chain(uint64_t target_id, ruga_chain *ch) {
    const ruga_chain_node *tn = NULL;
    for (size_t i = 0; i < ch->count; ++i)
        if (ch->nodes[i].rec.rec_id == target_id) tn = &ch->nodes[i];
    if (!tn && ch->count) tn = &ch->nodes[ch->count - 1];
    ruga_version_report *vr;
    if (tn) vr = ruga_version_report_new(&tn->rec, &tn->fi);
    else {
        ruga_frame_info fi;
        memset(&fi, 0, sizeof fi);
        fi.rec_id = target_id;
        vr = ruga_version_report_new(NULL, &fi);
    }
    ruga_version_report_append_diags(vr, &ch->diags);
    vr->trusted = ch->trusted;
    vr->chain_len = ch->count;
    if (ch->count) {
        vr->chain = (uint64_t *)ruga_xmalloc(ch->count * sizeof(uint64_t));
        for (size_t i = 0; i < ch->count; ++i)
            vr->chain[i] = ch->nodes[i].rec.rec_id;
        if (ch->nodes[0].rec.type == RUGA_REC_BASE)
            vr->root_base_id = ch->nodes[0].rec.rec_id;
    }
    return vr;
}

static void append_vr(ruga_report *rep, const ruga_version_report *vr) {
    rep->versions = (ruga_version_report *)ruga_xrealloc(
        rep->versions, (rep->version_count + 1) * sizeof(*rep->versions));
    rep->versions[rep->version_count++] = *vr;
}

ruga_status ruga_audit(ruga_archive *a, ruga_report *rep) {
    if (!a || !rep) return RUGA_ERR_ARG;
    memset(rep, 0, sizeof(*rep));
    ruga_diag_list_init(&rep->index_diags);
    ruga_diag_list_init(&rep->scan_diags);
    rep->file_header_ok = a->file_header_ok;
    rep->file_size = a->io.size;

    AuditCtx ac;
    memset(&ac, 0, sizeof ac);
    ac.a = a; ac.rep = rep;

    int scan_rc = ruga_scan(a, 1, audit_scan_cb, &ac);
    if (scan_rc != RUGA_OK) {
        for (size_t i = 0; i < ac.nrec; ++i) {
            free(ac.recs[i].hdr);
            ruga_rec_free(&ac.recs[i].rec);
        }
        free(ac.recs);
        for (size_t i = 0; i < ac.ntrunc; ++i) {
            free(ac.truncs[i].hdr);
            if (ac.truncs[i].parse_ok) ruga_rec_free(&ac.truncs[i].rec);
        }
        free(ac.truncs);
        return (ruga_status)scan_rc;
    }

    for (size_t i = 0; i < ac.nrec; ++i) {
        switch (ac.recs[i].fi.type) {
        case RUGA_REC_PATTERN: rep->count_pattern++; break;
        case RUGA_REC_BASE:    rep->count_base++; break;
        case RUGA_REC_CHANGE:  rep->count_change++; break;
        case RUGA_REC_PATCH:   rep->count_patch++; break;
        case RUGA_REC_NOTE:    rep->count_note++; break;
        case RUGA_REC_INDEX:   break;
        default:               rep->count_other++; break;
        }
    }

    size_t *order = (size_t *)ruga_xmalloc((ac.nrec ? ac.nrec : 1) * sizeof(size_t));
    for (size_t i = 0; i < ac.nrec; ++i) order[i] = i;
    sort_ctx = &ac;
    qsort(order, ac.nrec, sizeof(size_t), order_cmp);
    sort_ctx = NULL;
    for (size_t i = 1; i < ac.nrec; ++i) {
        uint64_t x = ac.recs[order[i - 1]].fi.rec_id;
        uint64_t y = ac.recs[order[i]].fi.rec_id;
        if (x == y) {
            AuditRec *ar = &ac.recs[order[i]];
            ruga_diag_add(&rep->scan_diags, RUGA_DIAG_RECORD_DUPLICATE_ID,
                          ar->fi.offset, ar->fi.declared_end, y, 0, 0, 0);
        }
    }

    /* 索引核对 */
    ruga_index_reader ir;
    ruga_index_reader_init(&ir, a);
    ruga_status ist = ruga_index_reader_open(&ir);
    if (ist == RUGA_OK) {
        rep->index_state = 0;
        IndexXCtx xctx = { &ac, order, rep };
        ruga_index_iterate(&ir, index_x_cb, &xctx);
        for (size_t i = 0; i < ac.nrec; ++i) {
            AuditRec *ar = &ac.recs[i];
            if (ar->fi.type == RUGA_REC_INDEX) continue;
            if (!ar->index_matched)
                ruga_diag_add(&rep->index_diags, RUGA_DIAG_INDEX_ENTRY_MISMATCH,
                              ar->fi.offset, ar->fi.declared_end, ar->fi.rec_id,
                              ar->fi.offset, 0, 0);
        }
    } else {
        rep->index_state = (a->index_offset == 0) ? 1 : 2;
        for (size_t i = 0; i < ir.diags.count; ++i)
            ruga_diag_add(&rep->index_diags, ir.diags.items[i].code,
                         ir.diags.items[i].offset, ir.diags.items[i].end,
                         ir.diags.items[i].rec_id, ir.diags.items[i].arg0,
                         ir.diags.items[i].arg1, ir.diags.items[i].arg2);
    }
    ruga_index_reader_free(&ir);

    /* 逐版本信任判定（头解析成功的 BASE/PATCH） */
    audit_prov_ctx pcx = { &ac, order, ac.nrec };
    ruga_node_provider prov = { &pcx, audit_prov_fetch };
    for (size_t i = 0; i < ac.nrec; ++i) {
        AuditRec *ar = &ac.recs[i];
        if (!ar->parse_ok) {
            if (ar->fi.type == RUGA_REC_BASE || ar->fi.type == RUGA_REC_PATCH) {
                ruga_version_report *vr = ruga_version_report_new(NULL, &ar->fi);
                vr->trusted = 0;
                ruga_diag_add(&vr->diags, RUGA_DIAG_HDR_PARSE,
                              ar->fi.offset, ar->fi.declared_end, ar->fi.rec_id,
                              0, 0, 0);
                if (!ar->meta_ok)
                    ruga_diag_add(&vr->diags, RUGA_DIAG_FRAME_META_CRC,
                                  ar->fi.offset, ar->fi.declared_end,
                                  ar->fi.rec_id, 0, 0, 0);
                append_vr(rep, vr);
                free(vr);
            }
            continue;
        }
        if (ar->rec.type != RUGA_REC_BASE && ar->rec.type != RUGA_REC_PATCH) continue;

        ruga_chain ch;
        if (ruga_chain_build(ar->rec.rec_id, &prov, &ch) != RUGA_OK) {
            ruga_chain_free(&ch);
            continue;
        }
        ruga_version_report *vr = make_vr_from_chain(ar->rec.rec_id, &ch);
        int trusted = vr->trusted;
        append_vr(rep, vr);
        free(vr);
        if (trusted) rep->trusted_count++;
        ruga_chain_free(&ch);
    }

    /* 截断的版本记录：明确不可交付，不影响其它独立完整版本 */
    for (size_t i = 0; i < ac.ntrunc; ++i) {
        TruncRec *t = &ac.truncs[i];
        if (t->fi.type != RUGA_REC_BASE && t->fi.type != RUGA_REC_PATCH) continue;
        ruga_version_report *vr = ruga_version_report_new(
            t->parse_ok ? &t->rec : NULL, &t->fi);
        vr->trusted = 0;
        ruga_diag_add(&vr->diags, RUGA_DIAG_FRAME_TRUNCATED,
                      t->fi.offset, a->io.size, t->fi.rec_id,
                      t->fi.declared_end, t->fi.payload_len,
                      (t->fi.payload_offset <= a->io.size)
                          ? a->io.size - t->fi.payload_offset : 0);
        if (!t->meta_ok)
            ruga_diag_add(&vr->diags, RUGA_DIAG_FRAME_META_CRC,
                          t->fi.offset, t->fi.declared_end, t->fi.rec_id, 0, 0, 0);
        append_vr(rep, vr);
        free(vr);
    }

    for (size_t i = 0; i < ac.nrec; ++i) {
        free(ac.recs[i].hdr);
        ruga_rec_free(&ac.recs[i].rec);
    }
    free(ac.recs);
    for (size_t i = 0; i < ac.ntrunc; ++i) {
        free(ac.truncs[i].hdr);
        if (ac.truncs[i].parse_ok) ruga_rec_free(&ac.truncs[i].rec);
    }
    free(ac.truncs);
    free(order);
    return RUGA_OK;
}

/* ---------------- 单版本检查 ---------------- */

ruga_status ruga_check_version(ruga_archive *a, uint64_t version_id,
                                ruga_version_report *vr, int full_crc) {
    if (!a || !vr) return RUGA_ERR_ARG;
    memset(vr, 0, sizeof(*vr));
    ruga_diag_list_init(&vr->diags);

    ruga_chain ch;
    ruga_status st = ruga_resolve_chain(a, version_id, full_crc, &ch);
    if (st != RUGA_OK) { ruga_chain_free(&ch); return st; }

    ruga_version_report *tmp = make_vr_from_chain(version_id, &ch);
    *vr = *tmp; /* 转移内部指针所有权；tmp 外壳随后释放 */
    free(tmp);
    ruga_chain_free(&ch);
    return RUGA_OK;
}
