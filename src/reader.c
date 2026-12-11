/*
 * reader.c — 档打开、档头校验、尾部索引分块读取、物理帧扫描/重同步、按 id 定位
 */
#include "ruga_internal.h"

/* ---------------- 打开 / 关闭 ---------------- */

ruga_status ruga_open(const char *path, ruga_archive **out, char *err, size_t errlen) {
    if (!path || !out) return RUGA_ERR_ARG;
    ruga_archive *a = (ruga_archive *)ruga_xcalloc(1, sizeof(*a));
    ruga_status st = ruga_io_open_read(path, &a->io, err, errlen);
    if (st != RUGA_OK) { free(a); return st; }

    ruga_status hr = ruga_io_pread_exact(&a->io, 0, a->file_header,
                                        RUGA_FILE_HEADER_SIZE);
    if (hr != RUGA_OK) {
        if (err && errlen)
            snprintf(err, errlen,
                     "档头不足 %u 字节：文件只有 %llu 字节，诊断范围 [0,%u)",
                     RUGA_FILE_HEADER_SIZE,
                     (unsigned long long)a->io.size, RUGA_FILE_HEADER_SIZE);
        ruga_io_close(&a->io); free(a);
        return RUGA_ERR_FORMAT;
    }

    const uint8_t *h = a->file_header;
    if (memcmp(h, RUGA_MAGIC, 8) != 0 ||
        ruga_get_u16le(h + 8) != RUGA_VERSION_MAJOR ||
        ruga_get_u32le(h + 12) != RUGA_FILE_HEADER_SIZE) {
        if (err && errlen)
            snprintf(err, errlen,
                     "不是 RUGA v1 退样档（魔数/版本/档头长度不符），诊断范围 [0,%u)",
                     RUGA_FILE_HEADER_SIZE);
        ruga_io_close(&a->io); free(a);
        return RUGA_ERR_FORMAT;
    }
    uint32_t crc_stored = ruga_get_u32le(h + 56);
    uint32_t crc_calc = ruga_crc32(h, 56);
    if (crc_stored != crc_calc) {
        if (err && errlen)
            snprintf(err, errlen,
                     "档头 CRC 不符（存储 %08x / 计算 %08x），诊断范围 [0,%u)",
                     crc_stored, crc_calc, RUGA_FILE_HEADER_SIZE);
        ruga_io_close(&a->io); free(a);
        return RUGA_ERR_CRC;
    }

    a->file_header_ok = 1;
    a->index_offset = ruga_get_u64le(h + 24);
    a->index_frame_bytes = ruga_get_u64le(h + 32);
    a->archive_id = ruga_get_u64le(h + 40);
    a->created_unix = ruga_get_u64le(h + 48);
    a->header_crc = crc_stored;
    *out = a;
    return RUGA_OK;
}

void ruga_close(ruga_archive *a) {
    if (!a) return;
    ruga_io_close(&a->io);
    free(a);
}

const char *ruga_archive_path(const ruga_archive *a) { return a->io.path; }
uint64_t ruga_archive_size(const ruga_archive *a) { return a->io.size; }
uint64_t ruga_archive_id(const ruga_archive *a) { return a->archive_id; }
uint64_t ruga_archive_created(const ruga_archive *a) { return a->created_unix; }
uint64_t ruga_index_offset(const ruga_archive *a) { return a->index_offset; }
int ruga_index_present(const ruga_archive *a) { return a->index_offset != 0; }
uint64_t ruga_bytes_read(const ruga_archive *a) { return a->io.bytes_read; }

ruga_status ruga_pread(ruga_archive *a, uint64_t off, void *buf, size_t n) {
    return ruga_io_pread_exact(&a->io, off, buf, n);
}

ruga_status ruga_read_header_body(ruga_archive *a, const ruga_frame_info *fi,
                                 uint8_t *buf, size_t cap) {
    if (!fi || !buf) return RUGA_ERR_ARG;
    if (cap < fi->hdr_len) return RUGA_ERR_RANGE;
    if (fi->hdr_len == 0) return RUGA_OK;
    return ruga_io_pread_exact(&a->io, fi->hdr_offset, buf, fi->hdr_len);
}

