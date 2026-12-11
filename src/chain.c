/*
 * chain.c — 补版来源链解析与信任判定
 *
 * 核心原则：还原一条版本链时，来源只认记录头里显式写出的 underlay_ref，
 * 并用建版时锁定的 underlay_payload_crc 与来源帧的载荷 CRC 做指纹核对；
 * 全档范围内不存在“按花样名/分辨率自动挑一个底样”的逻辑。
 */
#include "ruga_internal.h"

void ruga_chain_init(ruga_chain *c) {
    memset(c, 0, sizeof(*c));
    ruga_diag_list_init(&c->diags);
    c->trusted = 1;
}

void ruga_chain_free(ruga_chain *c) {
    if (!c) return;
    for (size_t i = 0; i < c->count; ++i) ruga_rec_free(&c->nodes[i].rec);
    free(c->nodes);
    ruga_diag_list_free(&c->diags);
    memset(c, 0, sizeof(*c));
}

/* ---------------- 通用链构建（提供者模式，审计可复用扫描缓存） ---------------- */

struct id_vec { uint64_t *d; size_t n, cap; };
static int id_vec_has(const struct id_vec *v, uint64_t id) {
    for (size_t i = 0; i < v->n; ++i) if (v->d[i] == id) return 1;
    return 0;
}
static void id_vec_push(struct id_vec *v, uint64_t id) {
    if (v->n == v->cap) {
        v->cap = v->cap ? v->cap * 2 : 16;
        v->d = (uint64_t *)ruga_xrealloc(v->d, v->cap * sizeof(uint64_t));
    }
    v->d[v->n++] = id;
}

static void chain_add(ruga_chain *c, int code, const ruga_chain_node *n,
                      uint64_t rec_id, uint64_t a0, uint64_t a1, uint64_t a2) {
    uint64_t off = n ? n->fi.offset : 0;
    uint64_t end = n ? n->fi.declared_end : 0;
    ruga_diag_add(&c->diags, code, off, end, rec_id, a0, a1, a2);
    c->trusted = 0;
}

