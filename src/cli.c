/*
 * cli.c — ruga 命令行：离线读写、还原、核对、抢救打包
 */
#include "ruga_internal.h"

static void usage(FILE *out) {
    fprintf(out,
        "RUGA 织毯退样档工具 v%s（离线读写与核对）\n\n"
        "用法:\n"
        "  ruga init <档文件> [--id <档id>] [--created <unix秒>]\n"
        "  ruga build <清单.txt> -o <档文件>\n"
        "  ruga list <档文件> [--json]\n"
        "  ruga verify <档文件> [--json]\n"
        "  ruga trust <档文件> [--json]\n"
        "  ruga notes <档文件> [--json]\n"
        "  ruga render <档文件> --version <版本id> \\\n"
        "              (-o <输出.ppm> | --hash) [--region x,y,w,h] [--map] [--strict-crc] [--io-stats]\n"
        "  ruga provenance <档文件> --version <版本id> [--map <来源图.ppm>] [--strict-crc]\n"
        "  ruga extract <档文件> --record <记录id> -o <输出文件>\n"
        "  ruga pack <源档> <新档> [--json]\n"
        "  ruga help\n\n"
        "退出码: 0 成功且全部版本可信; 2 核对完成但存在损坏/不可信版本; "
        "1 用法/IO/档头致命错误; 4 目标版本不可信或数据不完整。\n",
        RUGA_VERSION_STRING);
}

static int parse_u64(const char *s, uint64_t *out) {
    if (!s || !*s) return -1;
    char *end = NULL;
    unsigned long long v = strtoull(s, &end, 10);
    if (*end != '\0') return -1;
    *out = (uint64_t)v;
    return 0;
}

/* 取第一个不以 '-' 开头的参数作为档路径（允许 --json 等开关放在路径前后） */
static const char *path_arg(int argc, char **argv) {
    for (int i = 1; i < argc; ++i)
        if (argv[i][0] != '-') return argv[i];
    return NULL;
}

static int has_flag(int argc, char **argv, const char *flag) {
    for (int i = 1; i < argc; ++i)
        if (!strcmp(argv[i], flag)) return 1;
    return 0;
}

/* ---------------- list / notes 的记录 JSON ---------------- */

static void tlv_json(FILE *out, const ruga_tlv *t) {
    fprintf(out, "{\"tag\":%u,\"flags\":%u,\"len\":%u,", t->tag, t->flags, t->len);
    /* 可打印 UTF-8 文本则给 text，否则给 hex */
    int printable = t->len > 0;
    for (uint32_t i = 0; i < t->len && printable; ++i) {
        uint8_t c = t->data[i];
        if (c == 0) printable = 0;
        if (c < 0x09 || (c > 0x0d && c < 0x20)) printable = 0;
    }
    if (printable) {
        fputs("\"text\":", out);
        ruga_json_write_escaped(out, (const char *)t->data);
        fputc('}', out);
    } else {
        fputs("\"hex\":\"", out);
        for (uint32_t i = 0; i < t->len; ++i) fprintf(out, "%02x", t->data[i]);
        fputs("\"}", out);
    }
}

static void record_json(FILE *out, const ruga_rec *r, const ruga_frame_info *fi) {
    const char *tn = r->type == RUGA_REC_INFO ? "info"
                   : r->type == RUGA_REC_PATTERN ? "pattern"
                   : r->type == RUGA_REC_BASE ? "base"
                   : r->type == RUGA_REC_CHANGE ? "change"
                   : r->type == RUGA_REC_PATCH ? "patch"
                   : r->type == RUGA_REC_NOTE ? "note"
                   : r->type == RUGA_REC_INDEX ? "index" : "unknown";
    fprintf(out,
            "{\"id\":%llu,\"type\":\"%s\",\"type_code\":%u,"
            "\"offset\":%llu,\"frame_end\":%llu,\"hdr_len\":%u,"
            "\"payload_len\":%u,\"payload_crc\":\"%08x\",\"meta_crc\":\"%08x\","
            "\"name\":",
            (unsigned long long)r->rec_id, tn, (unsigned)r->type,
            (unsigned long long)(fi ? fi->offset : 0),
            (unsigned long long)(fi ? fi->declared_end : 0),
            (unsigned)(fi ? fi->hdr_len : 0),
            (unsigned)(fi ? fi->payload_len : 0),
            fi ? fi->payload_crc : 0, fi ? fi->meta_crc : 0);
    ruga_json_write_escaped(out, r->name);
    fprintf(out, ",\"note\":");
    ruga_json_write_escaped(out, r->note);
    if (r->type == RUGA_REC_BASE)
        fprintf(out, ",\"pattern_id\":%llu,\"width\":%u,\"height\":%u,"
                     "\"palette_entries\":%u",
                (unsigned long long)r->pattern_ref, r->width, r->height,
                r->palette_entries);
    if (r->type == RUGA_REC_CHANGE)
        fprintf(out, ",\"pattern_id\":%llu,\"seq\":%u,\"created_unix\":%llu,"
                     "\"author\":",
                (unsigned long long)r->pattern_ref, r->seq,
                (unsigned long long)r->created_unix);
    if (r->type == RUGA_REC_CHANGE) ruga_json_write_escaped(out, r->author);
    if (r->type == RUGA_REC_PATCH)
        fprintf(out,
                ",\"pattern_id\":%llu,\"change_id\":%llu,"
                "\"underlay_id\":%llu,\"underlay_kind\":%u,"
                "\"rect\":[ %u,%u,%u,%u ],\"underlay_fingerprint\":\"%08x\","
                "\"palette_entries\":%u",
                (unsigned long long)r->pattern_ref,
                (unsigned long long)r->change_ref,
                (unsigned long long)r->underlay_ref, r->underlay_kind,
                r->rect_x, r->rect_y, r->rect_w, r->rect_h,
                r->underlay_payload_crc, r->palette_entries);
    if (r->type == RUGA_REC_NOTE)
        fprintf(out, ",\"scope_id\":%llu,\"note_kind\":%u",
                (unsigned long long)r->pattern_ref, r->pixel_format);
    fputs(",\"tlvs\":[", out);
    for (size_t i = 0; i < r->tlvs.count; ++i) {
        if (i) fputc(',', out);
        tlv_json(out, &r->tlvs.items[i]);
    }
    fputs("]}", out);
}