ruga_status ruga_load_record(ruga_archive *a, uint64_t rec_id,
                             ruga_rec *out, ruga_frame_info *fi_out,
                             ruga_diag_list *diags) {
    ruga_frame_info fi;
    ruga_status st = ruga_locate(a, rec_id, &fi);
    if (st != RUGA_OK) {
        if (diags)
            ruga_diag_add(diags, RUGA_DIAG_SOURCE_MISSING, 0, a->io.size,
                          rec_id, rec_id, 0, 0);
        return st;
    }
    uint8_t *hdr = (uint8_t *)ruga_xmalloc(fi.hdr_len ? fi.hdr_len : 1);
    st = ruga_read_header_body(a, &fi, hdr, fi.hdr_len);
    if (st != RUGA_OK) { free(hdr); return st; }
    st = ruga_parse_record(&fi, hdr, fi.hdr_len, out, NULL);
    free(hdr);
    if (st == RUGA_OK && fi_out) *fi_out = fi;
    return st;
}

/* ---------------- 索引读取（分块，内存 O(块)） ---------------- */

void ruga_index_reader_init(ruga_index_reader *ir, ruga_archive *a) {
    memset(ir, 0, sizeof(*ir));
    ir->a = a;
    ruga_diag_list_init(&ir->diags);
}

void ruga_index_reader_free(ruga_index_reader *ir) {
    if (!ir) return;
    ruga_diag_list_free(&ir->diags);
    memset(ir, 0, sizeof(*ir));
}

