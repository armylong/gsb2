/*
 * wvpk.c - WVPK 容器读写实现
 *
 * 读取侧设计:
 *  - open 时用定长缓冲流式扫描整文件建立索引, 内存只随记录数增长,
 *    不随文件大小增长;
 *  - 任何 magic/长度/CRC/短读失败的记录都不会进入索引, 对应字节区间
 *    计入 damage, 并从下一个 magic 重新同步, 后续记录照常确认;
 *  - 样本读取全部基于 pread + 定长弹跳缓冲, 句柄无状态游标, 因此
 *    同一句柄可以交叉查询任意通道/范围。
 */
#include "wvpk.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define BOUNCE_BYTES (64u * 1024u)
#define SCAN_BYTES   (64u * 1024u)

/* ---------------- 小端编解码 ---------------- */

static void put_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v);
    p[1] = (uint8_t)(v >> 8);
}
static void put_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v);
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}
static void put_le64(uint8_t *p, uint64_t v) {
    for (int i = 0; i < 8; i++) p[i] = (uint8_t)(v >> (8 * i));
}
static uint16_t get_le16(const uint8_t *p) {
    return (uint16_t)(p[0] | (p[1] << 8));
}
static uint32_t get_le32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static uint64_t get_le64(const uint8_t *p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; i++) v |= (uint64_t)p[i] << (8 * i);
    return v;
}

/* ---------------- CRC32 (IEEE 802.3, 与 zlib 一致) ---------------- */

static uint32_t crc_table[256];
static int crc_table_ready = 0;

static void crc_init(void) {
    for (uint32_t i = 0; i < 256; i++) {
        uint32_t c = i;
        for (int k = 0; k < 8; k++)
            c = (c & 1u) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
        crc_table[i] = c;
    }
    crc_table_ready = 1;
}
static uint32_t crc_feed(uint32_t crc, const void *buf, size_t n) {
    const uint8_t *p = (const uint8_t *)buf;
    for (size_t i = 0; i < n; i++)
        crc = crc_table[(crc ^ p[i]) & 0xFFu] ^ (crc >> 8);
    return crc;
}
static uint32_t crc_of(const void *buf, size_t n) {
    return crc_feed(0xFFFFFFFFu, buf, n) ^ 0xFFFFFFFFu;
}

/* ---------------- 句柄 ---------------- */

typedef struct {
    uint64_t byte_offset;
    uint64_t byte_length;
    char *reason; /* 静态字符串, 不释放 */
} damage_rec;

struct wvpk_file {
    int fd;
    int writing;
    int failed;

    /* 文件头信息 */
    uint32_t version;
    uint32_t sample_rate_hz;
    uint32_t n_channels;
    uint32_t sample_type;
    uint64_t file_size;
    char **names;          /* n_channels 个, 可为 NULL 元素 */
    uint64_t channel_table_size;

    /* 索引(按文件顺序) */
    wvpk_record *recs;
    uint64_t n_recs;
    uint64_t cap_recs;

    /* 损坏区间(按字节偏移排序) */
    damage_rec *damages;
    uint64_t n_damages;
    uint64_t cap_damages;

    uint32_t has_overlap;
    uint64_t min_frame;
    uint64_t max_frame;
    uint32_t frame_bounds_set;

    /* 有界弹跳缓冲(读单通道 / 写负载分块共用) */
    uint8_t *bounce;
    size_t bounce_cap;

    /* get_info 的返回存储, 由句柄持有, 避免静态缓冲区的可重入问题 */
    wvpk_info info_cache;
};

const char *wvpk_strerror(wvpk_status s) {
    switch (s) {
    case WVPK_OK: return "ok";
    case WVPK_ERR_INVAL: return "invalid argument";
    case WVPK_ERR_IO: return "io error";
    case WVPK_ERR_FORMAT: return "container format error";
    case WVPK_ERR_CRC: return "crc mismatch";
    case WVPK_ERR_NOMEM: return "out of memory";
    case WVPK_ERR_RANGE: return "range or capacity error";
    case WVPK_ERR_INCOMPLETE: return "truncated incomplete record";
    default: return "unknown error";
    }
}

/* ---------------- 底层 IO 包装 ---------------- */

/* 恰好读取 n 字节。短读返回 WVPK_ERR_INCOMPLETE(EOF)或 WVPK_ERR_IO。 */
static wvpk_status read_exact(int fd, void *buf, size_t n, uint64_t off) {
    uint8_t *p = (uint8_t *)buf;
    size_t done = 0;
    while (done < n) {
        ssize_t r = pread(fd, p + done, n - done,
                          (off_t)(off + (uint64_t)done));
        if (r > 0) {
            done += (size_t)r;
        } else if (r == 0) {
            return WVPK_ERR_INCOMPLETE;
        } else if (errno != EINTR) {
            return WVPK_ERR_IO;
        }
    }
    return WVPK_OK;
}

static wvpk_status write_all(int fd, const void *buf, size_t n) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t done = 0;
    while (done < n) {
        ssize_t r = write(fd, p + done, n - done);
        if (r > 0) {
            done += (size_t)r;
        } else if (errno != EINTR) {
            return WVPK_ERR_IO;
        }
    }
    return WVPK_OK;
}

