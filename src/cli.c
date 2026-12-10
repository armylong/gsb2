/*
 * wvpk CLI
 *   gen     生成确定性合成录制(可注入停录空隙), 用于复现实验
 *   info    输出文件头、索引与损坏区间
 *   check   逐条记录校验 CRC(打开时已校验, 此处显式重放并统计)
 *   read    按记录或帧范围读取, 可比对合成公式或导出交错 int16
 *   window  按时间窗(秒)查询, 输出段、空隙与不可读范围
 *
 * 退出码: 0 正常; 1 用法/IO 错误; 2 参数错误; 3 文件含损坏/截断;
 *         4 数据比对失败。
 */
#include <errno.h>
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "wvpk.h"

#define EXIT_DAMAGE 3
#define EXIT_MISMATCH 4

/* 确定性样本公式: C 与 Python 参考实现必须逐值一致。
 * 所有中间量按 uint32 模 2^32 运算后再转有符号 16 位。 */
static int16_t synth_sample(uint64_t frame, uint32_t channel) {
    uint32_t f = (uint32_t)(frame & 0xFFFFFFFFu);
    uint32_t v = (f * 1103515245u + 12345u +
                  (channel + 1u) * 2654435761u);
    v ^= (v >> 15);
    v = v * 2246822519u;
    v ^= (v >> 13);
    return (int16_t)(v & 0xFFFFu);
}

static void usage(void) {
    fprintf(stderr,
        "usage:\n"
        "  wvpk gen <path> --rate HZ --channels N [--frames F | --bytes B]\n"
        "             [--block-frames F] [--gap-frame FRAME] [--gap-len FRAMES]\n"
        "  wvpk info <path> [--json]\n"
        "  wvpk check <path>\n"
        "  wvpk read <path> --record IDX [--verify] [--raw OUT]\n"
        "  wvpk read <path> --start-frame F --end-frame F [--verify] [--raw OUT]\n"
        "  wvpk window <path> (--start-sec S --end-sec S | --start-frame F --end-frame F)\n"
        "             [--json] [--raw OUT]\n");
}

static const char *need_arg(int argc, char **argv, int *i) {
    if (*i + 1 >= argc) { usage(); exit(2); }
    return argv[++(*i)];
}

static void json_escape(const char *s, char *out, size_t cap) {
    size_t j = 0;
    for (size_t i = 0; s[i] && j + 2 < cap; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"' || c == '\\') {
            if (j + 2 >= cap) break;
            out[j++] = '\\';
            out[j++] = (char)c;
        } else if (c < 0x20) {
            if (j + 6 >= cap) break;
            j += (size_t)snprintf(out + j, cap - j, "\\u%04x", c);
        } else {
            out[j++] = (char)c;
        }
    }
    out[j] = '\0';
}

/* ---------------- gen ---------------- */

