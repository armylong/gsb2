/*
 * dmrctl — 测距批次档命令行: inspect / read / scan / convert / demo / genbig。
 * 输出面向机器: read 的记录走 stdout JSONL, 诊断走 stderr JSONL。
 */
#include "dmr/dmr.h"
#include "dmr_internal.h"

#include <sys/stat.h>

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

static void usage(FILE *f)
{
    fprintf(f,
        "dmrctl — DMR 测距批次存取组件\n"
        "用法:\n"
        "  dmrctl inspect <file> [--json]\n"
        "  dmrctl read <file> [--limit N] [--events]   # 记录 JSONL -> stdout, 诊断 -> stderr\n"
        "  dmrctl scan <file>                          # 全量流式扫描, 仅输出汇总\n"
        "  dmrctl convert <in> <out>                  # 语义转存, 未知帧原样保留\n"
        "  dmrctl demo <dir>                          # 生成含合并批次/未知说明的演示档\n"
        "  dmrctl genbig <path> [size]                # 生成固定采集档, size 如 2GiB\n"
        "  dmrctl help\n");
}

static void json_escape(FILE *f, const char *s)
{
    fputc('"', f);
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
            switch (*p) {
            case '"':  fputs("\\\"", f); break;
            case '\\': fputs("\\\\", f); break;
            case '\b': fputs("\\b", f); break;
            case '\f': fputs("\\f", f); break;
            case '\n': fputs("\\n", f); break;
            case '\r': fputs("\\r", f); break;
            case '\t': fputs("\\t", f); break;
            default:
                if (*p < 0x20)
                    fprintf(f, "\\u%04x", *p);
                else
                    fputc((int)*p, f);
            }
        }
    }
    fputc('"', f);
}

static void print_record_json(FILE *out, const dmr_event_t *ev)
{
    const dmr_provenance_t *p = &ev->prov;
    const dmr_record_t *r = &ev->record;
    char qtxt[80], otxt[80];
    dmr_decimal_format(&r->precision.quantum, qtxt, sizeof qtxt);
    dmr_decimal_format(&r->origin.offset, otxt, sizeof otxt);

    fputs("{\"event\":\"record\",\"source\":", out);
    json_escape(out, p->source);
    fprintf(out, ",\"source_id\":%u,\"segment\":%u,\"batch_id\":",
            p->source_id, p->segment);
    json_escape(out, p->batch_id);
    fprintf(out,
            ",\"offset\":%llu,\"length\":%llu,\"payload_offset\":%llu,"
            "\"payload_length\":%llu,\"record\":{\"seq\":%llu,"
            "\"timestamp_ms\":%lld,\"precision\":{\"code\":%u,"
            "\"name\":",
            (unsigned long long)p->frame_offset,
            (unsigned long long)p->frame_length,
            (unsigned long long)p->payload_offset,
            (unsigned long long)p->payload_length,
            (unsigned long long)r->seq,
            (long long)r->timestamp_ms,
            (unsigned)r->precision.code);
    json_escape(out, r->precision.name);
    fprintf(out, ",\"quantum\":{\"mantissa\":%lld,\"exp\":%d,\"text\":",
            (long long)r->precision.quantum.mantissa,
            (int)r->precision.quantum.exp);
    json_escape(out, qtxt);
    fprintf(out, "},\"digits\":%u},\"multiplier\":{\"num\":%d,\"den\":%d},"
                 "\"origin\":{\"kind\":%u,\"offset\":{\"mantissa\":%lld,"
                 "\"exp\":%d,\"text\":",
            (unsigned)r->precision.digits,
            r->multiplier.num, r->multiplier.den,
            (unsigned)r->origin.kind,
            (long long)r->origin.offset.mantissa,
            (int)r->origin.offset.exp);
    json_escape(out, otxt);
    fputs("},\"label\":", out);
    json_escape(out, r->origin.label);
    fputs("},\"reading\":", out);
    fprintf(out, "{\"mantissa\":%lld,\"exp\":%d,\"text\":",
            (long long)r->reading.mantissa, (int)r->reading.exp);
    char rdtxt[80];
    dmr_decimal_format(&r->reading, rdtxt, sizeof rdtxt);
    json_escape(out, rdtxt);
    fputc('}', out);
    fputs(",\"tag\":", out);
    json_escape(out, r->tag);
    fputs("}}\n", out);
}

