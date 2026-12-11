/*
 * test_dmr.c — DMR 组件 C 侧单元与对抗测试。
 * 覆盖: 全精度表往返、多倍数/原点、来源字节范围、两档拼接分段、
 * 逐字节切块、任意尾部截断、CRC 坏帧重同步、坏魔数/长度越界恢复、
 * 交错 reader 状态隔离、未知帧透传重封、空/残档。
 * 无第三方依赖; make test 运行。
 */
#include "dmr/dmr.h"
#include "../src/dmr_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_checks = 0;
static int g_fail = 0;

#define CHECK(cond) do { \
    g_checks++; \
    if (!(cond)) { printf("  FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); g_fail++; } \
} while (0)

#define CHECK_INT(a, b) do { long long _va = (long long)(a), _vb = (long long)(b); \
    g_checks++; if (_va != _vb) { printf("  FAIL %s:%d: %lld != %lld (%s vs %s)\n", \
        __FILE__,__LINE__,_va,_vb,#a,#b); g_fail++; } } while (0)

typedef struct { uint64_t off, end; uint16_t type; uint32_t L; } fwalk_t;

static int walk_frames(const uint8_t *d, size_t n, fwalk_t *w, int maxw)
{
    size_t off = 0;
    int k = 0;
    while (off + 12 <= n && memcmp(d + off, DMR_MAGIC_BYTES, 4) == 0) {
        uint16_t t = dmr_le16(d + off + 4);
        uint32_t L = dmr_le32(d + off + 8);
        if ((uint64_t)off + 16 + L > n)
            break;
        if (k < maxw) {
            w[k].off = off; w[k].end = off + 16 + L;
            w[k].type = t; w[k].L = L;
        }
        k++;
        off += 16 + L;
    }
    return k;
}

static int record_equal(const dmr_record_t *a, const dmr_record_t *b)
{
    return a->seq == b->seq &&
           a->timestamp_ms == b->timestamp_ms &&
           a->precision.code == b->precision.code &&
           a->precision.quantum.mantissa == b->precision.quantum.mantissa &&
           a->precision.quantum.exp == b->precision.quantum.exp &&
           a->precision.digits == b->precision.digits &&
           !strcmp(a->precision.name, b->precision.name) &&
           a->multiplier.num == b->multiplier.num &&
           a->multiplier.den == b->multiplier.den &&
           a->origin.kind == b->origin.kind &&
           a->origin.offset.mantissa == b->origin.offset.mantissa &&
           a->origin.offset.exp == b->origin.offset.exp &&
           !strcmp(a->origin.label, b->origin.label) &&
           a->reading.mantissa == b->reading.mantissa &&
           a->reading.exp == b->reading.exp &&
           !strcmp(a->tag, b->tag);
}

static dmr_record_t make_record(uint64_t seq, const dmr_precision_named_t *p,
                                 int variant)
{
    dmr_record_t r;
    memset(&r, 0, sizeof r);
    r.seq = seq;
    r.timestamp_ms = 1700000000000LL + (int64_t)seq * 1000;
    r.precision.code = p->code;
    r.precision.quantum = p->quantum;
    r.precision.digits = p->digits;
    strncpy(r.precision.name, p->name, sizeof r.precision.name - 1);
    switch (variant % 5) {
    case 0: r.multiplier = (dmr_ratio_t){1, 1}; break;
    case 1: r.multiplier = (dmr_ratio_t){10, 1}; break;
    case 2: r.multiplier = (dmr_ratio_t){1, 10}; break;
    case 3: r.multiplier = (dmr_ratio_t){2, 1}; break;
    default: r.multiplier = (dmr_ratio_t){3, 2}; break;
    }
    switch (variant % 3) {
    case 0:
        r.origin.kind = DMR_ORIGIN_DEVICE;
        r.origin.offset = (dmr_decimal_t){0, 0};
        break;
    case 1:
        r.origin.kind = DMR_ORIGIN_CUSTOM;
        r.origin.offset = (dmr_decimal_t){(int64_t)(2500 + seq), -3};
        strcpy(r.origin.label, "控制点 P-07");
        break;
    default:
        r.origin.kind = DMR_ORIGIN_BATCH;
        r.origin.offset = (dmr_decimal_t){1000, -3};
        strcpy(r.origin.label, "批次原点 O1");
        break;
    }
    r.reading = (dmr_decimal_t){12000000LL + (int64_t)seq * 137 + variant, -6};
    if (seq % 7 == 0)
        strcpy(r.tag, "高精度复核点");
    return r;
}

/* 用写入器把记录数组打成一个内存档; 可选夹一个未知帧。返回 malloc 缓冲。 */
static uint8_t *build_archive(const dmr_record_t *recs, int n,
                              const dmr_archive_info_t *info,
                              size_t *out_len, int with_unknown)
{
    dmr_mem_sink_t ms;
    dmr_sink_t sink = dmr_mem_sink_init(&ms);
    dmr_writer_t *w = dmr_writer_open_sink(sink);
    CHECK(w != NULL);
    if (info)
        CHECK_INT(dmr_writer_begin(w, info), DMR_OK);
    for (int i = 0; i < n; ++i)
        CHECK_INT(dmr_writer_write_record(w, &recs[i]), DMR_OK);
    if (with_unknown) {
        const char *u = "UNKNOWN-INSTRUMENT-NOTE|x";
        CHECK_INT(dmr_writer_write_raw(w, 0x007Eu, 0, u, strlen(u)), DMR_OK);
    }
    CHECK_INT(dmr_writer_end(w), DMR_OK);
    dmr_writer_close(w);
    return dmr_mem_sink_take(&ms, out_len);
}

typedef struct {
    dmr_record_t recs[128];
    int nrec;
    int ndiag;
    int diag_codes[16];
    uint64_t diag_offs[16];
    uint64_t diag_res[16];
    dmr_event_t last_event;
} collect_t;

static void collect_from_reader(dmr_reader_t *r, collect_t *c)
{
    dmr_event_t ev;
    int guard = 0;
    for (;;) {
        int nr = dmr_reader_next(r, &ev);
        if (nr == DMR_EOF)
            break;
        if (nr != DMR_OK) {
            printf("  reader fatal: %s\n", dmr_reader_error(r));
            g_fail++;
            break;
        }
        if (ev.kind == DMR_EV_RECORD) {
            if (c->nrec < 128)
                c->recs[c->nrec++] = ev.record;
        } else if (ev.kind == DMR_EV_DIAGNOSTIC) {
            if (c->ndiag < 16) {
                c->diag_codes[c->ndiag] = ev.diag.code;
                c->diag_offs[c->ndiag] = ev.diag.offset;
                c->diag_res[c->ndiag] = ev.diag.resume_offset;
            }
            c->ndiag++;
        }
        c->last_event = ev;
        if (++guard > 100000) {
            printf("  event loop guard hit\n");
            g_fail++;
            break;
        }
    }
}

/* ---------------- 测试用例 ---------------- */

static void test_decimal_format(void)
{
    printf("[t] decimal format\n");
    struct { dmr_decimal_t d; const char *want; } cases[] = {
        {{12345678, -6}, "12.345678"},
        {{12345, -3},    "12.345"},
        {{1, -3},        "0.001"},
        {{0, -3},        "0.000"},
        {{-15, -2},      "-0.15"},
        {{12, 1},        "120"},
        {{1, -9},        "0.000000001"},
        {{25, -3},       "0.025"},
        {{-1, -6},       "-0.000001"},
        {{7, 0},         "7"},
    };
    for (size_t i = 0; i < sizeof cases / sizeof cases[0]; ++i) {
        char buf[80];
        int n = dmr_decimal_format(&cases[i].d, buf, sizeof buf);
        CHECK(n > 0);
        CHECK(strcmp(buf, cases[i].want) == 0);
        if (strcmp(buf, cases[i].want))
            printf("    got '%s' want '%s'\n", buf, cases[i].want);
    }
}

static void test_precision_table(void)
{
    printf("[t] precision table (48 levels)\n");
    CHECK_INT(DMR_PRECISION_COUNT, 48);
    uint16_t seen[64] = {0};
    for (unsigned i = 0; i < DMR_PRECISION_COUNT; ++i) {
        const dmr_precision_named_t *p = &dmr_precision_table[i];
        CHECK_INT(p->code, (uint16_t)(i + 1));
        CHECK(p->name[0] != '\0');
        CHECK(p->quantum.mantissa != 0);
        CHECK(seen[p->code] == 0);
        seen[p->code] = 1;
        const dmr_precision_named_t *f = dmr_precision_find(&p->quantum);
        CHECK(f == p);
        CHECK(dmr_precision_by_code(p->code) == p);
    }
    dmr_decimal_t custom = {3, -7};
    CHECK(dmr_precision_find(&custom) == NULL);
    CHECK(dmr_precision_by_code(0) == NULL);
}

static void test_record_roundtrip(void)
{
    printf("[t] record encode/decode round-trip across all precisions\n");
    for (unsigned i = 0; i < DMR_PRECISION_COUNT; ++i) {
        dmr_record_t in = make_record(i + 1, &dmr_precision_table[i], (int)i);
        uint8_t buf[1024];
        size_t len = 0;
        CHECK_INT(dmr_encode_record(&in, buf, sizeof buf, &len), DMR_OK);
        CHECK(len <= DMR_RECORD_PAYLOAD_MAX);
        dmr_record_t out;
        CHECK_INT(dmr_decode_record(buf, len, &out), DMR_OK);
        CHECK(record_equal(&in, &out));
        if (!record_equal(&in, &out)) {
            printf("    mismatch at precision %u (code %u)\n", i,
                   dmr_precision_table[i].code);
        }
    }
    /* 自定义精度 (表外量子) 与非法倍数 */
    dmr_record_t r = make_record(99, &dmr_precision_table[0], 2);
    r.precision.code = DMR_PREC_CUSTOM;
    r.precision.quantum = (dmr_decimal_t){3, -7};
    r.precision.digits = 7;
    strcpy(r.precision.name, "");
    uint8_t buf[1024];
    size_t len;
    CHECK_INT(dmr_encode_record(&r, buf, sizeof buf, &len), DMR_OK);
    dmr_record_t out;
    CHECK_INT(dmr_decode_record(buf, len, &out), DMR_OK);
    CHECK(record_equal(&r, &out));

    dmr_record_t bad = r;
    bad.multiplier.den = 0;
    size_t bl;
    CHECK_INT(dmr_encode_record(&bad, buf, sizeof buf, &bl), DMR_ERR_USAGE);
}

static void test_writer_reader_ranges(void)
{
    printf("[t] writer/reader + exact byte ranges\n");
    dmr_archive_info_t info;
    memset(&info, 0, sizeof info);
    strcpy(info.batch_id, "BATCH-RANGE");
    strcpy(info.batch_name, "范围测试批次");
    strcpy(info.instrument_id, "LR-T");
    info.created_ms = 123456789;

    enum { N = 48 };
    dmr_record_t recs[N];
    for (int i = 0; i < N; ++i)
        recs[i] = make_record((uint64_t)i + 1, &dmr_precision_table[i], i);

    size_t len;
    uint8_t *data = build_archive(recs, N, &info, &len, 1);
    CHECK(data != NULL);

    fwalk_t fw[128];
    int nf = walk_frames(data, len, fw, 128);
    CHECK(nf >= N + 3); /* header + N records + unknown + end */

    dmr_reader_t *r = dmr_reader_open_memory(data, len, "mem-range");
    CHECK(r != NULL);
    collect_t c;
    memset(&c, 0, sizeof c);
    collect_from_reader(r, &c);
    dmr_reader_close(r);
    CHECK_INT(c.nrec, N);
    CHECK_INT(c.ndiag, 0);
    for (int i = 0; i < N; ++i)
        CHECK(record_equal(&c.recs[i], &recs[i]));

    /* 逐条核对来源标签与字节范围, 并用 CRC 独立验证切片 */
    r = dmr_reader_open_memory(data, len, "mem-range");
    dmr_event_t ev;
    int ri = 0;
    while (dmr_reader_next(r, &ev) == DMR_OK) {
        if (ev.kind != DMR_EV_RECORD)
            continue;
        CHECK(!strcmp(ev.prov.source, "mem-range"));
        CHECK(!strcmp(ev.prov.batch_id, "BATCH-RANGE"));
        CHECK_INT(ev.prov.segment, 0);
        uint64_t off = ev.prov.frame_offset;
        uint64_t flen = ev.prov.frame_length;
        CHECK(off + flen <= len);
        CHECK(memcmp(data + off, DMR_MAGIC_BYTES, 4) == 0);
        CHECK_INT(ev.prov.payload_offset, off + 12);
        CHECK_INT(ev.prov.payload_length,
                  dmr_le32(data + off + 8));
        uint32_t want_crc = dmr_le32(data + off + 12 + ev.prov.payload_length);
        uint32_t calc_crc = dmr_crc32_buf(data + off + 4, 8 + ev.prov.payload_length);
        CHECK_INT(want_crc, calc_crc);
        /* 与独立走帧结果对齐 */
        int fi = -1;
        for (int k = 0; k < nf; ++k)
            if (fw[k].type == DMR_FRAME_MEASUREMENT && fw[k].off == off) {
                fi = k; break;
            }
        CHECK(fi >= 0);
        CHECK_INT(fw[fi].end - fw[fi].off, flen);
        ri++;
    }
    dmr_reader_close(r);
    CHECK_INT(ri, N);
    free(data);
}

static uint8_t *build_simple_batch(const char *batch, int code_from, int n,
                                    size_t *len_out)
{
    dmr_archive_info_t info;
    memset(&info, 0, sizeof info);
    strncpy(info.batch_id, batch, sizeof info.batch_id - 1);
    info.created_ms = 1700000000000LL;
    dmr_record_t recs[16];
    for (int i = 0; i < n; ++i) {
        const dmr_precision_named_t *p =
            dmr_precision_by_code((uint16_t)(code_from + i));
        if (!p)
            p = &dmr_precision_table[code_from % 48];
        recs[i] = make_record((uint64_t)(i + 1), p, i);
    }
    return build_archive(recs, n, &info, len_out, 0);
}

static void test_concat_segments(void)
{
    printf("[t] two archives concatenated -> segments + absolute ranges\n");
    size_t la, lb;
    uint8_t *a = build_simple_batch("BATCH-A-LOW", 14, 3, &la); /* mm 档 */
    uint8_t *b = build_simple_batch("BATCH-B-HIGH", 24, 4, &lb); /* 10um 起 */
    size_t total = la + lb;
    uint8_t *cat = (uint8_t *)malloc(total);
    memcpy(cat, a, la);
    memcpy(cat + la, b, lb);

    fwalk_t fwa[32], fwb[32];
    int na = walk_frames(a, la, fwa, 32);
    int nb = walk_frames(b, lb, fwb, 32);

    dmr_reader_t *r = dmr_reader_open_memory(cat, total, "concat.dmr");
    collect_t c;
    memset(&c, 0, sizeof c);
    collect_from_reader(r, &c);
    dmr_reader_close(r);
    CHECK_INT(c.nrec, 7);
    CHECK_INT(c.ndiag, 0);

    /* 再走一遍拿事件级 provenance */
    r = dmr_reader_open_memory(cat, total, "concat.dmr");
    dmr_event_t ev;
    int idx = 0;
    while (dmr_reader_next(r, &ev) == DMR_OK) {
        if (ev.kind != DMR_EV_RECORD)
            continue;
        int expect_seg = idx < 3 ? 0 : 1;
        CHECK_INT(ev.prov.segment, expect_seg);
        const char *want_batch = idx < 3 ? "BATCH-A-LOW" : "BATCH-B-HIGH";
        CHECK(!strcmp(ev.prov.batch_id, want_batch));
        uint64_t want_off;
        if (idx < 3) {
            int mi = 0; /* 第 idx 个 MEASUREMENT 帧 */
            int seen = 0;
            for (int k = 0; k < na; ++k)
                if (fwa[k].type == DMR_FRAME_MEASUREMENT) {
                    if (seen == idx) { mi = k; break; }
                    seen++;
                }
            want_off = fwa[mi].off;
        } else {
            int j = idx - 3, seen = 0, mi = 0;
            for (int k = 0; k < nb; ++k)
                if (fwb[k].type == DMR_FRAME_MEASUREMENT) {
                    if (seen == j) { mi = k; break; }
                    seen++;
                }
            want_off = la + fwb[mi].off;
        }
        CHECK_INT(ev.prov.frame_offset, want_off);
        /* 故障回归: 高精度段量子必须保持, 绝不被低精度覆盖 */
        if (idx >= 3) {
            const dmr_precision_named_t *p =
                dmr_precision_by_code((uint16_t)(24 + (idx - 3)));
            CHECK(ev.record.precision.quantum.mantissa == p->quantum.mantissa);
            CHECK_INT(ev.record.precision.quantum.exp, p->quantum.exp);
            CHECK_INT(ev.record.precision.code, p->code);
        } else {
            const dmr_precision_named_t *p =
                dmr_precision_by_code((uint16_t)(14 + idx));
            CHECK_INT(ev.record.precision.code, p->code);
        }
        idx++;
    }
    dmr_reader_close(r);
    CHECK_INT(idx, 7);
    free(cat); free(a); free(b);
}

static void test_chunked_feeding(size_t chunk)
{
    printf("[t] arbitrary read granularity chunk=%zu\n", chunk);
    size_t la, lb;
    uint8_t *a = build_simple_batch("CA", 14, 3, &la);
    uint8_t *b = build_simple_batch("CB", 29, 5, &lb);
    size_t total = la + lb;
    uint8_t *cat = (uint8_t *)malloc(total);
    memcpy(cat, a, la);
    memcpy(cat + la, b, lb);

    dmr_chunk_source_t cs;
    dmr_byte_source_t src = dmr_chunk_source_init(&cs, chunk);
    cs.data = cat; cs.len = total; cs.pos = 0;
    dmr_reader_t *r = dmr_reader_open_source(src, "chunked", 7);
    collect_t c;
    memset(&c, 0, sizeof c);
    collect_from_reader(r, &c);
    dmr_reader_close(r);
    CHECK_INT(c.nrec, 8);
    CHECK_INT(c.ndiag, 0);
    for (int i = 0; i < 8; ++i) {
        uint16_t code = i < 3 ? (uint16_t)(14 + i) : (uint16_t)(29 + (i - 3));
        CHECK_INT(c.recs[i].precision.code, code);
        CHECK_INT(c.recs[i].seq, (uint64_t)(i < 3 ? i + 1 : i - 3 + 1));
    }
    free(cat); free(a); free(b);
}

static void test_truncation_exhaustive(void)
{
    printf("[t] exhaustive tail truncation prefixes\n");
    dmr_record_t recs[5];
    for (int i = 0; i < 5; ++i)
        recs[i] = make_record((uint64_t)i + 1, dmr_precision_by_code(14 + i), i);
    size_t len;
    uint8_t *data = build_archive(recs, 5, NULL, &len, 0);
    fwalk_t fw[32];
    int nf = walk_frames(data, len, fw, 32);
    int rec_frame_idx[5];
    int ri = 0;
    for (int k = 0; k < nf; ++k)
        if (fw[k].type == DMR_FRAME_MEASUREMENT)
            rec_frame_idx[ri++] = k;
    CHECK_INT(ri, 5);

    for (size_t cut = 0; cut <= len; ++cut) {
        dmr_reader_t *r = dmr_reader_open_memory(data, cut, "trunc");
        collect_t c;
        memset(&c, 0, sizeof c);
        collect_from_reader(r, &c);
        dmr_reader_close(r);

        /* 期望: 帧尾完全落在 cut 内的记录按序返回 */
        int expect = 0;
        for (int i = 0; i < 5; ++i) {
            if ((size_t)fw[rec_frame_idx[i]].end <= cut)
                expect++;
        }
        CHECK_INT(c.nrec, expect);
        for (int i = 0; i < c.nrec; ++i)
            CHECK(record_equal(&c.recs[i], &recs[i]));

        int at_boundary = 0;
        for (int k = 0; k < nf; ++k)
            if ((size_t)fw[k].end == cut)
                at_boundary = 1;
        if (cut == len || at_boundary) {
            CHECK_INT(c.ndiag, 0);
        } else if (cut > 0) {
            CHECK(c.ndiag >= 1);
            CHECK(c.diag_codes[0] == DMR_ERR_TRUNCATED ||
                  c.diag_codes[0] == DMR_ERR_BAD_MAGIC);
        }
        /* 所有返回范围不得越界 */
        r = dmr_reader_open_memory(data, cut, "trunc");
        dmr_event_t ev;
        while (dmr_reader_next(r, &ev) == DMR_OK) {
            if (ev.kind == DMR_EV_RECORD)
                CHECK(ev.prov.frame_offset + ev.prov.frame_length <= cut);
        }
        dmr_reader_close(r);
    }
    free(data);
}

static void test_crc_and_garbage_resync(void)
{
    printf("[t] CRC corruption recovery + garbage prefix resync\n");
    dmr_record_t recs[5];
    for (int i = 0; i < 5; ++i)
        recs[i] = make_record((uint64_t)i + 1, dmr_precision_by_code(14 + i), i);
    size_t len;
    uint8_t *data = build_archive(recs, 5, NULL, &len, 0);
    fwalk_t fw[32];
    int nf = walk_frames(data, len, fw, 32);
    int target = -1, seen = 0;
    for (int k = 0; k < nf; ++k)
        if (fw[k].type == DMR_FRAME_MEASUREMENT) {
            if (seen == 2) { target = k; break; }
            seen++;
        }
    CHECK(target >= 0);
    /* 翻转第 3 条记录负载中的一个字节 (payload 起始 = off+12) */
    data[fw[target].off + 12 + 5] ^= 0xFF;

    dmr_reader_t *r = dmr_reader_open_memory(data, len, "corrupt");
    collect_t c;
    memset(&c, 0, sizeof c);
    collect_from_reader(r, &c);
    dmr_reader_close(r);
    CHECK_INT(c.nrec, 4);
    CHECK_INT(c.ndiag, 1);
    CHECK_INT(c.diag_codes[0], DMR_ERR_CRC);
    CHECK_INT(c.diag_offs[0], (uint64_t)fw[target].off);
    uint64_t got_seqs[8] = {0};
    for (int i = 0; i < c.nrec; ++i)
        got_seqs[c.recs[i].seq] = 1;
    CHECK(got_seqs[1] && got_seqs[2] && !got_seqs[3] &&
          got_seqs[4] && got_seqs[5]);
    /* 未损坏记录内容仍逐项一致 */
    for (int i = 0; i < 5; ++i) {
        if (i == 2) continue;
        int found = 0;
        for (int j = 0; j < c.nrec; ++j)
            if (c.recs[j].seq == recs[i].seq) {
                CHECK(record_equal(&c.recs[j], &recs[i]));
                found = 1;
            }
        CHECK(found);
    }
    free(data);

    /* 垃圾前缀 + 完整档: 诊断 bad_magic@0, 全部记录恢复 */
    size_t alen;
    uint8_t *arch = build_simple_batch("G", 14, 3, &alen);
    const char junk[] = "GARBAGE!!"; /* 9 字节, 不含 DMRB */
    size_t jl = sizeof junk - 1;
    uint8_t *mixed = (uint8_t *)malloc(jl + alen);
    memcpy(mixed, junk, jl);
    memcpy(mixed + jl, arch, alen);
    r = dmr_reader_open_memory(mixed, jl + alen, "junk");
    c = (collect_t){0};
    collect_from_reader(r, &c);
    dmr_reader_close(r);
    CHECK_INT(c.nrec, 3);
    CHECK(c.ndiag >= 1);
    CHECK_INT(c.diag_codes[0], DMR_ERR_BAD_MAGIC);
    CHECK_INT(c.diag_offs[0], 0);
    CHECK_INT(c.diag_res[0], (uint64_t)jl);
    free(mixed); free(arch);
}

static void test_length_overflow_resync(void)
{
    printf("[t] absurd payload length -> diagnostic + resync\n");
    size_t alen;
    uint8_t *arch = build_simple_batch("AFTER", 29, 2, &alen);
    /* 伪帧: 魔数 + MEASUREMENT + L=0xFFFFFFFF, 其后直接接合法档 */
    uint8_t fake[12];
    memcpy(fake, DMR_MAGIC_BYTES, 4);
    dmr_put_le16(fake + 4, DMR_FRAME_MEASUREMENT);
    dmr_put_le16(fake + 6, 0);
    dmr_put_le32(fake + 8, 0xFFFFFFFFu);
    size_t total = sizeof fake + alen;
    uint8_t *buf = (uint8_t *)malloc(total);
    memcpy(buf, fake, sizeof fake);
    memcpy(buf + sizeof fake, arch, alen);

    dmr_reader_t *r = dmr_reader_open_memory(buf, total, "lenbad");
    collect_t c;
    memset(&c, 0, sizeof c);
    collect_from_reader(r, &c);
    dmr_reader_close(r);
    CHECK_INT(c.nrec, 2);
    CHECK(c.ndiag >= 1);
    CHECK_INT(c.diag_codes[0], DMR_ERR_BAD_FRAME);
    CHECK_INT(c.diag_offs[0], 0);
    free(buf); free(arch);
}

static void test_interleaved_isolation(void)
{
    printf("[t] interleaved readers + broken file does not leak state\n");
    size_t la, lb, lc;
    uint8_t *a = build_simple_batch("ISO-A", 14, 3, &la);
    uint8_t *b = build_simple_batch("ISO-B", 34, 4, &lb);
    /* C = A 的尾部截断 (砍掉最后 40 字节) */
    size_t cutc = la > 40 ? la - 40 : 1;
    uint8_t *c = (uint8_t *)malloc(cutc);
    memcpy(c, a, cutc);
    lc = cutc;

    dmr_reader_t *ra = dmr_reader_open_memory(a, la, "A");
    dmr_reader_t *rb = dmr_reader_open_memory(b, lb, "B");
    dmr_reader_t *rc = dmr_reader_open_memory(c, lc, "C-broken");

    collect_t ca, cb, cc;
    memset(&ca, 0, sizeof ca);
    memset(&cb, 0, sizeof cb);
    memset(&cc, 0, sizeof cc);
    dmr_event_t ev;
    /* 交错推进: A 一条, B 一条, C 读到坏尾, 再继续 A/B */
    int step = 0;
    for (;;) {
        int na = dmr_reader_next(ra, &ev);
        if (na == DMR_OK && ev.kind == DMR_EV_RECORD)
            ca.recs[ca.nrec++] = ev.record;
        else if (na == DMR_OK && ev.kind == DMR_EV_DIAGNOSTIC)
            ca.ndiag++;
        int nb = dmr_reader_next(rb, &ev);
        if (nb == DMR_OK && ev.kind == DMR_EV_RECORD)
            cb.recs[cb.nrec++] = ev.record;
        else if (nb == DMR_OK && ev.kind == DMR_EV_DIAGNOSTIC)
            cb.ndiag++;
        if (step == 1) {
            /* 在交错中途把坏档 C 一次性读完 */
            collect_from_reader(rc, &cc);
        }
        step++;
        if (na == DMR_EOF && nb == DMR_EOF)
            break;
        if (step > 100)
            break;
    }
    dmr_reader_close(ra);
    dmr_reader_close(rb);
    dmr_reader_close(rc);

    CHECK_INT(ca.nrec, 3);
    CHECK_INT(cb.nrec, 4);
    CHECK_INT(ca.ndiag, 0);
    CHECK_INT(cb.ndiag, 0);
    CHECK(cc.nrec >= 1);
    CHECK(cc.ndiag >= 1);
    for (int i = 0; i < 3; ++i)
        CHECK_INT(ca.recs[i].precision.code, (uint16_t)(14 + i));
    for (int i = 0; i < 4; ++i)
        CHECK_INT(cb.recs[i].precision.code, (uint16_t)(34 + i));
    /* 关键: 读完坏 C 之后 B 的精度仍然是自己的高精度 */
    CHECK_INT(cb.recs[3].precision.quantum.exp,
              dmr_precision_by_code(37)->quantum.exp);
    free(a); free(b); free(c);
}

static void test_remux_preserves_unknown(void)
{
    printf("[t] in-memory remux preserves raw frames byte-content\n");
    dmr_record_t recs[3];
    for (int i = 0; i < 3; ++i)
        recs[i] = make_record(i + 1, dmr_precision_by_code(29 + i), i);
    size_t len;
    uint8_t *in = build_archive(recs, 3, NULL, &len, 1);

    dmr_mem_sink_t ms;
    dmr_writer_t *w = dmr_writer_open_sink(dmr_mem_sink_init(&ms));
    dmr_reader_t *r = dmr_reader_open_memory(in, len, "remux");
    dmr_event_t ev;
    while (dmr_reader_next(r, &ev) == DMR_OK) {
        if (ev.kind == DMR_EV_RECORD)
            CHECK_INT(dmr_writer_write_record(w, &ev.record), DMR_OK);
        else if (ev.kind != DMR_EV_DIAGNOSTIC)
            CHECK_INT(dmr_writer_write_raw(w, ev.frame_type, ev.frame_flags,
                                           ev.payload, ev.payload_len), DMR_OK);
    }
    dmr_reader_close(r);
    dmr_writer_close(w);
    size_t out_len;
    uint8_t *out = dmr_mem_sink_take(&ms, &out_len);
    /* 我们的编码是规范的: 重封后整档逐字节一致 */
    CHECK_INT(out_len, len);
    CHECK(memcmp(out, in, len) == 0);
    free(out); free(in);
}

static void test_empty_and_residual(void)
{
    printf("[t] empty file and lone magic\n");
    dmr_reader_t *r = dmr_reader_open_memory((const uint8_t *)"", 0, "empty");
    dmr_event_t ev;
    CHECK_INT(dmr_reader_next(r, &ev), DMR_EOF);
    dmr_reader_close(r);

    r = dmr_reader_open_memory((const uint8_t *)"DMRB", 4, "magic-only");
    int rc = dmr_reader_next(r, &ev);
    CHECK_INT(rc, DMR_OK);
    CHECK_INT(ev.kind, DMR_EV_DIAGNOSTIC);
    CHECK_INT(ev.diag.code, DMR_ERR_TRUNCATED);
    CHECK_INT(dmr_reader_next(r, &ev), DMR_EOF);
    dmr_reader_close(r);
}

int main(void)
{
    printf("== DMR C test suite ==\n");
    test_decimal_format();
    test_precision_table();
    test_record_roundtrip();
    test_writer_reader_ranges();
    test_concat_segments();
    test_chunked_feeding(1);
    test_chunked_feeding(7);
    test_chunked_feeding(65537);
    test_truncation_exhaustive();
    test_crc_and_garbage_resync();
    test_length_overflow_resync();
    test_interleaved_isolation();
    test_remux_preserves_unknown();
    test_empty_and_residual();
    printf("== %d checks, %d failures ==\n", g_checks, g_fail);
    return g_fail ? 1 : 0;
}