ruga_status ruga_index_reader_open(ruga_index_reader *ir) {
    ruga_archive *a = ir->a;
    ir->valid = 0;
    if (a->index_offset == 0) {
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_MISSING, 0, 0, 0, 0, 0, 0);
        return RUGA_ERR_FORMAT;
    }
    uint64_t off = a->index_offset;
    uint8_t raw[RUGA_FRAME_HEADER_SIZE];
    ruga_status st = ruga_io_pread_exact(&a->io, off, raw, sizeof raw);
    if (st != RUGA_OK) {
        /* 索引指针本身已越出 EOF：诊断范围指向“试图读取的帧头区间”，
         * 参数记录文件大小与该偏移后实有字节，避免出现 end<offset 的倒挂范围。 */
        uint64_t have = off <= a->io.size ? a->io.size - off : 0;
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_BAD_FRAME, off,
                      off + RUGA_FRAME_HEADER_SIZE, 0, a->io.size, have, 0);
        return RUGA_ERR_TRUNC;
    }
    ruga_frame_info fi;
    int magic_ok = 0;
    ruga_frame_decode(raw, &fi, &magic_ok);
    fi.offset = off;
    fi.hdr_offset = off + RUGA_FRAME_HEADER_SIZE;
    fi.payload_offset = fi.hdr_offset + fi.hdr_len;
    fi.frame_bytes = (uint64_t)RUGA_FRAME_HEADER_SIZE + fi.hdr_len + fi.payload_len;
    fi.declared_end = off + fi.frame_bytes;

    if (!magic_ok || fi.type != RUGA_REC_INDEX || fi.declared_end > a->io.size) {
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_BAD_FRAME, off,
                      fi.declared_end > a->io.size ? a->io.size : fi.declared_end,
                      fi.rec_id, fi.frame_bytes, a->io.size, 0);
        return RUGA_ERR_FORMAT;
    }

    uint8_t *hdr = (uint8_t *)ruga_xmalloc(fi.hdr_len ? fi.hdr_len : 1);
    st = ruga_io_pread_exact(&a->io, fi.hdr_offset, hdr, fi.hdr_len);
    if (st != RUGA_OK) {
        free(hdr);
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_BAD_FRAME, off, a->io.size,
                      fi.rec_id, fi.frame_bytes, a->io.size, 0);
        return RUGA_ERR_TRUNC;
    }
    uint32_t meta_crc = ruga_frame_meta_crc(raw, hdr, fi.hdr_len);
    if (meta_crc != fi.meta_crc) {
        free(hdr);
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_BAD_CRC, off, fi.declared_end,
                      fi.rec_id, meta_crc, fi.meta_crc, 0);
        return RUGA_ERR_CRC;
    }
    if (fi.hdr_len < RUGA_INDEX_HDR_FIXED) {
        free(hdr);
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_COUNT, off, fi.declared_end,
                      fi.rec_id, 0, fi.hdr_len, 0);
        return RUGA_ERR_FORMAT;
    }
    uint32_t version = ruga_get_u32le(hdr + 0);
    uint32_t count   = ruga_get_u32le(hdr + 4);
    free(hdr);
    if (version != 1) {
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_BAD_FRAME, off, fi.declared_end,
                      fi.rec_id, version, 0, 0);
        return RUGA_ERR_FORMAT;
    }
    uint64_t expect_payload = (uint64_t)count * RUGA_INDEX_ENTRY_SIZE;
    if (expect_payload != fi.payload_len) {
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_COUNT, off, fi.declared_end,
                      fi.rec_id, count, fi.payload_len, 0);
        return RUGA_ERR_FORMAT;
    }

    /* 流式校验索引载荷 CRC（块缓冲，不保留全部条目） */
    uint32_t running = 0xffffffffu;
    uint32_t remaining = fi.payload_len;
    uint64_t ppos = fi.payload_offset;
    uint8_t blk[RUGA_BLOCK_SIZE];
    while (remaining) {
        uint32_t want = remaining < RUGA_BLOCK_SIZE ? remaining : RUGA_BLOCK_SIZE;
        st = ruga_io_pread_exact(&a->io, ppos, blk, want);
        if (st != RUGA_OK) {
            ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_BAD_FRAME, off, a->io.size,
                          fi.rec_id, fi.frame_bytes, a->io.size, 0);
            return RUGA_ERR_TRUNC;
        }
        running = ruga_crc32_stream(running, blk, want);
        ppos += want; remaining -= want;
    }
    uint32_t payload_crc = running ^ 0xffffffffu;
    if (payload_crc != fi.payload_crc) {
        ruga_diag_add(&ir->diags, RUGA_DIAG_INDEX_BAD_CRC, off, fi.declared_end,
                      fi.rec_id, payload_crc, fi.payload_crc, 0);
        return RUGA_ERR_CRC;
    }

    ir->valid = 1;
    ir->frame_off = off;
    ir->hdr_off = fi.hdr_offset;
    ir->payload_off = fi.payload_offset;
    ir->count = count;
    return RUGA_OK;
}

int ruga_index_iterate(ruga_index_reader *ir, ruga_index_iter_cb cb, void *ctx) {
    if (!ir || !ir->valid || !cb) return -1;
    enum { CHUNK = 128 };
    ruga_index_entry chunk[CHUNK];
    for (uint32_t i = 0; i < ir->count; i += CHUNK) {
        uint32_t n = ir->count - i;
        if (n > CHUNK) n = CHUNK;
        size_t bytes = (size_t)n * RUGA_INDEX_ENTRY_SIZE;
        uint64_t pos = ir->payload_off + (uint64_t)i * RUGA_INDEX_ENTRY_SIZE;
        ruga_status st = ruga_io_pread_exact(&ir->a->io, pos, chunk, bytes);
        if (st != RUGA_OK) return (int)st;
        for (uint32_t j = 0; j < n; ++j) {
            const uint8_t *p = (const uint8_t *)chunk + (size_t)j * 40;
            ruga_index_entry e;
            e.rec_id       = ruga_get_u64le(p + 0);
            e.offset       = ruga_get_u64le(p + 8);
            e.frame_bytes  = ruga_get_u64le(p + 16);
            e.rec_type     = ruga_get_u32le(p + 24);
            e.payload_len  = ruga_get_u32le(p + 28);
            e.payload_crc  = ruga_get_u32le(p + 32);
            e.meta_crc     = ruga_get_u32le(p + 36);
            int rc = cb(ctx, &e);
            if (rc != 0) return rc;
        }
    }
    return 0;
}

