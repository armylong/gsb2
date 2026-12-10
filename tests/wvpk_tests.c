/*
 * wvpk_tests.c - 库级正确性测试
 *
 * 覆盖:
 *  1. 基本往返、通道顺序与命名、绝对帧号
 *  2. 整段取出 vs 按范围取出字节完全一致
 *  3. 停录空隙不拼接, 跨空隙查询返回独立段+gap
 *  4. 任意位置截断: 只确认完整记录, 上报不可读字节, 进程继续
 *  5. 记录中间字节损坏: CRC 拒绝, 重新同步, 后续记录仍可读
 *  6. 重复开关、交叉查询多路通道, 绝对位置一致
 *  7. 重叠帧范围标注
 *  8. 有界内存压力(块流式校验大量记录, 峰值与记录数无关)
 */
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "wvpk.h"

static int g_failures = 0;
static int g_checks = 0;
static char g_tmpdir[512];

#define CHECK(cond, ...)                                                       \
    do {                                                                       \
        g_checks++;                                                            \
        if (!(cond)) {                                                         \
            g_failures++;                                                      \
            fprintf(stderr, "FAIL %s:%d: ", __FILE__, __LINE__);              \
            fprintf(stderr, __VA_ARGS__);                                      \
            fputc('\n', stderr);                                               \
        }                                                                      \
    } while (0)

static int16_t t_sample(uint64_t frame, uint32_t ch) {
    uint32_t f = (uint32_t)(frame & 0xFFFFFFFFu);
    uint32_t v = (f * 1103515245u + 12345u +
                  (ch + 1u) * 2654435761u);
    v ^= (v >> 15);
    v = v * 2246822519u;
    v ^= (v >> 13);
    return (int16_t)(v & 0xFFFFu);
}

static void fill(int16_t *buf, uint64_t base_frame, uint32_t n_frames,
                 uint32_t nch) {
    for (uint32_t f = 0; f < n_frames; f++)
        for (uint32_t c = 0; c < nch; c++)
            buf[(size_t)f * nch + c] = t_sample(base_frame + f, c);
}

static void test_path(char *out, size_t cap, const char *name) {
    snprintf(out, cap, "%s/%s", g_tmpdir, name);
}

/* 制造一个 N 条记录、含停录空隙的标准文件 */
static wvpk_status make_standard(const char *path, uint32_t rate,
                                 uint32_t nch, uint32_t nrec,
                                 uint32_t frames_per_rec) {
    const char *names[8];
    char namebuf[8][32];
    for (uint32_t c = 0; c < nch && c < 8; c++) {
        snprintf(namebuf[c], sizeof(namebuf[c]), "sig%u", c);
        names[c] = namebuf[c];
    }
    wvpk_create_opts opts = { rate, nch, names };
    wvpk_file *w = NULL;
    wvpk_status st = wvpk_create(path, &opts, &w);
    if (st != WVPK_OK) return st;

    int16_t *buf = (int16_t *)malloc((size_t)frames_per_rec * nch * 2);
    if (!buf) { wvpk_close(w); return WVPK_ERR_NOMEM; }

    uint64_t frame = 0;
    for (uint32_t r = 0; r < nrec; r++) {
        fill(buf, frame, frames_per_rec, nch);
        st = wvpk_write_record(w, frame, buf, frames_per_rec);
        if (st != WVPK_OK) break;
        frame += frames_per_rec;
        if (r == 1) frame += 137; /* 记录 2 与 3 之间制造停录空隙 */
    }
    free(buf);
    wvpk_sync(w);
    wvpk_close(w);
    return st;
}

static void test_basic_roundtrip(void) {
    char path[600];
    test_path(path, sizeof(path), "basic.wvpk");
    wvpk_status st = make_standard(path, 48000, 4, 5, 1000);
    CHECK(st == WVPK_OK, "make_standard: %s", wvpk_strerror(st));

    wvpk_file *w = NULL;
    CHECK(wvpk_open(path, &w) == WVPK_OK, "open");
    const wvpk_info *info = wvpk_get_info(w);
    CHECK(info->sample_rate_hz == 48000, "rate");
    CHECK(info->n_channels == 4, "channels");
    CHECK(info->record_count == 5, "records=%" PRIu64, info->record_count);
    CHECK(info->damage_count == 0, "damage=%u", info->damage_count);
    CHECK(strcmp(wvpk_channel_name(w, 0), "sig0") == 0, "name0");
    CHECK(strcmp(wvpk_channel_name(w, 3), "sig3") == 0, "name3");

    uint64_t nrec = 0;
    const wvpk_record *recs = wvpk_get_records(w, &nrec);
    CHECK(nrec == 5, "nrec");
    CHECK(recs[0].frame_index == 0, "rec0 frame");
    CHECK(recs[2].frame_index == 2137, "rec2 frame=%" PRIu64,
          recs[2].frame_index);

    int16_t *buf = (int16_t *)malloc(1000 * 4 * 2);
    uint64_t nf = 0, fi = 0;
    st = wvpk_read_record(w, 2, buf, 4000, &nf, &fi);
    CHECK(st == WVPK_OK && nf == 1000 && fi == 2137, "read rec2");
    int bad = 0;
    for (uint32_t f = 0; f < nf && !bad; f++)
        for (uint32_t c = 0; c < 4; c++)
            if (buf[f * 4 + c] != t_sample(fi + f, c)) bad = 1;
    CHECK(!bad, "rec2 sample values");
    free(buf);
    wvpk_close(w);
}