/* 从索引条目直接读头并解析 */
static int load_entry_record(ruga_archive *a, const ruga_index_entry *e,
                            ruga_rec *r, ruga_frame_info *fi) {
    memset(fi, 0, sizeof *fi);
    fi->offset = e->offset;
    fi->hdr_len = (uint16_t)(e->frame_bytes - RUGA_FRAME_HEADER_SIZE - e->payload_len);
    fi->payload_len = e->payload_len;
    fi->hdr_offset = e->offset + RUGA_FRAME_HEADER_SIZE;
    fi->payload_offset = fi->hdr_offset + fi->hdr_len;
    fi->frame_bytes = e->frame_bytes;
    fi->declared_end = e->offset + e->frame_bytes;
    fi->type = (uint8_t)e->rec_type;
    fi->meta_crc = e->meta_crc;
    fi->payload_crc = e->payload_crc;
    fi->rec_id = e->rec_id;
    uint8_t *hdr = (uint8_t *)ruga_xmalloc(fi->hdr_len ? fi->hdr_len : 1);
    ruga_status st = ruga_read_header_body(a, fi, hdr, fi->hdr_len);
    if (st != RUGA_OK) { free(hdr); return -1; }
    st = ruga_parse_record(fi, hdr, fi->hdr_len, r, NULL);
    free(hdr);
    return st == RUGA_OK ? 0 : -1;
}

/* ---------------- list ---------------- */

struct list_ctx {
    ruga_archive *a;
    int json;
    int first_json;
    size_t n;
};

static int list_cb(void *ctxv, const ruga_index_entry *e) {
    struct list_ctx *lc = (struct list_ctx *)ctxv;
    ruga_rec r;
    ruga_rec_init(&r);
    ruga_frame_info fi;
    int ok = load_entry_record(lc->a, e, &r, &fi) == 0;
    if (lc->json) {
        if (lc->n) fputs(",\n", stdout);
        if (ok) record_json(stdout, &r, &fi);
        else fprintf(stdout, "{\"id\":%llu,\"type_code\":%u,\"parse_error\":true}",
                    (unsigned long long)e->rec_id, e->rec_type);
    } else if (ok) {
        const char *tn = r.type == RUGA_REC_PATTERN ? "花样"
                       : r.type == RUGA_REC_BASE ? "原样"
                       : r.type == RUGA_REC_CHANGE ? "变更"
                       : r.type == RUGA_REC_PATCH ? "补版"
                       : r.type == RUGA_REC_NOTE ? "说明"
                       : r.type == RUGA_REC_INFO ? "档信息" : "记录";
        printf("%-4s #%-8llu", tn, (unsigned long long)r.rec_id);
        if (r.name && *r.name) printf(" 「%s」", r.name);
        printf("  [%llu,%llu) ", (unsigned long long)fi.offset,
               (unsigned long long)fi.declared_end);
        if (r.type == RUGA_REC_BASE)
            printf("%ux%u 调色%d色 属花样#%llu", r.width, r.height,
                   r.palette_entries, (unsigned long long)r.pattern_ref);
        if (r.type == RUGA_REC_CHANGE)
            printf("seq=%u 属花样#%llu 作者=%s", r.seq,
                   (unsigned long long)r.pattern_ref,
                   r.author ? r.author : "-");
        if (r.type == RUGA_REC_PATCH)
            printf("矩形(%u,%u,%u,%u) 变更#%llu 来源%s#%llu 指纹%08x 调色%d色",
                   r.rect_x, r.rect_y, r.rect_w, r.rect_h,
                   (unsigned long long)r.change_ref,
                   r.underlay_kind == RUGA_UNDERLAY_PATCH ? "补版" : "原样",
                   (unsigned long long)r.underlay_ref,
                   r.underlay_payload_crc, r.palette_entries);
        if (r.type == RUGA_REC_NOTE)
            printf("scope=#%llu kind=%u 载荷%u字节",
                   (unsigned long long)r.pattern_ref, r.pixel_format,
                   fi.payload_len);
        if (r.note && *r.note) printf("  说明:%s", r.note);
        /* 未知/额外 TLV 提示（保留证据） */
        for (size_t i = 0; i < r.tlvs.count; ++i) {
            uint16_t tag = r.tlvs.items[i].tag;
            if (tag > RUGA_TLV_TOOL)
                printf("  未知TLV tag=0x%04x/%u字节(已保留)", tag,
                       r.tlvs.items[i].len);
        }
        putchar('\n');
    } else {
        printf("记录 #%llu (type=%u) 头体解析失败，范围 [%llu,%llu)\n",
               (unsigned long long)e->rec_id, e->rec_type,
               (unsigned long long)e->offset,
               (unsigned long long)e->offset + e->frame_bytes);
    }
    if (ok) ruga_rec_free(&r);
    lc->n++;
    return 0;
}