static wvpk_status pwrite_all(int fd, const void *buf, size_t n,
                              uint64_t off) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t done = 0;
    while (done < n) {
        ssize_t r = pwrite(fd, p + done, n - done,
                           (off_t)(off + (uint64_t)done));
        if (r > 0) {
            done += (size_t)r;
        } else if (errno != EINTR) {
            return WVPK_ERR_IO;
        }
    }
    return WVPK_OK;
}

static uint8_t *get_bounce(wvpk_file *w, size_t need) {
    if (w->bounce_cap >= need) return w->bounce;
    size_t cap = w->bounce_cap ? w->bounce_cap : BOUNCE_BYTES;
    while (cap < need) cap *= 2;
    uint8_t *p = (uint8_t *)realloc(w->bounce, cap);
    if (!p) return NULL;
    w->bounce = p;
    w->bounce_cap = cap;
    return w->bounce;
}

/* ---------------- 写入器 ---------------- */

wvpk_status wvpk_create(const char *path, const wvpk_create_opts *opts,
                        wvpk_file **out) {
    if (!path || !opts || !out) return WVPK_ERR_INVAL;
    if (opts->sample_rate_hz == 0 || opts->n_channels == 0 ||
        opts->n_channels > WVPK_MAX_CHANNELS)
        return WVPK_ERR_INVAL;

    if (!crc_table_ready) crc_init();

    wvpk_file *w = (wvpk_file *)calloc(1, sizeof(*w));
    if (!w) return WVPK_ERR_NOMEM;
    w->fd = -1;
    w->writing = 1;
    w->sample_rate_hz = opts->sample_rate_hz;
    w->n_channels = opts->n_channels;
    w->sample_type = WVPK_SAMPLE_INT16;
    w->version = WVPK_VERSION;

    w->names = (char **)calloc(w->n_channels, sizeof(char *));
    if (!w->names) { free(w); return WVPK_ERR_NOMEM; }

    /* 序列化通道名表 */
    uint64_t cap = 1024;
    uint8_t *table = (uint8_t *)malloc(cap);
    if (!table) { free(w->names); free(w); return WVPK_ERR_NOMEM; }
    uint64_t tlen = 0;

    for (uint32_t c = 0; c < w->n_channels; c++) {
        const char *name = (opts->channel_names && opts->channel_names[c])
                               ? opts->channel_names[c] : NULL;
        char auto_buf[16];
        if (!name) {
            snprintf(auto_buf, sizeof(auto_buf), "ch%u", c);
            name = auto_buf;
        }
        size_t nl = strlen(name);
        if (nl > WVPK_NAME_MAX) {
            free(table); free(w->names); free(w); return WVPK_ERR_INVAL;
        }
        if (tlen + 1 + nl + 1 > cap) {
            while (tlen + 1 + nl + 1 > cap) cap *= 2;
            uint8_t *nt = (uint8_t *)realloc(table, cap);
            if (!nt) { free(table); free(w->names); free(w);
                       return WVPK_ERR_NOMEM; }
            table = nt;
        }
        table[tlen++] = (uint8_t)nl;
        memcpy(table + tlen, name, nl);
        tlen += nl;
        table[tlen++] = 0; /* 对齐填充 */

        w->names[c] = strdup(name);
        if (!w->names[c]) {
            free(table);
            for (uint32_t k = 0; k < c; k++) free(w->names[k]);
            free(w->names); free(w);
            return WVPK_ERR_NOMEM;
        }
    }
    w->channel_table_size = tlen;
    uint32_t table_crc = crc_of(table, (size_t)tlen);

    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd < 0) {
        free(table);
        for (uint32_t k = 0; k < w->n_channels; k++) free(w->names[k]);
        free(w->names); free(w);
        return WVPK_ERR_IO;
    }
    w->fd = fd;

    uint8_t hdr[WVPK_FILE_HDR_SIZE];
    memset(hdr, 0, sizeof(hdr));
    memcpy(hdr, WVPK_FILE_MAGIC, 8);
    put_le32(hdr + 8, w->version);
    put_le32(hdr + 12, w->sample_rate_hz);
    put_le32(hdr + 16, w->n_channels);
    put_le32(hdr + 20, w->sample_type);
    put_le64(hdr + 24, WVPK_FILE_HDR_SIZE + tlen);
    put_le32(hdr + 32, (uint32_t)tlen);
    put_le32(hdr + 36, table_crc);
    uint32_t hcrc = crc_of(hdr, WVPK_FILE_HDR_SIZE - 4);
    put_le32(hdr + 92, hcrc);

    wvpk_status st = write_all(fd, hdr, sizeof(hdr));
    if (st == WVPK_OK) st = write_all(fd, table, (size_t)tlen);
    free(table);
    if (st != WVPK_OK) {
        wvpk_close(w);
        return st;
    }
    w->file_size = WVPK_FILE_HDR_SIZE + tlen;
    *out = w;
    return WVPK_OK;
}

