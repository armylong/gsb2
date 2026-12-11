/*
 * dmr_convert.c — 完整转存: 测量记录语义重写, 其余帧 (档案头/结束/
 * 仪器说明/未知类型) 按线上原始负载重新封帧, 字节内容保持不变。
 */
#include "dmr/dmr.h"

#include <string.h>

int dmr_convert_file(const char *in_path, const char *out_path,
                     dmr_convert_stats_t *stats)
{
    dmr_convert_stats_t st;
    memset(&st, 0, sizeof st);

    dmr_reader_t *r = dmr_reader_open_file(in_path, in_path);
    if (!r)
        return DMR_ERR_PATH;
    dmr_writer_t *w = dmr_writer_open_file(out_path);
    if (!w) {
        dmr_reader_close(r);
        return DMR_ERR_PATH;
    }

    int rc = DMR_OK;
    dmr_event_t ev;
    for (;;) {
        int nr = dmr_reader_next(r, &ev);
        if (nr == DMR_EOF)
            break;
        if (nr != DMR_OK) {
            rc = nr;
            break;
        }
        switch (ev.kind) {
        case DMR_EV_RECORD:
            rc = dmr_writer_write_record(w, &ev.record);
            if (rc != DMR_OK)
                goto done;
            st.records_written++;
            break;
        case DMR_EV_DIAGNOSTIC:
            st.diagnostics++;
            break;
        case DMR_EV_ARCHIVE_HEADER:
        case DMR_EV_ARCHIVE_END:
        case DMR_EV_INSTRUMENT:
        case DMR_EV_RAW_FRAME:
        case DMR_EV_NONE:
        default:
            /* 非测量帧一律按原 type/flags/负载重新封帧; 负载长度为 0
             * 时 write_raw 也会写出完整帧 (magic+头+CRC)。 */
            rc = dmr_writer_write_raw(w, ev.frame_type, ev.frame_flags,
                                      ev.payload, ev.payload_len);
            if (rc != DMR_OK)
                goto done;
            st.raw_frames_copied++;
            break;
        }
    }

done:
    dmr_writer_close(w);
    dmr_reader_close(r);
    if (stats)
        *stats = st;
    return rc;
}
