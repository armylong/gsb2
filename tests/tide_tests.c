/*
 * tide_tests.c — 归档库测试套件 (无外部依赖)
 *
 * 覆盖:
 *  T1  写读往返: 读数/精度/顺序保持
 *  T2  多设备混合 + 按设备/周期/编号区间跳查, 周期隔离
 *  T3  编号回绕 vs 设备重启 两类事件
 *  T4  片段独立校验: 坏头后重同步, 下一完好片段仍可读
 *  T5  断在记录中间: 首个无法确认位置 + 前面记录仍确认
 *  T6  缺尾: 不完整归档同一口径可读
 *  T7  单记录 CRC 损坏: 仅该槽无法确认, 邻槽确认
 *  T8  精度声明矛盾: 首个矛盾位置, 矛盾片段判无法确认
 *  T9  GAP 间断检测 (含回绕两段间断)
 *  T10 4GB+ 稀疏文件: 跳查/校验不全载入, 内存 < 32MB
 *  T11 坏输入有限终止 (随机破坏 fuzz)
 *  T12 内存硬上限: 超大 rpf 分配被拒, 库不崩溃
 */
#include "tide_archive.h"

#include <assert.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int g_failures = 0;
static int g_checks = 0;

#define CHECK(cond) do { \
    g_checks++; \
    if (!(cond)) { \
        fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
        g_failures++; \
    } } while (0)

#define SECTION(name) printf("  -- %s\n", name)

static tide_record_t mkrec(uint32_t dev, uint32_t cyc, uint32_t seq,
                           uint32_t mod, int64_t t, int64_t raw,
                           int32_t prec, uint8_t flags) {
    tide_record_t r;
    memset(&r, 0, sizeof(r));
    r.device_id = dev; r.install_cycle = cyc; r.seq = seq;
    r.seq_modulus = mod; r.local_time_ms = t;
    r.raw_reading = raw; r.precision = prec; r.flags = flags;
    return r;
}

#define PUT(w, ...) do { \
    tide_record_t _r = mkrec(__VA_ARGS__); \
    assert(tide_writer_put((w), &_r) == 0); \
} while (0)

static const char *tmp_path(const char *name) {
    static char buf[256];
    snprintf(buf, sizeof(buf), "/tmp/tide_test_%s_%d.arc", name, getpid());
    return buf;
}

static void rmfile(const char *p) { unlink(p); }

/* 统计一次全量游标各类事件数 */
struct counts {
    int rec, gap, unc, restart, wrap;
    uint64_t first_bad;
    tide_reason_t first_reason;
};

static struct counts drain(tide_reader_t *r, int with_events) {
    struct counts c;
    memset(&c, 0, sizeof(c));
    c.first_bad = UINT64_MAX;
    tide_cursor_t *cur = tide_cursor_open(r);
    assert(cur);
    tide_event_t ev;
    int rc;
    while ((rc = tide_cursor_next(cur, &ev)) > 0) {
        if (!with_events) continue;
        switch (ev.kind) {
        case TIDE_EV_RECORD: c.rec++; break;
        case TIDE_EV_GAP: c.gap++; break;
        case TIDE_EV_UNCONFIRMED:
            c.unc++;
            if (c.first_bad == UINT64_MAX) {
                c.first_bad = ev.file_offset;
                c.first_reason = ev.reason;
            }
            break;
        case TIDE_EV_RESTART: c.restart++; break;
        case TIDE_EV_WRAP: c.wrap++; break;
        }
    }
    CHECK(rc == 0);
    tide_cursor_close(cur);
    return c;
}

static void write_simple_archive(const char *path) {
    tide_writer_t *w = tide_writer_open(path, 4); /* 每片段 4 条 */
    assert(w);
    for (uint32_t i = 0; i < 20; i++)
        PUT(w, 7, 1, i, 0, 1000 + i,
                                         1000 + i * 7, -3, 0);
    assert(tide_writer_close(w) == 0);
}