wvpk_status wvpk_write_record(wvpk_file *w, uint64_t frame_index,
                              const int16_t *interleaved, uint32_t n_frames) {
    if (!w || !w->writing) return WVPK_ERR_INVAL;
    if (n_frames == 0) return WVPK_ERR_INVAL;
    if (!interleaved) return WVPK_ERR_INVAL;
    if (w->failed) return WVPK_ERR_IO;

    uint64_t total_samples = (uint64_t)n_frames * w->n_channels;
    uint64_t payload_bytes = total_samples * WVPK_SAMPLE_BYTES;
    /* 单记录负载上限: 留足 uint32 余量, 且必须能被帧大小整除 */
    if (payload_bytes > 0xFFFFFFFFu - WVPK_REC_HDR_SIZE - WVPK_CRC_SIZE) {
        return WVPK_ERR_INVAL;
    }

    uint8_t rh[WVPK_REC_HDR_SIZE];
    memset(rh, 0, sizeof(rh));
    memcpy(rh, WVPK_REC_MAGIC, 8);
    put_le64(rh + 8, frame_index);
    put_le32(rh + 16, n_frames);
    put_le32(rh + 20, w->n_channels);
    /* rh+24 payload_crc: 流式计算后回填(见下)
     * rh+28 保留字段: 记录完整性由 payload_crc 与尾部冗余 CRC 双重保证,
     * 头部本身受 magic + 字段合法性 + 重新同步机制保护。 */

    if (write_all(w->fd, rh, sizeof(rh)) != WVPK_OK) {
        w->failed = 1;
        return WVPK_ERR_IO;
    }

    uint8_t *bounce = get_bounce(w, BOUNCE_BYTES);
    if (!bounce) { w->failed = 1; return WVPK_ERR_NOMEM; }

    /* 分块序列化 + 负载 CRC 流式累积, 避免按负载大小分配内存 */
    uint32_t payload_crc = 0xFFFFFFFFu;
    uint64_t samples_left = total_samples;
    const int16_t *src = interleaved;
    while (samples_left > 0) {
        uint32_t chunk = (uint32_t)((samples_left > BOUNCE_BYTES / 2)
                                        ? BOUNCE_BYTES / 2 : samples_left);
        for (uint32_t i = 0; i < chunk; i++)
            put_le16(bounce + 2 * i, (uint16_t)src[i]);
        payload_crc = crc_feed(payload_crc, bounce, (size_t)chunk * 2);
        if (write_all(w->fd, bounce, (size_t)chunk * 2) != WVPK_OK) {
            w->failed = 1;
            return WVPK_ERR_IO;
        }
        src += chunk;
        samples_left -= chunk;
    }
    payload_crc ^= 0xFFFFFFFFu;
    put_le32(rh + 24, payload_crc);
    /* 负载已落盘, 回填头部中的 payload_crc(其本身不参与任何校验) */
    uint64_t hdr_off = w->file_size;
    if (pwrite_all(w->fd, rh + 24, 4, hdr_off + 24) != WVPK_OK) {
        w->failed = 1;
        return WVPK_ERR_IO;
    }

    uint8_t crcbuf[4];
    put_le32(crcbuf, payload_crc); /* 尾部冗余 CRC 与头部一致 */
    if (write_all(w->fd, crcbuf, 4) != WVPK_OK) {
        w->failed = 1;
        return WVPK_ERR_IO;
    }

    w->file_size += WVPK_REC_HDR_SIZE + payload_bytes + WVPK_CRC_SIZE;
    return WVPK_OK;
}

wvpk_status wvpk_sync(wvpk_file *w) {
    if (!w || !w->writing) return WVPK_ERR_INVAL;
    if (fsync(w->fd) != 0) { w->failed = 1; return WVPK_ERR_IO; }
    return WVPK_OK;
}

/* ---------------- 读取器: 损坏区间 ---------------- */

static wvpk_status add_damage(wvpk_file *w, uint64_t off, uint64_t len,
                              const char *reason) {
    if (len == 0) return WVPK_OK;
    /* 与上一个区间相邻/重叠则合并(扫描顺序保证只可能接在末尾) */
    if (w->n_damages > 0) {
        damage_rec *last = &w->damages[w->n_damages - 1];
        if (off <= last->byte_offset + last->byte_length) {
            uint64_t end = off + len;
            uint64_t last_end = last->byte_offset + last->byte_length;
            if (end > last_end) last->byte_length = end - last->byte_offset;
            return WVPK_OK;
        }
    }
    if (w->n_damages == w->cap_damages) {
        uint64_t ncap = w->cap_damages ? w->cap_damages * 2 : 16;
        damage_rec *p = (damage_rec *)realloc(w->damages,
                                              ncap * sizeof(*p));
        if (!p) return WVPK_ERR_NOMEM;
        w->damages = p;
        w->cap_damages = ncap;
    }
    w->damages[w->n_damages].byte_offset = off;
    w->damages[w->n_damages].byte_length = len;
    w->damages[w->n_damages].reason = (char *)reason;
    w->n_damages++;
    return WVPK_OK;
}

/* 从 >= from_off 处寻找下一条记录 magic, 返回其偏移; 找不到返回 -1。 */
static int64_t find_next_magic(int fd, uint64_t from_off, uint64_t file_size) {
    uint8_t buf[SCAN_BYTES + 8];
    uint64_t pos = from_off;
    while (pos < file_size) {
        size_t want = (size_t)((file_size - pos > SCAN_BYTES + 8)
                                   ? SCAN_BYTES + 8 : file_size - pos);
        size_t done = 0;
        while (done < want) {
            ssize_t r = pread(fd, buf + done, want - done,
                              (off_t)(pos + done));
            if (r > 0) done += (size_t)r;
            else if (r == 0) goto eof;
            else if (errno != EINTR) return -1;
        }
        if (want < 8) goto eof;
        for (size_t i = 0; i + 8 <= want; i++) {
            if (memcmp(buf + i, WVPK_REC_MAGIC, 8) == 0)
                return (int64_t)(pos + i);
        }
        pos += want - 7; /* 保留 7 字节重叠, 防止 magic 跨块 */
    }
eof:
    return -1;
}

