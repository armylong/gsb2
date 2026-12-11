/*
 * dmr_writer.c — 帧/记录写入器, 输出到任意 dmr_sink (文件或内存)。
 */
#include "dmr_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct dmr_writer {
    dmr_sink_t sink;
    FILE      *file;
    int        own_file;
    uint64_t   records;
    int        begun;
    int        ended;
    int        io_failed;
    char       err[256];
};

static int w_raw(dmr_writer_t *w, const void *buf, size_t n)
{
    if (w->io_failed)
        return DMR_ERR_IO;
    if (n == 0)
        return DMR_OK;
    if (w->sink.write(&w->sink, buf, n) != 0) {
        w->io_failed = 1;
        snprintf(w->err, sizeof w->err, "写入失败");
        return DMR_ERR_IO;
    }
    return DMR_OK;
}

static int w_frame(dmr_writer_t *w, uint16_t type, uint16_t flags,
                   const uint8_t *payload, uint32_t L)
{
    uint8_t head[12];
    memcpy(head, DMR_MAGIC_BYTES, 4);
    dmr_put_le16(head + 4, type);
    dmr_put_le16(head + 6, flags);
    dmr_put_le32(head + 8, L);

    uint32_t crc = dmr_crc32_update(0xFFFFFFFFu, head + 4, 8);
    if (L)
        crc = dmr_crc32_update(crc, payload, L);
    crc ^= 0xFFFFFFFFu;
    uint8_t crcb[4];
    dmr_put_le32(crcb, crc);

    int rc;
    if ((rc = w_raw(w, head, sizeof head)) != DMR_OK)
        return rc;
    if (L && (rc = w_raw(w, payload, L)) != DMR_OK)
        return rc;
    if ((rc = w_raw(w, crcb, sizeof crcb)) != DMR_OK)
        return rc;
    return DMR_OK;
}

dmr_writer_t *dmr_writer_open_sink(dmr_sink_t sink)
{
    dmr_writer_t *w = (dmr_writer_t *)calloc(1, sizeof(*w));
    if (!w)
        return NULL;
    w->sink = sink;
    return w;
}

dmr_writer_t *dmr_writer_open_file(const char *path)
{
    if (!path)
        return NULL;
    FILE *f = fopen(path, "wb");
    if (!f)
        return NULL;
    dmr_writer_t *w = (dmr_writer_t *)calloc(1, sizeof(*w));
    if (!w) {
        fclose(f);
        return NULL;
    }
    w->file = f;
    w->own_file = 1;
    w->sink.ctx = f;
    w->sink.write = dmr_file_sink_write;
    return w;
}

void dmr_writer_close(dmr_writer_t *w)
{
    if (!w)
        return;
    if (w->file)
        fclose(w->file);
    free(w);
}

uint64_t dmr_writer_record_count(const dmr_writer_t *w)
{
    return w ? w->records : 0;
}

int dmr_writer_begin(dmr_writer_t *w, const dmr_archive_info_t *info)
{
    if (!w)
        return DMR_ERR_USAGE;
    if (w->begun)
        return DMR_ERR_USAGE;
    uint8_t buf[512];
    size_t len = 0;
    int rc = dmr_encode_archive_info(info, buf, sizeof buf, &len);
    if (rc != DMR_OK)
        return rc;
    rc = w_frame(w, DMR_FRAME_ARCHIVE_HEADER, 0, buf, (uint32_t)len);
    if (rc == DMR_OK)
        w->begun = 1;
    return rc;
}

int dmr_writer_write_record(dmr_writer_t *w, const dmr_record_t *rec)
{
    if (!w || !rec)
        return DMR_ERR_USAGE;
    uint8_t buf[DMR_RECORD_PAYLOAD_MAX + 64];
    size_t len = 0;
    int rc = dmr_encode_record(rec, buf, sizeof buf, &len);
    if (rc != DMR_OK)
        return rc;
    rc = w_frame(w, DMR_FRAME_MEASUREMENT, 0, buf, (uint32_t)len);
    if (rc == DMR_OK)
        w->records++;
    return rc;
}

int dmr_writer_write_instrument(dmr_writer_t *w, const dmr_instrument_t *inst,
                               const uint8_t *description, size_t desc_len)
{
    if (!w || !inst)
        return DMR_ERR_USAGE;
    size_t cap = 8u + DMR_INSTR_ID_MAX + 2u + DMR_BATCH_NAME_MAX + 2u +
                 4u + desc_len + 16u;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf)
        return DMR_ERR_NOMEM;
    size_t len = 0;
    int rc = dmr_encode_instrument(inst, description, desc_len, buf, cap, &len);
    if (rc == DMR_OK)
        rc = w_frame(w, DMR_FRAME_INSTRUMENT, 0, buf, (uint32_t)len);
    free(buf);
    return rc;
}

int dmr_writer_write_raw(dmr_writer_t *w, uint16_t type, uint16_t flags,
                         const void *payload, size_t payload_len)
{
    if (!w)
        return DMR_ERR_USAGE;
    if (payload_len > DMR_MAX_FRAME_PAYLOAD)
        return DMR_ERR_USAGE;
    return w_frame(w, type, flags, (const uint8_t *)payload,
                   (uint32_t)payload_len);
}

int dmr_writer_end(dmr_writer_t *w)
{
    if (!w)
        return DMR_ERR_USAGE;
    if (w->ended)
        return DMR_OK;
    uint8_t ep[10];
    dmr_put_le16(ep + 0, DMR_FORMAT_VERSION);
    dmr_put_le64(ep + 2, w->records);
    int rc = w_frame(w, DMR_FRAME_ARCHIVE_END, 0, ep, sizeof ep);
    if (rc == DMR_OK)
        w->ended = 1;
    return rc;
}
