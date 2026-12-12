/*
 * tidecli.c — 归档读写命令行工具
 *
 *   create  PATH CSV...        由 CSV 建归档 (每行一条, 列见下)
 *   verify  PATH               校验: 完整记录/间断/无法确认 同口径报告
 *   dump    PATH               流式导出可确认记录为 CSV
 *   query   PATH DEV [CYCLE] LO HI   跳查一台设备某段编号
 *   devices PATH               列出归档内设备号
 *
 * CSV 列: device_id,install_cycle,seq,seq_modulus,local_time_ms,
 *         raw_reading,precision,flags
 *   flags: 0=普通, 1=回绕首条(WRAP); 时间用毫秒整数本地时间
 * 以 '#' 开头为注释。
 */
#include "tide_archive.h"

#include <ctype.h>
#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void usage(void) {
    fprintf(stderr,
        "usage:\n"
        "  tidecli create  ARCHIVE CSV [CSV...]\n"
        "  tidecli verify  ARCHIVE\n"
        "  tidecli dump    ARCHIVE\n"
        "  tidecli query   ARCHIVE DEVICE [CYCLE|*] SEQLO SEQHI\n"
        "                  (4 参数=任意周期; 5 参数中 * 也表示任意周期)\n"
        "  tidecli devices ARCHIVE\n");
}

static char *read_line(FILE *f) {
    size_t cap = 256, n = 0;
    char *buf = (char *)malloc(cap);
    if (!buf) return NULL;
    int ch;
    while ((ch = fgetc(f)) != EOF) {
        if (n + 1 >= cap) {
            cap *= 2;
            char *nb = (char *)realloc(buf, cap);
            if (!nb) { free(buf); return NULL; }
            buf = nb;
        }
        buf[n++] = (char)ch;
        if (ch == '\n') break;
    }
    if (ch == EOF && n == 0) { free(buf); return NULL; }
    buf[n] = 0;
    return buf;
}

static int parse_u32(const char *s, uint32_t *out) {
    char *end;
    unsigned long long v = strtoull(s, &end, 10);
    if (*end != 0 || v > 0xFFFFFFFFull) return -1;
    *out = (uint32_t)v;
    return 0;
}
static int parse_i64(const char *s, int64_t *out) {
    char *end;
    long long v = strtoll(s, &end, 10);
    if (*end != 0) return -1;
    *out = (int64_t)v;
    return 0;
}
static int parse_i32(const char *s, int32_t *out) {
    char *end;
    long v = strtol(s, &end, 10);
    if (*end != 0) return -1;
    *out = (int32_t)v;
    return 0;
}

static int cmd_create(int argc, char **argv) {
    if (argc < 3) { usage(); return 2; }
    const char *apath = argv[1];
    tide_writer_t *w = tide_writer_open(apath, 0);
    if (!w) { perror("create"); return 1; }

    long lineno = 0;
    for (int ai = 2; ai < argc; ai++) {
        FILE *f = strcmp(argv[ai], "-") == 0 ? stdin
                                             : fopen(argv[ai], "r");
        if (!f) { perror(argv[ai]); tide_writer_close(w); return 1; }
        char *line;
        while ((line = read_line(f)) != NULL) {
            lineno++;
            char *p = line;
            while (*p && isspace((unsigned char)*p)) p++;
            if (*p == 0 || *p == '#') { free(line); continue; }
            /* 8 列 */
            char *cols[8]; int nc = 0;
            char *save = NULL;
            for (char *tok = strtok_r(p, ",\r\n", &save);
                 tok && nc < 8;
                 tok = strtok_r(NULL, ",\r\n", &save))
                cols[nc++] = tok;
            if (nc != 8) {
                fprintf(stderr, "%s:%ld: expect 8 columns, got %d\n",
                        argv[ai], lineno, nc);
                free(line); fclose(f); tide_writer_close(w);
                return 2;
            }
            tide_record_t r;
            memset(&r, 0, sizeof(r));
            uint32_t mod, flags;
            if (parse_u32(cols[0], &r.device_id) ||
                parse_u32(cols[1], &r.install_cycle) ||
                parse_u32(cols[2], &r.seq) ||
                parse_u32(cols[3], &mod) ||
                parse_i64(cols[4], &r.local_time_ms) ||
                parse_i64(cols[5], &r.raw_reading) ||
                parse_i32(cols[6], &r.precision) ||
                parse_u32(cols[7], &flags)) {
                fprintf(stderr, "%s:%ld: bad numeric field\n",
                        argv[ai], lineno);
                free(line); fclose(f); tide_writer_close(w);
                return 2;
            }
            r.seq_modulus = mod;
            r.flags = (uint8_t)flags;
            int rc = tide_writer_put(w, &r);
            if (rc) {
                fprintf(stderr, "%s:%ld: write rejected: %s\n",
                        argv[ai], lineno, tide_strerror(rc));
                free(line); fclose(f); tide_writer_close(w);
                return 2;
            }
            free(line);
        }
        if (f != stdin) fclose(f);
    }
    int rc = tide_writer_close(w);
    if (rc) { fprintf(stderr, "close: %s\n", tide_strerror(rc)); return 1; }
    printf("created %s\n", apath);
    return 0;
}

