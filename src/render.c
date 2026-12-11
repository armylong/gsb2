/*
 * render.c — 按精确来源链流式还原完整稿/局部稿
 *
 * 内存复杂度 O(区域宽 + 最大补版宽)，与整幅像素总量、档大小无关；
 * 像素读取全部是 pread 定位读，不经过整档扫描，也不把底样整幅读入。
 */
#include "ruga_internal.h"

#define RUGA_MAX_RENDER_WIDTH 200000u

typedef struct ruga_render_plan {
    ruga_chain chain;
    ruga_region reg;     /* 已归一化的输出区域（画布坐标） */
    uint32_t rw, rh;     /* 输出像素尺寸 */
    uint8_t *base_seg;   /* rw */
    uint8_t *rgb_row;    /* rw*3 */
    uint8_t *patch_seg;  /* 最大补版行片段 */
    uint32_t patch_cap;
} ruga_render_plan;

static void plan_free(ruga_render_plan *p) {
    if (!p) return;
    ruga_chain_free(&p->chain);
    free(p->base_seg);
    free(p->rgb_row);
    free(p->patch_seg);
    memset(p, 0, sizeof(*p));
}

/* 来源区块图配色：根原样冷灰底，每层补版用区分色（按层序从固定色板取） */
static const uint8_t LAYER_COLORS[][3] = {
    { 96,  96, 112}, /* 0 根原样灰 */
    {214,  64,  64}, /* 1 红 */
    { 46, 140, 220}, /* 2 蓝 */
    { 60, 170,  90}, /* 3 绿 */
    {230, 170,  40}, /* 4 橙黄 */
    {170,  80, 210}, /* 5 紫 */
    { 30, 190, 190}, /* 6 青 */
    {230, 110, 170}, /* 7 粉 */
    {140,  90,  40}, /* 8 棕 */
    {120, 200,  60}, /* 9 黄绿 */
};

static void layer_color(size_t layer_index, uint8_t out[3]) {
    if (layer_index < sizeof(LAYER_COLORS) / sizeof(LAYER_COLORS[0])) {
        memcpy(out, LAYER_COLORS[layer_index], 3);
        return;
    }
    /* 超出色板时用 id 哈希生成稳定亮色 */
    uint32_t h = (uint32_t)(layer_index * 2654435761u);
    out[0] = (uint8_t)((h >> 8) & 0xff);
    out[1] = (uint8_t)((h >> 16) & 0xff);
    out[2] = (uint8_t)((h >> 24) & 0xff);
}

