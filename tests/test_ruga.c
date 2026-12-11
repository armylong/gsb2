/*
 * test_ruga.c — RUGA 库级正确性与对抗测试（无第三方依赖）
 *
 * 覆盖: CRC 向量; 精确合成像素(相接/交叠/换色表/链序); 未知 TLV 与
 * 不透明说明的往返保留; 截断/缺源/指纹错配/坏索引/魔数损坏的诊断与隔离;
 * pack 抢救; 渲染哈希往返一致性。
 */
#include "ruga.h"
#include "ruga_internal.h"

#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/stat.h>

static int g_checks = 0;
static int g_failures = 0;

#define CHECK(cond, ...) do {                                          \
    g_checks++;                                                        \
    if (!(cond)) {                                                     \
        g_failures++;                                                  \
        printf("  FAIL %s:%d: ", __FILE__, __LINE__);                  \
        printf(__VA_ARGS__);                                           \
        printf("\n");                                                  \
    }                                                                  \
} while (0)

static char g_tmp[1024];

static void test_crc_vector(void) {
    printf("[1] CRC32 标准向量\n");
    CHECK(ruga_crc32("123456789", 9) == 0xCBF43926u,
          "crc=%08x", ruga_crc32("123456789", 9));
}

/* ---------- 精确合成场景的构建 ---------- */

typedef struct { uint8_t *rgb; uint32_t w, h; } img_buf;

static int collect_row(void *ctx, uint32_t y, const uint8_t *rgb, uint32_t w) {
    img_buf *im = (img_buf *)ctx;
    memcpy(im->rgb + (size_t)y * w * 3, rgb, (size_t)w * 3);
    return 0;
}

static void fill_pal(ruga_rec *r, uint8_t i0, uint8_t i1, uint8_t i2,
                     uint8_t c0[3], uint8_t c1[3], uint8_t c2[3]) {
    r->palette_entries = 256;
    memset(r->palette, 0, sizeof r->palette);
    memcpy(r->palette + i0 * 3, c0, 3);
    memcpy(r->palette + i1 * 3, c1, 3);
    memcpy(r->palette + i2 * 3, c2, 3);
}

static const uint8_t BASE_PX[16] = {
    0,0,1,1,
    0,1,1,0,
    2,2,0,0,
    2,0,0,2
};
static const uint8_t P400_PX[4] = { 1,2, 2,1 }; /* 2x2，矩形 (1,1,2,2) */
static const uint8_t P401_PX[4] = { 1,1, 1,1 }; /* 2x2，链上矩形 (2,2,2,2) */