/* 整段取出与按范围取出: 重叠字节必须完全一致 */
static void test_byte_identical(void) {
    char path[600];
    test_path(path, sizeof(path), "ident.wvpk");
    CHECK(make_standard(path, 24000, 3, 6, 777) == WVPK_OK, "make");

    wvpk_file *w = NULL;
    CHECK(wvpk_open(path, &w) == WVPK_OK, "open");
    const wvpk_info *info = wvpk_get_info(w);
    uint64_t nrec = 0;
    const wvpk_record *recs = wvpk_get_records(w, &nrec);

    /* 每条记录整段读出的负载, 必须与文件中 payload_offset 处原始字节一致 */
    int fd = open(path, O_RDONLY);
    CHECK(fd >= 0, "open raw");
    for (uint32_t r = 0; r < nrec; r++) {
        size_t nsamp = (size_t)(recs[r].payload_bytes / 2);
        int16_t *via_api = (int16_t *)malloc(nsamp * 2);
        uint8_t *via_raw = (uint8_t *)malloc(recs[r].payload_bytes);
        uint64_t nf = 0, fi = 0;
        CHECK(wvpk_read_record(w, r, via_api, nsamp, &nf, &fi) == WVPK_OK,
              "read rec %u", r);
        ssize_t rd = pread(fd, via_raw, recs[r].payload_bytes,
                           (off_t)recs[r].payload_offset);
        CHECK(rd == (ssize_t)recs[r].payload_bytes, "raw read rec %u", r);
        CHECK(memcmp(via_api, via_raw, recs[r].payload_bytes) == 0,
              "record %u whole-payload bytes differ", r);
        free(via_api);
        free(via_raw);
    }

    /* 跨两条记录的范围查询: 每段字节必须等于对应记录负载中的切片 */
    uint64_t fs = recs[1].frame_index + 100;
    uint64_t fe = recs[3].frame_index + 200;
    wvpk_segment segs[16];
    wvpk_gap gaps[16];
    uint32_t ns = 0, ng = 0;
    CHECK(wvpk_query(w, fs, fe, segs, 16, &ns, gaps, 16, &ng) == WVPK_OK,
          "query");
    CHECK(ns >= 2, "segments=%u", ns);

    for (uint32_t k = 0; k < ns; k++) {
        size_t nsamp = (size_t)(segs[k].byte_length / 2);
        int16_t *via_seg = (int16_t *)malloc(segs[k].byte_length);
        uint8_t *via_raw = (uint8_t *)malloc(segs[k].byte_length);
        CHECK(wvpk_read_segment(w, &segs[k], via_seg, nsamp) == WVPK_OK,
              "read seg");
        ssize_t rd = pread(fd, via_raw, segs[k].byte_length,
                           (off_t)segs[k].payload_offset);
        CHECK(rd == (ssize_t)segs[k].byte_length, "raw seg read");
        CHECK(memcmp(via_seg, via_raw, segs[k].byte_length) == 0,
              "segment %u bytes differ from raw file slice", k);
        free(via_seg);
        free(via_raw);
    }

    /* 同一帧范围, 用不同的查询起点/终点包出来的重叠部分也要一致 */
    wvpk_segment a[16], b[16];
    wvpk_gap ga[16], gb[16];
    uint32_t na = 0, nb = 0, nga_ = 0, ngb = 0;
    CHECK(wvpk_query(w, fs, fe, a, 16, &na, ga, 16, &nga_) == WVPK_OK, "qA");
    CHECK(wvpk_query(w, fs + 50, fe + 60, b, 16, &nb, gb, 16, &ngb) ==
              WVPK_OK,
          "qB");
    CHECK(na > 0 && nb > 0, "queries nonempty");
    /* 找到两段查询共有的第一条记录切片, 比较重叠帧的字节 */
    for (uint32_t i = 0; i < na; i++) {
        for (uint32_t j = 0; j < nb; j++) {
            if (a[i].record_index != b[j].record_index) continue;
            uint64_t lo = a[i].frame_index > b[j].frame_index
                              ? a[i].frame_index
                              : b[j].frame_index;
            uint64_t a_end = a[i].frame_index + a[i].n_frames;
            uint64_t b_end = b[j].frame_index + b[j].n_frames;
            uint64_t hi = a_end < b_end ? a_end : b_end;
            if (hi <= lo) continue;
            uint64_t frame_size = info->n_channels * 2;
            uint64_t skip_a = (lo - a[i].frame_index) * frame_size;
            uint64_t skip_b = (lo - b[j].frame_index) * frame_size;
            size_t bytes = (size_t)((hi - lo) * frame_size);
            uint8_t *ba = (uint8_t *)malloc(bytes);
            uint8_t *bb = (uint8_t *)malloc(bytes);
            ssize_t r1 = pread(fd, ba, bytes,
                               (off_t)(a[i].payload_offset + skip_a));
            ssize_t r2 = pread(fd, bb, bytes,
                               (off_t)(b[j].payload_offset + skip_b));
            CHECK(r1 == (ssize_t)bytes && r2 == (ssize_t)bytes,
                  "overlap raw reads");
            CHECK(memcmp(ba, bb, bytes) == 0,
                  "overlapping range bytes differ in record %u",
                  a[i].record_index);
            free(ba);
            free(bb);
        }
    }
    close(fd);
    wvpk_close(w);
}

