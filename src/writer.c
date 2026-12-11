/*
 * writer.c — RUGA v1 流式写档器
 *
 * 设计要点：
 *  - 记录帧先写占位 CRC，载荷流式写入（CRC 边写边算），结束时回填
 *    payload_crc 与 meta_crc（meta_crc 覆盖含最终 payload_crc 的帧头）；
 *  - 索引条目只保留 40 字节紧凑元数据；像素/载荷从不整体驻留；
 *  - close 时追加 INDEX 记录并回填 64 字节档头的索引指针与档头 CRC。
 */
#include "ruga_internal.h"

struct ruga_writer {
    ruga_io io;
    uint64_t archive_id;
    uint64_t created_unix;
    uint64_t cur;
    ruga_index_entry *idx;
    size_t nidx, cap;
    int closed;
};

struct ruga_record_writer {
    ruga_writer *w;
    uint64_t frame_off;
    uint8_t  type;
    uint64_t rec_id;
    uint32_t hdr_len;
    uint8_t *hdr;
    uint32_t payload_len;
    uint32_t written;
    uint32_t crc_running;
};

static ruga_status write_file_header_placeholder(ruga_writer *w) {
    uint8_t h[RUGA_FILE_HEADER_SIZE];
    memset(h, 0, sizeof h);
    memcpy(h, RUGA_MAGIC, 8);
    ruga_put_u16le(h + 8, RUGA_VERSION_MAJOR);
    ruga_put_u16le(h + 10, RUGA_VERSION_MINOR);
    ruga_put_u32le(h + 12, RUGA_FILE_HEADER_SIZE);
    ruga_put_u32le(h + 16, 0); /* flags */
    ruga_put_u64le(h + 24, 0); /* index_offset 占位 */
    ruga_put_u64le(h + 32, 0); /* index_frame_bytes */
    ruga_put_u64le(h + 40, w->archive_id);
    ruga_put_u64le(h + 48, w->created_unix);
    ruga_put_u32le(h + 56, ruga_crc32(h, 56));
    return ruga_io_write_all(&w->io, h, sizeof h);
}

ruga_status ruga_writer_create(const char *path, uint64_t archive_id,
                              uint64_t created_unix, ruga_writer **w_out,
                              char *err, size_t errlen) {
    if (!path || !w_out) return RUGA_ERR_ARG;
    ruga_writer *w = (ruga_writer *)ruga_xcalloc(1, sizeof(*w));
    ruga_status st = ruga_io_open_write(path, &w->io, err, errlen);
    if (st != RUGA_OK) { free(w); return st; }
    w->archive_id = archive_id;
    w->created_unix = created_unix;
    w->cur = RUGA_FILE_HEADER_SIZE;
    st = write_file_header_placeholder(w);
    if (st != RUGA_OK) {
        if (err && errlen) snprintf(err, errlen, "写档头失败: %s", strerror(errno));
        ruga_io_close(&w->io); free(w);
        return st;
    }
    *w_out = w;
    return RUGA_OK;
}

uint32_t ruga_writer_payload_crc(ruga_writer *w, uint64_t rec_id) {
    for (size_t i = 0; i < w->nidx; ++i)
        if (w->idx[i].rec_id == rec_id) return w->idx[i].payload_crc;
    return 0;
}

static int index_push(ruga_writer *w, const ruga_index_entry *e) {
    if (w->nidx == w->cap) {
        size_t nc = w->cap ? w->cap * 2 : 64;
        w->idx = (ruga_index_entry *)ruga_xrealloc(w->idx, nc * sizeof(*w->idx));
        w->cap = nc;
    }
    w->idx[w->nidx++] = *e;
    return RUGA_OK;
}

ruga_status ruga_writer_begin(ruga_writer *w, uint8_t rec_type, uint64_t rec_id,
                              const uint8_t *hdr, uint32_t hdr_len,
                              uint32_t payload_len, ruga_record_writer **rw_out) {
    if (!w || w->closed || !rw_out || (hdr_len && !hdr) || hdr_len > UINT16_MAX)
        return RUGA_ERR_ARG;
    ruga_record_writer *rw = (ruga_record_writer *)ruga_xcalloc(1, sizeof(*rw));
    rw->w = w;
    rw->frame_off = w->cur;
    rw->type = rec_type;
    rw->rec_id = rec_id;
    rw->hdr_len = hdr_len;
    rw->payload_len = payload_len;
    rw->crc_running = 0xffffffffu;
    if (hdr_len) {
        rw->hdr = (uint8_t *)ruga_xmalloc(hdr_len);
        memcpy(rw->hdr, hdr, hdr_len);
    }

    ruga_frame_info fi;
    memset(&fi, 0, sizeof fi);
    fi.type = rec_type;
    fi.hdr_len = (uint16_t)hdr_len;
    fi.payload_len = payload_len;
    fi.rec_id = rec_id;
    uint8_t raw[RUGA_FRAME_HEADER_SIZE];
    ruga_frame_encode(&fi, raw); /* CRC 字段暂为 0 */

    ruga_status st = ruga_io_write_all(&w->io, raw, sizeof raw);
    if (st == RUGA_OK && hdr_len) st = ruga_io_write_all(&w->io, rw->hdr, hdr_len);
    if (st != RUGA_OK) {
        free(rw->hdr); free(rw);
        return RUGA_ERR_IO;
    }
    w->cur += RUGA_FRAME_HEADER_SIZE + hdr_len;
    *rw_out = rw;
    return RUGA_OK;
}

