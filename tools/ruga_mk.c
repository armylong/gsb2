/*
 * ruga-mk — RUGA 测试夹具/演示档生成器（离线工具的一部分，也是质检复现入口）
 *
 * 子命令:
 *   ruga-mk demo  <out.ruga> [--big-mb N]   生成内容丰富的正常档（N>0 时追加 >1GB 大原样）
 *   ruga-mk fault <out.ruga> --fault <name> 生成对抗/损坏档
 *       name: trunc-patch | missing-base | bad-crc | bad-index | swap-source | trunc-index
 *   ruga-mk manifest <dir>                  生成清单构建所需的素材与 manifest.txt
 */
#include "ruga_internal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>

#define FIXED_CREATED 1765000000ULL
#define INFO_ID       0x5255474100000001ULL
#define INDEX_ID      0x5255474100000007ULL

static void die(const char *msg) { fprintf(stderr, "ruga-mk: %s\n", msg); exit(1); }

/* 生成一套确定性调色表；kind 决定配色风格 */
static void make_palette(ruga_rec *r, int kind) {
    r->palette_entries = 256;
    for (uint32_t i = 0; i < 256; ++i) {
        uint8_t *p = r->palette + i * 3;
        if (kind == 0) { /* 青花：米白地 + 青花蓝系 */
            if (i == 0) { p[0]=245; p[1]=240; p[2]=225; }
            else if (i == 1) { p[0]=18;  p[1]=38;  p[2]=96; }
            else if (i == 2) { p[0]=70;  p[1]=120; p[2]=190; }
            else if (i == 3) { p[0]=180; p[1]=60;  p[2]=50; }
            else { p[0]=(uint8_t)((i*7+200)&0xff); p[1]=(uint8_t)((i*5+180)&0xff);
                   p[2]=(uint8_t)((i*11+160)&0xff); }
        } else if (kind == 1) { /* 暖赭：换色后的补版调色表 */
            if (i == 0) { p[0]=250; p[1]=245; p[2]=235; }
            else if (i == 1) { p[0]=120; p[1]=30;  p[2]=20; }
            else if (i == 2) { p[0]=210; p[1]=140; p[2]=60; }
            else if (i == 3) { p[0]=30;  p[1]=80;  p[2]=120; }
            else { p[0]=(uint8_t)((i*13+150)&0xff); p[1]=(uint8_t)((i*9+120)&0xff);
                   p[2]=(uint8_t)((i*3+100)&0xff); }
        } else { /* 通用灰阶+彩点 */
            p[0] = p[1] = p[2] = (uint8_t)(i & 0xff);
        }
    }
}

/* 确定性像素：style 0 青花棋盘边框；1 暖色条纹；2 补版棋盘；3 大档渐变 */
static uint8_t px_at(int style, uint32_t x, uint32_t y, uint32_t w, uint32_t h) {
    switch (style) {
    case 0: {
        if (x < 4 || y < 4 || x + 1 >= w || y + 1 >= h) return 1;
        if (x >= w/2 - 6 && x < w/2 + 6 && y >= h/2 - 5 && y < h/2 + 5) return 3;
        return ((x / 8 + y / 8) & 1u) ? 1 : 0;
    }
    case 1:
        return (uint8_t)(((x / 6) + (y / 10)) & 1u ? 1 : 0);
    case 2:
        return (uint8_t)(((x + y) & 1u) ? 1 : 2);
    case 3:
        return (uint8_t)((x * 13u + y * 7u + (x >> 4)) & 0xffu);
    default:
        return 0;
    }
}

static ruga_writer *start_writer(const char *path) {
    ruga_writer *w = NULL;
    char err[256];
    if (ruga_writer_create(path, 50225001ULL, FIXED_CREATED, &w, err, sizeof err) != RUGA_OK)
        die(err);
    return w;
}

