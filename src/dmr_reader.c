/*
 * dmr_reader.c — 流式帧读取器。
 *
 * 设计要点:
 *  - 同一套分帧状态机跑在抽象字节源上 (文件/内存/自定义小块源),
 *    因此逐字节喂入、任意切分、尾部截断走的是同一条代码路径。
 *  - 每个 dmr_reader_t 实例独占全部解析状态; 精度只存在于当前记录里,
 *    解析器不保存任何"当前精度"。
 *  - 坏帧/截断产出 DIAGNOSTIC 事件并尽量继续; 已交付记录不受影响。
 */
#include "dmr_internal.h"

#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

struct dmr_reader {
    dmr_br_t        br;
    char            source_label[DMR_SOURCE_LABEL_MAX];
    uint32_t        source_id;
    uint32_t        segment;
    dmr_archive_info_t info;
    int             have_header;
    uint8_t         *payload;
    size_t          payload_cap;
    int             terminated; /* 已发出尾部终结诊断, 后续直接 EOF */
    int             fatal;
    char            err[256];
    int             fd;         /* open_file 拥有的描述符, -1 表示无 */
    int             owns_fd;
    dmr_memory_source_t mem_ctx; /* open_memory 的上下文 */
};

static void reader_set_err(dmr_reader_t *r, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(r->err, sizeof r->err, fmt, ap);
    va_end(ap);
    r->fatal = 1;
}

const char *dmr_reader_error(dmr_reader_t *r)
{
    return r ? r->err : "null reader";
}

dmr_reader_t *dmr_reader_open_source(dmr_byte_source_t source,
                                     const char *source_label,
                                     uint32_t source_id)
{
    dmr_reader_t *r = (dmr_reader_t *)calloc(1, sizeof(*r));
    if (!r)
        return NULL;
    dmr_br_init(&r->br, source);
    r->source_id = source_id;
    if (source_label) {
        strncpy(r->source_label, source_label, sizeof r->source_label - 1);
        r->source_label[sizeof r->source_label - 1] = '\0';
    }
    return r;
}

dmr_reader_t *dmr_reader_open_file(const char *path, const char *source_label)
{
    if (!path)
        return NULL;
    int fd = open(path, O_RDONLY);
    if (fd < 0)
        return NULL;
    dmr_reader_t *r = (dmr_reader_t *)calloc(1, sizeof(*r));
    if (!r) {
        close(fd);
        return NULL;
    }
    r->fd = fd;
    r->owns_fd = 1;
    dmr_byte_source_t src;
    src.ctx = &r->fd;
    src.read = dmr_fd_source_read;
    dmr_br_init(&r->br, src);
    if (source_label) {
        strncpy(r->source_label, source_label, sizeof r->source_label - 1);
        r->source_label[sizeof r->source_label - 1] = '\0';
    } else {
        strncpy(r->source_label, path, sizeof r->source_label - 1);
        r->source_label[sizeof r->source_label - 1] = '\0';
    }
    return r;
}

dmr_reader_t *dmr_reader_open_memory(const uint8_t *data, size_t len,
                                     const char *source_label)
{
    dmr_reader_t *r = (dmr_reader_t *)calloc(1, sizeof(*r));
    if (!r)
        return NULL;
    r->mem_ctx.data = data;
    r->mem_ctx.len = len;
    r->mem_ctx.pos = 0;
    dmr_byte_source_t src = dmr_memory_source_init(&r->mem_ctx);
    dmr_br_init(&r->br, src);
    if (source_label) {
        strncpy(r->source_label, source_label, sizeof r->source_label - 1);
        r->source_label[sizeof r->source_label - 1] = '\0';
    }
    return r;
}

void dmr_reader_close(dmr_reader_t *r)
{
    if (!r)
        return;
    if (r->owns_fd && r->fd >= 0)
        close(r->fd);
    free(r->payload);
    free(r);
}