static void print_diag_json(FILE *err, const dmr_event_t *ev)
{
    const dmr_diagnostic_t *d = &ev->diag;
    fprintf(err, "{\"event\":\"diagnostic\",\"code\":%d,\"code_name\":",
            d->code);
    json_escape(err, dmr_status_str(d->code));
    fprintf(err, ",\"offset\":%llu,\"resume_offset\":%llu,\"segment\":%u,"
                  "\"frame_type\":%u,\"source\":",
            (unsigned long long)d->offset,
            (unsigned long long)d->resume_offset,
            d->segment, (unsigned)d->frame_type);
    json_escape(err, d->source);
    fputs(",\"message\":", err);
    json_escape(err, d->message);
    fputs("}\n", err);
}

static const char *frame_type_name(uint16_t t)
{
    switch (t) {
    case DMR_FRAME_ARCHIVE_HEADER: return "ARCHIVE_HEADER";
    case DMR_FRAME_ARCHIVE_END:     return "ARCHIVE_END";
    case DMR_FRAME_MEASUREMENT:     return "MEASUREMENT";
    case DMR_FRAME_INSTRUMENT:      return "INSTRUMENT";
    default:                        return "RAW/UNKNOWN";
    }
}

static int cmd_read(int argc, char **argv)
{
    const char *path = NULL;
    long limit = -1;
    int events = 0;
    for (int i = 0; i < argc; ++i) {
        if (!strcmp(argv[i], "--limit") && i + 1 < argc)
            limit = strtol(argv[++i], NULL, 10);
        else if (!strcmp(argv[i], "--events"))
            events = 1;
        else if (argv[i][0] == '-') {
            fprintf(stderr, "未知参数 %s\n", argv[i]);
            usage(stderr);
            return 1;
        } else
            path = argv[i];
    }
    if (!path) {
        usage(stderr);
        return 1;
    }
    dmr_reader_t *r = dmr_reader_open_file(path, path);
    if (!r) {
        fprintf(stderr, "无法打开 %s: %s\n", path, strerror(errno));
        return 1;
    }
    long records = 0, diags = 0, shown_events = 0;
    dmr_event_t ev;
    int rc = 0;
    for (;;) {
        int nr = dmr_reader_next(r, &ev);
        if (nr == DMR_EOF)
            break;
        if (nr != DMR_OK) {
            fprintf(stderr, "读取器致命错误: %s\n", dmr_reader_error(r));
            rc = 1;
            break;
        }
        if (ev.kind == DMR_EV_RECORD) {
            print_record_json(stdout, &ev);
            records++;
            if (limit >= 0 && records >= limit)
                break;
        } else if (ev.kind == DMR_EV_DIAGNOSTIC) {
            print_diag_json(stderr, &ev);
            diags++;
        } else if (events) {
            fprintf(stdout, "{\"event\":\"%s\",\"type\":%u,\"offset\":%llu,"
                            "\"length\":%llu,\"payload_length\":%llu}\n",
                    ev.kind == DMR_EV_ARCHIVE_HEADER ? "header" :
                    ev.kind == DMR_EV_ARCHIVE_END ? "end" :
                    ev.kind == DMR_EV_INSTRUMENT ? "instrument" : "raw",
                    (unsigned)ev.frame_type,
                    (unsigned long long)ev.prov.frame_offset,
                    (unsigned long long)ev.prov.frame_length,
                    (unsigned long long)ev.payload_len);
            shown_events++;
        }
    }
    dmr_reader_close(r);
    fprintf(stderr, "{\"event\":\"summary\",\"records\":%ld,"
                    "\"other_events\":%ld,\"diagnostics\":%ld}\n",
            records, shown_events, diags);
    if (rc)
        return rc;
    return diags > 0 ? 3 : 0;
}