ruga_status ruga_chain_build(uint64_t target_id,
                            const ruga_node_provider *prov,
                            ruga_chain *chain) {
    if (!prov || !prov->fetch || !chain) return RUGA_ERR_ARG;
    ruga_chain_init(chain);

    ruga_chain_node *rev = NULL;
    size_t nrev = 0, revcap = 0;
    struct id_vec visited = {0};
    uint64_t cur = target_id;
    int walk_ok = 1;
    int reached_base = 0;

    for (int depth = 0; depth < 1000000; ++depth) {
        if (id_vec_has(&visited, cur)) {
            ruga_diag_add(&chain->diags, RUGA_DIAG_CHAIN_CYCLE, 0, 0,
                          target_id, cur, 0, 0);
            chain->trusted = 0;
            walk_ok = 0;
            break;
        }
        id_vec_push(&visited, cur);

        ruga_chain_node node;
        memset(&node, 0, sizeof node);
        ruga_status st = prov->fetch(prov->ctx, cur, &node);
        if (st == RUGA_ERR_REF) {
            /* 缺失的是 cur；引用它的是上一个已取到的节点（链上的直接下层） */
            uint64_t referrer = nrev ? rev[nrev - 1].rec.rec_id : target_id;
            ruga_diag_add(&chain->diags, RUGA_DIAG_SOURCE_MISSING, 0, 0,
                          referrer, cur, 0, 0);
            chain->trusted = 0;
            walk_ok = 0;
            break;
        }
        if (st != RUGA_OK) {
            free(visited.d);
            for (size_t i = 0; i < nrev; ++i) ruga_rec_free(&rev[i].rec);
            free(rev);
            return st;
        }

        if (nrev == revcap) {
            revcap = revcap ? revcap * 2 : 16;
            rev = (ruga_chain_node *)ruga_xrealloc(rev, revcap * sizeof(*rev));
        }
        rev[nrev++] = node; /* 所有权随节点转移 */

        if (node.rec.type == RUGA_REC_BASE) { reached_base = 1; break; }
        if (node.rec.type != RUGA_REC_PATCH) {
            chain_add(chain, RUGA_DIAG_SOURCE_KIND, &node, cur, cur,
                      (uint64_t)node.rec.type, 0);
            walk_ok = 0;
            break;
        }
        if (node.rec.underlay_ref == 0) {
            chain_add(chain, RUGA_DIAG_SOURCE_MISSING, &node, cur, 0, 0, 0);
            walk_ok = 0;
            break;
        }
        cur = node.rec.underlay_ref;
    }
    free(visited.d);

    /* 反转为 根原样 -> ... -> 目标 */
    chain->count = nrev;
    chain->nodes = (ruga_chain_node *)ruga_xmalloc(nrev ? nrev * sizeof(*chain->nodes) : 1);
    for (size_t i = 0; i < nrev; ++i)
        chain->nodes[i] = rev[nrev - 1 - i];
    free(rev);

    /* ---------- 逐节点与相邻边校验 ---------- */
    for (size_t i = 0; i < chain->count; ++i) {
        ruga_chain_node *n = &chain->nodes[i];
        const ruga_rec *r = &n->rec;
        const ruga_frame_info *fi = &n->fi;

        if (!n->range_complete) {
            uint64_t have = n->payload_have;
            ruga_diag_add(&chain->diags, RUGA_DIAG_FRAME_TRUNCATED,
                          fi->offset, n->file_size ? n->file_size : fi->declared_end,
                          r->rec_id, fi->declared_end, fi->payload_len, have);
            chain->trusted = 0;
        }
        if (!n->frame_complete) {
            chain_add(chain, RUGA_DIAG_FRAME_META_CRC, n, r->rec_id, 0, 0, 0);
        }
        if (n->payload_checked && !n->payload_crc_ok) {
            chain_add(chain, RUGA_DIAG_FRAME_PAYLOAD_CRC, n, r->rec_id,
                      n->payload_crc_actual, fi->payload_crc, 0);
        }

        if (r->type == RUGA_REC_BASE) {
            uint64_t expect = (uint64_t)r->width * r->height;
            if (r->width == 0 || r->height == 0 || expect != fi->payload_len) {
                chain_add(chain, RUGA_DIAG_PIXEL_LENGTH, n, r->rec_id,
                          expect, fi->payload_len, 0);
            }
            if (r->palette_entries == 0 || r->palette_entries > RUGA_PALETTE_ENTRIES)
                chain_add(chain, RUGA_DIAG_PALETTE_INVALID, n, r->rec_id,
                          r->palette_entries, 0, 0);
        } else if (r->type == RUGA_REC_PATCH) {
            if (r->palette_entries == 0 || r->palette_entries > RUGA_PALETTE_ENTRIES)
                chain_add(chain, RUGA_DIAG_PALETTE_INVALID, n, r->rec_id,
                          r->palette_entries, 0, 0);
            uint64_t expect = (uint64_t)r->rect_w * r->rect_h;
            if (expect != fi->payload_len) {
                chain_add(chain, RUGA_DIAG_PIXEL_LENGTH, n, r->rec_id,
                          expect, fi->payload_len, 0);
            }
            /* 矩形越界检查需要完整到达根原样才能拿到画布尺寸 */
            if (reached_base && chain->nodes[0].rec.type == RUGA_REC_BASE) {
                const ruga_chain_node *root = &chain->nodes[0];
                uint32_t cw = root->rec.width, ch = root->rec.height;
                uint64_t pack_rect = ((uint64_t)r->rect_x << 32) | r->rect_y;
                uint64_t pack_size = ((uint64_t)r->rect_w << 32) | r->rect_h;
                uint64_t pack_canvas = ((uint64_t)cw << 32) | ch;
                if ((uint64_t)r->rect_x + r->rect_w > cw ||
                    (uint64_t)r->rect_y + r->rect_h > ch) {
                    chain_add(chain, RUGA_DIAG_RECT_OUT_OF_BOUNDS, n, r->rec_id,
                              pack_rect, pack_size, pack_canvas);
                }
            }

            /* 与紧邻下层节点的边核对（显式 id / 种类 / 指纹 / 花样归属） */
            if (i > 0) {
                const ruga_chain_node *u = &chain->nodes[i - 1];
                if (r->underlay_ref != u->rec.rec_id) {
                    chain_add(chain, RUGA_DIAG_CHAIN_BROKEN, n, r->rec_id,
                              r->underlay_ref, RUGA_DIAG_CHAIN_BROKEN, 0);
                } else {
                    uint8_t expect_kind =
                        (u->rec.type == RUGA_REC_BASE) ? RUGA_UNDERLAY_BASE
                                                       : RUGA_UNDERLAY_PATCH;
                    if (r->underlay_kind != expect_kind)
                        chain_add(chain, RUGA_DIAG_SOURCE_KIND, n, r->rec_id,
                                  u->rec.rec_id, r->underlay_kind, expect_kind);
                    if (r->underlay_payload_crc != u->fi.payload_crc) {
                        chain_add(chain, RUGA_DIAG_SOURCE_FINGERPRINT, n,
                                  r->rec_id, u->rec.rec_id,
                                  r->underlay_payload_crc, u->fi.payload_crc);
                    }
                    if (r->pattern_ref != u->rec.pattern_ref) {
                        chain_add(chain, RUGA_DIAG_PATTERN_MISMATCH, n, r->rec_id,
                                  r->pattern_ref, u->rec.rec_id, u->rec.pattern_ref);
                    }
                }
            }
        }

        /* 花样归属必须存在（BASE/PATCH 都带 pattern_ref） */
        if (r->pattern_ref != 0 && prov->fetch) {
            ruga_chain_node pn;
            memset(&pn, 0, sizeof pn);
            ruga_status ps = prov->fetch(prov->ctx, r->pattern_ref, &pn);
            if (ps == RUGA_OK) {
                if (pn.rec.type != RUGA_REC_PATTERN)
                    chain_add(chain, RUGA_DIAG_PATTERN_MISSING, n, r->rec_id,
                              r->pattern_ref, (uint64_t)pn.rec.type, 0);
                ruga_rec_free(&pn.rec);
            } else if (ps == RUGA_ERR_REF) {
                chain_add(chain, RUGA_DIAG_PATTERN_MISSING, n, r->rec_id,
                          r->pattern_ref, 0, 0);
            } else {
                return ps;
            }
        }
    }

    if (!walk_ok) chain->trusted = 0;
    return RUGA_OK;
}