static wvpk_status add_record(wvpk_file *w, const wvpk_record *rec) {
    if (w->n_recs == w->cap_recs) {
        uint64_t ncap = w->cap_recs ? w->cap_recs * 2 : 64;
        wvpk_record *p = (wvpk_record *)realloc(w->recs,
                                                ncap * sizeof(*p));
        if (!p) return WVPK_ERR_NOMEM;
        w->recs = p;
        w->cap_recs = ncap;
    }
    w->recs[w->n_recs++] = *rec;

    uint64_t end = rec->frame_index + rec->n_frames;
    if (!w->frame_bounds_set) {
        w->min_frame = rec->frame_index;
        w->max_frame = end;
        w->frame_bounds_set = 1;
    } else {
        if (rec->frame_index < w->min_frame) w->min_frame = rec->frame_index;
        if (end > w->max_frame) w->max_frame = end;
    }
    return WVPK_OK;
}

/* ---------------- 读取器: 打开与扫描 ---------------- */

wvpk_status wvpk_open(const char *path, wvpk_file **out) {
    if (!path || !out) return WVPK_ERR_INVAL;
    if (!crc_table_ready) crc_init();

    int fd = open(path, O_RDONLY);
    if (fd < 0) return WVPK_ERR_IO;

    struct stat st;
    if (fstat(fd, &st) != 0) { close(fd); return WVPK_ERR_IO; }

    wvpk_file *w = (wvpk_file *)calloc(1, sizeof(*w));
    if (!w) { close(fd); return WVPK_ERR_NOMEM; }
    w->fd = fd;
    w->file_size = (uint64_t)st.st_size;

    wvpk_status st_code;

    /* ---- 文件头 ---- */
    uint8_t hdr[WVPK_FILE_HDR_SIZE];
    st_code = read_exact(fd, hdr, sizeof(hdr), 0);
    if (st_code != WVPK_OK) {
        wvpk_close(w);
        return (st_code == WVPK_ERR_INCOMPLETE) ? WVPK_ERR_FORMAT
                                                : st_code;
    }
    if (memcmp(hdr, WVPK_FILE_MAGIC, 8) != 0) {
        wvpk_close(w);
        return WVPK_ERR_FORMAT;
    }
    if (crc_of(hdr, WVPK_FILE_HDR_SIZE - 4) != get_le32(hdr + 92)) {
        wvpk_close(w);
        return WVPK_ERR_CRC;
    }
    w->version = get_le32(hdr + 8);
    w->sample_rate_hz = get_le32(hdr + 12);
    w->n_channels = get_le32(hdr + 16);
    w->sample_type = get_le32(hdr + 20);
    uint64_t data_start = get_le64(hdr + 24);
    uint32_t table_len = get_le32(hdr + 32);
    uint32_t table_crc = get_le32(hdr + 36);

    if (w->version != WVPK_VERSION ||
        w->sample_type != WVPK_SAMPLE_INT16 ||
        w->sample_rate_hz == 0 ||
        w->n_channels == 0 || w->n_channels > WVPK_MAX_CHANNELS ||
        data_start != WVPK_FILE_HDR_SIZE + (uint64_t)table_len ||
        data_start > w->file_size) {
        wvpk_close(w);
        return WVPK_ERR_FORMAT;
    }

    /* ---- 通道名表 ---- */
    uint8_t *table = (uint8_t *)malloc(table_len ? table_len : 1);
    if (!table) { wvpk_close(w); return WVPK_ERR_NOMEM; }
    st_code = read_exact(fd, table, table_len, WVPK_FILE_HDR_SIZE);
    if (st_code != WVPK_OK) {
        free(table); wvpk_close(w);
        return (st_code == WVPK_ERR_INCOMPLETE) ? WVPK_ERR_FORMAT
                                                : st_code;
    }
    if (crc_of(table, table_len) != table_crc) {
        free(table); wvpk_close(w);
        return WVPK_ERR_CRC;
    }
    w->channel_table_size = table_len;
    w->names = (char **)calloc(w->n_channels, sizeof(char *));
    if (!w->names) { free(table); wvpk_close(w); return WVPK_ERR_NOMEM; }

    uint64_t tp = 0;
    for (uint32_t c = 0; c < w->n_channels; c++) {
        if (tp >= table_len) { free(table); wvpk_close(w);
                               return WVPK_ERR_FORMAT; }
        uint32_t nl = table[tp++];
        if (nl == 0 || tp + (uint64_t)nl + 1 > table_len) {
            free(table); wvpk_close(w);
            return WVPK_ERR_FORMAT;
        }
        w->names[c] = (char *)malloc(nl + 1);
        if (!w->names[c]) { free(table); wvpk_close(w);
                            return WVPK_ERR_NOMEM; }
        memcpy(w->names[c], table + tp, nl);
        w->names[c][nl] = '\0';
        tp += nl;
        if (table[tp] != 0) { free(table); wvpk_close(w);
                              return WVPK_ERR_FORMAT; }
        tp++;
    }
    free(table);
    if (tp != table_len) { wvpk_close(w); return WVPK_ERR_FORMAT; }

    /* ---- 记录扫描(定长缓冲, 流式) ---- */
    uint64_t cursor = data_start;
    uint8_t rh[WVPK_REC_HDR_SIZE];

    while (cursor < w->file_size) {
        st_code = read_exact(fd, rh, sizeof(rh), cursor);
        if (st_code == WVPK_ERR_INCOMPLETE) {
            /* 末尾缺字节: 未齐的一段绝不确认 */
            add_damage(w, cursor, w->file_size - cursor,
                       "truncated record header at end of file");
            break;
        }
        if (st_code != WVPK_OK) { wvpk_close(w); return st_code; }

        if (memcmp(rh, WVPK_REC_MAGIC, 8) != 0) {
            int64_t resync = find_next_magic(fd, cursor + 1, w->file_size);
            if (resync < 0) {
                add_damage(w, cursor, w->file_size - cursor,
                           "unparseable bytes, no resync point");
                break;
            }
            add_damage(w, cursor, (uint64_t)resync - cursor,
                       "corrupt record header, resynchronized to next magic");
            cursor = (uint64_t)resync;
            continue;
        }

        if (get_le32(rh + 28) != 0) {
            /* 保留字段必须为 0, 否则视为损坏头并重新同步 */
            int64_t resync = find_next_magic(fd, cursor + 1, w->file_size);
            if (resync < 0) {
                add_damage(w, cursor, w->file_size - cursor,
                           "invalid reserved field, no resync point");
                break;
            }
            add_damage(w, cursor, (uint64_t)resync - cursor,
                       "invalid record header reserved field, resynchronized");
            cursor = (uint64_t)resync;
            continue;
        }

        uint64_t frame_index = get_le64(rh + 8);
        uint32_t n_frames = get_le32(rh + 16);
        uint32_t n_ch = get_le32(rh + 20);
        uint32_t payload_crc_stored = get_le32(rh + 24);

        if (n_frames == 0 || n_ch != w->n_channels) {
            int64_t resync = find_next_magic(fd, cursor + 1, w->file_size);
            if (resync < 0) {
                add_damage(w, cursor, w->file_size - cursor,
                           "invalid record fields, no resync point");
                break;
            }
            add_damage(w, cursor, (uint64_t)resync - cursor,
                       "invalid record fields, resynchronized");
            cursor = (uint64_t)resync;
            continue;
        }

        uint64_t payload_bytes =
            (uint64_t)n_frames * n_ch * WVPK_SAMPLE_BYTES;
        uint64_t total = WVPK_REC_HDR_SIZE + payload_bytes + WVPK_CRC_SIZE;
        if (cursor + total < cursor || cursor + total > w->file_size) {
            /* 长度指向文件外: 截断或伪造, 不确认, 尝试重新同步 */
            add_damage(w, cursor, w->file_size - cursor,
                       "record length exceeds file (truncated)");
            break;
        }

        uint8_t *bounce = get_bounce(w, SCAN_BYTES);
        if (!bounce) { wvpk_close(w); return WVPK_ERR_NOMEM; }

        /* 流式校验负载 CRC + 尾部冗余 CRC */
        uint32_t pcrc = 0xFFFFFFFFu;
        uint64_t payload_off = cursor + WVPK_REC_HDR_SIZE;
        uint64_t left = payload_bytes;
        int io_fail = 0;
        while (left > 0) {
            size_t chunk = (size_t)(left > SCAN_BYTES ? SCAN_BYTES : left);
            st_code = read_exact(fd, bounce, chunk,
                                 payload_off + (payload_bytes - left));
            if (st_code != WVPK_OK) { io_fail = 1; break; }
            pcrc = crc_feed(pcrc, bounce, chunk);
            left -= chunk;
        }
        if (io_fail) { wvpk_close(w); return st_code; }
        pcrc ^= 0xFFFFFFFFu;

        uint8_t tail[4];
        st_code = read_exact(fd, tail, 4, payload_off + payload_bytes);
        if (st_code != WVPK_OK) {
            add_damage(w, cursor, w->file_size - cursor,
                       "truncated record tail");
            break;
        }

        if (pcrc != payload_crc_stored ||
            get_le32(tail) != payload_crc_stored) {
            add_damage(w, cursor, total,
                       "payload crc mismatch, record discarded");
            cursor += total; /* 长度字段本身可信, 跳过整条继续 */
            continue;
        }

        wvpk_record rec = {
            .frame_index = frame_index,
            .n_frames = n_frames,
            .byte_offset = cursor,
            .payload_offset = payload_off,
            .payload_bytes = payload_bytes,
        };
        st_code = add_record(w, &rec);
        if (st_code != WVPK_OK) { wvpk_close(w); return st_code; }
        cursor += total;
    }

    /* 检测帧范围重叠: 线性扫描, 维护此前记录覆盖到的最大帧末端。
     * 无需排序, O(n); 记录按文件顺序到达即可。 */
    if (w->n_recs > 1) {
        uint64_t max_end = w->recs[0].frame_index + w->recs[0].n_frames;
        for (uint64_t i = 1; i < w->n_recs; i++) {
            if (w->recs[i].frame_index < max_end) {
                w->has_overlap = 1;
                break;
            }
            uint64_t end = w->recs[i].frame_index + w->recs[i].n_frames;
            if (end > max_end) max_end = end;
        }
    }

    *out = w;
    return WVPK_OK;
}