static ruga_status plan_prepare(ruga_archive *a, uint64_t target_id,
                              const ruga_region *region, int strict_crc,
                              ruga_render_plan *p, ruga_diag_list *diags) {
    memset(p, 0, sizeof(*p));
    ruga_status st = ruga_resolve_chain(a, target_id, strict_crc, &p->chain);
    if (st != RUGA_OK) { plan_free(p); return st; }
    if (!p->chain.trusted || p->chain.count == 0) {
        if (diags)
            for (size_t i = 0; i < p->chain.diags.count; ++i)
                ruga_diag_add(diags, p->chain.diags.items[i].code,
                              p->chain.diags.items[i].offset,
                              p->chain.diags.items[i].end,
                              p->chain.diags.items[i].rec_id,
                              p->chain.diags.items[i].arg0,
                              p->chain.diags.items[i].arg1,
                              p->chain.diags.items[i].arg2);
        plan_free(p);
        return RUGA_ERR_REF;
    }

    const ruga_chain_node *root = &p->chain.nodes[0];
    if (root->rec.type != RUGA_REC_BASE) {
        if (diags) ruga_diag_add(diags, RUGA_DIAG_CHAIN_BROKEN, 0, 0,
                                  target_id, root->rec.rec_id,
                                  RUGA_DIAG_SOURCE_KIND, 0);
        plan_free(p);
        return RUGA_ERR_REF;
    }
    uint32_t W = root->rec.width, H = root->rec.height;
    if (W == 0 || H == 0 || W > RUGA_MAX_RENDER_WIDTH) {
        plan_free(p);
        return RUGA_ERR_RANGE;
    }

    int rx = 0, ry = 0, rw = (int)W, rh = (int)H;
    if (region && (region->w > 0 || region->h > 0)) {
        rx = region->x; ry = region->y;
        rw = region->w; rh = region->h;
        if (rx < 0 || ry < 0 || rw <= 0 || rh <= 0 ||
            (int64_t)rx + rw > (int64_t)W || (int64_t)ry + rh > (int64_t)H) {
            plan_free(p);
            return RUGA_ERR_RANGE;
        }
    }
    p->reg.x = rx; p->reg.y = ry; p->reg.w = rw; p->reg.h = rh;
    p->rw = (uint32_t)rw; p->rh = (uint32_t)rh;

    size_t rgb_bytes = (size_t)rw * 3u;
    p->base_seg = (uint8_t *)ruga_xmalloc((size_t)rw);
    p->rgb_row = (uint8_t *)ruga_xmalloc(rgb_bytes);
    uint32_t capw = 0;
    for (size_t i = 1; i < p->chain.count; ++i)
        if (p->chain.nodes[i].rec.rect_w > capw)
            capw = p->chain.nodes[i].rec.rect_w;
    p->patch_cap = capw;
    p->patch_seg = (uint8_t *)ruga_xmalloc(capw ? capw : 1);
    if (getenv("RUGA_DEBUG_RENDER")) {
        fprintf(stderr, "[render-dbg] target=%llu chain=%zu trusted=%d root=%llu "
                "canvas=%ux%u region=%d,%d %ux%u\n",
                (unsigned long long)target_id, p->chain.count, p->chain.trusted,
                (unsigned long long)root->rec.rec_id, W, H, rx, ry, rw, rh);
        for (size_t i = 0; i < p->chain.count; ++i) {
            const ruga_rec *rr = &p->chain.nodes[i].rec;
            fprintf(stderr, "[render-dbg]   node[%zu] id=%llu type=%u rect=(%u,%u,%u,%u) "
                    "pal0=%02x,%02x,%02x payload_off=%llu len=%u complete=%d\n",
                    i, (unsigned long long)rr->rec_id, rr->type,
                    rr->rect_x, rr->rect_y, rr->rect_w, rr->rect_h,
                    rr->palette[0], rr->palette[1], rr->palette[2],
                    (unsigned long long)p->chain.nodes[i].fi.payload_offset,
                    p->chain.nodes[i].fi.payload_len,
                    p->chain.nodes[i].frame_complete);
        }
    }
    return RUGA_OK;
}

static ruga_status plan_run(ruga_archive *a, ruga_render_plan *p, int map_mode,
                            ruga_row_callback on_row, void *ctx) {
    const ruga_chain *ch = &p->chain;
    const ruga_chain_node *root = &ch->nodes[0];
    const ruga_rec *br = &root->rec;
    uint32_t W = br->width;
    int rx = p->reg.x, ry = p->reg.y;
    uint32_t rw = p->rw, rh = p->rh;

    for (uint32_t out_y = 0; out_y < rh; ++out_y) {
        uint32_t cy = (uint32_t)(ry + (int)out_y);

        /* 根原样：只读当前行落在区域内的片段 */
        uint64_t base_row_off = root->fi.payload_offset
                              + (uint64_t)cy * W + (uint32_t)rx;
        ruga_status st = ruga_pread(a, base_row_off, p->base_seg, rw);
        if (st != RUGA_OK) return st;

        if (map_mode) {
            uint8_t bc[3];
            layer_color(0, bc);
            for (uint32_t x = 0; x < rw; ++x) {
                p->rgb_row[x * 3 + 0] = bc[0];
                p->rgb_row[x * 3 + 1] = bc[1];
                p->rgb_row[x * 3 + 2] = bc[2];
            }
        } else {
            for (uint32_t x = 0; x < rw; ++x) {
                uint8_t idx = p->base_seg[x];
                p->rgb_row[x * 3 + 0] = br->palette[(size_t)idx * 3 + 0];
                p->rgb_row[x * 3 + 1] = br->palette[(size_t)idx * 3 + 1];
                p->rgb_row[x * 3 + 2] = br->palette[(size_t)idx * 3 + 2];
            }
        }

        /* 按链序（旧->新）叠加所有与本行、本区域相交的补版 */
        for (size_t li = 1; li < ch->count; ++li) {
            const ruga_rec *pr = &ch->nodes[li].rec;
            const ruga_frame_info *pfi = &ch->nodes[li].fi;
            int px = (int)pr->rect_x, py = (int)pr->rect_y;
            int pw = (int)pr->rect_w, ph = (int)pr->rect_h;
            if ((int)cy < py || (int)cy >= py + ph) continue;

            int ix0 = rx > px ? rx : px;
            int ix1 = (rx + (int)rw) < (px + pw) ? (rx + (int)rw) : (px + pw);
            if (ix0 >= ix1) continue;
            uint32_t seg_len = (uint32_t)(ix1 - ix0);
            uint32_t local_x0 = (uint32_t)(ix0 - px);
            uint32_t local_y = cy - (uint32_t)py;
            uint64_t patch_off = pfi->payload_offset
                               + (uint64_t)local_y * pr->rect_w + local_x0;
            st = ruga_pread(a, patch_off, p->patch_seg, seg_len);
            if (st != RUGA_OK) return st;

            uint32_t dst_x0 = (uint32_t)(ix0 - rx);
            if (map_mode) {
                uint8_t cc[3];
                layer_color(li, cc);
                for (uint32_t k = 0; k < seg_len; ++k) {
                    uint8_t *dst = p->rgb_row + (dst_x0 + k) * 3;
                    dst[0] = cc[0]; dst[1] = cc[1]; dst[2] = cc[2];
                }
            } else {
                for (uint32_t k = 0; k < seg_len; ++k) {
                    uint8_t idx = p->patch_seg[k];
                    uint8_t *dst = p->rgb_row + (dst_x0 + k) * 3;
                    dst[0] = pr->palette[(size_t)idx * 3 + 0];
                    dst[1] = pr->palette[(size_t)idx * 3 + 1];
                    dst[2] = pr->palette[(size_t)idx * 3 + 2];
                }
            }
        }

        if (on_row && on_row(ctx, out_y, p->rgb_row, rw) != 0)
            return RUGA_ERR_IO;
    }
    return RUGA_OK;
}