static void build_precise(const char *path) {
    ruga_writer *w = NULL;
    char err[256];
    CHECK(ruga_writer_create(path, 12345, 1700000000ULL, &w, err, sizeof err) == RUGA_OK,
          "create: %s", err);

    ruga_rec p; ruga_rec_init(&p);
    p.type = RUGA_REC_PATTERN; p.rec_id = 100; p.name = ruga_xstrdup("精确花样");
    uint8_t *h = NULL; uint32_t hl = 0;
    CHECK(ruga_encode_header(&p, &h, &hl) == RUGA_OK, "enc pattern");
    ruga_record_writer *rw = NULL;
    CHECK(ruga_writer_begin(w, RUGA_REC_PATTERN, 100, h, hl, 0, &rw) == RUGA_OK, "begin p");
    CHECK(ruga_writer_end(rw) == RUGA_OK, "end p");
    free(h); ruga_rec_free(&p);

    ruga_rec b; ruga_rec_init(&b);
    b.type = RUGA_REC_BASE; b.rec_id = 200; b.pattern_ref = 100;
    b.width = 4; b.height = 4; b.pixel_format = RUGA_PF_INDEX8;
    uint8_t c0[3] = {10,20,30}, c1[3] = {200,100,50}, c2[3] = {1,2,3};
    fill_pal(&b, 0, 1, 2, c0, c1, c2);
    b.note = ruga_xstrdup("精确原样说明");
    CHECK(ruga_writer_put_base_mem(w, &b, BASE_PX, 16) == RUGA_OK, "put base");
    ruga_rec_free(&b);

    ruga_rec c; ruga_rec_init(&c);
    c.type = RUGA_REC_CHANGE; c.rec_id = 300; c.pattern_ref = 100; c.seq = 1;
    c.name = ruga_xstrdup("变更一");
    h = NULL; hl = 0;
    CHECK(ruga_encode_header(&c, &h, &hl) == RUGA_OK, "enc change");
    rw = NULL;
    CHECK(ruga_writer_begin(w, RUGA_REC_CHANGE, 300, h, hl, 0, &rw) == RUGA_OK, "begin c");
    CHECK(ruga_writer_end(rw) == RUGA_OK, "end c");
    free(h); ruga_rec_free(&c);

    /* P400：换了调色表（1=白 2=黑），与底样索引语义不同，必须按本版调色表还原 */
    ruga_rec q; ruga_rec_init(&q);
    q.type = RUGA_REC_PATCH; q.rec_id = 400; q.pattern_ref = 100; q.change_ref = 300;
    q.underlay_ref = 200; q.underlay_kind = RUGA_UNDERLAY_BASE;
    q.rect_x = 1; q.rect_y = 1; q.rect_w = 2; q.rect_h = 2;
    q.pixel_format = RUGA_PF_INDEX8;
    uint8_t w0[3] = {9,9,9}, wh[3] = {255,255,255}, bk[3] = {0,0,0};
    fill_pal(&q, 0, 1, 2, w0, wh, bk);
    q.underlay_payload_crc = ruga_writer_payload_crc(w, 200);
    q.note = ruga_xstrdup("精确补版说明");
    ruga_tlv_add(&q.tlvs, 0xABCD, 0, (const uint8_t[]){0xDE,0xAD,0xBE,0xEF,0x42}, 5);
    CHECK(ruga_writer_put_patch_mem(w, &q, P400_PX, 4) == RUGA_OK, "put p400");
    ruga_rec_free(&q);

    /* P401：链上叠补，矩形 (2,2,2,2) 与 P400 交叠于 (2,2)/(2,3) 等 */
    ruga_rec q2; ruga_rec_init(&q2);
    q2.type = RUGA_REC_PATCH; q2.rec_id = 401; q2.pattern_ref = 100; q2.change_ref = 300;
    q2.underlay_ref = 400; q2.underlay_kind = RUGA_UNDERLAY_PATCH;
    q2.rect_x = 2; q2.rect_y = 2; q2.rect_w = 2; q2.rect_h = 2;
    q2.pixel_format = RUGA_PF_INDEX8;
    uint8_t cc[3] = {11,22,33};
    fill_pal(&q2, 1, 1, 1, cc, cc, cc);
    q2.underlay_payload_crc = ruga_writer_payload_crc(w, 400);
    CHECK(ruga_writer_put_patch_mem(w, &q2, P401_PX, 4) == RUGA_OK, "put p401");
    ruga_rec_free(&q2);

    /* 不透明补充说明（含 NUL 与非 UTF-8 字节） */
    static const uint8_t blob[] = { 'K','E','E','P','\x00', 0xff, 0xfe, '!', 0x80 };
    ruga_rec n; ruga_rec_init(&n);
    n.type = RUGA_REC_NOTE; n.rec_id = 700; n.pattern_ref = 100; n.pixel_format = 2;
    h = NULL; hl = 0;
    CHECK(ruga_encode_header(&n, &h, &hl) == RUGA_OK, "enc note");
    rw = NULL;
    CHECK(ruga_writer_begin(w, RUGA_REC_NOTE, 700, h, hl, sizeof blob, &rw) == RUGA_OK, "begin note");
    CHECK(ruga_record_payload(rw, blob, sizeof blob) == RUGA_OK, "note payload");
    CHECK(ruga_writer_end(rw) == RUGA_OK, "end note");
    free(h); ruga_rec_free(&n);

    ruga_writer_close(w);
}

