/*
 * dmr_codec.c — 精度表与各负载的确定性编解码 (小端, 无动态分配)。
 *
 * 关键设计: 每条 MEASUREMENT 负载都内嵌完整精度描述 (编号 + 精确量子 +
 * 显示位数), 解码结果不依赖任何外部/上一条记录的精度状态。
 */
#include "dmr_internal.h"

#include <string.h>

/* ---------------- 精度表 (48 档) ---------------- */

#define P(code, name, m, e, dig) \
    { (uint16_t)(code), (name), { (int64_t)(m), (int8_t)(e) }, (uint8_t)(dig) }

const dmr_precision_named_t dmr_precision_table[DMR_PRECISION_COUNT] = {
    /* 米级粗精度 */
    P(1,  "10 m",        1,  1, 0),
    P(2,  "20 m",        2,  1, 0),
    P(3,  "50 m",        5,  1, 0),
    P(4,  "1 m",         1,  0, 0),
    P(5,  "2 m",         2,  0, 0),
    P(6,  "5 m",         5,  0, 0),
    P(7,  "0.1 m (1 dm)", 1, -1, 1),
    P(8,  "0.2 m",       2, -1, 1),
    P(9,  "0.5 m",       5, -1, 1),
    /* 厘米级 */
    P(10, "0.01 m (1 cm)", 1, -2, 2),
    P(11, "0.02 m (2 cm)", 2, -2, 2),
    P(12, "0.05 m (5 cm)", 5, -2, 2),
    P(13, "4 cm",        4, -2, 2),
    /* 毫米级 */
    P(14, "1 mm",        1, -3, 3),
    P(15, "2 mm",        2, -3, 3),
    P(16, "5 mm",        5, -3, 3),
    P(17, "4 mm",        4, -3, 3),
    P(18, "2.5 cm",      25, -3, 3),
    /* 0.1 mm 级 */
    P(19, "0.1 mm",      1, -4, 4),
    P(20, "0.2 mm",      2, -4, 4),
    P(21, "0.5 mm",      5, -4, 4),
    P(22, "0.4 mm",      4, -4, 4),
    P(23, "2.5 mm",      25, -4, 4),
    /* 0.01 mm / 10 µm 级 */
    P(24, "0.01 mm (10 um)", 1, -5, 5),
    P(25, "20 um",       2, -5, 5),
    P(26, "50 um",       5, -5, 5),
    P(27, "40 um",       4, -5, 5),
    P(28, "0.25 mm",     25, -5, 5),
    /* 微米级 */
    P(29, "1 um",        1, -6, 6),
    P(30, "2 um",        2, -6, 6),
    P(31, "5 um",        5, -6, 6),
    P(32, "4 um",        4, -6, 6),
    P(33, "25 um",       25, -6, 6),
    /* 亚微米级 */
    P(34, "0.1 um",      1, -7, 7),
    P(35, "0.2 um",      2, -7, 7),
    P(36, "0.5 um",      5, -7, 7),
    P(37, "0.4 um",      4, -7, 7),
    P(38, "2.5 um",      25, -7, 7),
    /* 纳米级 */
    P(39, "10 nm",       1, -8, 8),
    P(40, "20 nm",       2, -8, 8),
    P(41, "50 nm",       5, -8, 8),
    P(42, "0.1 nm",      1, -9, 9),
    P(43, "0.2 nm",      2, -9, 9),
    P(44, "0.5 nm",      5, -9, 9),
    /* 百米级 */
    P(45, "100 m",       1, 2, 0),
    P(46, "200 m",       2, 2, 0),
    P(47, "500 m",       5, 2, 0),
    /* 补充档 */
    P(48, "2.5 nm",      25, -9, 9)
};

const dmr_precision_named_t *dmr_precision_find(const dmr_decimal_t *q)
{
    if (!q)
        return NULL;
    for (size_t i = 0; i < DMR_PRECISION_COUNT; ++i) {
        const dmr_precision_named_t *t = &dmr_precision_table[i];
        if (t->quantum.mantissa == q->mantissa && t->quantum.exp == q->exp)
            return t;
    }
    return NULL;
}