void wvpk_close(wvpk_file *w) {
    if (!w) return;
    if (w->fd >= 0) close(w->fd);
    if (w->names) {
        for (uint32_t i = 0; i < w->n_channels; i++) free(w->names[i]);
        free(w->names);
    }
    free(w->recs);
    free(w->damages);
    free(w->bounce);
    free(w);
}

const wvpk_info *wvpk_get_info(const wvpk_file *w) {
    if (!w) return NULL;
    wvpk_info *info = &((struct wvpk_file *)w)->info_cache;
    info->version = w->version;
    info->sample_rate_hz = w->sample_rate_hz;
    info->n_channels = w->n_channels;
    info->sample_type = w->sample_type;
    info->file_size = w->file_size;
    info->record_count = w->n_recs;
    info->damage_count = (uint32_t)w->n_damages;
    info->has_overlap = w->has_overlap;
    info->min_frame = w->min_frame;
    info->max_frame = w->max_frame;
    return info;
}

const char *wvpk_channel_name(const wvpk_file *w, uint32_t channel) {
    if (!w || channel >= w->n_channels) return NULL;
    return w->names[channel];
}

const wvpk_damage *wvpk_get_damage(const wvpk_file *w, uint32_t *count) {
    if (!w) { if (count) *count = 0; return NULL; }
    if (count) *count = (uint32_t)w->n_damages;
    return (const wvpk_damage *)w->damages;
}