/* ---------------- 基于随机读档句柄的提供者（render / check_version） ---------------- */

typedef struct {
    ruga_archive *a;
    int full_crc;
} reader_prov_ctx;

static ruga_status reader_prov_fetch(void *ctxv, uint64_t id, ruga_chain_node *out) {
    reader_prov_ctx *cx = (reader_prov_ctx *)ctxv;
    ruga_archive *a = cx->a;
    ruga_frame_info fi;
    ruga_status st = ruga_locate(a, id, &fi);
    if (st != RUGA_OK) return RUGA_ERR_REF;

    uint8_t *hdr = (uint8_t *)ruga_xmalloc(fi.hdr_len ? fi.hdr_len : 1);
    st = ruga_read_header_body(a, &fi, hdr, fi.hdr_len);
    if (st != RUGA_OK) { free(hdr); return st; }

    /* 复核元数据 CRC（重读 32 字节帧头） */
    uint8_t raw[RUGA_FRAME_HEADER_SIZE];
    st = ruga_pread(a, fi.offset, raw, sizeof raw);
    if (st != RUGA_OK) { free(hdr); return st; }
    uint32_t mc = ruga_frame_meta_crc(raw, hdr, fi.hdr_len);
    out->frame_complete = (mc == fi.meta_crc);
    out->range_complete = (fi.declared_end <= a->io.size);
    out->file_size = a->io.size;
    out->payload_have = fi.payload_offset <= a->io.size
                      ? a->io.size - fi.payload_offset : 0;

    st = ruga_parse_record(&fi, hdr, fi.hdr_len, &out->rec, NULL);
    free(hdr);
    if (st != RUGA_OK) return RUGA_ERR_FORMAT;

    out->fi = fi;
    out->payload_checked = 0;
    out->payload_crc_ok = 1;
    if (cx->full_crc && fi.payload_len) {
        uint32_t running = 0xffffffffu;
        uint32_t remaining = fi.payload_len;
        uint64_t ppos = fi.payload_offset;
        uint8_t blk[RUGA_BLOCK_SIZE];
        while (remaining) {
            uint32_t want = remaining < RUGA_BLOCK_SIZE ? remaining : RUGA_BLOCK_SIZE;
            st = ruga_pread(a, ppos, blk, want);
            if (st != RUGA_OK) { ruga_rec_free(&out->rec); return st; }
            running = ruga_crc32_stream(running, blk, want);
            ppos += want; remaining -= want;
        }
        out->payload_crc_actual = running ^ 0xffffffffu;
        out->payload_checked = 1;
        out->payload_crc_ok = (out->payload_crc_actual == fi.payload_crc);
    }
    return RUGA_OK;
}

ruga_status ruga_resolve_chain(ruga_archive *a, uint64_t target_id,
                               int full_crc, ruga_chain *chain) {
    ruga_node_provider prov;
    reader_prov_ctx cx = { a, full_crc };
    prov.ctx = &cx;
    prov.fetch = reader_prov_fetch;
    return ruga_chain_build(target_id, &prov, chain);
}