static void put_info(ruga_writer *w, const char *title, const char *note) {
    ruga_tlv_list tlvs;
    ruga_tlv_list_init(&tlvs);
    if (title) ruga_tlv_add(&tlvs, RUGA_TLV_NAME, 0, title, (uint32_t)strlen(title));
    if (note) ruga_tlv_add(&tlvs, RUGA_TLV_NOTE, 0, note, (uint32_t)strlen(note));
    uint8_t fixed[8] = {0};
    ruga_put_u32le(fixed + 4, 1);
    if (ruga_writer_put_simple(w, RUGA_REC_INFO, INFO_ID, &tlvs, fixed, sizeof fixed) != RUGA_OK)
        die("write info");
    ruga_tlv_list_free(&tlvs);
}

static void put_pattern(ruga_writer *w, uint64_t id, const char *name, const char *note,
                        int add_unknown_tlv) {
    ruga_rec r; ruga_rec_init(&r);
    r.type = RUGA_REC_PATTERN; r.rec_id = id;
    r.name = ruga_xstrdup(name); r.note = ruga_xstrdup(note);
    if (add_unknown_tlv) {
        static const uint8_t ext[] = { 0x01, 0x02, 'V','E','N','D','O','R','-','E','X','T','-','K','E','E','P','-','M','E' };
        ruga_tlv_add(&r.tlvs, 0x9A01, 0, ext, sizeof ext);
    }
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    if (ruga_encode_header(&r, &hdr, &hlen) != RUGA_OK) die("enc pattern");
    ruga_record_writer *rw = NULL;
    if (ruga_writer_begin(w, RUGA_REC_PATTERN, id, hdr, hlen, 0, &rw) != RUGA_OK) die("begin pattern");
    if (ruga_writer_end(rw) != RUGA_OK) die("end pattern");
    free(hdr);
    ruga_rec_free(&r);
}

static void put_change(ruga_writer *w, uint64_t id, uint64_t pat, uint32_t seq,
                       const char *name, const char *author, const char *desc) {
    ruga_rec r; ruga_rec_init(&r);
    r.type = RUGA_REC_CHANGE; r.rec_id = id; r.pattern_ref = pat;
    r.seq = seq; r.created_unix = FIXED_CREATED + seq * 86400;
    r.name = ruga_xstrdup(name); r.author = ruga_xstrdup(author);
    r.desc = ruga_xstrdup(desc);
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    if (ruga_encode_header(&r, &hdr, &hlen) != RUGA_OK) die("enc change");
    ruga_record_writer *rw = NULL;
    if (ruga_writer_begin(w, RUGA_REC_CHANGE, id, hdr, hlen, 0, &rw) != RUGA_OK) die("begin change");
    if (ruga_writer_end(rw) != RUGA_OK) die("end change");
    free(hdr);
    ruga_rec_free(&r);
}

static void put_base(ruga_writer *w, uint64_t id, uint64_t pat, uint32_t W, uint32_t H,
                     int pal_kind, int px_style, const char *note) {
    ruga_rec r; ruga_rec_init(&r);
    r.type = RUGA_REC_BASE; r.rec_id = id; r.pattern_ref = pat;
    r.width = W; r.height = H; r.pixel_format = RUGA_PF_INDEX8;
    make_palette(&r, pal_kind);
    r.note = note ? ruga_xstrdup(note) : NULL;
    uint32_t n = W * H;
    uint8_t *px = (uint8_t *)ruga_xmalloc(n);
    for (uint32_t y = 0; y < H; ++y)
        for (uint32_t x = 0; x < W; ++x)
            px[(size_t)y * W + x] = px_at(px_style, x, y, W, H);
    if (ruga_writer_put_base_mem(w, &r, px, n) != RUGA_OK) die("put base");
    free(px);
    ruga_rec_free(&r);
}

