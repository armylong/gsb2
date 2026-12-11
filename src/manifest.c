/*
 * manifest.c — 极简文本清单 -> RUGA 档
 *
 * 清单为 UTF-8 文本，# 开头为注释；字符串可用双引号包裹（支持 \" \\ \n \t）。
 * 像素文件为原始索引字节（W*H）；调色表文件每行 “R G B”（可带序号），最多 256 行。
 * 路径相对于清单文件所在目录。实体必须按依赖顺序书写（原样 -> 变更 -> 补版链）。
 */
#include "ruga_internal.h"

typedef struct {
    char *dir;          /* 清单所在目录（自有） */
    ruga_writer *w;
    char *title;
    char *archive_note;
    int info_written;
    uint64_t archive_id;
    uint64_t created;
    /* 当前实体累积状态 */
    ruga_rec cur;
    int has_cur;
    char *pal_path;
    char *px_path;
    uint64_t cur_change_pattern;
    int have_change_pattern;
} Manifest;

static char *path_relative(Manifest *m, const char *p) {
    if (!p) return NULL;
    if (p[0] == '/' || !m->dir) return ruga_xstrdup(p);
    size_t n = strlen(m->dir) + strlen(p) + 2;
    char *out = (char *)ruga_xmalloc(n);
    snprintf(out, n, "%s/%s", m->dir, p);
    return out;
}

/* 把一行切成 token；带引号的 token 会做转义还原 */
static int tokenize(char *line, char **toks, int max_toks) {
    int n = 0;
    char *p = line;
    while (*p && n < max_toks) {
        while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
        if (!*p) break;
        char *start = p;
        char *out = p;
        if (*p == '"') {
            p++;
            while (*p && *p != '"') {
                if (*p == '\\' && p[1]) {
                    p++;
                    switch (*p) {
                    case '"': *out++ = '"'; break;
                    case '\\': *out++ = '\\'; break;
                    case 'n': *out++ = '\n'; break;
                    case 't': *out++ = '\t'; break;
                    default: *out++ = *p; break;
                    }
                    p++;
                } else {
                    *out++ = *p++;
                }
            }
            if (*p == '"') p++;
            *out = '\0';
            toks[n++] = start; /* 原地使用行缓冲 */
        } else {
            while (*p && *p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') p++;
            if (*p) { *p = '\0'; p++; }
            toks[n++] = start;
        }
    }
    return n;
}

static int load_palette(const char *path, uint8_t pal[RUGA_PALETTE_BYTES],
                        uint32_t *entries, char *err, size_t errlen) {
    FILE *f = fopen(path, "r");
    if (!f) { snprintf(err, errlen, "调色表打不开 %s: %s", path, strerror(errno)); return -1; }
    uint32_t n = 0;
    char line[512];
    while (fgets(line, sizeof line, f)) {
        if (line[0] == '#' || line[0] == '\n' || line[0] == '\r') continue;
        /* 解析行内整数：3 个为 R G B；4 个为 序号 R G B（序号忽略，按序填充） */
        int v[4] = {0, 0, 0, 0};
        int k = 0;
        char *q = line;
        while (*q && k < 4) {
            while (*q && (*q < '0' || *q > '9') && *q != '-') q++;
            if (!*q) break;
            v[k++] = (int)strtol(q, &q, 10);
        }
        int r, g, bl;
        if (k == 4) { r = v[1]; g = v[2]; bl = v[3]; }
        else if (k == 3) { r = v[0]; g = v[1]; bl = v[2]; }
        else continue;
        if (n >= RUGA_PALETTE_ENTRIES) {
            fclose(f);
            snprintf(err, errlen, "调色表 %s 超过 256 色", path);
            return -1;
        }
        if (r < 0) r = 0; if (r > 255) r = 255;
        if (g < 0) g = 0; if (g > 255) g = 255;
        if (bl < 0) bl = 0; if (bl > 255) bl = 255;
        pal[n * 3 + 0] = (uint8_t)r;
        pal[n * 3 + 1] = (uint8_t)g;
        pal[n * 3 + 2] = (uint8_t)bl;
        n++;
    }
    fclose(f);
    if (n == 0) { snprintf(err, errlen, "调色表 %s 没有有效颜色行", path); return -1; }
    *entries = n;
    return 0;
}

/* 建 writer 前先扫出档级 id/时间（档头在 create 时写入） */
static void prescan_globals(const char *path, uint64_t *archive_id, uint64_t *created) {
    FILE *f = fopen(path, "r");
    if (!f) return;
    char line[2048];
    while (fgets(line, sizeof line, f)) {
        char *t[4];
        int nt = tokenize(line, t, 4);
        if (nt >= 2 && strcmp(t[0], "archive-id") == 0)
            *archive_id = strtoull(t[1], NULL, 10);
        else if (nt >= 2 && strcmp(t[0], "created") == 0)
            *created = strtoull(t[1], NULL, 10);
    }
    fclose(f);
}

static uint8_t *read_file_bytes(const char *path, size_t *out_len,
                                char *err, size_t errlen) {
    FILE *f = fopen(path, "rb");
    if (!f) { snprintf(err, errlen, "文件打不开 %s: %s", path, strerror(errno)); return NULL; }
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return NULL; }
    long sz = ftell(f);
    if (sz < 0) { fclose(f); return NULL; }
    rewind(f);
    uint8_t *buf = (uint8_t *)ruga_xmalloc((size_t)sz + 1);
    size_t rd = fread(buf, 1, (size_t)sz, f);
    fclose(f);
    if (rd != (size_t)sz) { free(buf); snprintf(err, errlen, "读取不完整 %s", path); return NULL; }
    *out_len = rd;
    return buf;
}