static int cmd_gen(int argc, char **argv) {
    const char *path = argv[2];
    uint32_t rate = 0, channels = 0, block_frames = 5000;
    uint64_t want_frames = 0, want_bytes = 0;
    uint64_t gap_frame = UINT64_MAX, gap_len = 0;

    for (int i = 3; i < argc; i++) {
        const char *a = argv[i];
        if (!strcmp(a, "--rate")) rate = (uint32_t)strtoul(need_arg(argc, argv, &i), NULL, 10);
        else if (!strcmp(a, "--channels")) channels = (uint32_t)strtoul(need_arg(argc, argv, &i), NULL, 10);
        else if (!strcmp(a, "--frames")) want_frames = strtoull(need_arg(argc, argv, &i), NULL, 10);
        else if (!strcmp(a, "--bytes")) want_bytes = strtoull(need_arg(argc, argv, &i), NULL, 10);
        else if (!strcmp(a, "--block-frames")) block_frames = (uint32_t)strtoul(need_arg(argc, argv, &i), NULL, 10);
        else if (!strcmp(a, "--gap-frame")) gap_frame = strtoull(need_arg(argc, argv, &i), NULL, 10);
        else if (!strcmp(a, "--gap-len")) gap_len = strtoull(need_arg(argc, argv, &i), NULL, 10);
        else { usage(); return 2; }
    }
    if (!path || rate == 0 || channels == 0 || block_frames == 0 ||
        (want_frames == 0 && want_bytes == 0) ||
        (want_frames != 0 && want_bytes != 0)) {
        usage();
        return 2;
    }
    if (gap_frame != UINT64_MAX && gap_len == 0) {
        fprintf(stderr, "--gap-frame requires --gap-len > 0\n");
        return 2;
    }

    if (want_frames == 0) {
        /* 由目标字节数反推总帧数(扣除头部/通道名的少量开销) */
        uint64_t per_record = WVPK_REC_HDR_SIZE + WVPK_CRC_SIZE +
                              (uint64_t)block_frames * channels * 2;
        if (per_record == 0) return 2;
        uint64_t nblocks = want_bytes / per_record;
        if (nblocks == 0) nblocks = 1;
        want_frames = nblocks * block_frames;
    }

    wvpk_create_opts opts = {
        .sample_rate_hz = rate,
        .n_channels = channels,
        .channel_names = NULL,
    };
    wvpk_file *w = NULL;
    wvpk_status st = wvpk_create(path, &opts, &w);
    if (st != WVPK_OK) {
        fprintf(stderr, "create failed: %s\n", wvpk_strerror(st));
        return 1;
    }

    int16_t *buf = (int16_t *)malloc((size_t)block_frames * channels *
                                     sizeof(int16_t));
    if (!buf) { wvpk_close(w); return 1; }

    uint64_t produced = 0;      /* 已写入的实际帧数 */
    uint64_t next_frame = 0;    /* 下一个帧的绝对位置 */
    uint64_t records = 0;

    while (produced < want_frames) {
        uint32_t n = (uint32_t)((want_frames - produced > block_frames)
                                    ? block_frames
                                    : want_frames - produced);
        for (uint32_t f = 0; f < n; f++)
            for (uint32_t c = 0; c < channels; c++)
                buf[(size_t)f * channels + c] =
                    synth_sample(next_frame + f, c);

        st = wvpk_write_record(w, next_frame, buf, n);
        if (st != WVPK_OK) {
            fprintf(stderr, "write failed: %s\n", wvpk_strerror(st));
            free(buf);
            wvpk_close(w);
            return 1;
        }
        produced += n;
        next_frame += n;
        records++;

        /* 在指定绝对帧位置插入停录空隙: 后续记录帧号整体后移 */
        if (gap_frame != UINT64_MAX &&
            next_frame >= gap_frame && next_frame < gap_frame + gap_len &&
            produced < want_frames) {
            next_frame += gap_len;
        }
    }

    free(buf);
    wvpk_sync(w);
    wvpk_close(w);
    printf("wrote %" PRIu64 " frames in %" PRIu64 " records, "
           "last absolute frame=%" PRIu64 "\n",
           produced, records, next_frame);
    return 0;
}

/* ---------------- info ---------------- */