const dmr_precision_named_t *dmr_precision_by_code(uint16_t code)
{
    if (code == DMR_PREC_CUSTOM)
        return NULL;
    for (size_t i = 0; i < DMR_PRECISION_COUNT; ++i)
        if (dmr_precision_table[i].code == code)
            return &dmr_precision_table[i];
    return NULL;
}

/* ---------------- frame build ---------------- */

int dmr_frame_build(uint8_t *out, size_t outcap, size_t *out_len,
                    uint16_t type, uint16_t flags,
                    const void *payload, uint32_t payload_len)
{
    size_t total = 16u + (size_t)payload_len;
    if (!out || !out_len || payload_len > DMR_MAX_FRAME_PAYLOAD)
        return DMR_ERR_USAGE;
    if (outcap < total)
        return DMR_ERR_USAGE;
    memcpy(out, DMR_MAGIC_BYTES, 4);
    uint8_t hdr[8];
    dmr_put_le16(hdr + 0, type);
    dmr_put_le16(hdr + 2, flags);
    dmr_put_le32(hdr + 4, payload_len);
    memcpy(out + 4, hdr, 8);
    if (payload_len)
        memcpy(out + 12, payload, payload_len);
    uint32_t crc = dmr_crc32_update(0xFFFFFFFFu, hdr, sizeof hdr);
    if (payload_len)
        crc = dmr_crc32_update(crc, payload, payload_len);
    crc ^= 0xFFFFFFFFu;
    dmr_put_le32(out + 12 + payload_len, crc);
    *out_len = total;
    return DMR_OK;
}

/* ---------------- archive info ---------------- */

int dmr_encode_archive_info(const dmr_archive_info_t *info, uint8_t *out,
                            size_t outcap, size_t *out_len)
{
    size_t off = 0;
    if (!info || !out || !out_len)
        return DMR_ERR_USAGE;
    if (off + 4 > outcap)
        return DMR_ERR_USAGE;
    dmr_put_le16(out + off, info->schema ? info->schema : DMR_FORMAT_VERSION);
    off += 2;
    dmr_put_le16(out + off, 0); /* flags */
    off += 2;
    int rc;
    if ((rc = dmr_put_str16(out, outcap, &off, info->batch_id,
                            DMR_BATCH_ID_MAX - 1)) != DMR_OK)
        return rc;
    if ((rc = dmr_put_str16(out, outcap, &off, info->batch_name,
                            DMR_BATCH_NAME_MAX - 1)) != DMR_OK)
        return rc;
    if ((rc = dmr_put_str16(out, outcap, &off, info->instrument_id,
                            DMR_INSTR_ID_MAX - 1)) != DMR_OK)
        return rc;
    if (off + 8 > outcap)
        return DMR_ERR_USAGE;
    dmr_put_le64(out + off, (uint64_t)info->created_ms);
    off += 8;
    *out_len = off;
    return DMR_OK;
}

int dmr_decode_archive_info(const uint8_t *p, size_t n, dmr_archive_info_t *out)
{
    size_t off = 0;
    if (!p || !out || n < 4)
        return DMR_ERR_BAD_RECORD;
    memset(out, 0, sizeof(*out));
    out->schema = dmr_le16(p + off);
    off += 2;
    uint16_t flags = dmr_le16(p + off);
    (void)flags;
    off += 2;
    int rc;
    if ((rc = dmr_get_str16(p, n, &off, out->batch_id,
                            sizeof out->batch_id)) != DMR_OK)
        return rc;
    if ((rc = dmr_get_str16(p, n, &off, out->batch_name,
                            sizeof out->batch_name)) != DMR_OK)
        return rc;
    if ((rc = dmr_get_str16(p, n, &off, out->instrument_id,
                            sizeof out->instrument_id)) != DMR_OK)
        return rc;
    if (off + 8 > n)
        return DMR_ERR_TRUNCATED;
    out->created_ms = (int64_t)dmr_le64(p + off);
    off += 8;
    if (out->schema != DMR_FORMAT_VERSION)
        return DMR_ERR_BAD_RECORD;
    return DMR_OK;
}