static void info_ensure(Manifest *m) {
    if (m->info_written) return;
    m->info_written = 1;
    ruga_tlv_list tlvs;
    ruga_tlv_list_init(&tlvs);
    if (m->title) ruga_tlv_add(&tlvs, RUGA_TLV_NAME, 0, m->title, (uint32_t)strlen(m->title));
    if (m->archive_note)
        ruga_tlv_add(&tlvs, RUGA_TLV_NOTE, 0, m->archive_note,
                     (uint32_t)strlen(m->archive_note));
    uint8_t fixed[8];
    memset(fixed, 0, sizeof fixed);
    ruga_put_u32le(fixed + 4, 1);
    (void)ruga_writer_put_simple(m->w, RUGA_REC_INFO,
                                0x5255474100000001ULL, &tlvs, fixed, sizeof fixed);
    ruga_tlv_list_free(&tlvs);
}

/* 流式把像素文件写为某条 BASE/PATCH 记录的载荷 */
static ruga_status emit_pixel_record(Manifest *m, uint8_t type, const ruga_rec *r,
                                     const char *px_path) {
    char *full = path_relative(m, px_path);
    FILE *f = fopen(full, "rb");
    if (!f) {
        fprintf(stderr, "ruga build: 像素文件打不开 %s: %s\n", full, strerror(errno));
        free(full);
        return RUGA_ERR_IO;
    }
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); free(full); return RUGA_ERR_IO; }
    long szl = ftell(f);
    rewind(f);
    if (szl < 0 || (uint64_t)szl > UINT32_MAX) {
        fclose(f); free(full); return RUGA_ERR_RANGE;
    }
    uint32_t plen = (uint32_t)szl;
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    ruga_status st = ruga_encode_header(r, &hdr, &hlen);
    if (st != RUGA_OK) { fclose(f); free(full); return st; }
    ruga_record_writer *rw = NULL;
    st = ruga_writer_begin(m->w, type, r->rec_id, hdr, hlen, plen, &rw);
    free(hdr);
    if (st != RUGA_OK) { fclose(f); free(full); return st; }
    uint8_t blk[RUGA_BLOCK_SIZE];
    size_t rd;
    while ((rd = fread(blk, 1, sizeof blk, f)) > 0) {
        st = ruga_record_payload(rw, blk, rd);
        if (st != RUGA_OK) break;
    }
    fclose(f);
    free(full);
    if (st == RUGA_OK) st = ruga_writer_end(rw);
    else { (void)ruga_writer_end(rw); }
    return st;
}

static void cur_reset(Manifest *m) {
    if (m->has_cur) ruga_rec_free(&m->cur);
    ruga_rec_init(&m->cur);
    m->has_cur = 1;
    free(m->pal_path); free(m->px_path);
    m->pal_path = NULL; m->px_path = NULL;
}