static void put_patch(ruga_writer *w, uint64_t id, uint64_t change, uint64_t pat,
                      uint64_t underlay, uint8_t kind,
                      uint32_t x, uint32_t y, uint32_t pw, uint32_t ph,
                      int pal_kind, int px_style, const char *note,
                      uint32_t fp_override, int add_unknown_tlv) {
    ruga_rec r; ruga_rec_init(&r);
    r.type = RUGA_REC_PATCH; r.rec_id = id;
    r.pattern_ref = pat; r.change_ref = change;
    r.underlay_ref = underlay; r.underlay_kind = kind;
    r.rect_x = x; r.rect_y = y; r.rect_w = pw; r.rect_h = ph;
    r.pixel_format = RUGA_PF_INDEX8;
    make_palette(&r, pal_kind);
    r.underlay_payload_crc = fp_override
        ? fp_override : ruga_writer_payload_crc(w, underlay);
    r.note = note ? ruga_xstrdup(note) : NULL;
    if (add_unknown_tlv) {
        static const uint8_t ext[] = "OLD-TOOL-EXT-PATCH";
        ruga_tlv_add(&r.tlvs, 0x9001, 0, ext, (uint32_t)(sizeof ext - 1));
    }
    uint32_t n = pw * ph;
    uint8_t *px = (uint8_t *)ruga_xmalloc(n);
    for (uint32_t yy = 0; yy < ph; ++yy)
        for (uint32_t xx = 0; xx < pw; ++xx)
            px[(size_t)yy * pw + xx] = px_at(px_style, xx, yy, pw, ph);
    if (ruga_writer_put_patch_mem(w, &r, px, n) != RUGA_OK) die("put patch");
    free(px);
    ruga_rec_free(&r);
}

static void put_text_note(ruga_writer *w, uint64_t id, uint64_t scope, const char *text) {
    ruga_rec r; ruga_rec_init(&r);
    r.type = RUGA_REC_NOTE; r.rec_id = id; r.pattern_ref = scope; r.pixel_format = 1;
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    if (ruga_encode_header(&r, &hdr, &hlen) != RUGA_OK) die("enc note");
    uint32_t len = (uint32_t)strlen(text);
    ruga_record_writer *rw = NULL;
    if (ruga_writer_begin(w, RUGA_REC_NOTE, id, hdr, hlen, len, &rw) != RUGA_OK) die("begin note");
    if (len && ruga_record_payload(rw, text, len) != RUGA_OK) die("payload note");
    if (ruga_writer_end(rw) != RUGA_OK) die("end note");
    free(hdr);
    ruga_rec_free(&r);
}

static void put_raw_note(ruga_writer *w, uint64_t id, uint64_t scope,
                         const uint8_t *data, uint32_t len) {
    ruga_rec r; ruga_rec_init(&r);
    r.type = RUGA_REC_NOTE; r.rec_id = id; r.pattern_ref = scope; r.pixel_format = 2;
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    if (ruga_encode_header(&r, &hdr, &hlen) != RUGA_OK) die("enc raw note");
    ruga_record_writer *rw = NULL;
    if (ruga_writer_begin(w, RUGA_REC_NOTE, id, hdr, hlen, len, &rw) != RUGA_OK) die("begin raw note");
    if (len && ruga_record_payload(rw, data, len) != RUGA_OK) die("payload raw note");
    if (ruga_writer_end(rw) != RUGA_OK) die("end raw note");
    free(hdr);
    ruga_rec_free(&r);
}

/* 追加一个超过 1GB 的大原样 + 一个 1MiB 局部补版（流式生成，不占大内存） */
static void append_big_scenario(ruga_writer *w) {
    const uint32_t W = 33000, H = 33000;
    const uint32_t total = W * H; /* 1,089,000,000 字节 */
    ruga_rec r; ruga_rec_init(&r);
    r.type = RUGA_REC_BASE; r.rec_id = 9000; r.pattern_ref = 1001;
    r.width = W; r.height = H; r.pixel_format = RUGA_PF_INDEX8;
    make_palette(&r, 2);
    r.note = ruga_xstrdup("超过1GB档中的大原样（33000x33000）");
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    if (ruga_encode_header(&r, &hdr, &hlen) != RUGA_OK) die("enc big base");
    ruga_record_writer *rw = NULL;
    if (ruga_writer_begin(w, RUGA_REC_BASE, 9000, hdr, hlen, total, &rw) != RUGA_OK)
        die("begin big base");
    free(hdr);
    uint8_t *row = (uint8_t *)ruga_xmalloc(W);
    for (uint32_t y = 0; y < H; ++y) {
        for (uint32_t x = 0; x < W; ++x)
            row[x] = px_at(3, x, y, W, H);
        if (ruga_record_payload(rw, row, W) != RUGA_OK) die("big base payload");
    }
    free(row);
    if (ruga_writer_end(rw) != RUGA_OK) die("end big base");
    ruga_rec_free(&r);

    /* 1024x1024 = 1MiB 的局部补版，落在大原样内部 */
    put_patch(w, 9001, 3001, 1001, 9000, RUGA_UNDERLAY_BASE,
              1000, 1000, 1024, 1024, 0, 2,
              "大档内的 1MiB 局部补版", 0, 0);
}