ruga_status ruga_record_payload(ruga_record_writer *rw, const void *buf, size_t n) {
    if (!rw || !buf || n == 0) {
        if (rw && n == 0) return RUGA_OK;
        return RUGA_ERR_ARG;
    }
    if ((uint64_t)rw->written + n > rw->payload_len) return RUGA_ERR_RANGE;
    rw->crc_running = ruga_crc32_stream(rw->crc_running, buf, n);
    rw->written += (uint32_t)n;
    ruga_status st = ruga_io_write_all(&rw->w->io, buf, n);
    if (st == RUGA_OK) rw->w->cur += n;
    return st;
}

ruga_status ruga_writer_end(ruga_record_writer *rw) {
    if (!rw) return RUGA_ERR_ARG;
    ruga_writer *w = rw->w;
    if (rw->written != rw->payload_len) {
        free(rw->hdr); free(rw);
        return RUGA_ERR_TRUNC;
    }
    uint32_t payload_crc = rw->crc_running ^ 0xffffffffu;

    ruga_frame_info fi;
    memset(&fi, 0, sizeof fi);
    fi.type = rw->type;
    fi.hdr_len = (uint16_t)rw->hdr_len;
    fi.payload_len = rw->payload_len;
    fi.payload_crc = payload_crc;
    fi.rec_id = rw->rec_id;

    uint8_t raw[RUGA_FRAME_HEADER_SIZE];
    ruga_frame_encode(&fi, raw);                 /* meta_crc=0 */
    fi.meta_crc = ruga_frame_meta_crc(raw, rw->hdr, rw->hdr_len);
    ruga_frame_encode(&fi, raw);                 /* 回填两个 CRC */
    ruga_status st = ruga_io_pwrite_all(&w->io, rw->frame_off, raw, sizeof raw);
    if (st == RUGA_OK) {
        ruga_index_entry e;
        memset(&e, 0, sizeof e);
        e.rec_id = rw->rec_id;
        e.offset = rw->frame_off;
        e.frame_bytes = (uint64_t)RUGA_FRAME_HEADER_SIZE + rw->hdr_len
                      + rw->payload_len;
        e.rec_type = rw->type;
        e.payload_len = rw->payload_len;
        e.payload_crc = payload_crc;
        e.meta_crc = fi.meta_crc;
        index_push(w, &e);
    }
    free(rw->hdr);
    free(rw);
    return st;
}

ruga_status ruga_writer_put_simple(ruga_writer *w, uint8_t type, uint64_t id,
                                   const ruga_tlv_list *tlvs,
                                   const uint8_t *fixed, uint32_t fixed_len) {
    if (!w) return RUGA_ERR_ARG;
    uint8_t *tlv = NULL;
    uint32_t tlv_len = 0;
    if (tlvs && tlvs->count) {
        ruga_status st = ruga_tlv_encode_list(tlvs, &tlv, &tlv_len);
        if (st != RUGA_OK) return st;
    }
    uint64_t hlen64 = (uint64_t)fixed_len + tlv_len;
    if (hlen64 > UINT16_MAX) { free(tlv); return RUGA_ERR_ARG; }
    uint32_t hlen = (uint32_t)hlen64;
    uint8_t *hdr = (uint8_t *)ruga_xmalloc(hlen ? hlen : 1);
    if (fixed_len) memcpy(hdr, fixed, fixed_len);
    if (tlv_len) memcpy(hdr + fixed_len, tlv, tlv_len);
    free(tlv);

    ruga_record_writer *rw = NULL;
    ruga_status st = ruga_writer_begin(w, type, id, hdr, hlen, 0, &rw);
    free(hdr);
    if (st != RUGA_OK) return st;
    return ruga_writer_end(rw);
}

ruga_status ruga_writer_put_base_mem(ruga_writer *w, const ruga_rec *r,
                                      const uint8_t *pixels, uint32_t pixels_len) {
    if (!w || !r || !pixels) return RUGA_ERR_ARG;
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    ruga_status st = ruga_encode_header(r, &hdr, &hlen);
    if (st != RUGA_OK) return st;
    ruga_record_writer *rw = NULL;
    st = ruga_writer_begin(w, RUGA_REC_BASE, r->rec_id, hdr, hlen, pixels_len, &rw);
    free(hdr);
    if (st != RUGA_OK) return st;
    st = ruga_record_payload(rw, pixels, pixels_len);
    if (st == RUGA_OK) st = ruga_writer_end(rw);
    else { /* 异常路径也要释放 rw */ ruga_writer_end(rw); }
    return st;
}