struct find_ctx { uint64_t id; ruga_index_entry *out; int found; };
static int find_cb(void *ctx, const ruga_index_entry *e) {
    struct find_ctx *f = (struct find_ctx *)ctx;
    if (e->rec_id == f->id) { *f->out = *e; f->found = 1; return 1; }
    return 0;
}

int ruga_index_find_entry(ruga_index_reader *ir, uint64_t rec_id,
                          ruga_index_entry *out) {
    struct find_ctx f = { rec_id, out, 0 };
    int rc = ruga_index_iterate(ir, find_cb, &f);
    if (rc != 1) return 0;
    return f.found;
}

/* ---------------- 物理扫描 ---------------- */

static int find_magic(const uint8_t *buf, size_t len, uint64_t base_off,
                      ruga_archive *a, uint64_t *cand_out) {
    static const uint8_t magic[4] = { 'R', 'G', 'R', '1' };
    for (size_t i = 0; i + 4 <= len; ++i) {
        if (memcmp(buf + i, magic, 4) != 0) continue;
        uint64_t cand = base_off + i;
        if (cand + RUGA_FRAME_HEADER_SIZE > a->io.size) continue;
        uint8_t raw[RUGA_FRAME_HEADER_SIZE];
        if (ruga_io_pread_exact(&a->io, cand, raw, sizeof raw) != RUGA_OK) continue;
        ruga_frame_info fi; int mok = 0;
        ruga_frame_decode(raw, &fi, &mok);
        if (!mok) continue;
        if (fi.type < RUGA_REC_INFO || fi.type > RUGA_REC_INDEX) continue;
        uint64_t fb = (uint64_t)RUGA_FRAME_HEADER_SIZE + fi.hdr_len + fi.payload_len;
        if (cand + fb > a->io.size) continue;
        uint8_t *hdr = (uint8_t *)ruga_xmalloc(fi.hdr_len ? fi.hdr_len : 1);
        int good = 0;
        if (ruga_io_pread_exact(&a->io, cand + RUGA_FRAME_HEADER_SIZE, hdr,
                                fi.hdr_len) == RUGA_OK) {
            uint32_t mc = ruga_frame_meta_crc(raw, hdr, fi.hdr_len);
            good = (mc == fi.meta_crc);
        }
        free(hdr);
        if (good) { *cand_out = cand; return 1; }
    }
    return 0;
}

/* 从 pos（魔数已坏）之后重同步到下一个强合法帧；找不到返回 UINT64_MAX */
static uint64_t resync(ruga_archive *a, uint64_t pos) {
    enum { CHUNK = 1 << 20 };
    uint8_t *buf = (uint8_t *)ruga_xmalloc(CHUNK + 4);
    uint64_t search = pos + 1;
    uint64_t overlap = 0;
    uint64_t result = UINT64_MAX;
    while (search < a->io.size) {
        uint64_t want64 = a->io.size - search;
        size_t want = want64 > CHUNK ? CHUNK : (size_t)want64;
        /* 带上一块末尾 3 字节，防止魔数跨块 */
        uint64_t read_off = search - overlap;
        size_t read_len = want + (size_t)overlap;
        ssize_t got = ruga_io_pread_some(&a->io, read_off, buf, read_len);
        if (got <= 0) break;
        uint64_t cand = 0;
        if (find_magic(buf, (size_t)got, read_off, a, &cand)) {
            result = cand;
            break;
        }
        overlap = 3;
        search += want;
        if (got < (ssize_t)read_len) break;
    }
    free(buf);
    return result;
}