static int cmd_list(int argc, char **argv) {
    const char *path = path_arg(argc, argv);
    if (!path) { fprintf(stderr, "用法: ruga list <档文件> [--json]\n"); return 1; }
    int as_json = has_flag(argc, argv, "--json");

    ruga_archive *a = NULL;
    char err[256];
    ruga_status st = ruga_open(path, &a, err, sizeof err);
    if (st != RUGA_OK) { fprintf(stderr, "ruga: %s\n", err); return 1; }

    if (as_json) {
        printf("{\"tool\":\"ruga\",\"archive_id\":%llu,\"file_size\":%llu,"
               "\"index_offset\":%llu,\"records\":[",
               (unsigned long long)ruga_archive_id(a),
               (unsigned long long)ruga_archive_size(a),
               (unsigned long long)ruga_index_offset(a));
    } else {
        printf("RUGA 退样档清单: %s\n", path);
        printf("档 id=%llu  大小=%llu 字节  索引偏移=%llu%s\n",
               (unsigned long long)ruga_archive_id(a),
               (unsigned long long)ruga_archive_size(a),
               (unsigned long long)ruga_index_offset(a),
               ruga_index_present(a) ? "" : "（无索引，需 verify 扫描）");
        printf("----------------------------------------------------------------\n");
    }

    ruga_index_reader ir;
    ruga_index_reader_init(&ir, a);
    ruga_status ist = ruga_index_reader_open(&ir);
    int rc = 0;
    if (ist == RUGA_OK) {
        struct list_ctx lc = { a, as_json, 0, 0 };
        ruga_index_iterate(&ir, list_cb, &lc);
        if (!as_json) printf("----------------------------------------------------------------\n共 %zu 条索引记录。\n", lc.n);
        else fputs("]}\n", stdout);
    } else {
        const char *code = ir.diags.count ? ruga_diag_code_name(ir.diags.items[0].code)
                                          : ruga_diag_code_name(RUGA_DIAG_INDEX_MISSING);
        if (as_json) {
            printf("],\"index_error\":\"%s\",\"hint\":\"run ruga verify for scan diagnostics\"}\n",
                   code);
        } else {
            fprintf(stderr, "ruga: 索引不可用（%s），请运行 `ruga verify` 查看记录流诊断。\n",
                    code);
        }
        rc = 2;
    }
    ruga_index_reader_free(&ir);
    ruga_close(a);
    return rc;
}

/* ---------------- verify / trust ---------------- */

static int cmd_verify(int argc, char **argv) {
    const char *path = path_arg(argc, argv);
    if (!path) { fprintf(stderr, "用法: ruga verify <档文件> [--json]\n"); return 1; }
    int as_json = has_flag(argc, argv, "--json");

    ruga_archive *a = NULL;
    char err[256];
    ruga_status st = ruga_open(path, &a, err, sizeof err);
    if (st != RUGA_OK) { fprintf(stderr, "ruga: %s\n", err); return 1; }

    ruga_report rep;
    st = ruga_audit(a, &rep);
    if (st != RUGA_OK) {
        fprintf(stderr, "ruga: 核对扫描失败: %s\n", ruga_status_str(st));
        ruga_close(a);
        return 1;
    }
    if (as_json) ruga_report_json(stdout, &rep);
    else {
        printf("RUGA 退样档核对: %s\n", path);
        ruga_report_human(stdout, &rep);
    }
    int clean = rep.trusted_count == rep.version_count &&
                rep.index_state == 0 &&
                rep.scan_diags.count == 0 && rep.index_diags.count == 0;
    ruga_report_free(&rep);
    ruga_close(a);
    return clean ? 0 : 2;
}

