/*
 * pack.c — 离线往返打包 / 损坏档抢救
 *
 * 经由物理扫描逐帧处理：CRC/元数据合格的记录按原帧字节流复制到新档并
 * 重建索引；损坏、截断、CRC 不符的记录跳过并给出字节范围诊断。
 * 全程 64KiB 块缓冲，内存与档大小无关。
 */
#include "ruga_internal.h"

typedef struct {
    ruga_archive *src;
    ruga_io       *dst;
    ruga_pack_result *res;
    ruga_index_entry *entries;
    size_t nent, cap;
    uint64_t out_pos;
} PackCtx;

static int pack_scan_cb(void *ctxv, const ruga_scan_event *ev) {
    PackCtx *pc = (PackCtx *)ctxv;
    ruga_pack_result *res = pc->res;

    if (ev->kind == RUGA_SCAN_GAP) {
        ruga_diag_add(&res->diags, RUGA_DIAG_FRAME_BAD_MAGIC,
                      ev->offset, ev->end, 0, ev->resync_offset, 0, 0);
        res->records_skipped++;
        return 0;
    }
    if (ev->kind == RUGA_SCAN_TAIL) {
        ruga_diag_add(&res->diags, RUGA_DIAG_FRAME_HEADER_SHORT,
                      ev->offset, ev->end, 0, ev->end - ev->offset, 0, 0);
        res->records_skipped++;
        return 0;
    }
    if (ev->kind == RUGA_SCAN_TRUNC) {
        ruga_diag_add(&res->diags, RUGA_DIAG_FRAME_TRUNCATED,
                      ev->offset, ev->end, ev->frame->rec_id,
                      ev->frame->declared_end, ev->frame->payload_len,
                      ev->end >= ev->frame->payload_offset
                          ? ev->end - ev->frame->payload_offset : 0);
        res->records_skipped++;
        return 0;
    }

    const ruga_frame_info *fi = ev->frame;
    /* 源档的索引是目录而非数据记录：不复制（输出档会重建新索引） */
    if (fi->type == RUGA_REC_INDEX) return 0;
    if (!ev->meta_crc_ok) {
        ruga_diag_add(&res->diags, RUGA_DIAG_FRAME_META_CRC,
                      fi->offset, fi->declared_end, fi->rec_id, 0, 0, 0);
        res->records_skipped++;
        return 0;
    }
    if (ev->payload_present && !ev->payload_crc_ok) {
        ruga_diag_add(&res->diags, RUGA_DIAG_FRAME_PAYLOAD_CRC,
                      fi->offset, fi->declared_end, fi->rec_id,
                      ev->payload_crc_actual, fi->payload_crc, 0);
        res->records_skipped++;
        return 0;
    }

    /* 原样复制：32 字节帧头（从源重读）+ 头体（扫描事件持有）+ 载荷分块 */
    uint8_t raw[RUGA_FRAME_HEADER_SIZE];
    if (ruga_pread(pc->src, fi->offset, raw, sizeof raw) != RUGA_OK) {
        ruga_diag_add(&res->diags, RUGA_DIAG_IO_ERROR, fi->offset, fi->declared_end,
                      fi->rec_id, 0, 0, 0);
        res->records_skipped++;
        return 0;
    }
    uint64_t record_out_off = pc->out_pos;
    if (ruga_io_write_all(pc->dst, raw, sizeof raw) != RUGA_OK ||
        (ev->hdr_len &&
         ruga_io_write_all(pc->dst, ev->hdr, ev->hdr_len) != RUGA_OK)) {
        return RUGA_ERR_IO;
    }
    uint8_t blk[RUGA_BLOCK_SIZE];
    uint32_t remaining = fi->payload_len;
    uint64_t ppos = fi->payload_offset;
    while (remaining) {
        uint32_t want = remaining < RUGA_BLOCK_SIZE ? remaining : RUGA_BLOCK_SIZE;
        if (ruga_pread(pc->src, ppos, blk, want) != RUGA_OK) {
            ruga_diag_add(&res->diags, RUGA_DIAG_FRAME_TRUNCATED,
                          fi->offset, fi->declared_end, fi->rec_id,
                          fi->declared_end, fi->payload_len, 0);
            res->records_skipped++;
            /* 回滚本记录已写字节 */
            (void)ruga_io_truncate(pc->dst, record_out_off);
            pc->out_pos = record_out_off;
            return 0;
        }
        if (ruga_io_write_all(pc->dst, blk, want) != RUGA_OK) return RUGA_ERR_IO;
        ppos += want;
        remaining -= want;
    }

    if (pc->nent == pc->cap) {
        pc->cap = pc->cap ? pc->cap * 2 : 64;
        pc->entries = (ruga_index_entry *)ruga_xrealloc(
            pc->entries, pc->cap * sizeof(*pc->entries));
    }
    ruga_index_entry *e = &pc->entries[pc->nent++];
    e->rec_id = fi->rec_id;
    e->offset = record_out_off;
    e->frame_bytes = fi->frame_bytes;
    e->rec_type = fi->type;
    e->payload_len = fi->payload_len;
    e->payload_crc = fi->payload_crc;
    e->meta_crc = fi->meta_crc;

    pc->out_pos += fi->frame_bytes;
    res->records_copied++;
    return 0;
}