static int cmd_info(int argc, char **argv) {
    const char *path = argv[2];
    int json = 0;
    for (int i = 3; i < argc; i++) {
        if (!strcmp(argv[i], "--json")) json = 1;
        else { usage(); return 2; }
    }
    if (!path) { usage(); return 2; }

    wvpk_file *w = NULL;
    wvpk_status st = wvpk_open(path, &w);
    if (st != WVPK_OK) {
        fprintf(stderr, "open failed: %s\n", wvpk_strerror(st));
        return 1;
    }
    const wvpk_info *info = wvpk_get_info(w);
    uint32_t ndmg = 0;
    const wvpk_damage *dmgs = wvpk_get_damage(w, &ndmg);
    uint64_t nrec = 0;
    const wvpk_record *recs = wvpk_get_records(w, &nrec);

    if (json) {
        printf("{\n");
        printf("  \"version\": %u,\n", info->version);
        printf("  \"sample_rate_hz\": %u,\n", info->sample_rate_hz);
        printf("  \"n_channels\": %u,\n", info->n_channels);
        printf("  \"sample_type\": %u,\n", info->sample_type);
        printf("  \"file_size\": %" PRIu64 ",\n", info->file_size);
        printf("  \"record_count\": %" PRIu64 ",\n", info->record_count);
        printf("  \"damage_count\": %u,\n", info->damage_count);
        printf("  \"has_overlap\": %s,\n", info->has_overlap ? "true" : "false");
        printf("  \"min_frame\": %" PRIu64 ",\n", info->min_frame);
        printf("  \"max_frame\": %" PRIu64 ",\n", info->max_frame);
        printf("  \"channels\": [");
        for (uint32_t c = 0; c < info->n_channels; c++) {
            char esc[512];
            json_escape(wvpk_channel_name(w, c), esc, sizeof(esc));
            printf("%s\"%s\"", c ? ", " : "", esc);
        }
        printf("],\n  \"damage\": [");
        for (uint32_t d = 0; d < ndmg; d++) {
            char esc[512];
            json_escape(dmgs[d].reason, esc, sizeof(esc));
            printf("%s\n    {\"byte_offset\": %" PRIu64
                   ", \"byte_length\": %" PRIu64 ", \"reason\": \"%s\"}",
                   d ? "," : "", dmgs[d].byte_offset,
                   dmgs[d].byte_length, esc);
        }
        if (ndmg) printf("\n  ");
        printf("],\n  \"first_records\": [");
        uint64_t show = nrec < 5 ? nrec : 5;
        for (uint64_t r = 0; r < show; r++) {
            printf("%s\n    {\"index\": %" PRIu64 ", \"frame\": %" PRIu64
                   ", \"n_frames\": %" PRIu64 ", \"offset\": %" PRIu64 "}",
                   r ? "," : "", r, recs[r].frame_index,
                   recs[r].n_frames, recs[r].byte_offset);
        }
        if (show) printf("\n  ");
        printf("]\n}\n");
    } else {
        printf("file:            %s\n", path);
        printf("version:         %u\n", info->version);
        printf("sample_rate_hz:  %u\n", info->sample_rate_hz);
        printf("channels:        %u (", info->n_channels);
        for (uint32_t c = 0; c < info->n_channels; c++)
            printf("%s%s", c ? ", " : "", wvpk_channel_name(w, c));
        printf(")\n");
        printf("file_size:       %" PRIu64 "\n", info->file_size);
        printf("records:         %" PRIu64 "\n", info->record_count);
        printf("frame span:      [%" PRIu64 ", %" PRIu64 ")\n",
               info->min_frame, info->max_frame);
        printf("has_overlap:     %s\n", info->has_overlap ? "yes" : "no");
        printf("damage ranges:   %u\n", ndmg);
        for (uint32_t d = 0; d < ndmg; d++)
            printf("  [%" PRIu64 ", +%" PRIu64 ") %s\n",
                   dmgs[d].byte_offset, dmgs[d].byte_length,
                   dmgs[d].reason);
    }
    wvpk_close(w);
    return ndmg ? EXIT_DAMAGE : 0;
}

/* ---------------- check ---------------- */

static int cmd_check(int argc, char **argv) {
    const char *path = argv[2];
    for (int i = 3; i < argc; i++) {
        (void)argv[i];
        usage();
        return 2;
    }
    if (!path) { usage(); return 2; }

    wvpk_file *w = NULL;
    wvpk_status st = wvpk_open(path, &w);
    if (st != WVPK_OK) {
        fprintf(stderr, "open failed: %s\n", wvpk_strerror(st));
        return 1;
    }
    const wvpk_info *info = wvpk_get_info(w);
    uint64_t nrec = 0;
    const wvpk_record *recs = wvpk_get_records(w, &nrec);

    /* 能进入索引的记录在 open 时已通过全部校验; 这里再逐条读出回放 */
    int16_t *buf = NULL;
    size_t cap = 0;
    uint64_t checked_frames = 0;
    for (uint32_t r = 0; r < nrec; r++) {
        size_t need = (size_t)recs[r].n_frames * info->n_channels;
        if (need > cap) {
            int16_t *nb = (int16_t *)realloc(buf, need * sizeof(int16_t));
            if (!nb) { free(buf); wvpk_close(w); return 1; }
            buf = nb;
            cap = need;
        }
        uint64_t nf = 0, fi = 0;
        st = wvpk_read_record(w, r, buf, cap, &nf, &fi);
        if (st != WVPK_OK) {
            fprintf(stderr, "record %u read failed: %s\n", r,
                    wvpk_strerror(st));
            free(buf);
            wvpk_close(w);
            return 1;
        }
        checked_frames += nf;
    }
    free(buf);

    uint32_t ndmg = 0;
    (void)wvpk_get_damage(w, &ndmg);
    printf("verified %" PRIu64 " records / %" PRIu64 " frames; "
           "damage ranges=%u\n", nrec, checked_frames, ndmg);
    wvpk_close(w);
    return ndmg ? EXIT_DAMAGE : 0;
}