static int cmd_trust(int argc, char **argv) {
    const char *path = path_arg(argc, argv);
    if (!path) { fprintf(stderr, "用法: ruga trust <档文件> [--json]\n"); return 1; }
    int as_json = has_flag(argc, argv, "--json");

    ruga_archive *a = NULL;
    char err[256];
    if (ruga_open(path, &a, err, sizeof err) != RUGA_OK) {
        fprintf(stderr, "ruga: %s\n", err);
        return 1;
    }
    ruga_report rep;
    if (ruga_audit(a, &rep) != RUGA_OK) { ruga_close(a); return 1; }
    if (as_json) {
        fputs("{\"trusted_ids\":[", stdout);
        int first = 1;
        for (size_t i = 0; i < rep.version_count; ++i)
            if (rep.versions[i].trusted) {
                if (!first) fputc(',', stdout);
                printf("%llu", (unsigned long long)rep.versions[i].id);
                first = 0;
            }
        fputs("],\"untrusted_ids\":[", stdout);
        first = 1;
        for (size_t i = 0; i < rep.version_count; ++i)
            if (!rep.versions[i].trusted) {
                if (!first) fputc(',', stdout);
                printf("%llu", (unsigned long long)rep.versions[i].id);
                first = 0;
            }
        fputs("]}\n", stdout);
    } else {
        for (size_t i = 0; i < rep.version_count; ++i)
            if (rep.versions[i].trusted)
                printf("%llu\n", (unsigned long long)rep.versions[i].id);
        if (rep.trusted_count == 0)
            fputs("（没有任何可交付版本，详见 ruga verify）\n", stderr);
    }
    int clean = rep.trusted_count == rep.version_count && rep.index_state == 0 &&
                rep.scan_diags.count == 0 && rep.index_diags.count == 0;
    ruga_report_free(&rep);
    ruga_close(a);
    return clean ? 0 : 2;
}

/* ---------------- notes ---------------- */

/* ---------------- notes 回调（文件级） ---------------- */

struct notes_ctx { ruga_archive *a; int json; size_t n; };

static int notes_iter_cb(void *ctxv, const ruga_index_entry *e) {
    struct notes_ctx *nc = (struct notes_ctx *)ctxv;
    ruga_archive *a = nc->a;
    ruga_rec r; ruga_rec_init(&r);
    ruga_frame_info fi;
    if (load_entry_record(a, e, &r, &fi) != 0) {
        if (!nc->json)
            printf("记录 #%llu (type=%u) 头解析失败 [%llu,%llu)\n",
                   (unsigned long long)e->rec_id, e->rec_type,
                   (unsigned long long)e->offset,
                   (unsigned long long)e->offset + e->frame_bytes);
        return 0;
    }

    if (nc->json) {
        if (e->rec_type == RUGA_REC_NOTE || (r.note && *r.note)) {
            if (nc->n) fputc(',', stdout);
            nc->n++;
            fputs("{", stdout);
            fprintf(stdout, "\"id\":%llu,\"type_code\":%u,\"offset\":%llu,"
                    "\"end\":%llu,\"payload_len\":%u,\"scope_id\":%llu,\"kind\":%u,",
                    (unsigned long long)r.rec_id, r.type,
                    (unsigned long long)fi.offset,
                    (unsigned long long)fi.declared_end, fi.payload_len,
                    (unsigned long long)r.pattern_ref, r.pixel_format);
            fputs("\"note\":", stdout);
            ruga_json_write_escaped(stdout, r.note);
            fputs("}", stdout);
        }
        ruga_rec_free(&r);
        return 0;
    }

    if (e->rec_type != RUGA_REC_NOTE) {
        if (r.note && *r.note)
            printf("记录 #%llu(%s) 说明: %s\n",
                   (unsigned long long)r.rec_id,
                   r.type == RUGA_REC_BASE ? "原样" :
                   r.type == RUGA_REC_PATCH ? "补版" :
                   r.type == RUGA_REC_PATTERN ? "花样" : "记录", r.note);
        ruga_rec_free(&r);
        return 0;
    }
    printf("补充说明 #%llu scope=#%llu 种类=%u 载荷 %u 字节 范围 [%llu,%llu)\n",
           (unsigned long long)r.rec_id, (unsigned long long)r.pattern_ref,
           r.pixel_format, fi.payload_len,
           (unsigned long long)fi.offset, (unsigned long long)fi.declared_end);
    /* 预览前 256 字节：文本直接打印，二进制给 hex + 可见 ASCII */
    uint32_t preview = fi.payload_len < 256 ? fi.payload_len : 256;
    uint8_t *buf = (uint8_t *)ruga_xmalloc(preview ? preview : 1);
    if (preview && ruga_pread(a, fi.payload_offset, buf, preview) == RUGA_OK) {
        if (r.pixel_format == 1) {
            printf("  内容: %.*s\n", (int)preview, buf);
        } else {
            fputs("  十六进制: ", stdout);
            for (uint32_t i = 0; i < preview; ++i) printf("%02x", buf[i]);
            if (fi.payload_len > preview) printf(" ...(共%u字节)", fi.payload_len);
            fputc('\n', stdout);
            fputs("  可见ASCII: ", stdout);
            for (uint32_t i = 0; i < preview; ++i) {
                uint8_t c = buf[i];
                fputc((c >= 0x20 && c < 0x7f) ? c : '.', stdout);
            }
            fputc('\n', stdout);
        }
    }
    free(buf);
    ruga_rec_free(&r);
    return 0;
}