ruga_status ruga_render(ruga_archive *a, uint64_t target_id,
                       const ruga_region *region, int map_mode, int strict_crc,
                       ruga_row_callback on_row, void *ctx,
                       ruga_diag_list *diags) {
    ruga_render_plan plan;
    ruga_status st = plan_prepare(a, target_id, region, strict_crc, &plan, diags);
    if (st != RUGA_OK) return st;
    st = plan_run(a, &plan, map_mode, on_row, ctx);
    plan_free(&plan);
    return st;
}

/* ---------------- PPM 输出 ---------------- */

typedef struct {
    FILE *f;
    uint32_t height;
    int header_written;
    uint64_t raster_bytes;
} ppm_ctx;

static int ppm_row_cb(void *ctxv, uint32_t row_index,
                      const uint8_t *rgb, uint32_t width) {
    ppm_ctx *c = (ppm_ctx *)ctxv;
    (void)row_index;
    if (!c->header_written) {
        if (fprintf(c->f, "P6\n%u %u\n255\n", width, c->height) < 0) return -1;
        c->header_written = 1;
    }
    size_t n = (size_t)width * 3u;
    if (fwrite(rgb, 1, n, c->f) != n) return -1;
    c->raster_bytes += n;
    return 0;
}

ruga_status ruga_render_ppm(ruga_archive *a, uint64_t target_id,
                             const ruga_region *region, int map_mode,
                             int strict_crc, const char *out_path,
                             ruga_diag_list *diags, uint64_t *bytes_written) {
    ruga_render_plan plan;
    ruga_status st = plan_prepare(a, target_id, region, strict_crc, &plan, diags);
    if (st != RUGA_OK) return st;

    FILE *f = fopen(out_path, "wb");
    if (!f) { plan_free(&plan); return RUGA_ERR_IO; }
    ppm_ctx pc;
    memset(&pc, 0, sizeof pc);
    pc.f = f;
    pc.height = plan.rh;

    st = plan_run(a, &plan, map_mode, ppm_row_cb, &pc);
    if (fclose(f) != 0) st = RUGA_ERR_IO;
    if (bytes_written) *bytes_written = pc.raster_bytes;
    plan_free(&plan);
    return st;
}

/* ---------------- 哈希行回调 ---------------- */

void ruga_hash_init(ruga_hash_ctx *h) {
    h->fnv = 0xcbf29ce484222325ULL;
    h->crc = 0xffffffffu; /* CRC32 运行寄存器初值；最终值需异或 0xFFFFFFFF */
    h->nbytes = 0;
}

int ruga_hash_row_cb(void *ctxv, uint32_t row_index,
                     const uint8_t *rgb, uint32_t width) {
    (void)row_index;
    ruga_hash_ctx *h = (ruga_hash_ctx *)ctxv;
    size_t n = (size_t)width * 3u;
    for (size_t i = 0; i < n; ++i) {
        h->fnv ^= rgb[i];
        h->fnv *= 0x100000001b3ULL;
    }
    h->crc = ruga_crc32_stream(h->crc, rgb, n);
    h->nbytes += n;
    return 0;
}