ruga_status ruga_build_manifest(const char *manifest_path, const char *out_path,
                                char *err, size_t errlen) {
    if (!manifest_path || !out_path || !err) return RUGA_ERR_ARG;
    err[0] = '\0';

    FILE *mf = fopen(manifest_path, "r");
    if (!mf) { snprintf(err, errlen, "清单打不开 %s: %s", manifest_path, strerror(errno)); return RUGA_ERR_IO; }

    Manifest m;
    memset(&m, 0, sizeof m);
    m.archive_id = 50225001ULL;
    m.created = 0;
    prescan_globals(manifest_path, &m.archive_id, &m.created);
    /* 清单目录 */
    char dirbuf[4096];
    snprintf(dirbuf, sizeof dirbuf, "%s", manifest_path);
    char *slash = strrchr(dirbuf, '/');
    if (slash) { *slash = '\0'; m.dir = ruga_xstrdup(dirbuf); }
    else m.dir = ruga_xstrdup(".");

    ruga_status st = ruga_writer_create(out_path, m.archive_id, m.created, &m.w,
                                        err, errlen);
    if (st != RUGA_OK) { fclose(mf); free(m.dir); return st; }

    char line[8192];
    int lineno = 0;
    int failed = 0;
    while (fgets(line, sizeof line, mf)) {
        lineno++;
        /* 整行注释（首非空白字符为 #）与空行 */
        char *lead = line;
        while (*lead == ' ' || *lead == '\t') lead++;
        if (*lead == '#' || *lead == '\0' || *lead == '\r' || *lead == '\n')
            continue;
        /* 去掉行尾换行；超长行截断保护（清单行都很短） */
        char *toks[16];
        int nt = tokenize(line, toks, 16);
        if (nt == 0) continue;
        char *cmd = toks[0];

        if (strcmp(cmd, "archive-id") == 0 && nt >= 2) {
            m.archive_id = strtoull(toks[1], NULL, 10);
            /* writer 已用默认 id 创建；档头 id 仅元数据，可在 close 前？
             * writer 持有创建时 id。为简单起见要求 archive-id 在首行，
             * 这里记录但不影响（ close 用 writer 内 id）。 */
        } else if (strcmp(cmd, "created") == 0 && nt >= 2) {
            m.created = strtoull(toks[1], NULL, 10);
        } else if (strcmp(cmd, "title") == 0 && nt >= 2) {
            free(m.title); m.title = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "archive-note") == 0 && nt >= 2) {
            free(m.archive_note); m.archive_note = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "pattern") == 0 && nt >= 2) {
            /* 两种含义：顶层 `pattern <id>` 开始一个花样实体；
             * patch 段内的 `pattern <pid>` 只设置补版的花样归属。 */
            if (m.has_cur && m.cur.type == RUGA_REC_PATCH) {
                m.cur.pattern_ref = strtoull(toks[1], NULL, 10);
            } else {
                info_ensure(&m);
                cur_reset(&m);
                m.cur.type = RUGA_REC_PATTERN;
                m.cur.rec_id = strtoull(toks[1], NULL, 10);
            }
        } else if (strcmp(cmd, "base") == 0 && nt >= 3) {
            info_ensure(&m);
            cur_reset(&m);
            m.cur.type = RUGA_REC_BASE;
            m.cur.rec_id = strtoull(toks[1], NULL, 10);
            m.cur.pattern_ref = strtoull(toks[2], NULL, 10);
        } else if (strcmp(cmd, "change") == 0 && nt >= 3) {
            info_ensure(&m);
            cur_reset(&m);
            m.cur.type = RUGA_REC_CHANGE;
            m.cur.rec_id = strtoull(toks[1], NULL, 10);
            m.cur.pattern_ref = strtoull(toks[2], NULL, 10);
            m.cur.seq = 0;
            m.cur.created_unix = m.created;
            m.cur_change_pattern = m.cur.pattern_ref;
            m.have_change_pattern = 1;
        } else if (strcmp(cmd, "patch") == 0 && nt >= 2) {
            info_ensure(&m);
            cur_reset(&m);
            m.cur.type = RUGA_REC_PATCH;
            m.cur.rec_id = strtoull(toks[1], NULL, 10);
            m.cur.change_ref = nt >= 3 ? strtoull(toks[2], NULL, 10) : 0;
            m.cur.underlay_kind = RUGA_UNDERLAY_BASE;
            m.cur.palette_entries = RUGA_PALETTE_ENTRIES;
        } else if (strcmp(cmd, "note-record") == 0 && nt >= 2) {
            /* note-record <id> scope <scope> kind text|raw <value-or-path> */
            info_ensure(&m);
            ruga_rec nr; ruga_rec_init(&nr);
            nr.type = RUGA_REC_NOTE;
            nr.rec_id = strtoull(toks[1], NULL, 10);
            uint64_t scope = 0; int kind = 2;
            const char *val = NULL; int is_path = 1;
            for (int i = 2; i + 1 < nt; i += 2) {
                if (strcmp(toks[i], "scope") == 0) scope = strtoull(toks[i + 1], NULL, 10);
                else if (strcmp(toks[i], "kind") == 0) {
                    if (strcmp(toks[i + 1], "text") == 0) kind = 1;
                    else kind = 2;
                } else if (strcmp(toks[i], "file") == 0) { val = toks[i + 1]; is_path = 1; }
                else if (strcmp(toks[i], "text") == 0) { val = toks[i + 1]; is_path = 0; }
            }
            nr.pattern_ref = scope;
            nr.pixel_format = (uint8_t)kind;
            uint8_t *payload = NULL; size_t plen = 0;
            char nerr[256] = {0};
            if (val) {
                if (is_path) {
                    char *full = path_relative(&m, val);
                    payload = read_file_bytes(full, &plen, nerr, sizeof nerr);
                    free(full);
                    if (!payload) { snprintf(err, errlen, "清单第 %d 行: %s", lineno, nerr); failed = 1; break; }
                } else {
                    plen = strlen(val);
                    payload = (uint8_t *)ruga_xmalloc(plen + 1);
                    memcpy(payload, val, plen + 1);
                }
            }
            /* NOTE 走 begin 直接写载荷 */
            uint8_t *hdr = NULL; uint32_t hlen = 0;
            ruga_status es = ruga_encode_header(&nr, &hdr, &hlen);
            if (es == RUGA_OK) {
                ruga_record_writer *rw = NULL;
                es = ruga_writer_begin(m.w, RUGA_REC_NOTE, nr.rec_id, hdr, hlen,
                                       (uint32_t)plen, &rw);
                if (es == RUGA_OK && plen) es = ruga_record_payload(rw, payload, plen);
                if (es == RUGA_OK) es = ruga_writer_end(rw);
                else if (rw) (void)ruga_writer_end(rw);
            }
            free(hdr); free(payload);
            ruga_rec_free(&nr);
            if (es != RUGA_OK) {
                snprintf(err, errlen, "清单第 %d 行 note-record 写入失败", lineno);
                failed = 1; break;
            }
            continue;
        } else if (strcmp(cmd, "name") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.name = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "desc") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.desc = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "note") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.note = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "author") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.author = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "seq") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.seq = (uint32_t)strtoul(toks[1], NULL, 10);
        } else if (strcmp(cmd, "time") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.created_unix = strtoull(toks[1], NULL, 10);
        } else if (strcmp(cmd, "width") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.width = (uint32_t)strtoul(toks[1], NULL, 10);
        } else if (strcmp(cmd, "height") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.height = (uint32_t)strtoul(toks[1], NULL, 10);
        } else if (strcmp(cmd, "pattern") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.pattern_ref = strtoull(toks[1], NULL, 10);
        } else if (strcmp(cmd, "underlay") == 0 && nt >= 2) {
            if (m.has_cur) m.cur.underlay_ref = strtoull(toks[1], NULL, 10);
        } else if (strcmp(cmd, "kind") == 0 && nt >= 2) {
            if (m.has_cur && m.cur.type == RUGA_REC_PATCH)
                m.cur.underlay_kind = strcmp(toks[1], "patch") == 0
                                    ? RUGA_UNDERLAY_PATCH : RUGA_UNDERLAY_BASE;
        } else if (strcmp(cmd, "rect") == 0 && nt >= 5) {
            if (m.has_cur && m.cur.type == RUGA_REC_PATCH) {
                m.cur.rect_x = (uint32_t)strtoul(toks[1], NULL, 10);
                m.cur.rect_y = (uint32_t)strtoul(toks[2], NULL, 10);
                m.cur.rect_w = (uint32_t)strtoul(toks[3], NULL, 10);
                m.cur.rect_h = (uint32_t)strtoul(toks[4], NULL, 10);
            }
        } else if (strcmp(cmd, "palette") == 0 && nt >= 2) {
            free(m.pal_path); m.pal_path = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "pixels") == 0 && nt >= 2) {
            free(m.px_path); m.px_path = ruga_xstrdup(toks[1]);
        } else if (strcmp(cmd, "end") == 0) {
            /* 提交当前实体 */
            if (!m.has_cur) continue;
            ruga_rec *r = &m.cur;
            ruga_status es = RUGA_OK;
            if (r->type == RUGA_REC_PATTERN || r->type == RUGA_REC_CHANGE) {
                /* 文本通过 ruga_rec 的便捷字段由 ruga_encode_header 补成 TLV */
                uint8_t *hdr = NULL; uint32_t hlen = 0;
                es = ruga_encode_header(r, &hdr, &hlen);
                if (es == RUGA_OK) {
                    ruga_record_writer *rw = NULL;
                    es = ruga_writer_begin(m.w, r->type, r->rec_id, hdr, hlen, 0, &rw);
                    if (es == RUGA_OK) es = ruga_writer_end(rw);
                }
                free(hdr);
            } else if (r->type == RUGA_REC_BASE) {
                if (!m.pal_path || !m.px_path || r->width == 0 || r->height == 0) {
                    snprintf(err, errlen, "base #%llu 缺少 width/height/palette/pixels",
                             (unsigned long long)r->rec_id);
                    failed = 1; break;
                }
                char *pal_full = path_relative(&m, m.pal_path);
                char perr[256] = {0};
                if (load_palette(pal_full, r->palette, &r->palette_entries,
                                 perr, sizeof perr) != 0) {
                    snprintf(err, errlen, "base #%llu: %s",
                              (unsigned long long)r->rec_id, perr);
                    free(pal_full); failed = 1; break;
                }
                free(pal_full);
                es = emit_pixel_record(&m, RUGA_REC_BASE, r, m.px_path);
            } else if (r->type == RUGA_REC_PATCH) {
                if (!m.pal_path || !m.px_path || r->rect_w == 0 || r->rect_h == 0 ||
                    r->underlay_ref == 0) {
                    snprintf(err, errlen,
                             "patch #%llu 缺少 rect/underlay/palette/pixels",
                             (unsigned long long)r->rec_id);
                    failed = 1; break;
                }
                char *pal_full = path_relative(&m, m.pal_path);
                char perr[256] = {0};
                if (load_palette(pal_full, r->palette, &r->palette_entries,
                                 perr, sizeof perr) != 0) {
                    snprintf(err, errlen, "patch #%llu: %s",
                             (unsigned long long)r->rec_id, perr);
                    free(pal_full); failed = 1; break;
                }
                free(pal_full);
                r->underlay_payload_crc =
                    ruga_writer_payload_crc(m.w, r->underlay_ref);
                if (r->pattern_ref == 0 && m.have_change_pattern)
                    r->pattern_ref = m.cur_change_pattern;
                es = emit_pixel_record(&m, RUGA_REC_PATCH, r, m.px_path);
            }
            if (es != RUGA_OK) {
                snprintf(err, errlen, "清单第 %d 行提交记录 #%llu 失败: %s",
                         lineno, (unsigned long long)r->rec_id,
                         ruga_status_str(es));
                failed = 1; break;
            }
            ruga_rec_free(&m.cur);
            m.has_cur = 0;
            free(m.pal_path); m.pal_path = NULL;
            free(m.px_path); m.px_path = NULL;
            continue;
        } else {
            /* 未知指令：忽略还是报错？严格模式报错有助于发现清单笔误 */
            snprintf(err, errlen, "清单第 %d 行有无法识别的指令: %s", lineno, cmd);
            failed = 1; break;
        }
    }
    fclose(mf);

    if (failed) {
        ruga_writer_close(m.w);
        unlink(out_path);
        free(m.title); free(m.archive_note); free(m.dir);
        if (m.has_cur) ruga_rec_free(&m.cur);
        free(m.pal_path); free(m.px_path);
        return RUGA_ERR_FORMAT;
    }

    info_ensure(&m); /* 没有任何实体时也写档级信息 */
    if (m.has_cur) {
        /* 允许省略 end：自动提交当前实体（简化） */
        snprintf(err, errlen, "清单中实体 #%llu 缺少 end 结束指令",
                 (unsigned long long)m.cur.rec_id);
        ruga_writer_close(m.w);
        unlink(out_path);
        free(m.title); free(m.archive_note); free(m.dir);
        ruga_rec_free(&m.cur);
        free(m.pal_path); free(m.px_path);
        return RUGA_ERR_FORMAT;
    }

    ruga_writer_close(m.w);
    free(m.title); free(m.archive_note); free(m.dir);
    return RUGA_OK;
}