static int cmd_notes(int argc, char **argv) {
    const char *path = path_arg(argc, argv);
    if (!path) { fprintf(stderr, "用法: ruga notes <档文件> [--json]\n"); return 1; }
    int as_json = has_flag(argc, argv, "--json");

    ruga_archive *a = NULL;
    char err[256];
    if (ruga_open(path, &a, err, sizeof err) != RUGA_OK) {
        fprintf(stderr, "ruga: %s\n", err); return 1;
    }
    ruga_index_reader ir;
    ruga_index_reader_init(&ir, a);
    if (ruga_index_reader_open(&ir) != RUGA_OK) {
        fprintf(stderr, "ruga: 索引不可用；notes 依赖索引，请先 verify/pack\n");
        ruga_index_reader_free(&ir); ruga_close(a); return 2;
    }
    if (as_json) fputs("{\"notes\":[", stdout);
    struct notes_ctx nc = { a, as_json, 0 };
    ruga_index_iterate(&ir, notes_iter_cb, &nc);
    if (as_json) fputs("]}\n", stdout);
    ruga_index_reader_free(&ir);
    ruga_close(a);
    return 0;
}

/* ---------------- provenance（每块来自哪次变更） ---------------- */

static int cmd_provenance(int argc, char **argv) {
    const char *path = NULL;
    uint64_t version = 0;
    const char *map_out = NULL;
    int strict = 0;
    for (int i = 1; i < argc; ++i) {
        if (!strcmp(argv[i], "--version") && i + 1 < argc) parse_u64(argv[++i], &version);
        else if (!strcmp(argv[i], "--map") && i + 1 < argc) map_out = argv[++i];
        else if (!strcmp(argv[i], "--strict-crc")) strict = 1;
        else if (argv[i][0] != '-') path = argv[i];
        else { fprintf(stderr, "ruga provenance: 未知参数 %s\n", argv[i]); return 1; }
    }
    if (!path || !version) {
        fprintf(stderr, "用法: ruga provenance <档文件> --version <版本id> [--map <图.ppm>] [--strict-crc]\n");
        return 1;
    }
    ruga_archive *a = NULL;
    char err[256];
    if (ruga_open(path, &a, err, sizeof err) != RUGA_OK) {
        fprintf(stderr, "ruga: %s\n", err); return 1;
    }
    ruga_chain ch;
    ruga_status st = ruga_resolve_chain(a, version, strict, &ch);
    if (st != RUGA_OK) { ruga_close(a); return 1; }

    printf("版本 #%llu 的还原来源链（自底样到目标，按叠加顺序）:\n",
           (unsigned long long)version);
    for (size_t i = 0; i < ch.count; ++i) {
        const ruga_rec *r = &ch.nodes[i].rec;
        const ruga_frame_info *fi = &ch.nodes[i].fi;
        const char *kind = r->type == RUGA_REC_BASE ? "原样" : "补版";
        printf("  层%zu %s #%llu", i, kind, (unsigned long long)r->rec_id);
        if (r->name && *r->name) printf(" 「%s」", r->name);
        printf("\n");
        printf("       记录范围 [%llu,%llu)  载荷 %u 字节  载荷CRC %08x  元数据CRC %08x\n",
               (unsigned long long)fi->offset, (unsigned long long)fi->declared_end,
               fi->payload_len, fi->payload_crc, fi->meta_crc);
        if (r->type == RUGA_REC_BASE) {
            printf("       画布 %ux%u  调色表 %u 色  属花样 #%llu\n",
                   r->width, r->height, r->palette_entries,
                   (unsigned long long)r->pattern_ref);
            if (r->note && *r->note) printf("       原样说明: %s\n", r->note);
        } else {
            /* 查变更事件名/作者 */
            ruga_rec cr; ruga_rec_init(&cr);
            ruga_frame_info cfi;
            ruga_diag_list cdl; ruga_diag_list_init(&cdl);
            if (ruga_load_record(a, r->change_ref, &cr, &cfi, &cdl) == RUGA_OK) {
                printf("       来自变更 #%llu", (unsigned long long)r->change_ref);
                if (cr.name && *cr.name) printf("「%s」", cr.name);
                if (cr.author && *cr.author) printf("  工艺员: %s", cr.author);
                printf("  序号 %u\n", cr.seq);
                if (cr.desc && *cr.desc) printf("       变更描述: %s\n", cr.desc);
            } else {
                printf("       来自变更 #%llu（变更记录缺失/损坏）\n",
                       (unsigned long long)r->change_ref);
            }
            ruga_rec_free(&cr);
            ruga_diag_list_free(&cdl);

            printf("       矩形 (%u,%u,%u,%u)  本版调色表 %u 色\n",
                   r->rect_x, r->rect_y, r->rect_w, r->rect_h, r->palette_entries);
            if (i > 0) {
                const ruga_chain_node *u = &ch.nodes[i - 1];
                int fp_ok = (r->underlay_payload_crc == u->fi.payload_crc);
                printf("       精确来源: %s #%llu（声明指纹 %08x / 来源帧CRC %08x -> %s）\n",
                       u->rec.type == RUGA_REC_BASE ? "原样" : "补版",
                       (unsigned long long)r->underlay_ref,
                       r->underlay_payload_crc, u->fi.payload_crc,
                       fp_ok ? "一致，未拿错底样" : "不符！");
            }
            if (r->note && *r->note) printf("       补版说明: %s\n", r->note);
        }
    }
    printf("判定: %s\n", ch.trusted ? "该版本来源链完整、指纹一致，可交付"
                                     : "来源链存在问题，不可交付（见 ruga verify 诊断）");
    if (map_out) {
        ruga_diag_list dl; ruga_diag_list_init(&dl);
        uint64_t written = 0;
        st = ruga_render_ppm(a, version, NULL, 1, strict, map_out, &dl, &written);
        if (st == RUGA_OK) printf("已写来源区块图: %s（RGB %llu 字节）\n",
                                  map_out, (unsigned long long)written);
        else {
            for (size_t i = 0; i < dl.count; ++i)
                ruga_diag_human_line(stderr, &dl.items[i]);
        }
        ruga_diag_list_free(&dl);
    }
    int trusted = ch.trusted;
    ruga_chain_free(&ch);
    ruga_close(a);
    return trusted ? 0 : 4;
}