static int cmd_scan(int argc, char **argv)
{
    const char *path = argc > 0 ? argv[0] : NULL;
    if (!path) {
        usage(stderr);
        return 1;
    }
    struct stat st;
    uint64_t file_size = (stat(path, &st) == 0) ? (uint64_t)st.st_size : 0;
    dmr_reader_t *r = dmr_reader_open_file(path, path);
    if (!r) {
        fprintf(stderr, "无法打开 %s: %s\n", path, strerror(errno));
        return 1;
    }
    uint64_t nrec = 0, nhead = 0, nend = 0, ninst = 0, nraw = 0, ndiag = 0;
    dmr_event_t ev;
    int fatal = 0;
    for (;;) {
        int nr = dmr_reader_next(r, &ev);
        if (nr == DMR_EOF)
            break;
        if (nr != DMR_OK) {
            fprintf(stderr, "读取器致命错误: %s\n", dmr_reader_error(r));
            fatal = 1;
            break;
        }
        switch (ev.kind) {
        case DMR_EV_RECORD:        nrec++; break;
        case DMR_EV_ARCHIVE_HEADER: nhead++; break;
        case DMR_EV_ARCHIVE_END:    nend++; break;
        case DMR_EV_INSTRUMENT:     ninst++; break;
        case DMR_EV_RAW_FRAME:      nraw++; break;
        case DMR_EV_DIAGNOSTIC:     ndiag++; break;
        default: break;
        }
    }
    dmr_reader_close(r);
    printf("{\"ok\":%s,\"file\":", fatal ? "false" : "true");
    json_escape(stdout, path);
    printf(",\"file_size\":%llu,\"records\":%llu,\"headers\":%llu,"
           "\"ends\":%llu,\"instruments\":%llu,\"raw_frames\":%llu,"
           "\"diagnostics\":%llu}\n",
           (unsigned long long)file_size,
           (unsigned long long)nrec, (unsigned long long)nhead,
           (unsigned long long)nend, (unsigned long long)ninst,
           (unsigned long long)nraw, (unsigned long long)ndiag);
    if (fatal)
        return 1;
    return ndiag > 0 ? 3 : 0;
}

static int cmd_inspect(int argc, char **argv)
{
    const char *path = NULL;
    int as_json = 0;
    for (int i = 0; i < argc; ++i) {
        if (!strcmp(argv[i], "--json"))
            as_json = 1;
        else
            path = argv[i];
    }
    if (!path) {
        usage(stderr);
        return 1;
    }
    if (as_json) {
        char *args[2] = {(char *)path, (char *)"--events"};
        return cmd_read(2, args);
    }
    struct stat st;
    if (stat(path, &st) != 0) {
        fprintf(stderr, "无法 stat %s: %s\n", path, strerror(errno));
        return 1;
    }
    dmr_reader_t *r = dmr_reader_open_file(path, path);
    if (!r) {
        fprintf(stderr, "无法打开 %s: %s\n", path, strerror(errno));
        return 1;
    }
    printf("DMR 批次档: %s  (%lld 字节)\n", path, (long long)st.st_size);
    printf("%-5s %-12s %-8s %-16s %s\n",
           "SEG", "OFFSET", "LENGTH", "TYPE", "DETAIL");
    dmr_event_t ev;
    uint64_t idx = 0;
    int diags = 0;
    for (;;) {
        int nr = dmr_reader_next(r, &ev);
        if (nr == DMR_EOF)
            break;
        if (nr != DMR_OK) {
            fprintf(stderr, "读取器致命错误: %s\n", dmr_reader_error(r));
            dmr_reader_close(r);
            return 1;
        }
        if (ev.kind == DMR_EV_DIAGNOSTIC) {
            diags++;
            printf("%-5s %-12llu %-8s %-16s %s: %s\n", "-",
                   (unsigned long long)ev.diag.offset, "-", "DIAG",
                   dmr_status_str(ev.diag.code), ev.diag.message);
            continue;
        }
        char detail[256];
        detail[0] = '\0';
        if (ev.kind == DMR_EV_RECORD) {
            const dmr_record_t *rec = &ev.record;
            char rd[80], qt[80];
            dmr_decimal_format(&rec->reading, rd, sizeof rd);
            dmr_decimal_format(&rec->precision.quantum, qt, sizeof qt);
            snprintf(detail, sizeof detail,
                     "seq=%llu pcode=%u quantum=%s multiplier=%d/%d "
                     "origin=%u reading=%s tag=%s",
                     (unsigned long long)rec->seq,
                     (unsigned)rec->precision.code, qt,
                     rec->multiplier.num, rec->multiplier.den,
                     (unsigned)rec->origin.kind, rd,
                     rec->tag[0] ? rec->tag : "-");
        } else if (ev.kind == DMR_EV_ARCHIVE_HEADER) {
            snprintf(detail, sizeof detail, "batch=%s name=%s instrument=%s",
                     ev.header.batch_id,
                     ev.header.batch_name[0] ? ev.header.batch_name : "-",
                     ev.header.instrument_id[0] ? ev.header.instrument_id : "-");
        } else if (ev.kind == DMR_EV_ARCHIVE_END) {
            snprintf(detail, sizeof detail, "declared_records=%llu",
                     (unsigned long long)ev.end_record_count);
        } else if (ev.kind == DMR_EV_INSTRUMENT) {
            snprintf(detail, sizeof detail, "inst=%s model=%s kind=%u desc=%zuB",
                     ev.instrument.instrument_id,
                     ev.instrument.model[0] ? ev.instrument.model : "-",
                     (unsigned)ev.instrument.kind,
                     ev.instrument.description_len);
        } else {
            snprintf(detail, sizeof detail, "flags=%u payload=%zuB",
                     (unsigned)ev.frame_flags, ev.payload_len);
        }
        printf("%-5u %-12llu %-8llu %-16s %s\n",
               ev.prov.segment,
               (unsigned long long)ev.prov.frame_offset,
               (unsigned long long)ev.prov.frame_length,
               frame_type_name(ev.frame_type), detail);
        idx++;
    }
    dmr_reader_close(r);
    printf("共 %llu 个事件, %d 条诊断\n", (unsigned long long)idx, diags);
    return diags > 0 ? 3 : 0;
}