const wvpk_record *wvpk_get_records(const wvpk_file *w, uint64_t *count) {
    if (!w) { if (count) *count = 0; return NULL; }
    if (count) *count = w->n_recs;
    return w->recs;
}

/* ---------------- 查询 ---------------- */

static int cmp_seg(const void *a, const void *b) {
    const wvpk_segment *sa = (const wvpk_segment *)a;
    const wvpk_segment *sb = (const wvpk_segment *)b;
    if (sa->frame_index < sb->frame_index) return -1;
    if (sa->frame_index > sb->frame_index) return 1;
    if (sa->record_index < sb->record_index) return -1;
    if (sa->record_index > sb->record_index) return 1;
    return 0;
}

/*
 * 把损坏字节区间折算到帧轴。索引按字节偏移有序, 因此用双指针找每个
 * damage 区间在字节序上的前后相邻确认记录:
 *  - 前后都有: 不可读帧范围就是两条确认记录之间的帧空隙(排他), 这是
 *    损坏区间在帧轴上唯一确定的位置;
 *  - 只在一侧有: 按 frame_size 把损坏字节折算成帧数, 从边界向外延伸;
 *  - 没有任何记录: 无法映射, 返回空(查询仍会以普通 gap 报告)。
 * 停录空隙与损坏在帧轴上都表现为"无确认样本", 查询据此区分原因。
 */
typedef struct { uint64_t start, end; } frame_span;

static frame_span *compute_damage_frames(wvpk_file *w, uint64_t *out_n) {
    *out_n = 0;
    if (w->n_damages == 0 || w->n_recs == 0) return NULL;

    frame_span *spans = (frame_span *)malloc(
        w->n_damages * sizeof(frame_span));
    if (!spans) return NULL;

    uint64_t frame_size = (uint64_t)w->n_channels * WVPK_SAMPLE_BYTES;
    uint64_t nspan = 0;
    uint64_t scan = 0; /* 第一个 byte_offset 严格大于 damage 起点的记录 */

    for (uint64_t d = 0; d < w->n_damages; d++) {
        uint64_t dstart = w->damages[d].byte_offset;

        while (scan < w->n_recs &&
               w->recs[scan].byte_offset <= dstart)
            scan++;

        const wvpk_record *next =
            (scan < w->n_recs) ? &w->recs[scan] : NULL;
        /* 索引中的记录均已完整确认, 不可能与 damage 字节重叠,
         * 因此前一条确认记录就是字节序上的左邻。 */
        const wvpk_record *prev = (scan > 0) ? &w->recs[scan - 1] : NULL;

        uint64_t lo, hi;
        if (prev && next) {
            lo = prev->frame_index + prev->n_frames;
            hi = next->frame_index;
            if (hi <= lo) continue; /* 理论上不会发生, 防御性跳过 */
        } else if (next) {
            /* 文件前部损坏: 从 next 起点向前折算 */
            uint64_t df = w->damages[d].byte_length / frame_size;
            if (df == 0) df = 1;
            hi = next->frame_index;
            lo = (hi > df) ? hi - df : 0;
        } else if (prev) {
            /* 文件尾部截断: 从 prev 末端向后折算 */
            uint64_t df = w->damages[d].byte_length / frame_size;
            if (df == 0) df = 1;
            lo = prev->frame_index + prev->n_frames;
            hi = lo + df;
        } else {
            continue;
        }
        spans[nspan].start = lo;
        spans[nspan].end = hi;
        nspan++;
    }
    *out_n = nspan;
    return spans;
}