/* ---------------- render ---------------- */

static int parse_region(const char *s, ruga_region *r) {
    if (!s) return 0;
    unsigned x, y, w, h;
    if (sscanf(s, "%u,%u,%u,%u", &x, &y, &w, &h) != 4) return -1;
    if (w == 0 || h == 0) return -1;
    r->x = (int)x; r->y = (int)y; r->w = (int)w; r->h = (int)h;
    return 0;
}

static int cmd_render(int argc, char **argv) {
    if (argc < 2) { usage(stderr); return 1; }
    const char *path = argv[1];
    uint64_t version = 0;
    const char *out = NULL;
    const char *region_s = NULL;
    int map_mode = 0, strict = 0, want_hash = 0, io_stats = 0;
    for (int i = 2; i < argc; ++i) {
        const char *a = argv[i];
        if (!strcmp(a, "--version") && i + 1 < argc) parse_u64(argv[++i], &version);
        else if (!strcmp(a, "-o") && i + 1 < argc) out = argv[++i];
        else if (!strcmp(a, "--region") && i + 1 < argc) region_s = argv[++i];
        else if (!strcmp(a, "--map")) map_mode = 1;
        else if (!strcmp(a, "--strict-crc")) strict = 1;
        else if (!strcmp(a, "--hash")) want_hash = 1;
        else if (!strcmp(a, "--io-stats")) io_stats = 1;
        else { fprintf(stderr, "ruga render: 未知参数 %s\n", a); return 1; }
    }
    if (version == 0 || (!out && !want_hash)) {
        fprintf(stderr, "ruga render: 需要 --version <id> 以及 -o <ppm> 或 --hash\n");
        return 1;
    }
    ruga_region reg;
    memset(&reg, 0, sizeof reg);
    if (region_s && parse_region(region_s, &reg) != 0) {
        fprintf(stderr, "ruga render: --region 格式应为 x,y,w,h\n");
        return 1;
    }

    ruga_archive *a = NULL;
    char err[256];
    if (ruga_open(path, &a, err, sizeof err) != RUGA_OK) {
        fprintf(stderr, "ruga: %s\n", err); return 1;
    }

    ruga_diag_list diags;
    ruga_diag_list_init(&diags);
    ruga_status st;
    if (want_hash && !out) {
        ruga_hash_ctx h;
        ruga_hash_init(&h);
        st = ruga_render(a, version, region_s ? &reg : NULL, map_mode, strict,
                         ruga_hash_row_cb, &h, &diags);
        if (st == RUGA_OK)
            printf("version=%llu raster_bytes=%llu crc32=%08x fnv1a64=%016llx\n",
                   (unsigned long long)version,
                   (unsigned long long)h.nbytes, h.crc ^ 0xffffffffu,
                   (unsigned long long)h.fnv);
    } else {
        uint64_t written = 0;
        st = ruga_render_ppm(a, version, region_s ? &reg : NULL, map_mode, strict,
                             out, &diags, &written);
        if (st == RUGA_OK)
            printf("已还原版本 #%llu -> %s（RGB 光栅 %llu 字节%s）\n",
                   (unsigned long long)version, out,
                   (unsigned long long)written, map_mode ? "，来源区块图" : "");
    }
    if (io_stats)
        fprintf(stderr, "io: 本次读取 %llu 字节（档大小 %llu）\n",
                (unsigned long long)ruga_bytes_read(a),
                (unsigned long long)ruga_archive_size(a));
    if (st != RUGA_OK) {
        for (size_t i = 0; i < diags.count; ++i)
            ruga_diag_human_line(stderr, &diags.items[i]);
        if (diags.count == 0) fprintf(stderr, "ruga render: 还原失败: %s\n",
                                      ruga_status_str(st));
        ruga_diag_list_free(&diags);
        ruga_close(a);
        return st == RUGA_ERR_REF ? 4 : 1;
    }
    ruga_diag_list_free(&diags);
    ruga_close(a);
    return 0;
}