int ruga_scan(ruga_archive *a, int verify_payload_crc,
              int (*cb)(void *ctx, const ruga_scan_event *ev), void *ctx) {
    uint64_t pos = RUGA_FILE_HEADER_SIZE;
    while (pos <= a->io.size) {
        uint64_t remaining = a->io.size - pos;
        if (remaining == 0) break;
        if (remaining < RUGA_FRAME_HEADER_SIZE) {
            ruga_scan_event ev;
            memset(&ev, 0, sizeof ev);
            ev.kind = RUGA_SCAN_TAIL;
            ev.offset = pos; ev.end = a->io.size;
            int rc = cb(ctx, &ev);
            if (rc) return rc;
            break;
        }

        uint8_t raw[RUGA_FRAME_HEADER_SIZE];
        if (ruga_io_pread_exact(&a->io, pos, raw, sizeof raw) != RUGA_OK) {
            ruga_scan_event ev;
            memset(&ev, 0, sizeof ev);
            ev.kind = RUGA_SCAN_TAIL;
            ev.offset = pos; ev.end = a->io.size;
            cb(ctx, &ev);
            return RUGA_ERR_IO;
        }
        ruga_frame_info fi;
        int magic_ok = 0;
        ruga_frame_decode(raw, &fi, &magic_ok);
        fi.offset = pos;
        fi.hdr_offset = pos + RUGA_FRAME_HEADER_SIZE;
        fi.payload_offset = fi.hdr_offset + fi.hdr_len;
        uint64_t frame_bytes = (uint64_t)RUGA_FRAME_HEADER_SIZE + fi.hdr_len
                             + fi.payload_len;
        fi.frame_bytes = frame_bytes;
        fi.declared_end = pos + frame_bytes;

        if (!magic_ok) {
            uint64_t cand = resync(a, pos);
            ruga_scan_event ev;
            memset(&ev, 0, sizeof ev);
            ev.kind = RUGA_SCAN_GAP;
            ev.offset = pos;
            ev.resync_offset = cand == UINT64_MAX ? a->io.size : cand;
            ev.end = ev.resync_offset;
            int rc = cb(ctx, &ev);
            if (rc) return rc;
            if (cand == UINT64_MAX) break;
            pos = cand;
            continue;
        }

        if (fi.declared_end > a->io.size) {
            /* 帧头齐全、声明范围超出 EOF：尝试把已落盘的头体读出来用于诊断 */
            uint8_t *hdr = NULL;
            int meta_ok = 0;
            if (fi.hdr_len && fi.hdr_offset + fi.hdr_len <= a->io.size) {
                hdr = (uint8_t *)ruga_xmalloc(fi.hdr_len);
                if (ruga_io_pread_exact(&a->io, fi.hdr_offset, hdr, fi.hdr_len) == RUGA_OK) {
                    meta_ok = (ruga_frame_meta_crc(raw, hdr, fi.hdr_len) == fi.meta_crc);
                }
            } else if (fi.hdr_len == 0) {
                meta_ok = (ruga_frame_meta_crc(raw, NULL, 0) == fi.meta_crc);
            }
            ruga_scan_event ev;
            memset(&ev, 0, sizeof ev);
            ev.kind = RUGA_SCAN_TRUNC;
            ev.offset = pos;
            ev.end = a->io.size;
            ev.frame = &fi;
            ev.hdr = hdr;
            ev.hdr_len = fi.hdr_len;
            ev.meta_crc_ok = meta_ok;
            ev.payload_present = 0;
            int rc = cb(ctx, &ev);
            free(hdr);
            if (rc) return rc;
            break; /* 截断点之后无法可靠定界 */
        }

        /* 完整帧：读头体并校验元数据 CRC */
        uint8_t *hdr = (uint8_t *)ruga_xmalloc(fi.hdr_len ? fi.hdr_len : 1);
        ruga_status st = ruga_io_pread_exact(&a->io, fi.hdr_offset, hdr, fi.hdr_len);
        if (st != RUGA_OK) { free(hdr); return (int)st; }
        int meta_ok = (ruga_frame_meta_crc(raw, hdr, fi.hdr_len) == fi.meta_crc);

        uint32_t actual_crc = 0;
        int payload_ok = 0;
        if (verify_payload_crc && fi.payload_len) {
            uint32_t running = 0xffffffffu;
            uint32_t pay_remaining = fi.payload_len;
            uint64_t ppos = fi.payload_offset;
            uint8_t blk[RUGA_BLOCK_SIZE];
            int ioerr = 0;
            while (pay_remaining) {
                uint32_t want = pay_remaining < RUGA_BLOCK_SIZE ? pay_remaining
                                                               : RUGA_BLOCK_SIZE;
                if (ruga_io_pread_exact(&a->io, ppos, blk, want) != RUGA_OK) {
                    ioerr = 1; break;
                }
                running = ruga_crc32_stream(running, blk, want);
                ppos += want; pay_remaining -= want;
            }
            if (!ioerr) {
                actual_crc = running ^ 0xffffffffu;
                payload_ok = (actual_crc == fi.payload_crc);
            }
        } else if (verify_payload_crc && fi.payload_len == 0) {
            actual_crc = 0;
            payload_ok = (fi.payload_crc == 0);
        }

        ruga_scan_event ev;
        memset(&ev, 0, sizeof ev);
        ev.kind = RUGA_SCAN_RECORD;
        ev.offset = pos;
        ev.end = fi.declared_end;
        ev.frame = &fi;
        ev.hdr = hdr;
        ev.hdr_len = fi.hdr_len;
        ev.meta_crc_ok = meta_ok;
        ev.payload_present = 1;
        ev.payload_crc_actual = actual_crc;
        ev.payload_crc_ok = payload_ok;
        int rc = cb(ctx, &ev);
        free(hdr);
        if (rc) return rc;
        pos = fi.declared_end;
    }
    return RUGA_OK;
}