static const char *kind_name(tide_event_kind_t k) {
    switch (k) {
    case TIDE_EV_RECORD:      return "RECORD";
    case TIDE_EV_GAP:         return "GAP";
    case TIDE_EV_UNCONFIRMED: return "UNCONFIRMED";
    case TIDE_EV_RESTART:     return "RESTART";
    case TIDE_EV_WRAP:        return "WRAP";
    }
    return "?";
}

static void print_csv_header(FILE *out) {
    fprintf(out,
        "kind,device_id,install_cycle,seq,seq_modulus,local_time_ms,"
        "raw_reading,precision,flags,offset,reason,seq_end,slots\n");
}

static void print_event_csv(FILE *out, const tide_event_t *ev) {
    if (ev->kind == TIDE_EV_RECORD) {
        const tide_record_t *r = &ev->record;
        fprintf(out,
            "RECORD,%" PRIu32 ",%" PRIu32 ",%" PRIu32 ",%" PRIu32
            ",%" PRId64 ",%" PRId64 ",%d,%d,%" PRIu64 ",ok,,\n",
            r->device_id, r->install_cycle, r->seq, r->seq_modulus,
            r->local_time_ms, r->raw_reading, r->precision,
            r->flags, ev->file_offset);
    } else {
        fprintf(out, "%s,%" PRIu32 ",%" PRIu32 ",%s,, , , , ,%" PRIu64
                     ",%s,%" PRIu32 ",%" PRIu32 "\n",
            kind_name(ev->kind), ev->device_id, ev->install_cycle,
            ev->seq_start == UINT32_MAX ? "-" : "range",
            ev->file_offset,
            ev->kind == TIDE_EV_UNCONFIRMED ? tide_reason_str(ev->reason)
                                            : "ok",
            ev->seq_end == UINT32_MAX ? (uint32_t)0 : ev->seq_end,
            ev->slot_count);
    }
}

static int cmd_verify(const char *path) {
    tide_reader_t *r = tide_reader_open(path);
    if (!r) { perror(path); return 1; }
    tide_summary_t s;
    int rc = tide_reader_summary(r, &s);
    if (rc) { fprintf(stderr, "summary: %s\n", tide_strerror(rc));
              tide_reader_close(r); return 1; }

    printf("archive: %s\n", path);
    printf("status: %s\n", s.complete ? "COMPLETE" : "INCOMPLETE");
    printf("file_size: %" PRIu64 "\n", s.file_size);
    printf("fragments: %" PRIu64 "\n", s.fragment_count);
    printf("confirmed_records: %" PRIu64 "\n", s.confirmed_records);
    printf("unconfirmed_slots: %" PRIu64 "\n", s.unconfirmed_slots);
    printf("gaps: %" PRIu64 "\n", s.gaps);
    printf("restart_events: %" PRIu64 "\n", s.restart_events);
    printf("wrap_events: %" PRIu64 "\n", s.wrap_events);
    if (s.first_bad_offset != UINT64_MAX)
        printf("first_unconfirmable_offset: %" PRIu64 " (%s)\n",
               s.first_bad_offset,
               tide_reason_str(s.first_bad_reason));
    else
        printf("first_unconfirmable_offset: none\n");
    if (s.precision_conflict_offset != UINT64_MAX)
        printf("precision_conflict_offset: %" PRIu64 "\n",
               s.precision_conflict_offset);
    printf("peak_library_memory: %" PRIu64 " bytes\n",
           s.peak_memory_bytes);

    /* 同时逐条输出事件流, 完整/不完整同一口径 */
    tide_cursor_t *c = tide_cursor_open(r);
    if (!c) { tide_reader_close(r); return 1; }
    print_csv_header(stdout);
    tide_event_t ev;
    int nrc;
    while ((nrc = tide_cursor_next(c, &ev)) > 0)
        print_event_csv(stdout, &ev);
    tide_cursor_close(c);
    tide_reader_close(r);
    if (nrc < 0) return 1;
    return s.first_bad_offset == UINT64_MAX ? 0 : 3;
}