/* ---------------- instrument description ---------------- */

int dmr_encode_instrument(const dmr_instrument_t *inst,
                         const uint8_t *desc, size_t desc_len,
                         uint8_t *out, size_t outcap, size_t *out_len)
{
    size_t off = 0;
    if (!inst || !out || !out_len)
        return DMR_ERR_USAGE;
    if (off + 8 > outcap)
        return DMR_ERR_USAGE;
    dmr_put_le16(out + off, inst->schema ? inst->schema : DMR_FORMAT_VERSION);
    off += 2;
    dmr_put_le16(out + off, inst->kind);
    off += 2;
    int rc;
    if ((rc = dmr_put_str16(out, outcap, &off, inst->instrument_id,
                            DMR_INSTR_ID_MAX - 1)) != DMR_OK)
        return rc;
    if ((rc = dmr_put_str16(out, outcap, &off, inst->model,
                            DMR_BATCH_NAME_MAX - 1)) != DMR_OK)
        return rc;
    if (off + 4 + desc_len > outcap)
        return DMR_ERR_USAGE;
    dmr_put_le32(out + off, (uint32_t)desc_len);
    off += 4;
    if (desc_len)
        memcpy(out + off, desc ? desc : NULL, desc_len);
    off += desc_len;
    *out_len = off;
    return DMR_OK;
}

int dmr_decode_instrument(const uint8_t *p, size_t n, dmr_instrument_t *out)
{
    size_t off = 0;
    if (!p || !out || n < 4)
        return DMR_ERR_BAD_RECORD;
    memset(out, 0, sizeof(*out));
    out->schema = dmr_le16(p + off);
    off += 2;
    out->kind = dmr_le16(p + off);
    off += 2;
    int rc;
    if ((rc = dmr_get_str16(p, n, &off, out->instrument_id,
                            sizeof out->instrument_id)) != DMR_OK)
        return rc;
    if ((rc = dmr_get_str16(p, n, &off, out->model,
                            sizeof out->model)) != DMR_OK)
        return rc;
    if (off + 4 > n)
        return DMR_ERR_TRUNCATED;
    uint32_t dl = dmr_le32(p + off);
    off += 4;
    if ((size_t)dl > n - off)
        return DMR_ERR_TRUNCATED;
    out->description = p + off;
    out->description_len = dl;
    off += dl;
    return DMR_OK;
}

/* ---------------- measurement record ---------------- */

int dmr_encode_record(const dmr_record_t *r, uint8_t *out, size_t outcap,
                      size_t *out_len)
{
    size_t off = 0;
    if (!r || !out || !out_len)
        return DMR_ERR_USAGE;
    if (r->multiplier.den == 0)
        return DMR_ERR_USAGE;
    if (off + 4 > outcap)
        return DMR_ERR_USAGE;
    dmr_put_le16(out + off, DMR_FORMAT_VERSION); /* record schema */
    off += 2;
    dmr_put_le16(out + off, 0);                   /* flags */
    off += 2;
    dmr_put_le64(out + off, r->seq);
    off += 8;
    dmr_put_le64(out + off, (uint64_t)r->timestamp_ms);
    off += 8;

    /* 精度: 编号 + 权威精确量子 + 显示位数, 全部逐记录内嵌。 */
    dmr_put_le16(out + off, r->precision.code);
    off += 2;
    if (dmr_put_decimal(out, outcap, &off, r->precision.quantum) != DMR_OK)
        return DMR_ERR_USAGE;
    if (off + 1 > outcap)
        return DMR_ERR_USAGE;
    out[off++] = r->precision.digits;

    dmr_put_le32(out + off, (uint32_t)r->multiplier.num);
    off += 4;
    dmr_put_le32(out + off, (uint32_t)r->multiplier.den);
    off += 4;

    if (off + 1 > outcap)
        return DMR_ERR_USAGE;
    out[off++] = r->origin.kind;
    if (dmr_put_decimal(out, outcap, &off, r->origin.offset) != DMR_OK)
        return DMR_ERR_USAGE;
    if (dmr_put_str16(out, outcap, &off, r->origin.label,
                      DMR_LABEL_MAX - 1) != DMR_OK)
        return DMR_ERR_USAGE;

    if (dmr_put_decimal(out, outcap, &off, r->reading) != DMR_OK)
        return DMR_ERR_USAGE;
    if (dmr_put_str16(out, outcap, &off, r->tag, DMR_TAG_MAX - 1) != DMR_OK)
        return DMR_ERR_USAGE;

    if (off > DMR_RECORD_PAYLOAD_MAX)
        return DMR_ERR_USAGE;
    *out_len = off;
    return DMR_OK;
}