/* ---------------- 定位：索引优先，扫描兜底 ---------------- */

struct locate_ctx {
    uint64_t id;
    ruga_frame_info *fi;
    int found;
};
static int locate_cb(void *ctx, const ruga_scan_event *ev) {
    struct locate_ctx *c = (struct locate_ctx *)ctx;
    if (ev->kind == RUGA_SCAN_RECORD && ev->frame->rec_id == c->id) {
        *c->fi = *ev->frame;
        c->found = 1;
        return 1;
    }
    if (ev->kind == RUGA_SCAN_TRUNC && ev->frame->rec_id == c->id) {
        *c->fi = *ev->frame;
        c->found = 1;
        return 1;
    }
    return 0;
}

ruga_status ruga_scan_locate(ruga_archive *a, uint64_t rec_id,
                             ruga_frame_info *fi, uint8_t **hdr_out,
                             size_t *hdr_len_out) {
    (void)hdr_out; (void)hdr_len_out;
    struct locate_ctx c = { rec_id, fi, 0 };
    int rc = ruga_scan(a, 0, locate_cb, &c);
    if (rc == 1 && c.found) return RUGA_OK;
    if (rc < 0) return RUGA_ERR_IO;
    return RUGA_ERR_REF;
}

ruga_status ruga_locate(ruga_archive *a, uint64_t rec_id, ruga_frame_info *fi) {
    ruga_index_reader ir;
    ruga_index_reader_init(&ir, a);
    ruga_status st = ruga_index_reader_open(&ir);
    if (st == RUGA_OK) {
        ruga_index_entry e;
        if (ruga_index_find_entry(&ir, rec_id, &e)) {
            memset(fi, 0, sizeof(*fi));
            fi->offset = e.offset;
            fi->hdr_len = (uint16_t)(e.frame_bytes - RUGA_FRAME_HEADER_SIZE - e.payload_len);
            fi->payload_len = e.payload_len;
            fi->hdr_offset = e.offset + RUGA_FRAME_HEADER_SIZE;
            fi->payload_offset = fi->hdr_offset + fi->hdr_len;
            fi->frame_bytes = e.frame_bytes;
            fi->declared_end = e.offset + e.frame_bytes;
            fi->type = (uint8_t)e.rec_type;
            fi->meta_crc = e.meta_crc;
            fi->payload_crc = e.payload_crc;
            fi->rec_id = e.rec_id;
            ruga_index_reader_free(&ir);
            return RUGA_OK;
        }
    }
    ruga_index_reader_free(&ir);
    /* 索引缺失/损坏/未收录：物理扫描 */
    return ruga_scan_locate(a, rec_id, fi, NULL, NULL);
}