static uint8_t *render_rgb(const char *path, uint64_t vid, int map, uint32_t *wout, uint32_t *hout) {
    ruga_archive *a = NULL; char err[256];
    if (ruga_open(path, &a, err, sizeof err) != RUGA_OK) { printf("open %s: %s\n", path, err); return NULL; }
    /* 4x4 场景专用：通过哈希式收集需要尺寸；这里用 audit 之外直接渲染到固定缓冲，
     * 由调用方保证尺寸。通用起见先 locate 取根尺寸较繁，测试场景固定 4x4。 */
    uint32_t W = 4, H = 4;
    uint8_t *rgb = (uint8_t *)ruga_xmalloc((size_t)W * H * 3);
    img_buf im = { rgb, W, H };
    ruga_diag_list dl; ruga_diag_list_init(&dl);
    ruga_status st = ruga_render(a, vid, NULL, map, 0, collect_row, &im, &dl);
    if (st != RUGA_OK) {
        for (size_t i = 0; i < dl.count; ++i) {
            char m[512]; ruga_diag_message(&dl.items[i], m, sizeof m);
            printf("    render diag: %s\n", m);
        }
    }
    ruga_diag_list_free(&dl);
    ruga_close(a);
    if (wout) *wout = W;
    if (hout) *hout = H;
    return st == RUGA_OK ? rgb : (free(rgb), NULL);
}

static void expect_pixel(const uint8_t *rgb, uint32_t W, uint32_t x, uint32_t y,
                         uint8_t r, uint8_t g, uint8_t b, const char *what) {
    const uint8_t *p = rgb + ((size_t)y * W + x) * 3;
    CHECK(p[0] == r && p[1] == g && p[2] == b,
          "%s at (%u,%u): got (%u,%u,%u) want (%u,%u,%u)",
          what, x, y, p[0], p[1], p[2], r, g, b);
}

static ruga_version_report *find_vr(ruga_report *rep, uint64_t id) {
    for (size_t i = 0; i < rep->version_count; ++i)
        if (rep->versions[i].id == id) return &rep->versions[i];
    return NULL;
}

static int has_diag(const ruga_report *rep, int code) {
    for (size_t i = 0; i < rep->scan_diags.count; ++i)
        if (rep->scan_diags.items[i].code == code) return 1;
    for (size_t i = 0; i < rep->index_diags.count; ++i)
        if (rep->index_diags.items[i].code == code) return 1;
    for (size_t i = 0; i < rep->version_count; ++i)
        for (size_t j = 0; j < rep->versions[i].diags.count; ++j)
            if (rep->versions[i].diags.items[j].code == code) return 1;
    return 0;
}