static ruga_status write_pack_index(ruga_io *dst, uint64_t archive_id,
                                    uint64_t created,
                                    const ruga_index_entry *es, size_t n,
                                    uint64_t *index_off_out) {
    uint32_t plen = (uint32_t)(n * RUGA_INDEX_ENTRY_SIZE);
    uint8_t *payload = (uint8_t *)ruga_xmalloc(plen ? plen : 1);
    for (size_t i = 0; i < n; ++i) {
        uint8_t *p = payload + i * RUGA_INDEX_ENTRY_SIZE;
        ruga_put_u64le(p + 0, es[i].rec_id);
        ruga_put_u64le(p + 8, es[i].offset);
        ruga_put_u64le(p + 16, es[i].frame_bytes);
        ruga_put_u32le(p + 24, es[i].rec_type);
        ruga_put_u32le(p + 28, es[i].payload_len);
        ruga_put_u32le(p + 32, es[i].payload_crc);
        ruga_put_u32le(p + 36, es[i].meta_crc);
    }
    uint32_t pcrc = ruga_crc32(payload, plen);

    uint8_t ihdr[RUGA_INDEX_HDR_FIXED];
    memset(ihdr, 0, sizeof ihdr);
    ruga_put_u32le(ihdr + 0, 1);
    ruga_put_u32le(ihdr + 4, (uint32_t)n);

    uint64_t index_off = dst->size; /* 顺序写后 size 已随 write 更新 */
    *index_off_out = index_off;

    ruga_frame_info fi;
    memset(&fi, 0, sizeof fi);
    fi.type = RUGA_REC_INDEX;
    fi.hdr_len = RUGA_INDEX_HDR_FIXED;
    fi.payload_len = plen;
    fi.payload_crc = pcrc;
    fi.rec_id = 0x5255474100000007ULL;
    uint8_t raw[RUGA_FRAME_HEADER_SIZE];
    ruga_frame_encode(&fi, raw);
    fi.meta_crc = ruga_frame_meta_crc(raw, ihdr, sizeof ihdr);
    ruga_frame_encode(&fi, raw);

    ruga_status st = ruga_io_write_all(dst, raw, sizeof raw);
    if (st == RUGA_OK) st = ruga_io_write_all(dst, ihdr, sizeof ihdr);
    if (st == RUGA_OK && plen) st = ruga_io_write_all(dst, payload, plen);
    free(payload);
    if (st != RUGA_OK) return st;

    /* 回填档头 */
    uint8_t h[RUGA_FILE_HEADER_SIZE];
    memset(h, 0, sizeof h);
    memcpy(h, RUGA_MAGIC, 8);
    ruga_put_u16le(h + 8, RUGA_VERSION_MAJOR);
    ruga_put_u16le(h + 10, RUGA_VERSION_MINOR);
    ruga_put_u32le(h + 12, RUGA_FILE_HEADER_SIZE);
    ruga_put_u64le(h + 24, index_off);
    ruga_put_u64le(h + 32,
                   (uint64_t)RUGA_FRAME_HEADER_SIZE + RUGA_INDEX_HDR_FIXED + plen);
    ruga_put_u64le(h + 40, archive_id);
    ruga_put_u64le(h + 48, created);
    ruga_put_u32le(h + 56, ruga_crc32(h, 56));
    return ruga_io_pwrite_all(dst, 0, h, sizeof h);
}

void ruga_pack_result_free(ruga_pack_result *res) {
    if (!res) return;
    ruga_diag_list_free(&res->diags);
    memset(res, 0, sizeof(*res));
}

ruga_status ruga_pack(const char *in_path, const char *out_path,
                      ruga_pack_result *res) {
    if (!in_path || !out_path || !res) return RUGA_ERR_ARG;
    ruga_diag_list_init(&res->diags);
    res->records_copied = res->records_skipped = 0;
    res->bytes_out = 0;

    ruga_archive *src = NULL;
    char err[256];
    ruga_status st = ruga_open(in_path, &src, err, sizeof err);
    if (st != RUGA_OK) {
        ruga_diag_add(&res->diags, RUGA_DIAG_FILE_HEADER_MAGIC, 0,
                      RUGA_FILE_HEADER_SIZE, 0, 0, 0, 0);
        return st;
    }

    ruga_io dst;
    st = ruga_io_open_write(out_path, &dst, err, sizeof err);
    if (st != RUGA_OK) { ruga_close(src); return st; }

    /* 占位档头 */
    uint8_t h0[RUGA_FILE_HEADER_SIZE];
    memset(h0, 0, sizeof h0);
    memcpy(h0, RUGA_MAGIC, 8);
    ruga_put_u16le(h0 + 8, RUGA_VERSION_MAJOR);
    ruga_put_u16le(h0 + 10, RUGA_VERSION_MINOR);
    ruga_put_u32le(h0 + 12, RUGA_FILE_HEADER_SIZE);
    ruga_put_u64le(h0 + 40, ruga_archive_id(src));
    ruga_put_u64le(h0 + 48, ruga_archive_created(src));
    ruga_put_u32le(h0 + 56, ruga_crc32(h0, 56));
    st = ruga_io_write_all(&dst, h0, sizeof h0);

    PackCtx pc;
    memset(&pc, 0, sizeof pc);
    pc.src = src; pc.dst = &dst; pc.res = res;
    pc.out_pos = RUGA_FILE_HEADER_SIZE;

    if (st == RUGA_OK)
        st = (ruga_status)ruga_scan(src, 1, pack_scan_cb, &pc);

    uint64_t index_off = 0;
    if (st == RUGA_OK)
        st = write_pack_index(&dst, ruga_archive_id(src),
                              ruga_archive_created(src),
                              pc.entries, pc.nent, &index_off);

    res->bytes_out = dst.size;
    free(pc.entries);
    ruga_io_close(&dst);
    ruga_close(src);
    return st;
}