static int cmd_dump(const char *path) {
    tide_reader_t *r = tide_reader_open(path);
    if (!r) { perror(path); return 1; }
    tide_cursor_t *c = tide_cursor_open(r);
    if (!c) { tide_reader_close(r); return 1; }
    print_csv_header(stdout);
    tide_event_t ev; int rc;
    while ((rc = tide_cursor_next(c, &ev)) > 0)
        print_event_csv(stdout, &ev);
    tide_cursor_close(c);
    tide_reader_close(r);
    return rc < 0 ? 1 : 0;
}

static int cmd_query(int argc, char **argv) {
    if (argc < 4) { usage(); return 2; }
    const char *path = argv[0];
    uint32_t dev, lo, hi;
    int64_t cycle = -1;
    int idx = 1;
    if (parse_u32(argv[idx++], &dev)) { usage(); return 2; }
    if (argc == 5) {
        char *end;
        if (strcmp(argv[idx], "*") == 0) {
            cycle = -1;              /* 显式: 任意安装周期 */
        } else {
            cycle = (int64_t)strtoll(argv[idx], &end, 10);
            if (*end || cycle < 0) { usage(); return 2; }
        }
        idx++;
    } else if (argc != 4) {
        usage(); return 2;
    }
    if (parse_u32(argv[idx++], &lo) || parse_u32(argv[idx], &hi)) {
        usage(); return 2;
    }
    tide_reader_t *r = tide_reader_open(path);
    if (!r) { perror(path); return 1; }
    tide_cursor_t *c = tide_query_open(r, dev, cycle, lo, hi);
    if (!c) { tide_reader_close(r); return 1; }
    print_csv_header(stdout);
    tide_event_t ev; int rc;
    while ((rc = tide_cursor_next(c, &ev)) > 0)
        print_event_csv(stdout, &ev);
    tide_cursor_close(c);
    tide_reader_close(r);
    return rc < 0 ? 1 : 0;
}

static int cmd_devices(const char *path) {
    tide_reader_t *r = tide_reader_open(path);
    if (!r) { perror(path); return 1; }
    uint32_t *ids; size_t n;
    int rc = tide_list_devices(r, &ids, &n);
    if (rc) { fprintf(stderr, "devices: %s\n", tide_strerror(rc));
              tide_reader_close(r); return 1; }
    for (size_t i = 0; i < n; i++)
        printf("%" PRIu32 "\n", ids[i]);
    tide_free(ids);
    tide_reader_close(r);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 3) { usage(); return 2; }
    const char *cmd = argv[1];
    if (strcmp(cmd, "create") == 0)
        return cmd_create(argc - 1, argv + 1);
    if (strcmp(cmd, "verify") == 0)
        return cmd_verify(argv[2]);
    if (strcmp(cmd, "dump") == 0)
        return cmd_dump(argv[2]);
    if (strcmp(cmd, "query") == 0)
        return cmd_query(argc - 2, argv + 2);
    if (strcmp(cmd, "devices") == 0)
        return cmd_devices(argv[2]);
    usage();
    return 2;
}