static void test_precise_pixels(const char *path) {
    printf("[2] 精确合成：边界/交叠/换色表/链序\n");
    uint8_t *img = render_rgb(path, 200, 0, NULL, NULL);
    CHECK(img != NULL, "render base");
    if (img) {
        expect_pixel(img, 4, 0, 0, 10, 20, 30, "base(0,0)");
        expect_pixel(img, 4, 2, 0, 200, 100, 50, "base(2,0) idx1");
        expect_pixel(img, 4, 0, 2, 1, 2, 3, "base(0,2) idx2");
        free(img);
    }
    img = render_rgb(path, 400, 0, NULL, NULL);
    CHECK(img != NULL, "render p400");
    if (img) {
        expect_pixel(img, 4, 0, 0, 10, 20, 30, "p400 outside(0,0) keeps base");
        expect_pixel(img, 4, 1, 1, 255, 255, 255, "p400 (1,1) patch pal idx1 white");
        expect_pixel(img, 4, 2, 1, 0, 0, 0, "p400 (2,1) patch pal idx2 black");
        expect_pixel(img, 4, 1, 2, 0, 0, 0, "p400 (1,2)");
        expect_pixel(img, 4, 2, 2, 255, 255, 255, "p400 (2,2)");
        expect_pixel(img, 4, 3, 1, 10, 20, 30, "p400 outside rect (3,1) base");
        expect_pixel(img, 4, 3, 3, 1, 2, 3, "p400 corner (3,3) base idx2");
        free(img);
    }
    img = render_rgb(path, 401, 0, NULL, NULL);
    CHECK(img != NULL, "render p401 chain");
    if (img) {
        expect_pixel(img, 4, 2, 2, 11, 22, 33, "p401 overlap top layer wins");
        expect_pixel(img, 4, 3, 3, 11, 22, 33, "p401 (3,3)");
        expect_pixel(img, 4, 1, 1, 255, 255, 255, "p401 (1,1) remains P400");
        expect_pixel(img, 4, 2, 1, 0, 0, 0, "p401 (2,1) remains P400 black");
        expect_pixel(img, 4, 0, 3, 1, 2, 3, "p401 outside chain base idx2");
        free(img);
    }
    img = render_rgb(path, 401, 1, NULL, NULL);
    CHECK(img != NULL, "render map p401");
    if (img) {
        expect_pixel(img, 4, 0, 0, 96, 96, 112, "map root gray");
        expect_pixel(img, 4, 1, 1, 214, 64, 64, "map P400 layer color");
        expect_pixel(img, 4, 2, 2, 46, 140, 220, "map P401 layer color");
        free(img);
    }
}

static void test_roundtrip_preservation(const char *path) {
    printf("[3] pack 往返：未知 TLV / 不透明说明 / 像素与哈希\n");
    char rt[1100];
    snprintf(rt, sizeof rt, "%s/roundtrip.ruga", g_tmp);
    ruga_pack_result pr;
    ruga_status st = ruga_pack(path, rt, &pr);
    CHECK(st == RUGA_OK, "pack status %s", ruga_status_str(st));
    CHECK(pr.records_copied == 6, "copied=%llu want 6",
          (unsigned long long)pr.records_copied);
    CHECK(pr.records_skipped == 0, "skipped=%llu", (unsigned long long)pr.records_skipped);
    ruga_pack_result_free(&pr);

    ruga_archive *a = NULL; char err[256];
    CHECK(ruga_open(rt, &a, err, sizeof err) == RUGA_OK, "open rt: %s", err);
    ruga_rec pat; ruga_rec_init(&pat);
    ruga_frame_info fi;
    ruga_diag_list dl; ruga_diag_list_init(&dl);
    /* 未知 TLV 0xABCD 挂在补版 #400 上 */
    CHECK(ruga_load_record(a, 400, &pat, &fi, &dl) == RUGA_OK, "load patch 400 rt");
    const ruga_tlv *unknown = NULL;
    for (size_t i = 0; i < pat.tlvs.count; ++i)
        if (pat.tlvs.items[i].tag == 0xABCD) unknown = &pat.tlvs.items[i];
    CHECK(unknown != NULL && unknown->len == 5 &&
          memcmp(unknown->data, (const uint8_t[]){0xDE,0xAD,0xBE,0xEF,0x42}, 5) == 0,
          "unknown TLV bytes preserved");
    CHECK(pat.note && strcmp(pat.note, "精确补版说明") == 0, "patch note preserved");
    ruga_rec_free(&pat);
    ruga_diag_list_free(&dl);

    /* 不透明 NOTE 载荷逐字节 */
    ruga_frame_info nfi;
    CHECK(ruga_locate(a, 700, &nfi) == RUGA_OK, "locate note");
    static const uint8_t blob[] = { 'K','E','E','P','\x00', 0xff, 0xfe, '!', 0x80 };
    uint8_t got[sizeof blob];
    CHECK(nfi.payload_len == sizeof blob, "note len %u", nfi.payload_len);
    CHECK(ruga_pread(a, nfi.payload_offset, got, sizeof got) == RUGA_OK, "read note");
    CHECK(memcmp(got, blob, sizeof blob) == 0, "opaque note bytes preserved");

    /* 原样像素逐字节 */
    ruga_frame_info bfi;
    CHECK(ruga_locate(a, 200, &bfi) == RUGA_OK, "locate base rt");
    uint8_t bpx[16];
    CHECK(ruga_pread(a, bfi.payload_offset, bpx, 16) == RUGA_OK, "read base px");
    CHECK(memcmp(bpx, BASE_PX, 16) == 0, "base pixels identical after pack");

    /* 还原哈希一致 */
    ruga_hash_ctx h1, h2;
    ruga_hash_init(&h1); ruga_hash_init(&h2);
    ruga_diag_list d1, d2; ruga_diag_list_init(&d1); ruga_diag_list_init(&d2);
    CHECK(ruga_render(a, 401, NULL, 0, 0, ruga_hash_row_cb, &h2, &d2) == RUGA_OK,
          "hash render rt");
    ruga_close(a);
    ruga_archive *o = NULL;
    CHECK(ruga_open(path, &o, err, sizeof err) == RUGA_OK, "open orig");
    CHECK(ruga_render(o, 401, NULL, 0, 0, ruga_hash_row_cb, &h1, &d1) == RUGA_OK,
          "hash render orig");
    CHECK(h1.crc == h2.crc && h1.fnv == h2.fnv && h1.nbytes == h2.nbytes,
          "render hash identical crc=%08x/%08x fnv=%llx/%llx",
          h1.crc ^ 0xffffffffu, h2.crc ^ 0xffffffffu,
          (unsigned long long)h1.fnv, (unsigned long long)h2.fnv);
    ruga_diag_list_free(&d1); ruga_diag_list_free(&d2);
    ruga_close(o);

    /* 往返档审计全可信 */
    CHECK(ruga_open(rt, &a, err, sizeof err) == RUGA_OK, "reopen rt");
    ruga_report rep;
    CHECK(ruga_audit(a, &rep) == RUGA_OK, "audit rt");
    CHECK(rep.trusted_count == 3 && rep.version_count == 3,
          "rt versions trusted %zu/%zu", rep.trusted_count, rep.version_count);
    CHECK(rep.index_state == 0 && rep.scan_diags.count == 0 && rep.index_diags.count == 0,
          "rt clean index/scan diags");
    ruga_report_free(&rep);
    ruga_close(a);
}