/* 在已消费的 4 字节窗口 (起于 window_start) 之后逐字节扫描下一个魔数。
 * 成功时把找到的 4 字节魔数退回缓冲, *found_off 为魔数绝对偏移。 */
static int scan_for_magic_window(dmr_br_t *br, uint8_t w[4],
                                 uint64_t window_start, uint64_t *found_off)
{
    if (memcmp(w, DMR_MAGIC_BYTES, 4) == 0) {
        *found_off = window_start;
        dmr_br_unread4(br, w);
        return DMR_OK;
    }
    for (;;) {
        uint8_t b;
        if (dmr_br_read(br, &b, 1) != 1)
            return DMR_EOF;
        memmove(w, w + 1, 3);
        w[3] = b;
        uint64_t now = dmr_br_tell(br);
        if (memcmp(w, DMR_MAGIC_BYTES, 4) == 0) {
            *found_off = now - 4;
            dmr_br_unread4(br, w);
            return DMR_OK;
        }
    }
}

static int scan_for_magic_at_payload(dmr_br_t *br, uint64_t *found_off)
{
    uint8_t w[4];
    uint64_t start = dmr_br_tell(br);
    size_t got = dmr_br_read(br, w, 4);
    if (got < 4)
        return DMR_EOF;
    return scan_for_magic_window(br, w, start, found_off);
}

static void emit_diag(dmr_reader_t *r, dmr_event_t *ev, int code,
                      uint64_t offset, uint64_t resume, uint16_t frame_type,
                      const char *fmt, ...)
{
    ev->kind = DMR_EV_DIAGNOSTIC;
    ev->frame_type = frame_type;
    dmr_diagnostic_t *d = &ev->diag;
    d->code = code;
    d->offset = offset;
    d->resume_offset = resume;
    d->segment = r->segment;
    d->frame_type = frame_type;
    strncpy(d->source, r->source_label, sizeof d->source - 1);
    d->source[sizeof d->source - 1] = '\0';
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(d->message, sizeof d->message, fmt, ap);
    va_end(ap);
    strncpy(ev->prov.source, r->source_label, sizeof ev->prov.source - 1);
    ev->prov.source[sizeof ev->prov.source - 1] = '\0';
    ev->prov.segment = r->segment;
}

static void fill_provenance(dmr_reader_t *r, dmr_event_t *ev,
                            uint64_t frame_off, uint16_t type,
                            uint16_t flags, uint32_t payload_len)
{
    dmr_provenance_t *p = &ev->prov;
    strncpy(p->source, r->source_label, sizeof p->source - 1);
    p->source[sizeof p->source - 1] = '\0';
    if (r->have_header) {
        strncpy(p->batch_id, r->info.batch_id, sizeof p->batch_id - 1);
        p->batch_id[sizeof p->batch_id - 1] = '\0';
    }
    p->source_id = r->source_id;
    p->segment = r->segment;
    p->frame_offset = frame_off;
    p->frame_length = 16u + (uint64_t)payload_len;
    p->payload_offset = frame_off + 12u;
    p->payload_length = payload_len;
    ev->frame_type = type;
    ev->frame_flags = flags;
}