int dmr_decode_record(const uint8_t *p, size_t n, dmr_record_t *out)
{
    size_t off = 0;
    if (!p || !out || n < 4)
        return DMR_ERR_BAD_RECORD;
    memset(out, 0, sizeof(*out));

    uint16_t schema = dmr_le16(p + off);
    off += 2;
    uint16_t flags = dmr_le16(p + off);
    (void)flags;
    off += 2;
    if (schema != DMR_FORMAT_VERSION)
        return DMR_ERR_BAD_RECORD;

    if (off + 16 > n)
        return DMR_ERR_TRUNCATED;
    out->seq = dmr_le64(p + off);
    off += 8;
    out->timestamp_ms = (int64_t)dmr_le64(p + off);
    off += 8;

    if (off + 2 > n)
        return DMR_ERR_TRUNCATED;
    out->precision.code = dmr_le16(p + off);
    off += 2;
    if (dmr_get_decimal(p, n, &off, &out->precision.quantum) != DMR_OK)
        return DMR_ERR_BAD_RECORD;
    if (off + 1 > n)
        return DMR_ERR_TRUNCATED;
    out->precision.digits = p[off++];
    const dmr_precision_named_t *named =
        dmr_precision_by_code(out->precision.code);
    if (named) {
        strncpy(out->precision.name, named->name,
                sizeof out->precision.name - 1);
        out->precision.name[sizeof out->precision.name - 1] = '\0';
    }

    if (off + 8 > n)
        return DMR_ERR_TRUNCATED;
    out->multiplier.num = (int32_t)dmr_le32(p + off);
    off += 4;
    out->multiplier.den = (int32_t)dmr_le32(p + off);
    off += 4;
    if (out->multiplier.den == 0)
        return DMR_ERR_BAD_RECORD;

    if (off + 1 > n)
        return DMR_ERR_TRUNCATED;
    out->origin.kind = p[off++];
    if (out->origin.kind > DMR_ORIGIN_BATCH)
        return DMR_ERR_BAD_RECORD;
    if (dmr_get_decimal(p, n, &off, &out->origin.offset) != DMR_OK)
        return DMR_ERR_BAD_RECORD;
    if (dmr_get_str16(p, n, &off, out->origin.label,
                      sizeof out->origin.label) != DMR_OK)
        return DMR_ERR_BAD_RECORD;

    if (dmr_get_decimal(p, n, &off, &out->reading) != DMR_OK)
        return DMR_ERR_BAD_RECORD;
    if (dmr_get_str16(p, n, &off, out->tag, sizeof out->tag) != DMR_OK)
        return DMR_ERR_BAD_RECORD;

    /* 拒绝负载尾部多余字节? 前向兼容允许尾部扩展; 但 schema=1 下
     * 多余字节意味着我们可能漏读, 这里宽容保留 (帧 CRC 已覆盖完整性)。 */
    return DMR_OK;
}