/* ---------------- 读取与校验 ---------------- */

static int verify_samples(const int16_t *samples, uint64_t frame_index,
                          uint64_t n_frames, uint32_t n_channels) {
    for (uint64_t f = 0; f < n_frames; f++) {
        for (uint32_t c = 0; c < n_channels; c++) {
            int16_t expect = synth_sample(frame_index + f, c);
            int16_t got = samples[f * n_channels + c];
            if (got != expect) {
                fprintf(stderr,
                        "mismatch at frame=%" PRIu64 " ch=%u: got %d expect %d\n",
                        frame_index + f, c, (int)got, (int)expect);
                return -1;
            }
        }
    }
    return 0;
}

static int write_raw(const char *out, const int16_t *samples, size_t n) {
    FILE *fp = fopen(out, "wb");
    if (!fp) {
        fprintf(stderr, "open raw out failed: %s\n", strerror(errno));
        return -1;
    }
    if (n && fwrite(samples, sizeof(int16_t), n, fp) != n) {
        fprintf(stderr, "raw write failed\n");
        fclose(fp);
        return -1;
    }
    fclose(fp);
    return 0;
}

static int cmd_read(int argc, char **argv) {
    const char *path = argv[2], *raw_out = NULL;
    int rec_set = 0, range_set = 0, verify = 0;
    uint32_t rec_idx = 0;
    uint64_t sf = 0, ef = 0;

    for (int i = 3; i < argc; i++) {
        const char *a = argv[i];
        if (!strcmp(a, "--record")) {
            rec_idx = (uint32_t)strtoul(need_arg(argc, argv, &i), NULL, 10);
            rec_set = 1;
        } else if (!strcmp(a, "--start-frame")) {
            sf = strtoull(need_arg(argc, argv, &i), NULL, 10);
            range_set = 1;
        } else if (!strcmp(a, "--end-frame")) {
            ef = strtoull(need_arg(argc, argv, &i), NULL, 10);
            range_set = 1;
        } else if (!strcmp(a, "--verify")) {
            verify = 1;
        } else if (!strcmp(a, "--raw")) {
            raw_out = need_arg(argc, argv, &i);
        } else {
            usage();
            return 2;
        }
    }
    if (!path || (rec_set == range_set)) { usage(); return 2; }

    wvpk_file *w = NULL;
    wvpk_status st = wvpk_open(path, &w);
    if (st != WVPK_OK) {
        fprintf(stderr, "open failed: %s\n", wvpk_strerror(st));
        return 1;
    }
    const wvpk_info *info = wvpk_get_info(w);
    uint32_t ndmg = 0;
    const wvpk_damage *dmgs = wvpk_get_damage(w, &ndmg);
    int rc = ndmg ? EXIT_DAMAGE : 0;

    int16_t *out = NULL;
    size_t out_cap = 0, out_n = 0;

    if (rec_set) {
        uint64_t total_recs = 0;
        const wvpk_record *all_recs = wvpk_get_records(w, &total_recs);
        if (rec_idx >= total_recs) {
            fprintf(stderr, "record %u out of range (have %" PRIu64 ")\n",
                    rec_idx, total_recs);
            wvpk_close(w);
            return 2;
        }
        uint64_t nf = all_recs[rec_idx].n_frames;
        uint64_t fi = all_recs[rec_idx].frame_index;
        out_cap = (size_t)nf * info->n_channels;
        out = (int16_t *)malloc(out_cap * sizeof(int16_t));
        if (!out) { wvpk_close(w); return 1; }
        st = wvpk_read_record(w, rec_idx, out, out_cap, &nf, &fi);
        if (st != WVPK_OK) {
            fprintf(stderr, "read failed: %s\n", wvpk_strerror(st));
            free(out); wvpk_close(w); return 1;
        }
        out_n = out_cap;
        printf("record %u: frame=%" PRIu64 " n_frames=%" PRIu64
               " samples=%zu\n", rec_idx, fi, nf, out_n);
        if (verify && verify_samples(out, fi, nf, info->n_channels) != 0)
            rc = EXIT_MISMATCH;
    } else {
        if (sf >= ef) { usage(); free(out); wvpk_close(w); return 2; }
        wvpk_segment segs[256];
        wvpk_gap gaps[256];
        uint32_t ns = 0, ng = 0;
        st = wvpk_query(w, sf, ef, segs, 256, &ns, gaps, 256, &ng);
        if (st != WVPK_OK) {
            fprintf(stderr, "query failed: %s (need segs=%u gaps=%u)\n",
                    wvpk_strerror(st), ns, ng);
            wvpk_close(w);
            return 1;
        }
        printf("range [%" PRIu64 ", %" PRIu64 "): %u segments, %u gaps\n",
               sf, ef, ns, ng);
        for (uint32_t g = 0; g < ng; g++)
            printf("  gap [%" PRIu64 ", %" PRIu64 ") %s\n",
                   gaps[g].start_frame, gaps[g].end_frame,
                   gaps[g].reason);

        for (uint32_t k = 0; k < ns; k++) {
            size_t need = (size_t)(segs[k].byte_length / 2);
            if (need > out_cap) {
                int16_t *nb = (int16_t *)realloc(out, need * sizeof(int16_t));
                if (!nb) { free(out); wvpk_close(w); return 1; }
                out = nb;
                out_cap = need;
            }
            st = wvpk_read_segment(w, &segs[k], out, out_cap);
            if (st != WVPK_OK) {
                fprintf(stderr, "segment read failed: %s\n",
                        wvpk_strerror(st));
                free(out); wvpk_close(w); return 1;
            }
            printf("  seg %u: frame=%" PRIu64 " n_frames=%" PRIu64
                   " payload_off=%" PRIu64 "\n",
                   k, segs[k].frame_index, segs[k].n_frames,
                   segs[k].payload_offset);
            if (verify &&
                verify_samples(out, segs[k].frame_index,
                               segs[k].n_frames, info->n_channels) != 0)
                rc = EXIT_MISMATCH;
            out_n = need;
        }
    }

    if (raw_out && write_raw(raw_out, out, out_n) != 0) rc = 1;
    if (ndmg) {
        for (uint32_t d = 0; d < ndmg; d++)
            printf("  damage [%" PRIu64 ", +%" PRIu64 ") %s\n",
                   dmgs[d].byte_offset, dmgs[d].byte_length,
                   dmgs[d].reason);
    }
    free(out);
    wvpk_close(w);
    return rc;
}