static void build_demo(const char *out, uint32_t big_mb) {
    ruga_writer *w = start_writer(out);
    put_info(w, "织毯退样档演示", "ruga-mk 确定性生成：多花样/多分辨率原样/补版链/换色表/未知说明");
    put_pattern(w, 1001, "青花山水", "第一花样：青花山水退样，含两版补版与一条叠补链", 1);
    put_pattern(w, 1002, "缠枝莲", "第二花样：缠枝莲，含 96x96 与 240x160 两种分辨率原样", 0);
    put_base(w, 2001, 1001, 120, 80, 0, 0, "1998 年退回的青花山水原样扫描（120x80）");
    put_base(w, 2002, 1002, 96, 96, 1, 1, "缠枝莲低分辨率原样（96x96）");
    put_base(w, 2003, 1002, 240, 160, 1, 1, "缠枝莲高分辨率原样（240x160）");
    put_change(w, 3001, 1001, 1, "第一次补角", "王工艺", "右上角缺花，按新调色表补青花");
    put_change(w, 3002, 1001, 2, "叠补花心", "李工艺", "在 P4001 补版之上再叠一块");
    put_change(w, 3003, 1002, 1, "缠枝莲换色补", "张工艺", "高分辨率原样上的换色局部补版");
    put_patch(w, 4001, 3001, 1001, 2001, RUGA_UNDERLAY_BASE,
              10, 5, 40, 30, 1, 2, "P4001：与底样相接的矩形补版，使用更换后的调色表", 0, 1);
    put_patch(w, 4002, 3001, 1001, 2001, RUGA_UNDERLAY_BASE,
              50, 5, 30, 30, 0, 2, "P4002：与 P4001 边界相接（x=50）的兄弟补版", 0, 0);
    put_patch(w, 4003, 3002, 1001, 4001, RUGA_UNDERLAY_PATCH,
              30, 20, 30, 30, 1, 2, "P4003：叠在 P4001 上、与 P4001 区域交叠的链上补版", 0, 0);
    put_patch(w, 4004, 3001, 1001, 2001, RUGA_UNDERLAY_BASE,
              70, 40, 25, 25, 0, 2, "P4004：另一块独立补版", 0, 0);
    put_patch(w, 4005, 3003, 1002, 2003, RUGA_UNDERLAY_BASE,
              20, 20, 80, 60, 1, 2, "P4005：240x160 高分辨率底样上的换色补版", 0, 0);
    put_text_note(w, 7001, 1001, "工艺员手写说明：此花样 1998 年退回，边角曾水洗，补版以右上线为准。");
    static const uint8_t vendor[] =
        "VENDOR-PROPRIETARY-NOTE\x00\x01\x02\x03RUGA-UNKNOWN-ANNOTATION-KEEP-BYTES";
    put_raw_note(w, 7002, 0, vendor, (uint32_t)(sizeof vendor - 1));
    if (big_mb) append_big_scenario(w);
    ruga_writer_close(w);
    printf("ruga-mk: 已生成 %s%s\n", out, big_mb ? "（含 >1GB 大原样）" : "");
}

/* ---------------- 故障档 ---------------- */

static void flip_byte(const char *path, uint64_t off) {
    int fd = open(path, O_RDWR);
    if (fd < 0) die("flip open");
    uint8_t b;
    if (pread(fd, &b, 1, (off_t)off) != 1) die("flip read");
    b ^= 0xff;
    if (pwrite(fd, &b, 1, (off_t)off) != 1) die("flip write");
    close(fd);
}