/* ---------- 对抗场景 ---------- */

static void copy_file(const char *src, const char *dst) {
    FILE *in = fopen(src, "rb"); FILE *out = fopen(dst, "wb");
    if (!in || !out) { printf("copy fail %s\n", src); exit(2); }
    uint8_t buf[65536]; size_t n;
    while ((n = fread(buf, 1, sizeof buf, in)) > 0)
        if (fwrite(buf, 1, n, out) != n) exit(2);
    fclose(in); fclose(out);
}

static void truncate_at(const char *path, uint64_t size) {
    int fd = open(path, O_RDWR);
    if (fd < 0) { perror("trunc open"); exit(2); }
    if (ftruncate(fd, (off_t)size) != 0) { perror("ftruncate"); exit(2); }
    close(fd);
}

static void flip_at(const char *path, uint64_t off) {
    int fd = open(path, O_RDWR);
    if (fd < 0) { perror("flip open"); exit(2); }
    uint8_t b;
    if (pread(fd, &b, 1, (off_t)off) != 1) exit(2);
    b ^= 0xff;
    if (pwrite(fd, &b, 1, (off_t)off) != 1) exit(2);
    close(fd);
}

static void test_truncation_isolation(const char *path) {
    printf("[4] 截断补版：自身不可交付，独立版本可取出，pack 抢救\n");
    char t[1100], sv[1100];
    snprintf(t, sizeof t, "%s/trunc.ruga", g_tmp);
    copy_file(path, t);
    ruga_archive *a = NULL; char err[256];
    CHECK(ruga_open(t, &a, err, sizeof err) == RUGA_OK, "open trunc src");
    ruga_frame_info fi;
    CHECK(ruga_locate(a, 400, &fi) == RUGA_OK, "locate p400");
    uint64_t cut = fi.payload_offset + fi.payload_len / 2;
    ruga_close(a);
    truncate_at(t, cut);

    CHECK(ruga_open(t, &a, err, sizeof err) == RUGA_OK, "reopen trunc");
    ruga_report rep;
    CHECK(ruga_audit(a, &rep) == RUGA_OK, "audit trunc");
    ruga_version_report *v400 = find_vr(&rep, 400);
    ruga_version_report *v200 = find_vr(&rep, 200);
    CHECK(v400 != NULL && !v400->trusted, "p400 untrusted after trunc");
    CHECK(v400 != NULL && has_diag(&rep, RUGA_DIAG_FRAME_TRUNCATED),
          "trunc diag present");
    CHECK(v200 != NULL && v200->trusted, "independent base 200 still trusted");
    /* 截断目标渲染被拒 */
    ruga_diag_list dl; ruga_diag_list_init(&dl);
    uint8_t *img = render_rgb(t, 400, 0, NULL, NULL);
    CHECK(img == NULL, "render truncated p400 refused");
    (void)dl;
    ruga_diag_list_free(&dl);
    /* 独立原样可渲染 */
    img = render_rgb(t, 200, 0, NULL, NULL);
    CHECK(img != NULL, "base 200 render from damaged archive");
    if (img) free(img);
    ruga_report_free(&rep);
    ruga_close(a);

    snprintf(sv, sizeof sv, "%s/salvaged.ruga", g_tmp);
    ruga_pack_result pr;
    CHECK(ruga_pack(t, sv, &pr) == RUGA_OK, "pack salvage");
    CHECK(pr.records_skipped >= 1, "skipped>=1 got %llu",
          (unsigned long long)pr.records_skipped);
    ruga_pack_result_free(&pr);
    CHECK(ruga_open(sv, &a, err, sizeof err) == RUGA_OK, "open salvaged");
    CHECK(ruga_audit(a, &rep) == RUGA_OK, "audit salvaged");
    CHECK(find_vr(&rep, 200) && find_vr(&rep, 200)->trusted, "salvaged base trusted");
    CHECK(find_vr(&rep, 400) == NULL, "truncated patch absent from deliverable");
    ruga_report_free(&rep);
    ruga_close(a);
}