ruga_status ruga_writer_put_patch_mem(ruga_writer *w, const ruga_rec *r,
                                      const uint8_t *pixels, uint32_t pixels_len) {
    if (!w || !r || !pixels) return RUGA_ERR_ARG;
    uint8_t *hdr = NULL; uint32_t hlen = 0;
    ruga_status st = ruga_encode_header(r, &hdr, &hlen);
    if (st != RUGA_OK) return st;
    ruga_record_writer *rw = NULL;
    st = ruga_writer_begin(w, RUGA_REC_PATCH, r->rec_id, hdr, hlen, pixels_len, &rw);
    free(hdr);
    if (st != RUGA_OK) return st;
    st = ruga_record_payload(rw, pixels, pixels_len);
    if (st == RUGA_OK) st = ruga_writer_end(rw);
    else { ruga_writer_end(rw); }
    return st;
}

void ruga_writer_abort(ruga_writer *w) {
    if (!w) return;
    free(w->idx);
    ruga_io_close(&w->io);
    free(w);
}

/* 追加 INDEX 记录并回填档头，然后关闭 */
void ruga_writer_close(ruga_writer *w) {
    if (!w) return;
    if (!w->closed) {
        w->closed = 1;

        uint32_t count = (uint32_t)w->nidx;
        uint32_t idx_payload_len = count * RUGA_INDEX_ENTRY_SIZE;
        uint8_t *payload = (uint8_t *)ruga_xmalloc(idx_payload_len ? idx_payload_len : 1);
        for (size_t i = 0; i < w->nidx; ++i) {
            uint8_t *p = payload + (size_t)i * RUGA_INDEX_ENTRY_SIZE;
            const ruga_index_entry *e = &w->idx[i];
            ruga_put_u64le(p + 0, e->rec_id);
            ruga_put_u64le(p + 8, e->offset);
            ruga_put_u64le(p + 16, e->frame_bytes);
            ruga_put_u32le(p + 24, e->rec_type);
            ruga_put_u32le(p + 28, e->payload_len);
            ruga_put_u32le(p + 32, e->payload_crc);
            ruga_put_u32le(p + 36, e->meta_crc);
        }
        uint32_t payload_crc = ruga_crc32(payload, idx_payload_len);

        uint8_t ihdr[RUGA_INDEX_HDR_FIXED];
        ruga_put_u32le(ihdr + 0, 1);
        ruga_put_u32le(ihdr + 4, count);
        /* [8..16) 保留零 */

        uint64_t index_off = w->cur;
        ruga_frame_info fi;
        memset(&fi, 0, sizeof fi);
        fi.type = RUGA_REC_INDEX;
        fi.hdr_len = RUGA_INDEX_HDR_FIXED;
        fi.payload_len = idx_payload_len;
        fi.payload_crc = payload_crc;
        fi.rec_id = 0x5255474100000007ULL; /* "RUGA" + INDEX 类型 */
        uint8_t raw[RUGA_FRAME_HEADER_SIZE];
        ruga_frame_encode(&fi, raw);
        fi.meta_crc = ruga_frame_meta_crc(raw, ihdr, sizeof ihdr);
        ruga_frame_encode(&fi, raw);

        /* 写出索引帧（直接顺序写，不进索引自身条目） */
        (void)ruga_io_write_all(&w->io, raw, sizeof raw);
        (void)ruga_io_write_all(&w->io, ihdr, sizeof ihdr);
        if (idx_payload_len) (void)ruga_io_write_all(&w->io, payload, idx_payload_len);
        free(payload);
        w->cur += RUGA_FRAME_HEADER_SIZE + RUGA_INDEX_HDR_FIXED + idx_payload_len;

        /* 回填档头 */
        uint8_t h[RUGA_FILE_HEADER_SIZE];
        memset(h, 0, sizeof h);
        memcpy(h, RUGA_MAGIC, 8);
        ruga_put_u16le(h + 8, RUGA_VERSION_MAJOR);
        ruga_put_u16le(h + 10, RUGA_VERSION_MINOR);
        ruga_put_u32le(h + 12, RUGA_FILE_HEADER_SIZE);
        ruga_put_u64le(h + 24, index_off);
        ruga_put_u64le(h + 32,
                       (uint64_t)RUGA_FRAME_HEADER_SIZE + RUGA_INDEX_HDR_FIXED
                       + idx_payload_len);
        ruga_put_u64le(h + 40, w->archive_id);
        ruga_put_u64le(h + 48, w->created_unix);
        ruga_put_u32le(h + 56, ruga_crc32(h, 56));
        (void)ruga_io_pwrite_all(&w->io, 0, h, sizeof h);
        (void)ruga_io_fsync(&w->io);
    }
    free(w->idx);
    ruga_io_close(&w->io);
    free(w);
}