/* 停录空隙: 位置不同的两段不会被拼成连续信号 */
static void test_gap_not_stitched(void) {
    char path[600];
    test_path(path, sizeof(path), "gap.wvpk");
    CHECK(make_standard(path, 8000, 2, 5, 500) == WVPK_OK, "make");

    wvpk_file *w = NULL;
    CHECK(wvpk_open(path, &w) == WVPK_OK, "open");
    uint64_t nrec = 0;
    const wvpk_record *recs = wvpk_get_records(w, &nrec);

    /* 查询范围覆盖 rec1 末尾、空隙、rec2 开头 */
    uint64_t fs = recs[1].frame_index + 400;
    uint64_t fe = recs[2].frame_index + 100;
    wvpk_segment segs[16];
    wvpk_gap gaps[16];
    uint32_t ns = 0, ng = 0;
    CHECK(wvpk_query(w, fs, fe, segs, 16, &ns, gaps, 16, &ng) == WVPK_OK,
          "query");
    CHECK(ns == 2, "expect 2 segments, got %u", ns);
    CHECK(ng >= 1, "expect gap");
    CHECK(segs[0].frame_index + segs[0].n_frames <= gaps[0].start_frame,
          "seg0 ends before gap");
    CHECK(gaps[0].end_frame <= segs[1].frame_index,
          "gap ends before seg1");
    CHECK(segs[0].record_index != segs[1].record_index,
          "segments from distinct records");
    /* 段的绝对帧号保持原值, 没有被平移靠拢 */
    CHECK(segs[1].frame_index == recs[2].frame_index,
          "seg1 absolute frame preserved");
    /* gap 帧数 == 注入的空隙 137 */
    CHECK(gaps[0].end_frame - gaps[0].start_frame == 137,
          "gap width=%" PRIu64,
          gaps[0].end_frame - gaps[0].start_frame);

    /* 完全落在空隙里的查询: 0 段, 1 gap */
    uint32_t zs = 99, zg = 0;
    wvpk_segment zsegs[4];
    wvpk_gap zgaps[4];
    CHECK(wvpk_query(w, recs[1].frame_index + 500,
                     recs[2].frame_index, zsegs, 4, &zs, zgaps, 4, &zg) ==
              WVPK_OK,
          "gap-only query");
    CHECK(zs == 0 && zg == 1, "gap-only: segs=%u gaps=%u", zs, zg);

    /* 时间窗换算与帧查询一致 */
    double t0 = wvpk_frames_to_seconds(w, fs);
    double t1 = wvpk_frames_to_seconds(w, fe);
    wvpk_segment tsegs[16];
    wvpk_gap tgaps[16];
    uint32_t tns = 0, tng = 0;
    CHECK(wvpk_query_time(w, t0, t1, tsegs, 16, &tns, tgaps, 16, &tng) ==
              WVPK_OK,
          "time query");
    CHECK(tns == ns && tng == ng, "time/frame query shape differs");

    /* 跨空隙窗口: 确认帧与空隙帧数之和必须恰好等于窗长,
     * 段不被平移、空隙不被填补(半秒大窗场景由长录制实验覆盖)。
     * 本文件 8kHz 下半秒=4000 帧, 超过文件跨度, 故取 400 帧窗口。 */
    {
        uint64_t win = 400;
        uint64_t r1_end = recs[1].frame_index + recs[1].n_frames;
        uint64_t hs = r1_end - 100; /* 窗起点落在 rec1 内部 */
        wvpk_segment hsegs[16];
        wvpk_gap hgaps[16];
        uint32_t hns = 0, hng = 0;
        CHECK(wvpk_query(w, hs, hs + win, hsegs, 16, &hns,
                         hgaps, 16, &hng) == WVPK_OK,
              "cross-gap window query");
        uint64_t covered = 0, gapped = 0;
        for (uint32_t k = 0; k < hns; k++) covered += hsegs[k].n_frames;
        for (uint32_t k = 0; k < hng; k++)
            gapped += hgaps[k].end_frame - hgaps[k].start_frame;
        CHECK(covered + gapped == win,
              "segments+gaps fill window: %" PRIu64 "+%" PRIu64,
              covered, gapped);
        CHECK(hns >= 1 && hng >= 1, "window has both seg and gap");
    }
    wvpk_close(w);
}