static int cmd_convert(int argc, char **argv)
{
    if (argc < 2) {
        usage(stderr);
        return 1;
    }
    dmr_convert_stats_t st;
    int rc = dmr_convert_file(argv[0], argv[1], &st);
    printf("{\"ok\":%s,\"input\":", rc == DMR_OK ? "true" : "false");
    json_escape(stdout, argv[0]);
    fputs(",\"output\":", stdout);
    json_escape(stdout, argv[1]);
    printf(",\"records_written\":%llu,\"raw_frames_copied\":%llu,"
           "\"diagnostics\":%llu}\n",
           (unsigned long long)st.records_written,
           (unsigned long long)st.raw_frames_copied,
           (unsigned long long)st.diagnostics);
    if (rc != DMR_OK) {
        fprintf(stderr, "转存失败: %s\n", dmr_status_str(rc));
        return 1;
    }
    return st.diagnostics > 0 ? 3 : 0;
}

/* ---------------- demo 数据生成 ---------------- */

static int write_all(FILE *f, const void *p, size_t n)
{
    return fwrite(p, 1, n, f) == n ? 0 : -1;
}

static dmr_record_t demo_record(uint64_t seq, int64_t ts,
                                const dmr_precision_named_t *p,
                                int32_t mnum, int32_t mden,
                                uint8_t okind, dmr_decimal_t ooff,
                                const char *olabel,
                                int64_t rmant, int8_t rexp, const char *tag)
{
    dmr_record_t r;
    memset(&r, 0, sizeof r);
    r.seq = seq;
    r.timestamp_ms = ts;
    r.precision.code = p->code;
    r.precision.quantum = p->quantum;
    r.precision.digits = p->digits;
    strncpy(r.precision.name, p->name, sizeof r.precision.name - 1);
    r.multiplier.num = mnum;
    r.multiplier.den = mden;
    r.origin.kind = okind;
    r.origin.offset = ooff;
    if (olabel)
        strncpy(r.origin.label, olabel, sizeof r.origin.label - 1);
    r.reading.mantissa = rmant;
    r.reading.exp = rexp;
    if (tag)
        strncpy(r.tag, tag, sizeof r.tag - 1);
    return r;
}

static int emit_raw_file_frame(FILE *f, uint16_t type, uint16_t flags,
                               const uint8_t *payload, size_t len)
{
    uint8_t *frame = (uint8_t *)malloc(16 + len);
    if (!frame)
        return -1;
    size_t flen = 0;
    int rc = dmr_frame_build(frame, 16 + len, &flen, type, flags,
                             payload, (uint32_t)len);
    if (rc == DMR_OK)
        rc = write_all(f, frame, flen);
    free(frame);
    return rc;
}