static void test_bad_index_and_magic(const char *path) {
    printf("[5] 坏索引兜底扫描 + 坏魔数重同步\n");
    char bi[1100], bm[1100];
    snprintf(bi, sizeof bi, "%s/badindex.ruga", g_tmp);
    copy_file(path, bi);
    ruga_archive *a = NULL; char err[256];
    CHECK(ruga_open(bi, &a, err, sizeof err) == RUGA_OK, "open bi");
    uint64_t ioff = ruga_index_offset(a);
    ruga_close(a);
    flip_at(bi, ioff + 32 + 16 + 4);
    CHECK(ruga_open(bi, &a, err, sizeof err) == RUGA_OK, "reopen bi");
    ruga_report rep;
    CHECK(ruga_audit(a, &rep) == RUGA_OK, "audit bad index");
    CHECK(rep.index_state == 2, "index_state corrupt=%d", rep.index_state);
    CHECK(has_diag(&rep, RUGA_DIAG_INDEX_BAD_CRC), "index crc diag");
    CHECK(rep.trusted_count == 3, "all 3 versions still trusted via scan (%zu)",
          rep.trusted_count);
    ruga_report_free(&rep);
    ruga_close(a);

    /* 破坏 BASE 帧魔数：扫描应报 BAD_MAGIC 并重同步到后续帧 */
    snprintf(bm, sizeof bm, "%s/badmagic.ruga", g_tmp);
    copy_file(path, bm);
    CHECK(ruga_open(bm, &a, err, sizeof err) == RUGA_OK, "open bm");
    ruga_frame_info bfi;
    CHECK(ruga_locate(a, 200, &bfi) == RUGA_OK, "locate 200 for magic break");
    ruga_close(a);
    flip_at(bm, bfi.offset); /* 把 'R' 翻转，魔数必坏 */
    CHECK(ruga_open(bm, &a, err, sizeof err) == RUGA_OK, "reopen bm");
    CHECK(ruga_audit(a, &rep) == RUGA_OK, "audit bad magic");
    CHECK(has_diag(&rep, RUGA_DIAG_FRAME_BAD_MAGIC), "bad magic + resync diag");
    /* 后续的变更/补版帧仍被扫描到（补版因底样帧丢失而不可信，符合预期） */
    CHECK(rep.count_change >= 1, "later change record recovered");
    ruga_report_free(&rep);
    ruga_close(a);
}