int dmr_reader_next(dmr_reader_t *r, dmr_event_t *ev)
{
    if (!r || !ev)
        return DMR_ERR_USAGE;
    memset(ev, 0, sizeof(*ev));
    if (r->fatal)
        return DMR_ERR_IO;
    if (r->terminated)
        return DMR_EOF;

    /* ---------- 1. 帧魔数 / 同步 ---------- */
    uint64_t frame_off = dmr_br_tell(&r->br);
    uint8_t mg[4];
    size_t mgot = dmr_br_read(&r->br, mg, 4);
    if (r->br.io_err) {
        reader_set_err(r, "来源读取失败: %s", strerror(r->br.io_err));
        return DMR_ERR_IO;
    }
    if (mgot == 0)
        return DMR_EOF; /* 边界处干净 EOF */
    if (mgot < 4) {
        emit_diag(r, ev, DMR_ERR_TRUNCATED, frame_off, DMR_OFFSET_UNKNOWN,
                  0xFFFFu, "输入尾部帧标记不完整 (%u/4 字节)", (unsigned)mgot);
        r->terminated = 1;
        return DMR_OK;
    }
    if (memcmp(mg, DMR_MAGIC_BYTES, 4) != 0) {
        uint64_t resume = DMR_OFFSET_UNKNOWN;
        int rc = scan_for_magic_window(&r->br, mg, frame_off, &resume);
        if (rc == DMR_OK) {
            emit_diag(r, ev, DMR_ERR_BAD_MAGIC, frame_off, resume, 0xFFFFu,
                      "偏移 %llu 处缺少帧标记, 已在 %llu 重新同步",
                      (unsigned long long)frame_off,
                      (unsigned long long)resume);
            return DMR_OK; /* 魔数已退回, 下次调用正常解析候选帧 */
        }
        emit_diag(r, ev, DMR_ERR_BAD_MAGIC, frame_off, DMR_OFFSET_UNKNOWN,
                  0xFFFFu, "偏移 %llu 起找不到任何有效帧标记",
                  (unsigned long long)frame_off);
        r->terminated = 1;
        return DMR_OK;
    }

    /* ---------- 2. 帧头 ---------- */
    uint8_t hdr[8];
    int rc = dmr_br_read_exact(&r->br, hdr, sizeof hdr);
    if (rc == DMR_ERR_IO) {
        reader_set_err(r, "帧头读取 I/O 错误: %s", strerror(r->br.io_err));
        return DMR_ERR_IO;
    }
    if (rc != DMR_OK) {
        emit_diag(r, ev, DMR_ERR_TRUNCATED, frame_off, DMR_OFFSET_UNKNOWN,
                  0xFFFFu, "偏移 %llu 处帧头不完整",
                  (unsigned long long)frame_off);
        r->terminated = 1;
        return DMR_OK;
    }
    uint16_t type = dmr_le16(hdr + 0);
    uint16_t flags = dmr_le16(hdr + 2);
    uint32_t L = dmr_le32(hdr + 4);

    if (L > DMR_MAX_FRAME_PAYLOAD) {
        uint64_t resume = DMR_OFFSET_UNKNOWN;
        int src = scan_for_magic_at_payload(&r->br, &resume);
        if (src == DMR_OK) {
            emit_diag(r, ev, DMR_ERR_BAD_FRAME, frame_off, resume, type,
                      "帧负载长度 %u 超过上限 %u, 跳过并在 %llu 重新同步",
                      L, (unsigned)DMR_MAX_FRAME_PAYLOAD,
                      (unsigned long long)resume);
            return DMR_OK;
        }
        emit_diag(r, ev, DMR_ERR_BAD_FRAME, frame_off, DMR_OFFSET_UNKNOWN,
                  type, "帧负载长度 %u 超过上限且后续无有效帧", L);
        r->terminated = 1;
        return DMR_OK;
    }

    /* ---------- 3. 负载 (复用缓冲, 单帧上限内按需增长) ---------- */
    if (L > r->payload_cap) {
        uint8_t *np = (uint8_t *)realloc(r->payload, L ? L : 1);
        if (!np) {
            reader_set_err(r, "负载缓冲分配失败 (%u 字节)", L);
            return DMR_ERR_NOMEM;
        }
        r->payload = np;
        r->payload_cap = L;
    }
    size_t got = dmr_br_read(&r->br, r->payload, L);
    if (got != L) {
        if (r->br.io_err) {
            reader_set_err(r, "负载读取 I/O 错误: %s",
                           strerror(r->br.io_err));
            return DMR_ERR_IO;
        }
        emit_diag(r, ev, DMR_ERR_TRUNCATED, frame_off, DMR_OFFSET_UNKNOWN,
                  type, "偏移 %llu 处帧负载不完整: 读到 %zu/%u 字节",
                  (unsigned long long)frame_off, got, L);
        r->terminated = 1;
        return DMR_OK;
    }

    /* ---------- 4. CRC ---------- */
    uint8_t crc_b[4];
    rc = dmr_br_read_exact(&r->br, crc_b, sizeof crc_b);
    if (rc == DMR_ERR_IO) {
        reader_set_err(r, "CRC 字段读取 I/O 错误: %s",
                       strerror(r->br.io_err));
        return DMR_ERR_IO;
    }
    if (rc != DMR_OK) {
        emit_diag(r, ev, DMR_ERR_TRUNCATED, frame_off, DMR_OFFSET_UNKNOWN,
                  type, "偏移 %llu 处 CRC 字段不完整",
                  (unsigned long long)frame_off);
        r->terminated = 1;
        return DMR_OK;
    }
    uint32_t crc_wire = dmr_le32(crc_b);
    uint32_t crc_calc = dmr_crc32_update(0xFFFFFFFFu, hdr, sizeof hdr);
    crc_calc = dmr_crc32_update(crc_calc, r->payload, L) ^ 0xFFFFFFFFu;
    if (crc_wire != crc_calc) {
        emit_diag(r, ev, DMR_ERR_CRC, frame_off, DMR_OFFSET_UNKNOWN, type,
                  "帧 CRC 校验失败: 存储 %08x 计算 %08x; 已跳到下一帧边界",
                  crc_wire, crc_calc);
        return DMR_OK; /* 位置已在下一帧开头 */
    }

    /* ---------- 5. 分发 ---------- */
    fill_provenance(r, ev, frame_off, type, flags, L);
    ev->payload = r->payload;
    ev->payload_len = L;

    switch (type) {
    case DMR_FRAME_ARCHIVE_HEADER: {
        dmr_archive_info_t info;
        int dec = dmr_decode_archive_info(r->payload, L, &info);
        if (dec != DMR_OK) {
            emit_diag(r, ev, dec, frame_off, DMR_OFFSET_UNKNOWN, type,
                      "档案头解码失败: %s", dmr_status_str(dec));
            return DMR_OK;
        }
        if (r->have_header)
            r->segment += 1; /* 同一来源里拼接了第二份档 */
        r->info = info;
        r->have_header = 1;
        ev->kind = DMR_EV_ARCHIVE_HEADER;
        ev->header = info;
        strncpy(ev->prov.batch_id, info.batch_id,
                sizeof ev->prov.batch_id - 1);
        ev->prov.batch_id[sizeof ev->prov.batch_id - 1] = '\0';
        return DMR_OK;
    }
    case DMR_FRAME_ARCHIVE_END: {
        ev->kind = DMR_EV_ARCHIVE_END;
        if (L >= 10)
            ev->end_record_count = dmr_le64(r->payload + 2);
        return DMR_OK;
    }
    case DMR_FRAME_MEASUREMENT: {
        dmr_record_t rec;
        int dec = dmr_decode_record(r->payload, L, &rec);
        if (dec != DMR_OK) {
            emit_diag(r, ev, dec, frame_off, DMR_OFFSET_UNKNOWN, type,
                      "测量记录解码失败: %s", dmr_status_str(dec));
            return DMR_OK;
        }
        ev->kind = DMR_EV_RECORD;
        ev->record = rec;
        return DMR_OK;
    }
    case DMR_FRAME_INSTRUMENT: {
        dmr_instrument_t inst;
        int dec = dmr_decode_instrument(r->payload, L, &inst);
        if (dec != DMR_OK) {
            /* 认识的帧类型但负载版本陌生: 降级为原始帧, 转存仍可保留 */
            ev->kind = DMR_EV_RAW_FRAME;
            return DMR_OK;
        }
        ev->kind = DMR_EV_INSTRUMENT;
        ev->instrument = inst;
        return DMR_OK;
    }
    default:
        /* 不认识的仪器说明/扩展帧: 原样交付, 调用方可透传 */
        ev->kind = DMR_EV_RAW_FRAME;
        return DMR_OK;
    }
}