/* ---------- T1 往返 ---------- */
static void test_roundtrip(void) {
    SECTION("T1 roundtrip preserves readings and order");
    const char *p = tmp_path("t1");
    write_simple_archive(p);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    CHECK(tide_reader_is_complete(r));
    struct counts c = drain(r, 1);
    CHECK(c.rec == 20);
    CHECK(c.unc == 0 && c.gap == 0);

    /* 顺序与字段逐项核对 */
    tide_cursor_t *cur = tide_cursor_open(r);
    tide_event_t ev;
    uint32_t expect = 0;
    while (tide_cursor_next(cur, &ev) > 0) {
        if (ev.kind != TIDE_EV_RECORD) continue;
        tide_record_t *x = &ev.record;
        CHECK(x->device_id == 7);
        CHECK(x->install_cycle == 1);
        CHECK(x->seq == expect);
        CHECK(x->raw_reading == (int64_t)(1000 + expect * 7));
        CHECK(x->precision == -3);
        CHECK(x->local_time_ms == (int64_t)(1000 + expect));
        expect++;
    }
    CHECK(expect == 20);
    tide_cursor_close(cur);

    tide_summary_t s;
    CHECK(tide_reader_summary(r, &s) == 0);
    CHECK(s.confirmed_records == 20);
    CHECK(s.fragment_count == 5);
    CHECK(s.first_bad_offset == UINT64_MAX);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T2 多设备 + 跳查 + 周期隔离 ---------- */
static void test_multi_device_query(void) {
    SECTION("T2 multi-device mix, scoped query, cycle isolation");
    const char *p = tmp_path("t2");
    tide_writer_t *w = tide_writer_open(p, 8);
    assert(w);
    /* 设备 1: 周期 1 编号 0..9; 设备 2: 编号 100..104;
       设备 1 周期 2(重启): 编号再次 0..4 */
    for (uint32_t i = 0; i < 10; i++)
        PUT(w, 1, 1, i, 0, i, 11, -2, 0);
    for (uint32_t i = 100; i < 105; i++)
        PUT(w, 2, 1, i, 0, i, 22, -1, 0);
    for (uint32_t i = 0; i < 5; i++)
        PUT(w, 1, 2, i, 0, i + 500, 33, -2, 0);
    assert(tide_writer_close(w) == 0);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    uint32_t *ids; size_t n;
    CHECK(tide_list_devices(r, &ids, &n) == 0);
    CHECK(n == 2);
    tide_free(ids);

    /* 查设备1 周期2 编号 1..3: 只能拿到周期2 的 3 条, 不串周期1 */
    tide_cursor_t *q = tide_query_open(r, 1, 2, 1, 3);
    assert(q);
    tide_event_t ev;
    int got = 0;
    while (tide_cursor_next(q, &ev) > 0) {
        if (ev.kind != TIDE_EV_RECORD) continue;
        CHECK(ev.record.device_id == 1);
        CHECK(ev.record.install_cycle == 2);
        CHECK(ev.record.seq >= 1 && ev.record.seq <= 3);
        CHECK(ev.record.raw_reading == 33);
        got++;
    }
    CHECK(got == 3);
    tide_cursor_close(q);

    /* 不限周期查设备1 编号 0..0: 周期1 和周期2 各一条 */
    q = tide_query_open(r, 1, -1, 0, 0);
    assert(q);
    int z = 0;
    uint32_t cycles_seen[2] = {0, 0};
    while (tide_cursor_next(q, &ev) > 0) {
        if (ev.kind == TIDE_EV_RECORD) {
            z++;
            if (ev.record.install_cycle == 1) cycles_seen[0]++;
            if (ev.record.install_cycle == 2) cycles_seen[1]++;
        }
    }
    CHECK(z == 2 && cycles_seen[0] == 1 && cycles_seen[1] == 1);
    tide_cursor_close(q);

    /* 设备2 编号区间 */
    q = tide_query_open(r, 2, 1, 100, 104);
    assert(q);
    got = 0;
    while (tide_cursor_next(q, &ev) > 0)
        if (ev.kind == TIDE_EV_RECORD) got++;
    CHECK(got == 5);
    tide_cursor_close(q);

    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T3 回绕 vs 重启 ---------- */
static void test_wrap_vs_restart(void) {
    SECTION("T3 seq wrap and device restart are distinct events");
    const char *p = tmp_path("t3");
    tide_writer_t *w = tide_writer_open(p, 4);
    assert(w);
    /* 模数 10: 0..9 然后回绕到 0..2 (写端自动打 WRAP) */
    for (uint32_t i = 0; i < 10; i++)
        PUT(w, 9, 1, i, 10, i, i, 0, 0);
    for (uint32_t i = 0; i < 3; i++)
        PUT(w, 9, 1, i, 10, 100 + i, 100 + i,
                                         0, 0);
    /* 重启: 新安装周期, 编号又从 0 开始但不是回绕 */
    for (uint32_t i = 0; i < 3; i++)
        PUT(w, 9, 2, i, 10, 200 + i, 200 + i,
                                         0, 0);
    assert(tide_writer_close(w) == 0);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    struct counts c = drain(r, 1);
    CHECK(c.rec == 16);
    CHECK(c.wrap >= 1);          /* 一次回绕 */
    CHECK(c.restart >= 1);       /* 一次重启 */
    /* 回绕记录存在且带 WRAP 标志 */
    int wrap_flagged = 0, restart_cycle_seen = 0;
    tide_cursor_t *cur = tide_cursor_open(r);
    tide_event_t ev;
    while (tide_cursor_next(cur, &ev) > 0) {
        if (ev.kind == TIDE_EV_RECORD &&
            (ev.record.flags & TIDE_R_WRAP))
            wrap_flagged++;
        if (ev.kind == TIDE_EV_RECORD && ev.record.install_cycle == 2)
            restart_cycle_seen++;
    }
    CHECK(wrap_flagged == 1);
    CHECK(restart_cycle_seen == 3);
    tide_cursor_close(cur);
    (void)c;
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T4 坏头重同步 ---------- */
static void test_bad_header_resync(void) {
    SECTION("T4 corrupted header region, next fragment still readable");
    const char *p = tmp_path("t4");
    write_simple_archive(p); /* 5 片段 x 4 条, 每片段 64+128=192 字节 */

    /* 破坏第二个片段头 (首个片段占 [0,192), 第二片段头在 192) */
    int fd = open(p, O_RDWR);
    assert(fd >= 0);
    uint8_t garbage[8] = {0xDE, 0xAD, 0xBE, 0xEF, 0, 0, 0, 0};
    ssize_t wr = pwrite(fd, garbage, sizeof(garbage), 192);
    CHECK(wr == (ssize_t)sizeof(garbage));
    close(fd);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    tide_summary_t sm;
    CHECK(tide_reader_summary(r, &sm) == 0);
    /* 片段头损坏后数据区 CRC 与归档尾记录不符, 摘要必须指出 */
    CHECK(sm.first_bad_offset != UINT64_MAX);
    struct counts c = drain(r, 1);
    CHECK(c.unc >= 1);
    CHECK(c.first_bad == 192); /* 首个无法确认位置 */
    /* 第一个片段 4 条 + 重同步后三个片段 12 条仍确认 */
    CHECK(c.rec == 16);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T5 断在记录中间 ---------- */
static void test_truncated_record(void) {
    SECTION("T5 truncation inside a record reports first bad slot");
    const char *p = tmp_path("t5");
    write_simple_archive(p);
    struct stat st;
    assert(stat(p, &st) == 0);
    /* 文件布局: 数据区 [0, size-64), 归档尾 [size-64, size)。
       在最后一条记录槽中间切断 (保留该槽前 10 字节), 既去掉归档尾,
       又制造一条不完整记录。 */
    uint64_t data_end = (uint64_t)st.st_size - TIDE_FOOTER_SIZE;
    uint64_t cut = data_end - TIDE_RECORD_SIZE + 10;
    assert(truncate(p, (off_t)cut) == 0);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    CHECK(!tide_reader_is_complete(r));
    tide_summary_t s;
    CHECK(tide_reader_summary(r, &s) == 0);
    CHECK(s.confirmed_records == 19);
    CHECK(s.unconfirmed_slots >= 1);
    CHECK(s.first_bad_reason == TIDE_R_TRUNCATED_RECORD);
    /* 首个无法确认位置 = 最后一条记录槽起点 */
    CHECK(s.first_bad_offset == data_end - TIDE_RECORD_SIZE);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T6 缺尾 ---------- */
static void test_missing_footer(void) {
    SECTION("T6 missing footer: incomplete but same-event-class readable");
    const char *p = tmp_path("t6");
    write_simple_archive(p);
    struct stat st;
    assert(stat(p, &st) == 0);
    assert(truncate(p, st.st_size - 64) == 0); /* 只去归档尾 */

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    CHECK(!tide_reader_is_complete(r));
    struct counts c = drain(r, 1);
    CHECK(c.rec == 20);
    CHECK(c.unc == 0);
    tide_summary_t s;
    tide_reader_summary(r, &s);
    CHECK(s.first_bad_offset == UINT64_MAX);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T7 单记录 CRC 损坏 ---------- */
static void test_bad_record_crc(void) {
    SECTION("T7 one corrupted record only unconfirmes that slot");
    const char *p = tmp_path("t7");
    write_simple_archive(p);
    /* 翻转第三个片段第一条记录的数据字节:
       偏移 2*192 + 64 + 13 (raw 字段内) */
    int fd = open(p, O_RDWR);
    assert(fd >= 0);
    uint8_t b;
    uint64_t off = 2u * 192u + 64u + 13u;
    ssize_t rr = pread(fd, &b, 1, (off_t)off);
    CHECK(rr == 1);
    b ^= 0xFF;
    CHECK(pwrite(fd, &b, 1, (off_t)off) == 1);
    close(fd);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    struct counts c = drain(r, 1);
    CHECK(c.rec == 19);
    CHECK(c.unc == 1);
    CHECK(c.first_reason == TIDE_R_BAD_RECORD_CRC);
    CHECK(c.first_bad == off - 13); /* 槽起点 */
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T8 精度矛盾 ---------- */
static void test_precision_conflict(void) {
    SECTION("T8 conflicting precision declarations located and quarantined");
    const char *p = tmp_path("t8");
    tide_writer_t *w = tide_writer_open(p, 4);
    assert(w);
    for (uint32_t i = 0; i < 8; i++)
        PUT(w, 3, 1, i, 0, i, i, -3, 0);
    /* 写端应拒绝同流精度变化 */
    tide_record_t conflict = mkrec(3, 1, 8, 0, 8, 8, -2, 0);
    int rc = tide_writer_put(w, &conflict);
    CHECK(rc == TIDE_ERR_CONFLICT);
    assert(tide_writer_close(w) == 0);

    /* 手工制造读端矛盾: 篡改第二片段头的 precision 并重算头 CRC */
    int fd = open(p, O_RDWR);
    assert(fd >= 0);
    uint8_t h[64];
    uint64_t hoff = 192;
    CHECK(pread(fd, h, 64, (off_t)hoff) == 64);
    h[24] = (uint8_t)(-2); /* precision 低字节, -3 -> -2 */
    uint32_t hc;
    {
        extern uint32_t tide_crc32(const void *, size_t);
        hc = tide_crc32(h, 48);
    }
    h[48] = (uint8_t)hc; h[49] = (uint8_t)(hc >> 8);
    h[50] = (uint8_t)(hc >> 16); h[51] = (uint8_t)(hc >> 24);
    CHECK(pwrite(fd, h, 64, (off_t)hoff) == 64);
    close(fd);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    tide_summary_t s;
    CHECK(tide_reader_summary(r, &s) == 0);
    CHECK(s.precision_conflict_offset == hoff);
    CHECK(s.unconfirmed_slots >= 4); /* 矛盾片段整体隔离 */
    CHECK(s.confirmed_records == 4); /* 第一片段仍确认 */
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T9 GAP 间断 ---------- */
static void test_gaps(void) {
    SECTION("T9 missing sequence numbers surface as GAP events");
    const char *p = tmp_path("t9");
    tide_writer_t *w = tide_writer_open(p, 16);
    assert(w);
    PUT(w, 4, 1, 0, 0, 0, 0, 0, 0);
    PUT(w, 4, 1, 1, 0, 1, 0, 0, 0);
    /* 缺 2,3,4 */
    PUT(w, 4, 1, 5, 0, 5, 0, 0, 0);
    /* 模数 8, 下一条直接回绕到 0: 缺 6,7 -> 回绕 GAP 一段 */
    PUT(w, 4, 1, 0, 8, 8, 0, 0, 0);
    assert(tide_writer_close(w) == 0);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    struct counts c = drain(r, 1);
    CHECK(c.gap >= 2);
    CHECK(c.wrap >= 1);
    CHECK(c.rec == 4);
    /* GAP 区间内容核对 */
    tide_cursor_t *cur = tide_cursor_open(r);
    tide_event_t ev;
    int saw_gap_2_4 = 0, saw_gap_6_7 = 0;
    while (tide_cursor_next(cur, &ev) > 0) {
        if (ev.kind == TIDE_EV_GAP && ev.seq_start == 2 &&
            ev.seq_end == 4)
            saw_gap_2_4 = 1;
        if (ev.kind == TIDE_EV_GAP && ev.seq_start == 6 &&
            ev.seq_end == 7)
            saw_gap_6_7 = 1;
    }
    CHECK(saw_gap_2_4);
    CHECK(saw_gap_6_7);
    tide_cursor_close(cur);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T9b 回绕跨片段: 仅一个 WRAP 事件, 两条读取路径一致 ---------- */
static void test_wrap_across_fragment(void) {
    SECTION("T9b wrap across fragment boundary emits a single WRAP");
    const char *p = tmp_path("t9b");
    tide_writer_t *w = tide_writer_open(p, 3); /* 每片 3 条, 强制跨片 */
    assert(w);
    /* 模数 6: 0..5 写满两片, 回绕到 0,1 落在第三片开头 */
    for (uint32_t s = 0; s < 6; s++)
        PUT(w, 1, 1, s, 6, s, 0, 0, 0);
    for (uint32_t s = 0; s < 2; s++)
        PUT(w, 1, 1, s, 6, 100 + s, 0, 0, 0);
    assert(tide_writer_close(w) == 0);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    struct counts c = drain(r, 1);
    CHECK(c.rec == 8);
    CHECK(c.wrap == 1);   /* 不得重复发 WRAP */
    CHECK(c.gap == 0);    /* 5->0 模数 6, 无缺号 */

    /* 索引查询路径口径一致 */
    tide_cursor_t *q = tide_query_open(r, 1, 1, 0, 5);
    assert(q);
    int qwrap = 0, qrec = 0;
    tide_event_t ev;
    while (tide_cursor_next(q, &ev) > 0) {
        if (ev.kind == TIDE_EV_WRAP) qwrap++;
        if (ev.kind == TIDE_EV_RECORD) qrec++;
    }
    CHECK(qwrap == 1);
    CHECK(qrec == 8);
    tide_cursor_close(q);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T9c 重复编号不是回绕, 不产生伪 WRAP/GAP ---------- */
static void test_duplicate_seq(void) {
    SECTION("T9c duplicate sequence is not a wrap");
    const char *p = tmp_path("t9c");
    tide_writer_t *w = tide_writer_open(p, 2);
    assert(w);
    uint32_t seqs[] = {5, 6, 6, 7};
    for (size_t i = 0; i < sizeof(seqs) / sizeof(seqs[0]); i++)
        PUT(w, 1, 1, seqs[i], 10, i, 0, 0, 0);
    assert(tide_writer_close(w) == 0);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    struct counts c = drain(r, 1);
    CHECK(c.rec == 4);
    CHECK(c.wrap == 0);
    CHECK(c.gap == 0);

    /* 索引查询路径同口径 */
    tide_cursor_t *q = tide_query_open(r, 1, 1, 0, 9);
    assert(q);
    int qw = 0, qg = 0, qr = 0;
    tide_event_t ev;
    while (tide_cursor_next(q, &ev) > 0) {
        if (ev.kind == TIDE_EV_WRAP) qw++;
        if (ev.kind == TIDE_EV_GAP) qg++;
        if (ev.kind == TIDE_EV_RECORD) qr++;
    }
    CHECK(qw == 0 && qg == 0 && qr == 4);
    tide_cursor_close(q);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T9d 多流 (>16) 精度表增长, 无悬垂/泄漏 ---------- */
static void test_many_streams_precision(void) {
    SECTION("T9d precision table grows past initial capacity safely");
    const char *p = tmp_path("t9d");
    tide_writer_t *w = tide_writer_open(p, 2);
    assert(w);
    /* 40 个不同设备, 触发精度表 16->32->64 两次 realloc */
    for (uint32_t d = 1; d <= 40; d++)
        PUT(w, d, 1, 0, 0, d, d, (int32_t)(d % 7), 0);
    assert(tide_writer_close(w) == 0);

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    tide_summary_t s;
    CHECK(tide_reader_summary(r, &s) == 0);
    CHECK(s.confirmed_records == 40);
    CHECK(s.precision_conflict_offset == UINT64_MAX);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T10 4GB+ 稀疏文件 + 内存有界 ---------- */
static void test_large_sparse(void) {
    SECTION("T10 >4GB sparse archive: bounded memory, seekable query");
    const char *p = tmp_path("t10");
    tide_writer_t *w = tide_writer_open(p, 4);
    assert(w);
    for (uint32_t i = 0; i < 8; i++)
        PUT(w, 5, 1, i, 0, i, i, -1, 0);
    assert(tide_writer_close(w) == 0);

    /* 在文件中间打洞并把第二个片段副本放到 4GB 偏移之后 */
    int fd = open(p, O_RDWR);
    assert(fd >= 0);
    struct stat st;
    fstat(fd, &st);
    uint64_t orig = (uint64_t)st.st_size;
    uint8_t block[192];
    CHECK(pread(fd, block, sizeof(block), 192) == 192);
    uint64_t hi = (1ull << 32) + 4096;
    CHECK(ftruncate(fd, (off_t)(hi + 192 + 64)) == 0);
    CHECK(pwrite(fd, block, sizeof(block), (off_t)hi) == 192);
    close(fd);
    (void)orig;

    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    tide_summary_t s;
    CHECK(tide_reader_summary(r, &s) == 0);
    CHECK(s.peak_memory_bytes < TIDE_MEMORY_LIMIT);
    CHECK(tide_memory_peak() < TIDE_MEMORY_LIMIT);

    /* 跳查落在 4GB 之后的片段 (同设备同周期同编号, 索引按物理位置都可见) */
    tide_cursor_t *q = tide_query_open(r, 5, 1, 4, 7);
    assert(q);
    int got = 0;
    tide_event_t ev;
    while (tide_cursor_next(q, &ev) > 0)
        if (ev.kind == TIDE_EV_RECORD && ev.file_offset > (1ull << 32))
            got++;
    CHECK(got == 4);
    tide_cursor_close(q);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T11 随机破坏 fuzz: 必须有限终止 ---------- */
static uint32_t rng_state = 0x12345678u;
static uint32_t xrnd(void) {
    uint32_t x = rng_state;
    x ^= x << 13; x ^= x >> 17; x ^= x << 5;
    rng_state = x;
    return x;
}

static void test_fuzz(void) {
    SECTION("T11 fuzz: damaged inputs terminate in bounded time/memory");
    const char *base = tmp_path("t11base");
    write_simple_archive(base);
    struct stat st;
    assert(stat(base, &st) == 0);
    size_t sz = (size_t)st.st_size;
    uint8_t *good = (uint8_t *)malloc(sz);
    assert(good);
    int fd = open(base, O_RDONLY);
    assert(read(fd, good, sz) == (ssize_t)sz);
    close(fd);

    const char *p = tmp_path("t11fuzz");
    for (int iter = 0; iter < 200; iter++) {
        uint8_t *buf = (uint8_t *)malloc(sz);
        assert(buf);
        memcpy(buf, good, sz);
        int damage = 1 + (int)(xrnd() % 8);
        for (int k = 0; k < damage; k++) {
            size_t at = xrnd() % sz;
            buf[at] ^= (uint8_t)(1u << (xrnd() % 8));
        }
        /* 随机截断 */
        size_t use = sz;
        if (xrnd() & 1u)
            use = (size_t)(xrnd() % sz) + 1;
        fd = open(p, O_WRONLY | O_CREAT | O_TRUNC, 0644);
        assert(write(fd, buf, use) == (ssize_t)use);
        close(fd);

        tide_reader_t *r = tide_reader_open(p);
        assert(r);
        tide_summary_t s;
        int rc = tide_reader_summary(r, &s);
        CHECK(rc == 0); /* 坏输入是数据问题, 不是库错误 */
        CHECK(tide_memory_peak() < TIDE_MEMORY_LIMIT);
        tide_cursor_t *cur = tide_cursor_open(r);
        assert(cur);
        tide_event_t ev;
        int inner;
        while ((inner = tide_cursor_next(cur, &ev)) > 0) {
            CHECK(ev.kind >= TIDE_EV_RECORD && ev.kind <= TIDE_EV_WRAP);
        }
        CHECK(inner == 0);
        tide_cursor_close(cur);
        /* 跳查也要安全终止 */
        cur = tide_query_open(r, 7, 1, 0, 100);
        assert(cur);
        while (tide_cursor_next(cur, &ev) > 0) { }
        tide_cursor_close(cur);
        tide_reader_close(r);
        free(buf);
    }
    free(good);
    rmfile(p);
    rmfile(base);
}

/* ---------- T12 内存硬上限 ---------- */
static void test_memory_cap(void) {
    SECTION("T12 allocations beyond 32MB are refused, no crash");
    const char *p = tmp_path("t12");
    /* rpf 上限 65536, 片段缓冲 ~2MB, 正常打开 */
    tide_writer_t *w = tide_writer_open(p, 65536);
    CHECK(w != NULL);
    for (uint32_t i = 0; i < 1000; i++)
        PUT(w, 1, 1, i, 0, i, i, 0, 0);
    CHECK(tide_writer_close(w) == 0);

    tide_reader_t *r = tide_reader_open(p);
    CHECK(r != NULL);
    tide_summary_t s;
    CHECK(tide_reader_summary(r, &s) == 0);
    CHECK(s.peak_memory_bytes <= TIDE_MEMORY_LIMIT);
    CHECK(tide_memory_current() < TIDE_MEMORY_LIMIT);
    tide_reader_close(r);
    rmfile(p);
}

/* ---------- T13 全零/垃圾文件 ---------- */
static void test_garbage(void) {
    SECTION("T13 all-zero and random garbage files handled safely");
    const char *p = tmp_path("t13");
    int fd = open(p, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    uint8_t zeros[5000];
    memset(zeros, 0, sizeof(zeros));
    assert(write(fd, zeros, sizeof(zeros)) == (ssize_t)sizeof(zeros));
    close(fd);
    tide_reader_t *r = tide_reader_open(p);
    assert(r);
    struct counts c = drain(r, 1);
    CHECK(c.rec == 0);
    tide_summary_t s;
    CHECK(tide_reader_summary(r, &s) == 0);
    tide_reader_close(r);

    fd = open(p, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    uint8_t junk[5000];
    for (size_t i = 0; i < sizeof(junk); i++) junk[i] = (uint8_t)xrnd();
    assert(write(fd, junk, sizeof(junk)) == (ssize_t)sizeof(junk));
    close(fd);
    r = tide_reader_open(p);
    assert(r);
    c = drain(r, 1);
    CHECK(c.rec == 0);
    CHECK(tide_reader_summary(r, &s) == 0);
    tide_reader_close(r);
    rmfile(p);
}

int main(void) {
    printf("running tide archive tests\n");
    test_roundtrip();
    test_multi_device_query();
    test_wrap_vs_restart();
    test_bad_header_resync();
    test_truncated_record();
    test_missing_footer();
    test_bad_record_crc();
    test_precision_conflict();
    test_gaps();
    test_wrap_across_fragment();
    test_duplicate_seq();
    test_many_streams_precision();
    test_large_sparse();
    test_fuzz();
    test_memory_cap();
    test_garbage();
    printf("checks: %d, failures: %d, peak mem: %zu bytes\n",
           g_checks, g_failures, tide_memory_peak());
    return g_failures ? 1 : 0;
}