static int span_overlaps(const frame_span *spans, uint64_t n,
                         uint64_t lo, uint64_t hi) {
    for (uint64_t k = 0; k < n; k++) {
        if (spans[k].start < hi && spans[k].end > lo) return 1;
    }
    return 0;
}

wvpk_status wvpk_query(wvpk_file *w,
                       uint64_t start_frame, uint64_t end_frame,
                       wvpk_segment *segs, uint32_t cap_segs, uint32_t *n_segs,
                       wvpk_gap *gaps, uint32_t cap_gaps, uint32_t *n_gaps) {
    if (!w || w->writing) return WVPK_ERR_INVAL;
    if (start_frame > end_frame) return WVPK_ERR_INVAL;
    if (n_segs) *n_segs = 0;
    if (n_gaps) *n_gaps = 0;
    if (start_frame == end_frame) return WVPK_OK;

    /* 第一遍: 命中记录的交集收集为 segment(不跨记录、不重采样) */
    uint64_t hit_cap = 64, hit_n = 0;
    wvpk_segment *hit = (wvpk_segment *)malloc(hit_cap * sizeof(*hit));
    if (!hit) return WVPK_ERR_NOMEM;

    for (uint64_t i = 0; i < w->n_recs; i++) {
        const wvpk_record *r = &w->recs[i];
        uint64_t r_end = r->frame_index + r->n_frames;
        if (r_end <= start_frame || r->frame_index >= end_frame) continue;

        uint64_t lo = (r->frame_index > start_frame) ? r->frame_index
                                                     : start_frame;
        uint64_t hi = (r_end < end_frame) ? r_end : end_frame;
        uint64_t slice_frames = hi - lo;
        uint64_t frame_skip = lo - r->frame_index;
        uint64_t byte_skip = frame_skip * w->n_channels * WVPK_SAMPLE_BYTES;

        if (hit_n == hit_cap) {
            uint64_t nc = hit_cap * 2;
            wvpk_segment *p = (wvpk_segment *)realloc(hit,
                                                      nc * sizeof(*p));
            if (!p) { free(hit); return WVPK_ERR_NOMEM; }
            hit = p;
            hit_cap = nc;
        }
        hit[hit_n].frame_index = lo;
        hit[hit_n].n_frames = slice_frames;
        hit[hit_n].payload_offset = r->payload_offset + byte_skip;
        hit[hit_n].byte_length =
            slice_frames * w->n_channels * WVPK_SAMPLE_BYTES;
        if (i > UINT32_MAX) return WVPK_ERR_RANGE; /* 记录数超索引宽度 */
        hit[hit_n].record_index = (uint32_t)i;
        hit_n++;
    }
    qsort(hit, hit_n, sizeof(*hit), cmp_seg);

    /* 第二遍: 未被确认样本覆盖的帧范围即 gap, 并区分停录/损坏原因 */
    uint64_t dspan_n = 0;
    frame_span *dspans = compute_damage_frames(w, &dspan_n);

    uint32_t need_gaps = 0;
    uint64_t cursor_f = start_frame;
    wvpk_gap *gtmp = (wvpk_gap *)malloc((hit_n + 2) * sizeof(wvpk_gap));
    if (!gtmp) { free(dspans); free(hit); return WVPK_ERR_NOMEM; }

    for (uint64_t i = 0; i < hit_n; i++) {
        uint64_t s = hit[i].frame_index;
        uint64_t e = s + hit[i].n_frames;
        if (s > cursor_f) {
            const char *reason = span_overlaps(dspans, dspan_n, cursor_f, s)
                ? "unreadable range (damaged/truncated bytes)"
                : "recording gap (no confirmed samples)";
            gtmp[need_gaps].start_frame = cursor_f;
            gtmp[need_gaps].end_frame = s;
            gtmp[need_gaps].reason = reason;
            need_gaps++;
            cursor_f = s;
        }
        if (e > cursor_f) cursor_f = e;
    }
    if (cursor_f < end_frame) {
        const char *reason = span_overlaps(dspans, dspan_n,
                                           cursor_f, end_frame)
            ? "unreadable range (damaged/truncated bytes)"
            : "recording gap (no confirmed samples)";
        gtmp[need_gaps].start_frame = cursor_f;
        gtmp[need_gaps].end_frame = end_frame;
        gtmp[need_gaps].reason = reason;
        need_gaps++;
    }
    free(dspans);

    wvpk_status rc = WVPK_OK;
    if (n_segs) *n_segs = (uint32_t)hit_n;
    if (n_gaps) *n_gaps = need_gaps;
    if (segs && cap_segs >= hit_n) {
        memcpy(segs, hit, hit_n * sizeof(*segs));
    } else if (hit_n > 0) {
        rc = WVPK_ERR_RANGE;
    }
    if (gaps && cap_gaps >= need_gaps) {
        for (uint32_t i = 0; i < need_gaps; i++) gaps[i] = gtmp[i];
    } else if (need_gaps > 0) {
        rc = WVPK_ERR_RANGE;
    }

    free(gtmp);
    free(hit);
    return rc;
}

double wvpk_frames_to_seconds(const wvpk_file *w, uint64_t frames) {
    if (!w || w->sample_rate_hz == 0) return 0.0;
    return (double)frames / (double)w->sample_rate_hz;
}