static uint64_t locate_payload(const char *path, uint64_t id) {
    ruga_archive *a = NULL; char err[256];
    if (ruga_open(path, &a, err, sizeof err) != RUGA_OK) die(err);
    ruga_frame_info fi;
    if (ruga_locate(a, id, &fi) != RUGA_OK) die("locate id");
    uint64_t p = fi.payload_offset;
    ruga_close(a);
    return p;
}

static void truncate_file(const char *path, uint64_t keep) {
    int fd = open(path, O_RDWR);
    if (fd < 0) die("trunc open");
    if (ftruncate(fd, (off_t)keep) != 0) die("ftruncate");
    close(fd);
}

static void build_fault(const char *out, const char *fault) {
    if (!strcmp(fault, "trunc-patch")) {
        /* 完整前置记录 + 一个只写了 120/300 载荷的补版；随后 close 会把索引
         * 写在残尾之后，扫描仍按声明长度判定该补版截断。 */
        ruga_writer *w = start_writer(out);
        put_info(w, "故障档", "trunc-patch");
        put_pattern(w, 100, "故障花样", NULL, 0);
        put_change(w, 300, 100, 1, "变更", "工", NULL);
        put_base(w, 200, 100, 40, 30, 0, 0, "独立完整原样 B200");
        put_patch(w, 401, 300, 100, 200, RUGA_UNDERLAY_BASE,
                  2, 2, 10, 8, 0, 2, "独立完整补版 P401", 0, 0);
        /* 残损补版 P400：声明 20x15=300，只写 120 字节 */
        ruga_rec r; ruga_rec_init(&r);
        r.type = RUGA_REC_PATCH; r.rec_id = 400; r.pattern_ref = 100;
        r.change_ref = 300; r.underlay_ref = 200;
        r.underlay_kind = RUGA_UNDERLAY_BASE;
        r.rect_x = 5; r.rect_y = 5; r.rect_w = 20; r.rect_h = 15;
        make_palette(&r, 1);
        r.underlay_payload_crc = ruga_writer_payload_crc(w, 200);
        uint8_t *hdr = NULL; uint32_t hlen = 0;
        if (ruga_encode_header(&r, &hdr, &hlen) != RUGA_OK) die("enc trunc patch");
        ruga_record_writer *rw = NULL;
        if (ruga_writer_begin(w, RUGA_REC_PATCH, 400, hdr, hlen, 300, &rw) != RUGA_OK)
            die("begin trunc patch");
        free(hdr);
        uint8_t partial[120];
        memset(partial, 0x5a, sizeof partial);
        (void)ruga_record_payload(rw, partial, sizeof partial);
        /* 不 end、不写索引：直接中止，文件在 P400 载荷中途结束，
         * 构成真实的“头齐全、像素尾部没收完”EOF 截断。 */
        ruga_writer_abort(w);
        ruga_rec_free(&r);
        printf("ruga-mk: 已生成 EOF 截断补版档 %s\n", out);
        return;
    }

    if (!strcmp(fault, "missing-base")) {
        ruga_writer *w = start_writer(out);
        put_info(w, "故障档", "missing-base");
        put_pattern(w, 100, "故障花样", NULL, 0);
        put_change(w, 300, 100, 1, "变更", "工", NULL);
        put_base(w, 200, 100, 40, 30, 0, 0, "独立完整原样 B200");
        put_patch(w, 401, 300, 100, 200, RUGA_UNDERLAY_BASE,
                  2, 2, 10, 8, 0, 2, "来源完好的补版 P401", 0, 0);
        /* P400 引用从未写入的底样 B999 */
        put_patch(w, 400, 300, 100, 999, RUGA_UNDERLAY_BASE,
                  1, 1, 8, 8, 1, 2, "底样丢失的补版 P400",
                  0x12345678u, 0); /* 指纹随便给，先报来源缺失 */
        ruga_writer_close(w);
        printf("ruga-mk: 已生成底样缺失档 %s\n", out);
        return;
    }

    if (!strcmp(fault, "bad-crc")) {
        ruga_writer *w = start_writer(out);
        put_info(w, "故障档", "bad-crc");
        put_pattern(w, 100, "故障花样", NULL, 0);
        put_base(w, 200, 100, 40, 30, 0, 0, "载荷将被翻转一个字节");
        ruga_writer_close(w);
        uint64_t poff = locate_payload(out, 200);
        flip_byte(out, poff + 10);
        printf("ruga-mk: 已生成载荷 CRC 损坏档 %s（翻转偏移 %llu）\n",
               out, (unsigned long long)(poff + 10));
        return;
    }

    if (!strcmp(fault, "bad-index")) {
        build_demo(out, 0);
        ruga_archive *a = NULL; char err[256];
        if (ruga_open(out, &a, err, sizeof err) != RUGA_OK) die(err);
        uint64_t ioff = ruga_index_offset(a);
        ruga_close(a);
        /* 索引载荷起点 = 索引帧 +32 帧头 +16 头体；翻转载荷第 4 字节 */
        flip_byte(out, ioff + 32 + 16 + 4);
        printf("ruga-mk: 已生成索引损坏档 %s（索引偏移 %llu）\n",
               out, (unsigned long long)ioff);
        return;
    }

    if (!strcmp(fault, "swap-source")) {
        ruga_writer *w = start_writer(out);
        put_info(w, "故障档", "swap-source");
        put_pattern(w, 100, "花样", NULL, 0);
        put_change(w, 300, 100, 1, "变更", "工", NULL);
        put_base(w, 200, 100, 40, 30, 0, 0, "底样 B200（青花）");
        put_base(w, 202, 100, 40, 30, 1, 1, "另一版底样 B202（暖赭，同分辨率）");
        uint32_t crc200 = ruga_writer_payload_crc(w, 200);
        /* P400 的 underlay_ref 指向 B202，却锁定 B200 的指纹：
         * 复现“反查补版时悄悄拿了另一版底样”的错配 */
        put_patch(w, 400, 300, 100, 202, RUGA_UNDERLAY_BASE,
                  5, 5, 20, 15, 1, 2, "来源错配补版 P400", crc200, 0);
        put_patch(w, 401, 300, 100, 200, RUGA_UNDERLAY_BASE,
                  2, 2, 10, 8, 0, 2, "正确锁定 B200 的补版 P401", 0, 0);
        ruga_writer_close(w);
        printf("ruga-mk: 已生成底样错配档 %s（B202 引用 + B200 指纹）\n", out);
        return;
    }

    if (!strcmp(fault, "trunc-index")) {
        build_demo(out, 0);
        struct stat st;
        if (stat(out, &st) != 0) die("stat");
        truncate_file(out, (uint64_t)st.st_size - 40);
        printf("ruga-mk: 已生成索引尾部截断档 %s（截去 40 字节）\n", out);
        return;
    }

    die("未知 fault 名称");
}