/* ---------------- extract ---------------- */

static int cmd_extract(int argc, char **argv) {
    if (argc < 2) { fprintf(stderr, "用法: ruga extract <档文件> --record <id> -o <文件>\n"); return 1; }
    const char *path = argv[1];
    uint64_t id = 0; const char *out = NULL;
    for (int i = 2; i < argc; ++i) {
        if (!strcmp(argv[i], "--record") && i + 1 < argc) parse_u64(argv[++i], &id);
        else if (!strcmp(argv[i], "-o") && i + 1 < argc) out = argv[++i];
        else { fprintf(stderr, "ruga extract: 未知参数 %s\n", argv[i]); return 1; }
    }
    if (!id || !out) { fprintf(stderr, "ruga extract: 需要 --record <id> 和 -o <文件>\n"); return 1; }

    ruga_archive *a = NULL; char err[256];
    if (ruga_open(path, &a, err, sizeof err) != RUGA_OK) {
        fprintf(stderr, "ruga: %s\n", err); return 1;
    }
    ruga_frame_info fi;
    ruga_status st = ruga_locate(a, id, &fi);
    if (st != RUGA_OK) {
        fprintf(stderr, "ruga extract: 找不到记录 #%llu（%s）\n",
                (unsigned long long)id, ruga_status_str(st));
        ruga_close(a); return 4;
    }
    FILE *f = fopen(out, "wb");
    if (!f) { fprintf(stderr, "ruga extract: 无法写 %s: %s\n", out, strerror(errno));
              ruga_close(a); return 1; }
    uint8_t blk[RUGA_BLOCK_SIZE];
    uint32_t remaining = fi.payload_len;
    uint64_t ppos = fi.payload_offset;
    int fail = 0;
    while (remaining) {
        uint32_t want = remaining < RUGA_BLOCK_SIZE ? remaining : RUGA_BLOCK_SIZE;
        st = ruga_pread(a, ppos, blk, want);
        if (st != RUGA_OK) {
            char msg[1024];
            ruga_diag d;
            memset(&d, 0, sizeof d);
            d.code = RUGA_DIAG_FRAME_TRUNCATED;
            d.offset = fi.offset; d.end = ruga_archive_size(a); d.rec_id = id;
            d.arg0 = fi.declared_end; d.arg1 = fi.payload_len;
            d.arg2 = ruga_archive_size(a) >= fi.payload_offset
                   ? ruga_archive_size(a) - fi.payload_offset : 0;
            ruga_diag_message(&d, msg, sizeof msg);
            fprintf(stderr, "ruga extract: %s\n", msg);
            fail = 1; break;
        }
        if (fwrite(blk, 1, want, f) != want) { fail = 1; break; }
        ppos += want; remaining -= want;
    }
    if (fclose(f) != 0) fail = 1;
    ruga_close(a);
    if (fail) { unlink(out); return 4; }
    printf("已抽出记录 #%llu 载荷 %u 字节 -> %s（帧范围 [%llu,%llu)）\n",
           (unsigned long long)id, fi.payload_len, out,
           (unsigned long long)fi.offset, (unsigned long long)fi.declared_end);
    return 0;
}

/* ---------------- pack / init / build ---------------- */