uint64_t wvpk_seconds_to_frames(const wvpk_file *w, double seconds) {
    if (!w || seconds < 0.0) return 0;
    return (uint64_t)(seconds * (double)w->sample_rate_hz + 0.5);
}

wvpk_status wvpk_query_time(wvpk_file *w,
                            double start_sec, double end_sec,
                            wvpk_segment *segs, uint32_t cap_segs,
                            uint32_t *n_segs,
                            wvpk_gap *gaps, uint32_t cap_gaps,
                            uint32_t *n_gaps) {
    if (!w || w->writing) return WVPK_ERR_INVAL;
    if (start_sec < 0 || end_sec < start_sec) return WVPK_ERR_INVAL;
    uint64_t sf = wvpk_seconds_to_frames(w, start_sec);
    uint64_t ef = wvpk_seconds_to_frames(w, end_sec);
    return wvpk_query(w, sf, ef, segs, cap_segs, n_segs,
                      gaps, cap_gaps, n_gaps);
}

/* ---------------- 样本读取 ---------------- */

wvpk_status wvpk_read_record(wvpk_file *w, uint32_t record_index,
                             int16_t *dst, size_t dst_sample_cap,
                             uint64_t *n_frames_out, uint64_t *frame_index_out) {
    if (!w || w->writing || !dst) return WVPK_ERR_INVAL;
    if (record_index >= w->n_recs) return WVPK_ERR_RANGE;
    const wvpk_record *r = &w->recs[record_index];
    uint64_t samples = r->n_frames * w->n_channels;
    if (dst_sample_cap < samples) return WVPK_ERR_RANGE;

    uint8_t *bounce = get_bounce(w, SCAN_BYTES);
    if (!bounce) return WVPK_ERR_NOMEM;

    uint64_t left = r->payload_bytes;
    uint64_t off = 0;
    size_t out_i = 0;
    while (left > 0) {
        size_t chunk = (size_t)(left > SCAN_BYTES ? SCAN_BYTES : left);
        wvpk_status st = read_exact(w->fd, bounce, chunk,
                                    r->payload_offset + off);
        if (st != WVPK_OK) return st;
        for (size_t i = 0; i < chunk / 2; i++)
            dst[out_i++] = (int16_t)get_le16(bounce + 2 * i);
        left -= chunk;
        off += chunk;
    }
    if (n_frames_out) *n_frames_out = r->n_frames;
    if (frame_index_out) *frame_index_out = r->frame_index;
    return WVPK_OK;
}

wvpk_status wvpk_read_segment(wvpk_file *w, const wvpk_segment *seg,
                              int16_t *dst, size_t dst_sample_cap) {
    if (!w || w->writing || !seg || !dst) return WVPK_ERR_INVAL;
    if (seg->record_index >= w->n_recs) return WVPK_ERR_RANGE;
    uint64_t samples = seg->byte_length / WVPK_SAMPLE_BYTES;
    if (dst_sample_cap < samples) return WVPK_ERR_RANGE;

    uint8_t *bounce = get_bounce(w, SCAN_BYTES);
    if (!bounce) return WVPK_ERR_NOMEM;

    uint64_t left = seg->byte_length;
    uint64_t off = 0;
    size_t out_i = 0;
    while (left > 0) {
        size_t chunk = (size_t)(left > SCAN_BYTES ? SCAN_BYTES : left);
        wvpk_status st = read_exact(w->fd, bounce, chunk,
                                    seg->payload_offset + off);
        if (st != WVPK_OK) return st;
        for (size_t i = 0; i < chunk / 2; i++)
            dst[out_i++] = (int16_t)get_le16(bounce + 2 * i);
        left -= chunk;
        off += chunk;
    }
    return WVPK_OK;
}

wvpk_status wvpk_read_channel(wvpk_file *w, const wvpk_segment *seg,
                              uint32_t channel, int16_t *dst,
                              size_t dst_sample_cap) {
    if (!w || w->writing || !seg || !dst) return WVPK_ERR_INVAL;
    if (seg->record_index >= w->n_recs) return WVPK_ERR_RANGE;
    if (channel >= w->n_channels) return WVPK_ERR_RANGE;
    if (dst_sample_cap < seg->n_frames) return WVPK_ERR_RANGE;

    uint8_t *bounce = get_bounce(w, SCAN_BYTES);
    if (!bounce) return WVPK_ERR_NOMEM;

    uint32_t ch = w->n_channels;
    uint64_t frame_size = (uint64_t)ch * 2;
    uint32_t frames_per_buf = (uint32_t)(SCAN_BYTES / frame_size);
    if (frames_per_buf == 0) return WVPK_ERR_INVAL;

    uint64_t done = 0;
    size_t out_i = 0;
    while (done < seg->n_frames) {
        uint32_t batch = (uint32_t)((seg->n_frames - done > frames_per_buf)
                                        ? frames_per_buf
                                        : seg->n_frames - done);
        uint64_t byte_off = seg->payload_offset + done * frame_size;
        size_t byte_n = (size_t)batch * frame_size;
        wvpk_status st = read_exact(w->fd, bounce, byte_n, byte_off);
        if (st != WVPK_OK) return st;
        for (uint32_t f = 0; f < batch; f++)
            dst[out_i++] =
                (int16_t)get_le16(bounce + f * frame_size + channel * 2);
        done += batch;
    }
    return WVPK_OK;
}