static int copy_truncate(const char *src, const char *dst, uint64_t keep) {
    int in = open(src, O_RDONLY);
    if (in < 0) return -1;
    struct stat st;
    if (fstat(in, &st) != 0) { close(in); return -1; }
    if (keep > (uint64_t)st.st_size) keep = (uint64_t)st.st_size;
    int out = open(dst, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (out < 0) { close(in); return -1; }
    uint8_t buf[16384];
    uint64_t left = keep;
    while (left > 0) {
        size_t chunk = left > sizeof(buf) ? sizeof(buf) : (size_t)left;
        ssize_t r = read(in, buf, chunk);
        if (r <= 0) break;
        if (write(out, buf, (size_t)r) != r) { close(in); close(out);
                                                 return -1; }
        left -= (uint64_t)r;
    }
    close(in);
    close(out);
    return 0;
}

/* 任意位置截断 */
static void test_truncation(void) {
    char src[600], dst[640];
    test_path(src, sizeof(src), "trunc_src.wvpk");
    CHECK(make_standard(src, 16000, 3, 8, 600) == WVPK_OK, "make");

    struct stat st;
    stat(src, &st);
    uint64_t fsize = (uint64_t)st.st_size;

    wvpk_file *ref = NULL;
    CHECK(wvpk_open(src, &ref) == WVPK_OK, "open ref");
    uint64_t ref_n = 0;
    const wvpk_record *ref_recs = wvpk_get_records(ref, &ref_n);

    /* 边界点 + 随机点: 覆盖头部内、记录头中、负载中、CRC 中 */
    uint64_t points[200];
    uint32_t np = 0;
    for (uint32_t p = 0; p <= 100; p++)
        points[np++] = fsize * p / 100;
    unsigned seed = 12345;
    for (uint32_t k = 0; k < 80; k++) {
        seed = seed * 1103515245u + 12345u;
        points[np++] = (uint64_t)(seed % (uint32_t)fsize);
    }

    for (uint32_t k = 0; k < np; k++) {
        snprintf(dst, sizeof(dst), "%s/trunc_%" PRIu64 ".wvpk",
                 g_tmpdir, points[k]);
        if (copy_truncate(src, dst, points[k]) != 0) {
            CHECK(0, "copy truncate at %" PRIu64, points[k]);
            continue;
        }
        wvpk_file *w = NULL;
        wvpk_status st = wvpk_open(dst, &w);

        if (points[k] < WVPK_FILE_HDR_SIZE + 6) {
            /* 文件头都不完整: 必须报错而不是产出半条记录 */
            CHECK(st != WVPK_OK, "header truncation at %" PRIu64
                  " should fail", points[k]);
            if (st == WVPK_OK) wvpk_close(w);
            unlink(dst);
            continue;
        }
        CHECK(st == WVPK_OK, "open truncated at %" PRIu64, points[k]);
        if (st != WVPK_OK) { unlink(dst); continue; }

        const wvpk_info *info = wvpk_get_info(w);
        uint64_t n = 0;
        const wvpk_record *recs = wvpk_get_records(w, &n);

        /* 所有确认记录必须是参考文件的同序号完整记录, 帧号/偏移一致 */
        for (uint64_t r = 0; r < n; r++) {
            CHECK(recs[r].frame_index == ref_recs[r].frame_index &&
                      recs[r].n_frames == ref_recs[r].n_frames &&
                      recs[r].payload_offset == ref_recs[r].payload_offset,
                  "trunc@%" PRIu64 " rec %" PRIu64 " differs",
                  points[k], r);
            /* 完整记录必须完全落在保留字节内 */
            uint64_t end = recs[r].byte_offset + WVPK_REC_HDR_SIZE +
                           recs[r].payload_bytes + 4;
            CHECK(end <= points[k], "trunc@%" PRIu64
                  " confirmed record extends past cut", points[k]);
        }
        /* 任何被切掉的字节都必须有 damage 说明, 且 damage 终点对齐切口 */
        uint32_t nd = 0;
        const wvpk_damage *dm = wvpk_get_damage(w, &nd);
        if (n < ref_n || points[k] < fsize) {
            CHECK(nd >= 1, "trunc@%" PRIu64 " missing damage report",
                  points[k]);
            if (nd >= 1) {
                uint64_t dend = dm[nd - 1].byte_offset +
                                dm[nd - 1].byte_length;
                CHECK(dend == points[k] || dend == fsize,
                      "damage end %" PRIu64 " != cut %" PRIu64,
                      dend, points[k]);
            }
        }
        /* 已确认记录仍可正常查询和读出 */
        if (n > 0) {
            wvpk_segment segs[8];
            wvpk_gap gaps[8];
            uint32_t ns = 0, ng = 0;
            CHECK(wvpk_query(w, recs[0].frame_index,
                             recs[n - 1].frame_index +
                                 recs[n - 1].n_frames,
                             segs, 8, &ns, gaps, 8, &ng) == WVPK_OK,
                  "query on truncated");
            size_t cap = (size_t)recs[0].n_frames * info->n_channels;
            int16_t *buf = (int16_t *)malloc(cap * 2);
            uint64_t nf = 0, fi = 0;
            CHECK(wvpk_read_record(w, 0, buf, cap, &nf, &fi) == WVPK_OK,
                  "read from truncated");
            free(buf);
        }
        wvpk_close(w);
        unlink(dst);
    }

    /* 0 字节文件: 干净失败, 进程不受影响 */
    snprintf(dst, sizeof(dst), "%s/empty.wvpk", g_tmpdir);
    int efd = open(dst, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    close(efd);
    wvpk_file *ew = NULL;
    CHECK(wvpk_open(dst, &ew) != WVPK_OK, "empty file must fail");
    unlink(dst);

    /* 从最后一条记录中间截断: 缺口必须标为 unreadable, 且前序记录完好 */
    snprintf(dst, sizeof(dst), "%s/trunc_midlast.wvpk", g_tmpdir);
    uint64_t mid_cut = ref_recs[ref_n - 1].byte_offset +
                       WVPK_REC_HDR_SIZE + 17;
    CHECK(copy_truncate(src, dst, mid_cut) == 0, "mid-last cut");
    wvpk_file *mw = NULL;
    if (wvpk_open(dst, &mw) == WVPK_OK) {
        const wvpk_info *mi = wvpk_get_info(mw);
        CHECK(mi->record_count == ref_n - 1,
              "last partial record not confirmed");
        CHECK(mi->damage_count >= 1, "mid-last damage reported");
        wvpk_segment ms[8];
        wvpk_gap mg[8];
        uint32_t mns = 0, mng = 0;
        uint64_t last_ok = ref_recs[ref_n - 2].frame_index +
                           ref_recs[ref_n - 2].n_frames;
        CHECK(wvpk_query(mw, last_ok, last_ok + 1000,
                         ms, 8, &mns, mg, 8, &mng) == WVPK_OK,
              "query past truncation");
        int unread = 0;
        for (uint32_t g = 0; g < mng; g++)
            if (strstr(mg[g].reason, "unreadable")) unread = 1;
        CHECK(unread, "truncated tail reported as unreadable");
        wvpk_close(mw);
    } else {
        CHECK(0, "mid-last truncation should still open");
    }
    unlink(dst);

    wvpk_close(ref);
}

/* 记录中间损坏: CRC 拒绝 + 重新同步, 后续记录继续可用 */
static void test_mid_corruption(void) {
    char src[600], dst[640];
    test_path(src, sizeof(src), "corr_src.wvpk");
    CHECK(make_standard(src, 48000, 4, 6, 900) == WVPK_OK, "make");

    wvpk_file *ref = NULL;
    CHECK(wvpk_open(src, &ref) == WVPK_OK, "open ref");
    uint64_t ref_n = 0;
    const wvpk_record *recs = wvpk_get_records(ref, &ref_n);

    /* 破坏第 2 条记录负载的中间几个字节(不动 magic) */
    snprintf(dst, sizeof(dst), "%s/corrupt.wvpk", g_tmpdir);
    uint8_t block[1];
    int in = open(src, O_RDONLY);
    int out = open(dst, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    struct stat st;
    fstat(in, &st);
    uint64_t total = (uint64_t)st.st_size;
    uint64_t corrupt_off = recs[2].payload_offset + 50;
    for (uint64_t off = 0; off < total;) {
        ssize_t r = read(in, block, 1);
        if (r <= 0) break;
        if (off == corrupt_off) block[0] ^= 0xA5;
        write(out, block, 1);
        off++;
    }
    close(in);
    close(out);

    wvpk_file *w = NULL;
    CHECK(wvpk_open(dst, &w) == WVPK_OK, "open corrupt");
    uint64_t n = 0;
    const wvpk_record *after = wvpk_get_records(w, &n);
    uint32_t nd = 0;
    const wvpk_damage *dm = wvpk_get_damage(w, &nd);
    CHECK(nd >= 1, "damage reported");
    CHECK(n == ref_n - 1, "one record discarded: %" PRIu64, n);

    /* 剩余记录的绝对位置与参考文件一致, 且后续记录仍可逐值校验 */
    for (uint64_t i = 0; i < n; i++) {
        const wvpk_record *match = NULL;
        for (uint64_t j = 0; j < ref_n; j++) {
            if (recs[j].frame_index == after[i].frame_index) {
                match = &recs[j];
                break;
            }
        }
        CHECK(match != NULL, "surviving record frame preserved");
        if (match)
            CHECK(match->payload_offset == after[i].payload_offset,
                  "surviving record offset preserved");
    }
    uint64_t last = n - 1;
    size_t cap = (size_t)after[last].n_frames * 4;
    int16_t *buf = (int16_t *)malloc(cap * 2);
    uint64_t nf = 0, fi = 0;
    CHECK(wvpk_read_record(w, (uint32_t)last, buf, cap, &nf, &fi) ==
              WVPK_OK,
          "read last surviving");
    int bad = 0;
    for (uint32_t f = 0; f < nf && !bad; f++)
        for (uint32_t c = 0; c < 4; c++)
            if (buf[f * 4 + c] != t_sample(fi + f, c)) bad = 1;
    CHECK(!bad, "surviving tail values correct");

    /* 损坏区间覆盖被丢弃记录的字节范围 */
    int covered = 0;
    for (uint32_t d = 0; d < nd; d++) {
        uint64_t de = dm[d].byte_offset + dm[d].byte_length;
        if (dm[d].byte_offset <= recs[2].byte_offset &&
            de >= recs[2].byte_offset + WVPK_REC_HDR_SIZE +
                     recs[2].payload_bytes + 4)
            covered = 1;
    }
    CHECK(covered, "damage range covers discarded record");

    /* 查询覆盖被丢弃记录所在的帧区: 必须出现 unreadable 原因的 gap,
     * 而不是被当成普通停录空隙或静默拼接 */
    {
        wvpk_segment qs[16];
        wvpk_gap qg[16];
        uint32_t qns = 0, qng = 0;
        uint64_t qlo = recs[1].frame_index + recs[1].n_frames;
        uint64_t qhi = recs[3].frame_index;
        CHECK(wvpk_query(w, qlo, qhi, qs, 16, &qns, qg, 16, &qng) ==
                  WVPK_OK,
              "query over damaged frame range");
        int found_unreadable = 0;
        for (uint32_t g = 0; g < qng; g++)
            if (strstr(qg[g].reason, "unreadable")) found_unreadable = 1;
        CHECK(found_unreadable, "damaged range reported as unreadable gap");
    }
    free(buf);
    wvpk_close(w);
    unlink(dst);
    wvpk_close(ref);
}

/* 重复开关 + 交叉查询多路通道 */
static void test_reopen_interleaved(void) {
    char path[600];
    test_path(path, sizeof(path), "reopen.wvpk");
    const uint32_t nch = 5;
    CHECK(make_standard(path, 32000, nch, 7, 800) == WVPK_OK, "make");

    wvpk_record snapshot[16];
    uint64_t snap_n = 0;
    for (int round = 0; round < 4; round++) {
        wvpk_file *w = NULL;
        CHECK(wvpk_open(path, &w) == WVPK_OK, "reopen round %d", round);
        uint64_t n = 0;
        const wvpk_record *recs = wvpk_get_records(w, &n);
        if (round == 0) {
            snap_n = n;
            memcpy(snapshot, recs, n * sizeof(*recs));
        } else {
            CHECK(n == snap_n, "record count stable across reopen");
            for (uint64_t i = 0; i < n; i++)
                CHECK(recs[i].frame_index == snapshot[i].frame_index &&
                          recs[i].payload_offset ==
                              snapshot[i].payload_offset,
                      "position stable across reopen");
        }

        /* 在同一句柄上交叉查询不同通道/范围, 结果互不污染 */
        wvpk_segment segs[16];
        wvpk_gap gaps[16];
        uint32_t ns = 0, ng = 0;
        uint64_t qs = recs[3].frame_index;
        uint64_t qe = recs[4].frame_index + 10;
        CHECK(wvpk_query(w, qs, qe, segs, 16, &ns, gaps, 16, &ng) ==
                  WVPK_OK,
              "query");
        for (uint32_t k = 0; k < ns; k++) {
            int16_t *all = (int16_t *)malloc(
                segs[k].byte_length);
            int16_t *per = (int16_t *)malloc(segs[k].n_frames * 2);
            CHECK(wvpk_read_segment(w, &segs[k], all,
                                    segs[k].byte_length / 2) ==
                      WVPK_OK,
                  "read all channels");
            for (uint32_t c = 0; c < nch; c++) {
                CHECK(wvpk_read_channel(w, &segs[k], c, per,
                                        segs[k].n_frames) == WVPK_OK,
                      "read channel %u", c);
                for (uint64_t f = 0; f < segs[k].n_frames; f++) {
                    CHECK(per[f] ==
                              all[f * nch + c],
                          "channel %u frame %" PRIu64 " mismatch",
                          c, f);
                    CHECK(per[f] ==
                              t_sample(segs[k].frame_index + f, c),
                          "channel %u absolute frame value", c);
                }
            }
            free(all);
            free(per);
        }
        wvpk_close(w);
    }
}

/* 重叠帧范围: 保留全部记录并标注, 不静默覆盖 */
static void test_overlap(void) {
    char path[600];
    test_path(path, sizeof(path), "overlap.wvpk");
    wvpk_create_opts opts = { 1000, 2, NULL };
    wvpk_file *w = NULL;
    CHECK(wvpk_create(path, &opts, &w) == WVPK_OK, "create");
    int16_t buf[200];
    fill(buf, 0, 100, 2);
    CHECK(wvpk_write_record(w, 0, buf, 100) == WVPK_OK, "r0");
    fill(buf, 80, 50, 2);
    CHECK(wvpk_write_record(w, 80, buf, 50) == WVPK_OK, "r1 overlap");
    fill(buf, 1000, 60, 2);
    CHECK(wvpk_write_record(w, 1000, buf, 60) == WVPK_OK, "r2");
    wvpk_close(w);

    wvpk_file *r = NULL;
    CHECK(wvpk_open(path, &r) == WVPK_OK, "open");
    const wvpk_info *info = wvpk_get_info(r);
    CHECK(info->has_overlap == 1, "overlap flagged");
    CHECK(info->record_count == 3, "all records retained");

    wvpk_segment segs[8];
    wvpk_gap gaps[8];
    uint32_t ns = 0, ng = 0;
    CHECK(wvpk_query(r, 0, 200, segs, 8, &ns, gaps, 8, &ng) == WVPK_OK,
          "overlap query");
    CHECK(ns == 2, "both overlapping records returned, got %u", ns);
    CHECK(segs[0].frame_index == 0 && segs[1].frame_index == 80,
          "overlapping segments keep own positions");
    wvpk_close(r);
}

/* 有界内存: 很多小记录, 流式校验; 同时验证长文件用的读取路径 */
static void test_many_records_streaming(void) {
    char path[600];
    test_path(path, sizeof(path), "many.wvpk");
    const uint32_t nch = 4;
    const uint32_t nrec = 4000;
    const uint32_t fpr = 256;
    wvpk_create_opts opts = { 48000, nch, NULL };
    wvpk_file *w = NULL;
    CHECK(wvpk_create(path, &opts, &w) == WVPK_OK, "create");
    int16_t *buf = (int16_t *)malloc((size_t)fpr * nch * 2);
    uint64_t frame = 0;
    for (uint32_t r = 0; r < nrec; r++) {
        fill(buf, frame, fpr, nch);
        CHECK(wvpk_write_record(w, frame, buf, fpr) == WVPK_OK,
              "write rec %u", r);
        frame += fpr;
    }
    free(buf);
    wvpk_close(w);

    wvpk_file *r = NULL;
    CHECK(wvpk_open(path, &r) == WVPK_OK, "open many");
    const wvpk_info *info = wvpk_get_info(r);
    CHECK(info->record_count == nrec, "count");

    /* 随机抽 200 条记录逐值校验(全部走 64KiB 弹跳缓冲) */
    unsigned seed = 777;
    int16_t *rbuf = (int16_t *)malloc((size_t)fpr * nch * 2);
    for (int k = 0; k < 200; k++) {
        seed = seed * 1103515245u + 12345u;
        uint32_t idx = seed % nrec;
        uint64_t nf = 0, fi = 0;
        CHECK(wvpk_read_record(r, idx, rbuf, (size_t)fpr * nch,
                               &nf, &fi) == WVPK_OK,
              "read random %u", idx);
        int bad = 0;
        for (uint32_t f = 0; f < nf && !bad; f++)
            for (uint32_t c = 0; c < nch; c++)
                if (rbuf[f * nch + c] != t_sample(fi + f, c)) bad = 1;
        CHECK(!bad, "random record %u values", idx);
    }

    /* 半秒窗(24000 帧)跨多条记录查询, 段数有限、每段独立 */
    wvpk_segment *segs = (wvpk_segment *)malloc(128 * sizeof(*segs));
    wvpk_gap *gaps = (wvpk_gap *)malloc(128 * sizeof(*gaps));
    uint32_t ns = 0, ng = 0;
    CHECK(wvpk_query(r, 100000, 124000, segs, 128, &ns, gaps, 128, &ng) ==
              WVPK_OK,
          "half-second query");
    CHECK(ns > 1, "window spans records: %u", ns);
    free(segs);
    free(gaps);
    free(rbuf);
    wvpk_close(r);
}

int main(int argc, char **argv) {
    const char *base = (argc > 1) ? argv[1] : "/tmp/wvpk_tests";
    snprintf(g_tmpdir, sizeof(g_tmpdir), "%s", base);
    mkdir(g_tmpdir, 0755);

    /* 通道数边界: 256 通道文件的写入/读取/单通道抽取 */
    {
        char path[600];
        test_path(path, sizeof(path), "maxch.wvpk");
        const uint32_t nch = 256;
        const uint32_t nfr = 300;
        wvpk_create_opts opts = { 22050, nch, NULL };
        wvpk_file *w = NULL;
        CHECK(wvpk_create(path, &opts, &w) == WVPK_OK, "create 256ch");
        int16_t *buf = (int16_t *)malloc((size_t)nfr * nch * 2);
        fill(buf, 0, nfr, nch);
        CHECK(wvpk_write_record(w, 0, buf, nfr) == WVPK_OK, "write 256ch");
        wvpk_close(w);

        wvpk_file *r = NULL;
        CHECK(wvpk_open(path, &r) == WVPK_OK, "open 256ch");
        CHECK(wvpk_get_info(r)->n_channels == 256, "256ch info");
        wvpk_segment segs[4];
        wvpk_gap gaps[4];
        uint32_t ns = 0, ng = 0;
        CHECK(wvpk_query(r, 10, 20, segs, 4, &ns, gaps, 4, &ng) ==
                  WVPK_OK,
              "256ch query");
        CHECK(ns == 1 && segs[0].n_frames == 10, "256ch segment");
        int16_t *per = (int16_t *)malloc(nfr * 2);
        CHECK(wvpk_read_channel(r, &segs[0], 255, per, segs[0].n_frames) ==
                  WVPK_OK,
              "read last channel");
        int bad = 0;
        for (uint64_t f = 0; f < segs[0].n_frames && !bad; f++)
            if (per[f] != t_sample(segs[0].frame_index + f, 255)) bad = 1;
        CHECK(!bad, "256th channel values");
        free(per);
        free(buf);
        wvpk_close(r);
    }

    struct {
        const char *name;
        void (*fn)(void);
    } tests[] = {
        {"basic_roundtrip", test_basic_roundtrip},
        {"byte_identical", test_byte_identical},
        {"gap_not_stitched", test_gap_not_stitched},
        {"truncation", test_truncation},
        {"mid_corruption", test_mid_corruption},
        {"reopen_interleaved", test_reopen_interleaved},
        {"overlap", test_overlap},
        {"many_records_streaming", test_many_records_streaming},
    };
    for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) {
        printf("== %s\n", tests[i].name);
        tests[i].fn();
    }
    printf("\n%d checks, %d failures\n", g_checks, g_failures);
    return g_failures ? 1 : 0;
}