static void build_ref_mismatch(const char *path) {
    ruga_writer *w = NULL; char err[256];
    CHECK(ruga_writer_create(path, 777, 1, &w, err, sizeof err) == RUGA_OK, "ref create");
    ruga_rec p; ruga_rec_init(&p);
    p.type = RUGA_REC_PATTERN; p.rec_id = 100;
    uint8_t *h = NULL; uint32_t hl = 0;
    ruga_encode_header(&p, &h, &hl);
    ruga_record_writer *rw = NULL;
    ruga_writer_begin(w, RUGA_REC_PATTERN, 100, h, hl, 0, &rw);
    ruga_writer_end(rw); free(h); ruga_rec_free(&p);

    uint8_t px[16]; memset(px, 0, sizeof px);
    ruga_rec b1; ruga_rec_init(&b1);
    b1.type = RUGA_REC_BASE; b1.rec_id = 200; b1.pattern_ref = 100;
    b1.width = 4; b1.height = 4; b1.pixel_format = 1;
    fill_pal(&b1, 0, 1, 2, (uint8_t[]){1,1,1}, (uint8_t[]){2,2,2}, (uint8_t[]){3,3,3});
    ruga_writer_put_base_mem(w, &b1, px, 16); ruga_rec_free(&b1);

    ruga_rec b2; ruga_rec_init(&b2);
    b2.type = RUGA_REC_BASE; b2.rec_id = 202; b2.pattern_ref = 100;
    b2.width = 4; b2.height = 4; b2.pixel_format = 1;
    fill_pal(&b2, 0, 1, 2, (uint8_t[]){9,9,9}, (uint8_t[]){8,8,8}, (uint8_t[]){7,7,7});
    px[0] = 0x55; /* 不同内容 -> 不同 CRC */
    ruga_writer_put_base_mem(w, &b2, px, 16); ruga_rec_free(&b2);

    ruga_rec c; ruga_rec_init(&c);
    c.type = RUGA_REC_CHANGE; c.rec_id = 300; c.pattern_ref = 100;
    h = NULL; hl = 0; ruga_encode_header(&c, &h, &hl);
    rw = NULL; ruga_writer_begin(w, RUGA_REC_CHANGE, 300, h, hl, 0, &rw);
    ruga_writer_end(rw); free(h); ruga_rec_free(&c);

    /* P400 指向 B202，却锁定 B200 的指纹 —— 经典“拿错底样” */
    uint32_t crc200 = ruga_writer_payload_crc(w, 200);
    ruga_rec q; ruga_rec_init(&q);
    q.type = RUGA_REC_PATCH; q.rec_id = 400; q.pattern_ref = 100; q.change_ref = 300;
    q.underlay_ref = 202; q.underlay_kind = 1;
    q.rect_x = 0; q.rect_y = 0; q.rect_w = 2; q.rect_h = 2;
    q.pixel_format = 1; q.palette_entries = 256; memset(q.palette, 0, sizeof q.palette);
    q.underlay_payload_crc = crc200;
    uint8_t qpx[4] = {0,0,0,0};
    ruga_writer_put_patch_mem(w, &q, qpx, 4); ruga_rec_free(&q);

    /* P401 正确锁定 B200 */
    ruga_rec q2; ruga_rec_init(&q2);
    q2.type = RUGA_REC_PATCH; q2.rec_id = 401; q2.pattern_ref = 100; q2.change_ref = 300;
    q2.underlay_ref = 200; q2.underlay_kind = 1;
    q2.rect_x = 0; q2.rect_y = 0; q2.rect_w = 2; q2.rect_h = 2;
    q2.pixel_format = 1; q2.palette_entries = 256; memset(q2.palette, 0, sizeof q2.palette);
    q2.underlay_payload_crc = ruga_writer_payload_crc(w, 200);
    ruga_writer_put_patch_mem(w, &q2, qpx, 4); ruga_rec_free(&q2);

    /* P402 引用不存在的 B999 */
    ruga_rec q3; ruga_rec_init(&q3);
    q3.type = RUGA_REC_PATCH; q3.rec_id = 402; q3.pattern_ref = 100; q3.change_ref = 300;
    q3.underlay_ref = 999; q3.underlay_kind = 1;
    q3.rect_x = 0; q3.rect_y = 0; q3.rect_w = 2; q3.rect_h = 2;
    q3.pixel_format = 1; q3.palette_entries = 256; memset(q3.palette, 0, sizeof q3.palette);
    q3.underlay_payload_crc = 1;
    ruga_writer_put_patch_mem(w, &q3, qpx, 4); ruga_rec_free(&q3);

    ruga_writer_close(w);
}