/* ---------------- manifest 素材目录 ---------------- */

static void write_file(const char *path, const void *data, size_t n) {
    FILE *f = fopen(path, "wb");
    if (!f) die("write file");
    if (n && fwrite(data, 1, n, f) != n) die("write data");
    fclose(f);
}

static void build_manifest_dir(const char *dir) {
    if (mkdir(dir, 0755) != 0 && errno != EEXIST) die("mkdir dir");
    char path[4200];
    /* 调色表 256 行 */
    for (int kind = 0; kind < 2; ++kind) {
        snprintf(path, sizeof path, "%s/pal_%d.txt", dir, kind);
        FILE *f = fopen(path, "w");
        if (!f) die("pal file");
        ruga_rec tmp; ruga_rec_init(&tmp); make_palette(&tmp, kind);
        for (uint32_t i = 0; i < 256; ++i)
            fprintf(f, "%u %u %u\n", tmp.palette[i*3], tmp.palette[i*3+1],
                    tmp.palette[i*3+2]);
        ruga_rec_free(&tmp);
        fclose(f);
    }
    /* 原样像素 32x24 */
    uint8_t *px = (uint8_t *)ruga_xmalloc(32 * 24);
    for (uint32_t y = 0; y < 24; ++y)
        for (uint32_t x = 0; x < 32; ++x)
            px[y * 32 + x] = px_at(0, x, y, 32, 24);
    snprintf(path, sizeof path, "%s/base.idx", dir);
    write_file(path, px, 32 * 24);
    free(px);
    /* 补版像素 16x12 */
    px = (uint8_t *)ruga_xmalloc(16 * 12);
    for (uint32_t y = 0; y < 12; ++y)
        for (uint32_t x = 0; x < 16; ++x)
            px[y * 16 + x] = px_at(2, x, y, 16, 12);
    snprintf(path, sizeof path, "%s/patch.idx", dir);
    write_file(path, px, 16 * 12);
    free(px);
    /* 不透明厂商说明 */
    static const uint8_t vendor[] =
        "VENDOR-BLOB-FOR-MANIFEST\x00\xde\xad\xbe\xef-保留";
    snprintf(path, sizeof path, "%s/vendor.bin", dir);
    write_file(path, vendor, sizeof vendor - 1);

    snprintf(path, sizeof path, "%s/manifest.txt", dir);
    FILE *f = fopen(path, "w");
    if (!f) die("manifest file");
    fprintf(f,
        "# RUGA 清单示例（由 ruga-mk manifest 生成）\n"
        "archive-id 50225999\n"
        "created 1765000000\n"
        "title \"清单构建演示档\"\n"
        "archive-note \"用于验证 build 往返与未知说明保留\"\n\n"
        "pattern 8001\n"
        "name \"清单花样\"\n"
        "note \"来自文本清单的花样说明\"\n"
        "end\n\n"
        "base 8101 8001\n"
        "width 32\n"
        "height 24\n"
        "palette pal_0.txt\n"
        "pixels base.idx\n"
        "note \"清单原样说明：32x24 确定性像素\"\n"
        "end\n\n"
        "change 8201 8001\n"
        "seq 1\n"
        "time 1765000100\n"
        "author \"清单工艺员\"\n"
        "name \"清单补版变更\"\n"
        "desc \"矩形 (4,3,16,12)\"\n"
        "end\n\n"
        "patch 8301 8201\n"
        "pattern 8001\n"
        "underlay 8101\n"
        "kind base\n"
        "rect 4 3 16 12\n"
        "palette pal_1.txt\n"
        "pixels patch.idx\n"
        "note \"清单补版：换用 pal_1 调色表\"\n"
        "end\n\n"
        "note-record 8401 scope 8001 kind raw file vendor.bin\n"
        "note-record 8402 scope 0 kind text text \"清单内联文本说明，中文可复核。\"\n");
    fclose(f);
    printf("ruga-mk: 已生成清单素材目录 %s（含 manifest.txt）\n", dir);
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr,
            "用法: ruga-mk demo <out.ruga> [--big-mb N] | "
            "fault <out.ruga> --fault <name> | manifest <dir>\n");
        return 1;
    }
    if (!strcmp(argv[1], "demo") && argc >= 3) {
        uint32_t big = 0;
        for (int i = 3; i < argc; ++i)
            if (!strcmp(argv[i], "--big-mb") && i + 1 < argc)
                big = (uint32_t)strtoul(argv[++i], NULL, 10);
        build_demo(argv[2], big);
        return 0;
    }
    if (!strcmp(argv[1], "fault") && argc >= 3) {
        const char *fault = NULL;
        for (int i = 3; i < argc; ++i)
            if (!strcmp(argv[i], "--fault") && i + 1 < argc) fault = argv[++i];
        if (!fault) die("缺少 --fault");
        build_fault(argv[2], fault);
        return 0;
    }
    if (!strcmp(argv[1], "manifest") && argc >= 3) {
        build_manifest_dir(argv[2]);
        return 0;
    }
    fprintf(stderr, "ruga-mk: 未知参数\n");
    return 1;
}