static int build_demo_batch(const char *path, int high)
{
    dmr_writer_t *w = dmr_writer_open_file(path);
    if (!w) {
        fprintf(stderr, "无法创建 %s: %s\n", path, strerror(errno));
        return -1;
    }
    dmr_archive_info_t info;
    memset(&info, 0, sizeof info);
    info.schema = 1;
    info.created_ms = 1700000000000LL;
    if (high) {
        strcpy(info.batch_id, "BATCH-NEW-HIGH");
        strcpy(info.batch_name, "合并进入的高精度批次");
        strcpy(info.instrument_id, "LR-2000");
    } else {
        strcpy(info.batch_id, "BATCH-HIST-LOW");
        strcpy(info.batch_name, "历史低精度批次");
        strcpy(info.instrument_id, "LR-1000");
    }
    if (dmr_writer_begin(w, &info) != DMR_OK)
        goto fail;

    /* 一份"认识的"仪器说明 */
    dmr_instrument_t inst;
    memset(&inst, 0, sizeof inst);
    inst.schema = 1;
    inst.kind = 1;
    strcpy(inst.instrument_id, high ? "LR-2000" : "LR-1000");
    strcpy(inst.model, high ? "LaserRange 2000" : "LaserRange 1000");
    const char *desc = high
        ? "LR-2000: 支持亚微米采样; 固件 3.2.1; 校准日期 2024-05-01"
        : "LR-1000: 毫米级测距仪; 固件 1.8.0; 校准日期 2019-03-12";
    if (dmr_writer_write_instrument(w, &inst, (const uint8_t *)desc,
                                   strlen(desc)) != DMR_OK)
        goto fail;

    if (high) {
        /* 插入一个本组件不认识的新型仪器说明帧 (前向兼容) */
        const char *unknown = "UNKNOWN-INSTRUMENT-NOTE|vendor=Acme|mode=quantum-v2|"
                              "这是新版仪器写入的说明, 旧组件应跳过但转存必须保留";
        if (dmr_writer_write_raw(w, 0x007Eu, 0, unknown, strlen(unknown)) != DMR_OK)
            goto fail;
        const uint16_t codes[] = {24, 29, 34, 24, 30, 38, 29, 42};
        for (size_t i = 0; i < sizeof codes / sizeof codes[0]; ++i) {
            const dmr_precision_named_t *p = dmr_precision_by_code(codes[i]);
            dmr_decimal_t ooff = {0, 0};
            const char *olabel = NULL;
            uint8_t okind = DMR_ORIGIN_DEVICE;
            if (i % 2 == 1) {
                okind = DMR_ORIGIN_CUSTOM;
                ooff.mantissa = 2500;
                ooff.exp = -3; /* 2.5 m 自定义原点 */
                olabel = "控制点 P-07";
            }
            dmr_record_t r = demo_record(
                i + 1, 1700000000000LL + (int64_t)i * 1000, p,
                (int32_t)(i % 3 == 0 ? 10 : 1), 1, okind, ooff, olabel,
                12000000 + (int64_t)i * 137, -6,
                i == 2 ? "高精度复核点" : "");
            if (dmr_writer_write_record(w, &r) != DMR_OK)
                goto fail;
        }
    } else {
        const uint16_t codes[] = {14, 14, 19, 14, 10, 14};
        for (size_t i = 0; i < sizeof codes / sizeof codes[0]; ++i) {
            const dmr_precision_named_t *p = dmr_precision_by_code(codes[i]);
            dmr_decimal_t ooff = {0, 0};
            const char *olabel = NULL;
            uint8_t okind = DMR_ORIGIN_DEVICE;
            if (i == 4) {
                okind = DMR_ORIGIN_BATCH;
                ooff.mantissa = 1000;
                ooff.exp = -3;
                olabel = "批次原点 O1";
            }
            dmr_record_t r = demo_record(
                i + 1, 1570000000000LL + (int64_t)i * 60000, p,
                1, (int32_t)(i % 2 ? 10 : 1), okind, ooff, olabel,
                12345 + (int64_t)i * 7, -3, "历史测点");
            if (dmr_writer_write_record(w, &r) != DMR_OK)
                goto fail;
        }
    }
    if (dmr_writer_end(w) != DMR_OK)
        goto fail;
    dmr_writer_close(w);
    return 0;
fail:
    dmr_writer_close(w);
    return -1;
}