static void test_reference_integrity(void) {
    printf("[6] 来源指纹错配 / 底样缺失判定\n");
    char path[1100];
    snprintf(path, sizeof path, "%s/ref.ruga", g_tmp);
    build_ref_mismatch(path);
    ruga_archive *a = NULL; char err[256];
    CHECK(ruga_open(path, &a, err, sizeof err) == RUGA_OK, "open ref");
    ruga_report rep;
    CHECK(ruga_audit(a, &rep) == RUGA_OK, "audit ref");
    ruga_version_report *v400 = find_vr(&rep, 400);
    ruga_version_report *v401 = find_vr(&rep, 401);
    ruga_version_report *v402 = find_vr(&rep, 402);
    CHECK(v400 && !v400->trusted, "swap patch 400 untrusted");
    CHECK(v400 && has_diag(&rep, RUGA_DIAG_SOURCE_FINGERPRINT), "fingerprint diag");
    CHECK(v401 && v401->trusted, "correctly linked 401 trusted");
    CHECK(v402 && !v402->trusted, "missing-base 402 untrusted");
    CHECK(v402 && has_diag(&rep, RUGA_DIAG_SOURCE_MISSING), "source missing diag");
    /* 定向检查接口 */
    ruga_version_report vr;
    CHECK(ruga_check_version(a, 400, &vr, 0) == RUGA_OK, "check_version 400");
    CHECK(!vr.trusted && vr.diags.count > 0, "check_version reports untrusted");
    ruga_version_report_free(&vr);
    ruga_report_free(&rep);
    ruga_close(a);
}

int main(void) {
    const char *td = getenv("RUGA_TEST_TMP");
    if (!td || !*td) td = "/tmp";
    snprintf(g_tmp, sizeof g_tmp, "%s/ruga-test-%d", td, getpid());
    mkdir(g_tmp, 0755);

    test_crc_vector();

    char precise[1100];
    snprintf(precise, sizeof precise, "%s/precise.ruga", g_tmp);
    build_precise(precise);
    test_precise_pixels(precise);
    test_roundtrip_preservation(precise);
    test_truncation_isolation(precise);
    test_bad_index_and_magic(precise);
    test_reference_integrity();

    printf("\n========================================\n");
    printf("rugatest: %d checks, %d failures\n", g_checks, g_failures);
    if (g_failures == 0) { printf("ALL TESTS PASSED\n"); return 0; }
    printf("TESTS FAILED\n");
    return 1;
}