/* ---------------- window ---------------- */

static int cmd_window(int argc, char **argv) {
    const char *path = argv[2], *raw_out = NULL;
    int json = 0, frame_mode = 0;
    double ss = -1.0, es = -1.0;
    uint64_t sframe = 0, eframe = 0;

    for (int i = 3; i < argc; i++) {
        const char *a = argv[i];
        if (!strcmp(a, "--start-sec")) ss = atof(need_arg(argc, argv, &i));
        else if (!strcmp(a, "--end-sec")) es = atof(need_arg(argc, argv, &i));
        else if (!strcmp(a, "--start-frame")) {
            sframe = strtoull(need_arg(argc, argv, &i), NULL, 10);
            frame_mode = 1;
        }
        else if (!strcmp(a, "--end-frame")) {
            eframe = strtoull(need_arg(argc, argv, &i), NULL, 10);
            frame_mode = 1;
        }
        else if (!strcmp(a, "--json")) json = 1;
        else if (!strcmp(a, "--raw")) raw_out = need_arg(argc, argv, &i);
        else { usage(); return 2; }
    }
    if (!path) { usage(); return 2; }

    wvpk_file *w = NULL;
    wvpk_status st = wvpk_open(path, &w);
    if (st != WVPK_OK) {
        fprintf(stderr, "open failed: %s\n", wvpk_strerror(st));
        return 1;
    }
    const wvpk_info *info = wvpk_get_info(w);
    uint32_t ndmg = 0;
    const wvpk_damage *dmgs = wvpk_get_damage(w, &ndmg);

    wvpk_segment segs[256];
    wvpk_gap gaps[256];
    uint32_t ns = 0, ng = 0;
    uint64_t sf, ef;
    if (frame_mode) {
        if (eframe <= sframe) { usage(); wvpk_close(w); return 2; }
        sf = sframe;
        ef = eframe;
        st = wvpk_query(w, sf, ef, segs, 256, &ns, gaps, 256, &ng);
    } else {
        if (ss < 0 || es < ss) { usage(); wvpk_close(w); return 2; }
        sf = wvpk_seconds_to_frames(w, ss);
        ef = wvpk_seconds_to_frames(w, es);
        st = wvpk_query_time(w, ss, es, segs, 256, &ns, gaps, 256, &ng);
    }
    if (st != WVPK_OK) {
        fprintf(stderr, "query failed: %s (need segs=%u gaps=%u)\n",
                wvpk_strerror(st), ns, ng);
        wvpk_close(w);
        return 1;
    }

    if (json) {
        printf("{\n  \"start_frame\": %" PRIu64 ",\n  \"end_frame\": %" PRIu64
               ",\n  \"segments\": [", sf, ef);
        for (uint32_t k = 0; k < ns; k++) {
            printf("%s\n    {\"frame\": %" PRIu64 ", \"n_frames\": %" PRIu64
                   ", \"record\": %u, \"payload_offset\": %" PRIu64
                   ", \"byte_length\": %" PRIu64 "}",
                   k ? "," : "", segs[k].frame_index, segs[k].n_frames,
                   segs[k].record_index, segs[k].payload_offset,
                   segs[k].byte_length);
        }
        if (ns) printf("\n  ");
        printf("],\n  \"gaps\": [");
        for (uint32_t g = 0; g < ng; g++) {
            char esc[512];
            json_escape(gaps[g].reason, esc, sizeof(esc));
            printf("%s\n    {\"start_frame\": %" PRIu64
                   ", \"end_frame\": %" PRIu64 ", \"reason\": \"%s\"}",
                   g ? "," : "", gaps[g].start_frame, gaps[g].end_frame, esc);
        }
        if (ng) printf("\n  ");
        printf("]\n}\n");
    } else {
        if (frame_mode)
            printf("window frames [%" PRIu64 ", %" PRIu64
                   "): %u segments, %u gaps\n", sf, ef, ns, ng);
        else
            printf("window %.6f..%.6f s = frames [%" PRIu64 ", %" PRIu64
                   "): %u segments, %u gaps\n", ss, es, sf, ef, ns, ng);
        for (uint32_t k = 0; k < ns; k++)
            printf("  seg %u: frame=%" PRIu64 " n_frames=%" PRIu64
                   " record=%u off=%" PRIu64 "\n",
                   k, segs[k].frame_index, segs[k].n_frames,
                   segs[k].record_index, segs[k].payload_offset);
        for (uint32_t g = 0; g < ng; g++)
            printf("  gap [%" PRIu64 ", %" PRIu64 ") %s\n",
                   gaps[g].start_frame, gaps[g].end_frame, gaps[g].reason);
        for (uint32_t d = 0; d < ndmg; d++)
            printf("  damage [%" PRIu64 ", +%" PRIu64 ") %s\n",
                   dmgs[d].byte_offset, dmgs[d].byte_length,
                   dmgs[d].reason);
    }

    int rc = 0;
    if (raw_out) {
        int16_t *buf = NULL;
        size_t cap = 0;
        FILE *fp = fopen(raw_out, "wb");
        if (!fp) {
            fprintf(stderr, "raw out: %s\n", strerror(errno));
            wvpk_close(w);
            return 1;
        }
        for (uint32_t k = 0; k < ns; k++) {
            size_t need = (size_t)(segs[k].byte_length / 2);
            if (need > cap) {
                int16_t *nb = (int16_t *)realloc(buf, need * sizeof(int16_t));
                if (!nb) { fclose(fp); free(buf); wvpk_close(w); return 1; }
                buf = nb; cap = need;
            }
            if (wvpk_read_segment(w, &segs[k], buf, cap) != WVPK_OK) {
                fclose(fp); free(buf); wvpk_close(w); return 1;
            }
            if (fwrite(buf, sizeof(int16_t), need, fp) != need) {
                fclose(fp); free(buf); wvpk_close(w); return 1;
            }
        }
        fclose(fp);
        free(buf);
    }

    (void)info;
    wvpk_close(w);
    if (ndmg) rc = EXIT_DAMAGE;
    return rc;
}

int main(int argc, char **argv) {
    if (argc < 3) { usage(); return 2; }
    const char *cmd = argv[1];
    if (!strcmp(cmd, "gen")) return cmd_gen(argc, argv);
    if (!strcmp(cmd, "info")) return cmd_info(argc, argv);
    if (!strcmp(cmd, "check")) return cmd_check(argc, argv);
    if (!strcmp(cmd, "read")) return cmd_read(argc, argv);
    if (!strcmp(cmd, "window")) return cmd_window(argc, argv);
    usage();
    return 2;
}