static int cmd_pack(int argc, char **argv) {
    if (argc < 3) { fprintf(stderr, "用法: ruga pack <源档> <新档> [--json]\n"); return 1; }
    const char *in = argv[1], *out = argv[2];
    int as_json = 0;
    for (int i = 3; i < argc; ++i) if (!strcmp(argv[i], "--json")) as_json = 1;
    ruga_pack_result res;
    ruga_status st = ruga_pack(in, out, &res);
    if (st != RUGA_OK) {
        fprintf(stderr, "ruga pack: 失败: %s\n", ruga_status_str(st));
        ruga_pack_result_free(&res);
        return 1;
    }
    if (as_json) {
        printf("{\"copied\":%llu,\"skipped\":%llu,\"bytes_out\":%llu,\"diagnostics\":[",
               (unsigned long long)res.records_copied,
               (unsigned long long)res.records_skipped,
               (unsigned long long)res.bytes_out);
        for (size_t i = 0; i < res.diags.count; ++i) {
            if (i) fputc(',', stdout);
            char msg[1024];
            ruga_diag_message(&res.diags.items[i], msg, sizeof msg);
            printf("{\"code\":\"%s\",\"message\":",
                   ruga_diag_code_name(res.diags.items[i].code));
            ruga_json_write_escaped(stdout, msg);
            printf(",\"offset\":%llu,\"end\":%llu,\"rec_id\":%llu}",
                   (unsigned long long)res.diags.items[i].offset,
                   (unsigned long long)res.diags.items[i].end,
                   (unsigned long long)res.diags.items[i].rec_id);
        }
        fputs("]}\n", stdout);
    } else {
        printf("打包完成: 复制 %llu 条完整记录，跳过 %llu 条损坏/截断记录，输出 %s（%llu 字节）\n",
               (unsigned long long)res.records_copied,
               (unsigned long long)res.records_skipped, out,
               (unsigned long long)res.bytes_out);
        for (size_t i = 0; i < res.diags.count; ++i)
            ruga_diag_human_line(stdout, &res.diags.items[i]);
    }
    int skipped = res.records_skipped > 0;
    ruga_pack_result_free(&res);
    return skipped ? 2 : 0;
}

static int cmd_init(int argc, char **argv) {
    if (argc < 2) { fprintf(stderr, "用法: ruga init <档文件> [--id N] [--created N]\n"); return 1; }
    const char *path = argv[1];
    uint64_t id = 50225001ULL, created = 0;
    for (int i = 2; i < argc; ++i) {
        if (!strcmp(argv[i], "--id") && i + 1 < argc) parse_u64(argv[++i], &id);
        else if (!strcmp(argv[i], "--created") && i + 1 < argc) parse_u64(argv[++i], &created);
    }
    ruga_writer *w = NULL;
    char err[256];
    if (ruga_writer_create(path, id, created, &w, err, sizeof err) != RUGA_OK) {
        fprintf(stderr, "ruga init: %s\n", err); return 1;
    }
    ruga_writer_close(w);
    printf("已创建空档: %s（id=%llu）\n", path, (unsigned long long)id);
    return 0;
}

static int cmd_build(int argc, char **argv) {
    if (argc < 3) { fprintf(stderr, "用法: ruga build <清单.txt> -o <档文件>\n"); return 1; }
    const char *manifest = argv[1];
    const char *out = NULL;
    for (int i = 2; i < argc; ++i) {
        if (!strcmp(argv[i], "-o") && i + 1 < argc) out = argv[++i];
        else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
        else if (!strcmp(argv[i], "--json")) { /* 忽略 */ }
        else if (argv[i][0] != '-') out = argv[i]; /* 允许位置参数 */
    }
    if (!out) { fprintf(stderr, "ruga build: 缺少 -o <档文件>\n"); return 1; }
    char err[512];
    ruga_status st = ruga_build_manifest(manifest, out, err, sizeof err);
    if (st != RUGA_OK) {
        fprintf(stderr, "ruga build: %s（%s）\n", err[0] ? err : ruga_status_str(st),
                ruga_status_str(st));
        return 1;
    }
    printf("已按清单写入档: %s\n", out);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2 || !strcmp(argv[1], "help") || !strcmp(argv[1], "-h") ||
        !strcmp(argv[1], "--help")) {
        usage(stdout);
        return argc < 2 ? 1 : 0;
    }
    if (!strcmp(argv[1], "--version") || !strcmp(argv[1], "-V")) {
        printf("ruga %s (RUGA format v%d.%d)\n", RUGA_VERSION_STRING,
               RUGA_VERSION_MAJOR, RUGA_VERSION_MINOR);
        return 0;
    }
    const char *cmd = argv[1];
    int cargc = argc - 1;
    char **cargv = argv + 1;
    if (!strcmp(cmd, "init")) return cmd_init(cargc, cargv);
    if (!strcmp(cmd, "build")) return cmd_build(cargc, cargv);
    if (!strcmp(cmd, "list")) return cmd_list(cargc, cargv);
    if (!strcmp(cmd, "verify")) return cmd_verify(cargc, cargv);
    if (!strcmp(cmd, "trust")) return cmd_trust(cargc, cargv);
    if (!strcmp(cmd, "notes")) return cmd_notes(cargc, cargv);
    if (!strcmp(cmd, "render")) return cmd_render(cargc, cargv);
    if (!strcmp(cmd, "provenance")) return cmd_provenance(cargc, cargv);
    if (!strcmp(cmd, "extract")) return cmd_extract(cargc, cargv);
    if (!strcmp(cmd, "pack")) return cmd_pack(cargc, cargv);
    fprintf(stderr, "ruga: 未知子命令 %s\n\n", cmd);
    usage(stderr);
    return 1;
}