static int concat_files(const char *a, const char *b, const char *out)
{
    FILE *fa = fopen(a, "rb");
    FILE *fb = fopen(b, "rb");
    FILE *fo = fopen(out, "wb");
    if (!fa || !fb || !fo) {
        fprintf(stderr, "拼接失败: %s\n", strerror(errno));
        if (fa) fclose(fa);
        if (fb) fclose(fb);
        if (fo) fclose(fo);
        return -1;
    }
    uint8_t buf[65536];
    size_t n;
    int rc = 0;
    while ((n = fread(buf, 1, sizeof buf, fa)) > 0)
        if (write_all(fo, buf, n)) { rc = -1; break; }
    if (!rc)
        while ((n = fread(buf, 1, sizeof buf, fb)) > 0)
            if (write_all(fo, buf, n)) { rc = -1; break; }
    fclose(fa);
    fclose(fb);
    if (fclose(fo) != 0)
        rc = -1;
    return rc;
}

static int cmd_demo(int argc, char **argv)
{
    const char *dir = argc > 0 ? argv[0] : "dmr-demo";
    char cmd[1024];
    snprintf(cmd, sizeof cmd, "mkdir -p %s", dir);
    if (system(cmd) != 0) {
        fprintf(stderr, "无法创建目录 %s\n", dir);
        return 1;
    }
    char path[1024];
    snprintf(path, sizeof path, "%s/batch_history.dmr", dir);
    if (build_demo_batch(path, 0) != 0)
        return 1;
    snprintf(path, sizeof path, "%s/batch_new_high.dmr", dir);
    if (build_demo_batch(path, 1) != 0)
        return 1;
    char merged[1024];
    snprintf(merged, sizeof merged, "%s/merged_two_batches.dmr", dir);
    char a[1024], b[1024];
    snprintf(a, sizeof a, "%s/batch_history.dmr", dir);
    snprintf(b, sizeof b, "%s/batch_new_high.dmr", dir);
    if (concat_files(a, b, merged) != 0)
        return 1;

    /* 单独的"插入不认识说明"样例: 档案里夹两个未知帧 + 一个陌生 schema 仪器 */
    snprintf(path, sizeof path, "%s/unknown_notes.dmr", dir);
    FILE *f = fopen(path, "wb");
    if (!f) {
        fprintf(stderr, "无法创建 %s\n", path);
        return 1;
    }
    dmr_archive_info_t info;
    memset(&info, 0, sizeof info);
    strcpy(info.batch_id, "BATCH-NOTES");
    strcpy(info.batch_name, "含未知仪器说明");
    uint8_t hp[512];
    size_t hl = 0;
    dmr_encode_archive_info(&info, hp, sizeof hp, &hl);
    uint8_t frame[1024];
    size_t fl = 0;
    dmr_frame_build(frame, sizeof frame, &fl, DMR_FRAME_ARCHIVE_HEADER, 0,
                    hp, (uint32_t)hl);
    write_all(f, frame, fl);
    const char *u1 = "VENDOR-NOTE-A: 未知仪器型号 X-9, 二进制说明块";
    emit_raw_file_frame(f, 0x0033u, 0, (const uint8_t *)u1, strlen(u1));
    const char *u2 = "\x01\x02\x03UNKNOWN-BLOB\xFF\xFE";
    emit_raw_file_frame(f, 0x0100u, 0, (const uint8_t *)u2, 18);
    for (int i = 0; i < 3; ++i) {
        const dmr_precision_named_t *p = dmr_precision_by_code(29 + i);
        dmr_record_t r = demo_record(
            (uint64_t)i + 1, 1700000000000LL + i, p, 1, 1,
            DMR_ORIGIN_DEVICE, (dmr_decimal_t){0, 0}, NULL,
            5000000 + i * 11, -6, "");
        uint8_t rp[DMR_RECORD_PAYLOAD_MAX + 64];
        size_t rl = 0;
        dmr_encode_record(&r, rp, sizeof rp, &rl);
        size_t rfl = 0;
        dmr_frame_build(frame, sizeof frame, &rfl, DMR_FRAME_MEASUREMENT, 0,
                        rp, (uint32_t)rl);
        write_all(f, frame, rfl);
    }
    /* 未来 schema 的仪器说明帧 */
    uint8_t ip[512];
    size_t il = 0;
    dmr_instrument_t inst;
    memset(&inst, 0, sizeof inst);
    inst.schema = 99; /* 旧组件不认识的 schema */
    inst.kind = 7;
    strcpy(inst.instrument_id, "FUTURE-9");
    strcpy(inst.model, "Future Instrument");
    const char *desc = "future-format description payload";
    dmr_encode_instrument(&inst, (const uint8_t *)desc, strlen(desc),
                         ip, sizeof ip, &il);
    size_t ifl = 0;
    dmr_frame_build(frame, sizeof frame, &ifl, DMR_FRAME_INSTRUMENT, 0,
                    ip, (uint32_t)il);
    write_all(f, frame, ifl);
    uint8_t ep[10];
    dmr_put_le16(ep, 1);
    dmr_put_le64(ep + 2, 3);
    size_t efl = 0;
    dmr_frame_build(frame, sizeof frame, &efl, DMR_FRAME_ARCHIVE_END, 0,
                    ep, sizeof ep);
    write_all(f, frame, efl);
    fclose(f);

    printf("演示档已生成在 %s:\n", dir);
    printf("  %s/batch_history.dmr      历史低精度批次 (1 mm 为主)\n", dir);
    printf("  %s/batch_new_high.dmr     后来的高精度批次 (10um~0.1um, 含未知说明帧)\n", dir);
    printf("  %s/merged_two_batches.dmr 两份档连续拼接 (故障复现/回归样例)\n", dir);
    printf("  %s/unknown_notes.dmr      插入不认识的仪器说明\n", dir);
    printf("试试: dmrctl inspect %s/merged_two_batches.dmr\n", dir);
    printf("      dmrctl read %s/merged_two_batches.dmr | python3 -m json.tool\n", dir);
    printf("      dmrctl convert %s/unknown_notes.dmr %s/unknown_out.dmr\n",
           dir, dir);
    return 0;
}

/* ---------------- 2GB 固定采集档生成 ---------------- */

static uint64_t parse_size(const char *s)
{
    char *end = NULL;
    double v = strtod(s, &end);
    if (end == s)
        return 0;
    uint64_t mult = 1;
    if (*end) {
        if (!strcasecmp(end, "KiB") || !strcasecmp(end, "K")) mult = 1024ULL;
        else if (!strcasecmp(end, "MiB") || !strcasecmp(end, "M")) mult = 1024ULL * 1024;
        else if (!strcasecmp(end, "GiB") || !strcasecmp(end, "G")) mult = 1024ULL * 1024 * 1024;
        else if (!strcasecmp(end, "KB")) mult = 1000ULL;
        else if (!strcasecmp(end, "MB")) mult = 1000ULL * 1000;
        else if (!strcasecmp(end, "GB")) mult = 1000ULL * 1000 * 1000;
        else
            return 0;
    }
    return (uint64_t)(v * (double)mult);
}

static int cmd_genbig(int argc, char **argv)
{
    if (argc < 1) {
        usage(stderr);
        return 1;
    }
    const char *path = argv[0];
    uint64_t target = argc >= 2 ? parse_size(argv[1]) : (2ULL << 30);
    if (target == 0) {
        fprintf(stderr, "无法解析大小: %s\n", argc >= 2 ? argv[1] : "");
        return 1;
    }
    FILE *f = fopen(path, "wb");
    if (!f) {
        fprintf(stderr, "无法创建 %s: %s\n", path, strerror(errno));
        return 1;
    }
    setvbuf(f, NULL, _IOFBF, 1 << 20);

    dmr_archive_info_t info;
    memset(&info, 0, sizeof info);
    strcpy(info.batch_id, "BIG-FIXED-ACQUISITION");
    strcpy(info.batch_name, "2GB fixed acquisition stream");
    strcpy(info.instrument_id, "LR-BIG");
    info.created_ms = 1700000000000LL;
    uint8_t hp[512];
    size_t hl = 0;
    dmr_encode_archive_info(&info, hp, sizeof hp, &hl);
    uint8_t head_frame[600];
    size_t hfl = 0;
    dmr_frame_build(head_frame, sizeof head_frame, &hfl,
                    DMR_FRAME_ARCHIVE_HEADER, 0, hp, (uint32_t)hl);
    if (write_all(f, head_frame, hfl))
        goto io_fail;

    uint8_t frame[256];
    uint8_t rp[DMR_RECORD_PAYLOAD_MAX + 64];
    size_t rl = 0;
    size_t rfl = 0;
    uint64_t n = 0;
    const size_t end_len = 26; /* 16 + 10 */

    for (;;) {
        dmr_record_t r;
        memset(&r, 0, sizeof r);
        const dmr_precision_named_t *p =
            &dmr_precision_table[n % DMR_PRECISION_COUNT];
        r.seq = n + 1;
        r.timestamp_ms = 1700000000000LL + (int64_t)(n * 1000ULL);
        r.precision.code = p->code;
        r.precision.quantum = p->quantum;
        r.precision.digits = p->digits;
        r.multiplier.num = (int32_t)(n % 4 == 0 ? 10 : (n % 4 == 1 ? 2 : 1));
        r.multiplier.den = (int32_t)(n % 4 == 2 ? 10 : 1);
        r.origin.kind = (uint8_t)(n % 3 == 0 ? DMR_ORIGIN_DEVICE
                                              : DMR_ORIGIN_CUSTOM);
        r.origin.offset.mantissa = (int64_t)(n % 1000);
        r.origin.offset.exp = -3;
        r.reading.mantissa = 1000000LL + (int64_t)(n % 100000000LL);
        r.reading.exp = -6;
        if (dmr_encode_record(&r, rp, sizeof rp, &rl) != DMR_OK)
            goto io_fail;
        if (dmr_frame_build(frame, sizeof frame, &rfl,
                            DMR_FRAME_MEASUREMENT, 0, rp, (uint32_t)rl) != DMR_OK)
            goto io_fail;
        long pos = ftell(f);
        if (pos < 0 || (uint64_t)pos + rfl + end_len > target)
            break;
        if (write_all(f, frame, rfl))
            goto io_fail;
        n++;
    }
    uint8_t ep[10];
    dmr_put_le16(ep, 1);
    dmr_put_le64(ep + 2, n);
    uint8_t eframe[64];
    size_t efl = 0;
    dmr_frame_build(eframe, sizeof eframe, &efl, DMR_FRAME_ARCHIVE_END, 0,
                   ep, sizeof ep);
    if (write_all(f, eframe, efl))
        goto io_fail;
    if (fclose(f) != 0)
        return 1;
    struct stat st;
    uint64_t bytes = stat(path, &st) == 0 ? (uint64_t)st.st_size : 0;
    printf("{\"path\":");
    json_escape(stdout, path);
    printf(",\"target\":%llu,\"bytes\":%llu,\"records\":%llu,"
           "\"record_frame_bytes\":%zu}\n",
           (unsigned long long)target, (unsigned long long)bytes,
           (unsigned long long)n, rfl);
    return 0;

io_fail:
    fprintf(stderr, "生成 %s 时写入失败: %s\n", path, strerror(errno));
    fclose(f);
    return 1;
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        usage(stderr);
        return 1;
    }
    const char *cmd = argv[1];
    int rest = argc - 2;
    char **args = argv + 2;
    if (!strcmp(cmd, "inspect"))
        return cmd_inspect(rest, args);
    if (!strcmp(cmd, "read"))
        return cmd_read(rest, args);
    if (!strcmp(cmd, "scan"))
        return cmd_scan(rest, args);
    if (!strcmp(cmd, "convert"))
        return cmd_convert(rest, args);
    if (!strcmp(cmd, "demo"))
        return cmd_demo(rest, args);
    if (!strcmp(cmd, "genbig"))
        return cmd_genbig(rest, args);
    if (!strcmp(cmd, "help") || !strcmp(cmd, "--help") || !strcmp(cmd, "-h")) {
        usage(stdout);
        return 0;
    }
    fprintf(stderr, "未知子命令: %s\n\n", cmd);
    usage(stderr);
    return 1;
}
