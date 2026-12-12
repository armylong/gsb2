/*
 * tide_archive.c — 归档格式读写核心实现
 *
 * 线缆格式全部小端, 固定尺寸:
 *   片段头 64B | 记录 32B * N | 片段头 64B | ... | 归档尾 64B(可选)
 * 每个片段头/载荷/单记录各带 CRC32, 片段可独立校验;
 * 损坏片段之后靠魔数重同步, 下一个完好片段照常读取。
 */
#include "tide_archive.h"
#include "tide_crc.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* ================================================================== */
/* 内存记账: 所有库内分配经过 xalloc, 硬上限 32MB                       */
/* ================================================================== */

static size_t g_mem_cur = 0;
static size_t g_mem_peak = 0;
#define MEM_HDR 16u
#define MEM_CANARY 0x54494445u /* "TIDE" */

static void *xalloc(size_t n, int zero) {
    if (n == 0) n = 1;
    if (n > TIDE_MEMORY_LIMIT || g_mem_cur + n > TIDE_MEMORY_LIMIT)
        return NULL;
    uint8_t *blk = (uint8_t *)(zero ? calloc(1, n + MEM_HDR)
                                    : malloc(n + MEM_HDR));
    if (!blk) return NULL;
    uint64_t sz = (uint64_t)n;
    uint32_t can = MEM_CANARY;
    memcpy(blk, &sz, 8);
    memcpy(blk + 8, &can, 4);
    g_mem_cur += n;
    if (g_mem_cur > g_mem_peak) g_mem_peak = g_mem_cur;
    return blk + MEM_HDR;
}
static void *xmalloc(size_t n) { return xalloc(n, 0); }
static void *xcalloc(size_t n) { return xalloc(n, 1); }
static void xfree(void *p) {
    if (!p) return;
    uint8_t *blk = (uint8_t *)p - MEM_HDR;
    uint64_t sz; uint32_t can;
    memcpy(&sz, blk, 8);
    memcpy(&can, blk + 8, 4);
    if (can != MEM_CANARY) abort(); /* 内部堆破坏, 立即终止 */
    g_mem_cur -= (size_t)sz;
    free(blk);
}
static void *xrealloc(void *p, size_t n) {
    if (!p) return xmalloc(n);
    uint8_t *old = (uint8_t *)p - MEM_HDR;
    uint64_t oldsz;
    memcpy(&oldsz, old, 8);
    if (n == 0) n = 1;
    if (n > TIDE_MEMORY_LIMIT) return NULL;
    if (g_mem_cur - (size_t)oldsz + n > TIDE_MEMORY_LIMIT) return NULL;
    uint8_t *blk = (uint8_t *)realloc(old, n + MEM_HDR);
    if (!blk) return NULL;
    g_mem_cur = g_mem_cur - (size_t)oldsz + n;
    if (g_mem_cur > g_mem_peak) g_mem_peak = g_mem_cur;
    uint64_t sz = (uint64_t)n;
    uint32_t can = MEM_CANARY;
    memcpy(blk, &sz, 8);
    memcpy(blk + 8, &can, 4);
    return blk + MEM_HDR;
}
size_t tide_memory_peak(void)    { return g_mem_peak; }
size_t tide_memory_current(void) { return g_mem_cur; }
void tide_free(void *p) { xfree(p); }

/* ================================================================== */
/* 小端编解码 (不依赖主机字节序/对齐)                                  */
/* ================================================================== */

static void put_u16(uint8_t *p, uint16_t v) {
    p[0]=(uint8_t)v; p[1]=(uint8_t)(v>>8);
}
static void put_u32(uint8_t *p, uint32_t v) {
    p[0]=(uint8_t)v; p[1]=(uint8_t)(v>>8);
    p[2]=(uint8_t)(v>>16); p[3]=(uint8_t)(v>>24);
}
static void put_u64(uint8_t *p, uint64_t v) {
    for (int i=0;i<8;i++) p[i]=(uint8_t)(v>>(8*i));
}
static uint16_t get_u16(const uint8_t *p) {
    return (uint16_t)(p[0] | (p[1]<<8));
}
static uint32_t get_u32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1]<<8) |
           ((uint32_t)p[2]<<16) | ((uint32_t)p[3]<<24);
}
static uint64_t get_u64(const uint8_t *p) {
    uint64_t v=0;
    for (int i=0;i<8;i++) v |= (uint64_t)p[i] << (8*i);
    return v;
}
static int32_t get_i32(const uint8_t *p) {
    uint32_t u = get_u32(p); int32_t i; memcpy(&i,&u,4); return i;
}
static int64_t get_i64(const uint8_t *p) {
    uint64_t u = get_u64(p); int64_t i; memcpy(&i,&u,8); return i;
}

/* ================================================================== */
/* 线缆布局常量 (详见 docs/FORMAT.md)                                  */
/* ================================================================== */

/* 片段头 64 字节 */
#define FH_MAGIC        0
#define FH_VERSION      4   /* u16 */
#define FH_FLAGS        6   /* u8  */
#define FH_DEVICE       8   /* u32 */
#define FH_CYCLE        12  /* u32 */
#define FH_FIRST_SEQ    16  /* u32 */
#define FH_SEQ_MOD      20  /* u32 */
#define FH_PRECISION    24  /* i32 */
#define FH_REC_COUNT    28  /* u32 */
#define FH_PAYLOAD_LEN  32  /* u64 */
#define FH_FRAG_SEQ     40  /* u32 */
#define FH_PAYLOAD_CRC  44  /* u32 */
#define FH_HEADER_CRC   48  /* u32, 覆盖 0..47 */
/* 52..63 保留 */

/* 记录 32 字节 */
#define RC_SEQ          0   /* u32 */
#define RC_TIME         4   /* i64 */
#define RC_RAW          12  /* i64 */
#define RC_PRECISION    20  /* i32 */
#define RC_FLAGS        24  /* u8  */
/* 25..27 保留 */
#define RC_CRC          28  /* u32, 覆盖 0..27 */

/* 归档尾 64 字节 */
#define FF_MAGIC        0
#define FF_VERSION      4   /* u16 */
#define FF_DATA_LEN     8   /* u64 */
#define FF_FRAG_COUNT   16  /* u64 */
#define FF_REC_COUNT    24  /* u64 */
#define FF_ARCHIVE_CRC  32  /* u32: 数据区 CRC32 */
/* 36..39 保留 */
#define FF_FOOTER_CRC   40  /* u32, 覆盖 0..39 */
/* 44..63 保留 */

#define MAX_PAYLOAD_BYTES (8u*1024u*1024u)  /* 单片段载荷有界上限 */
#define READ_BUFFER_BYTES (128u*1024u)
#define INDEX_CAP_DEFAULT 100000u           /* 40B/条 ≈ 3.8MiB, 超限退化扫描 */
#define DEVICE_CAP        100000u

/* ================================================================== */
/* 有界缓冲文件读                                                      */
/* ================================================================== */

typedef struct {
    int fd;
    uint64_t base;      /* buf[0] 对应的文件偏移 */
    uint64_t pos;       /* 下一个读取位置 (逻辑文件偏移) */
    uint8_t *buf;
    size_t len, cur;
} bfile_t;

/* 打开缓冲读。成功则 fd 所有权移交 bfile (由 bf_close 关闭);
   失败时不触碰 fd, 由调用者负责关闭, 避免重复 close。 */
static int bf_open_fd(bfile_t *bf, int fd) {
    memset(bf, 0, sizeof(*bf));
    bf->buf = (uint8_t *)xmalloc(READ_BUFFER_BYTES);
    if (!bf->buf) return TIDE_ERR_NOMEM;
    bf->fd = fd;
    return 0;
}
static void bf_close(bfile_t *bf) {
    if (bf->fd >= 0) close(bf->fd);
    xfree(bf->buf);
    memset(bf, 0, sizeof(*bf));
}
static int bf_refill(bfile_t *bf) {
    ssize_t n = pread(bf->fd, bf->buf, READ_BUFFER_BYTES, (off_t)bf->pos);
    if (n < 0) {
        if (errno == EINTR) return bf_refill(bf);
        return TIDE_ERR_IO;
    }
    bf->base = bf->pos;
    bf->len = (size_t)n; bf->cur = 0;
    return n == 0 ? 1 : 0; /* 1=EOF */
}
static int bf_seek(bfile_t *bf, uint64_t off) {
    /* 落在当前缓冲区内只移动游标, 否则丢弃缓冲 */
    if (off >= bf->base && off < bf->base + bf->len) {
        bf->cur = (size_t)(off - bf->base);
        bf->pos = off;
        return 0;
    }
    bf->pos = off; bf->len = bf->cur = 0;
    return 0;
}
/* 精确读 n 字节; 返回 0 成功, 1 EOF(可能已部分拷贝), <0 错误 */
static int bf_read(bfile_t *bf, void *dst, size_t n) {
    uint8_t *out = (uint8_t *)dst;
    while (n) {
        if (bf->cur >= bf->len) {
            int e = bf_refill(bf);
            if (e) return e;
        }
        size_t take = bf->len - bf->cur;
        if (take > n) take = n;
        memcpy(out, bf->buf + bf->cur, take);
        bf->cur += take; bf->pos += take;
        out += take; n -= take;
    }
    return 0;
}
static int bf_read_at(int fd, uint64_t off, void *dst, size_t n) {
    uint8_t *out = (uint8_t *)dst;
    while (n) {
        ssize_t r = pread(fd, out, n, (off_t)off);
        if (r < 0) {
            if (errno == EINTR) continue;
            return TIDE_ERR_IO;
        }
        if (r == 0) return 1;
        out += r; off += (uint64_t)r; n -= (size_t)r;
    }
    return 0;
}

/* ================================================================== */
/* 片段头/记录 序列化与校验                                            */
/* ================================================================== */

typedef struct {
    uint8_t  flags;
    uint32_t device_id;
    uint32_t install_cycle;
    uint32_t first_seq;
    uint32_t seq_modulus;
    int32_t  precision;
    uint32_t record_count;
    uint64_t payload_len;
    uint32_t fragment_seq;
    uint32_t payload_crc;
} frag_hdr_t;

static void encode_header(uint8_t h[TIDE_HEADER_SIZE], const frag_hdr_t *f) {
    memset(h, 0, TIDE_HEADER_SIZE);
    put_u32(h+FH_MAGIC, TIDE_MAGIC);
    put_u16(h+FH_VERSION, TIDE_VERSION);
    h[FH_FLAGS] = f->flags;
    put_u32(h+FH_DEVICE, f->device_id);
    put_u32(h+FH_CYCLE, f->install_cycle);
    put_u32(h+FH_FIRST_SEQ, f->first_seq);
    put_u32(h+FH_SEQ_MOD, f->seq_modulus);
    put_u32(h+FH_PRECISION, (uint32_t)f->precision);
    put_u32(h+FH_REC_COUNT, f->record_count);
    put_u64(h+FH_PAYLOAD_LEN, f->payload_len);
    put_u32(h+FH_FRAG_SEQ, f->fragment_seq);
    put_u32(h+FH_PAYLOAD_CRC, f->payload_crc);
    uint32_t hc = tide_crc32(h, FH_HEADER_CRC);
    put_u32(h+FH_HEADER_CRC, hc);
}

/* 校验头并解码。返回 TIDE_OK 有效, 否则原因码 */
static tide_reason_t decode_header(const uint8_t h[TIDE_HEADER_SIZE],
                                   frag_hdr_t *f) {
    if (get_u32(h+FH_MAGIC) != TIDE_MAGIC) return TIDE_R_BAD_MAGIC;
    uint32_t stored = get_u32(h+FH_HEADER_CRC);
    if (tide_crc32(h, FH_HEADER_CRC) != stored) return TIDE_R_BAD_HEADER_CRC;
    if (get_u16(h+FH_VERSION) != TIDE_VERSION) return TIDE_R_BAD_HEADER_CRC;
    f->flags        = h[FH_FLAGS];
    f->device_id    = get_u32(h+FH_DEVICE);
    f->install_cycle= get_u32(h+FH_CYCLE);
    f->first_seq    = get_u32(h+FH_FIRST_SEQ);
    f->seq_modulus  = get_u32(h+FH_SEQ_MOD);
    f->precision    = get_i32(h+FH_PRECISION);
    f->record_count = get_u32(h+FH_REC_COUNT);
    f->payload_len  = get_u64(h+FH_PAYLOAD_LEN);
    f->fragment_seq = get_u32(h+FH_FRAG_SEQ);
    f->payload_crc  = get_u32(h+FH_PAYLOAD_CRC);
    if (f->record_count == 0 ||
        f->payload_len != (uint64_t)f->record_count * TIDE_RECORD_SIZE ||
        f->payload_len > MAX_PAYLOAD_BYTES ||
        (f->flags & ~(TIDE_F_FIRST_EPOCH | TIDE_F_HAS_WRAP)) != 0 ||
        (f->seq_modulus != 0 && f->first_seq >= f->seq_modulus))
        return TIDE_R_BAD_HEADER_CRC;
    return TIDE_OK;
}

static void encode_record(uint8_t out[TIDE_RECORD_SIZE],
                          const tide_record_t *r) {
    memset(out, 0, TIDE_RECORD_SIZE);
    put_u32(out+RC_SEQ, r->seq);
    put_u64(out+RC_TIME, (uint64_t)r->local_time_ms);
    put_u64(out+RC_RAW, (uint64_t)r->raw_reading);
    put_u32(out+RC_PRECISION, (uint32_t)r->precision);
    out[RC_FLAGS] = r->flags;
    uint32_t c = tide_crc32(out, RC_CRC);
    put_u32(out+RC_CRC, c);
}

/* 单记录解码, 同时按片段头交叉核验; 返回原因码 */
static tide_reason_t decode_record(const uint8_t raw[TIDE_RECORD_SIZE],
                                   const frag_hdr_t *fh,
                                   tide_record_t *r) {
    if (tide_crc32(raw, RC_CRC) != get_u32(raw+RC_CRC))
        return TIDE_R_BAD_RECORD_CRC;
    memset(r, 0, sizeof(*r));
    r->seq          = get_u32(raw+RC_SEQ);
    r->local_time_ms= get_i64(raw+RC_TIME);
    r->raw_reading  = get_i64(raw+RC_RAW);
    r->precision    = get_i32(raw+RC_PRECISION);
    r->flags        = raw[RC_FLAGS];
    r->device_id    = fh->device_id;
    r->install_cycle= fh->install_cycle;
    r->seq_modulus  = fh->seq_modulus;
    if (r->precision != fh->precision) return TIDE_R_PRECISION_CONFLICT;
    if (r->flags & ~TIDE_R_WRAP) return TIDE_R_BAD_FIELDS;
    if (fh->seq_modulus != 0 && r->seq >= fh->seq_modulus)
        return TIDE_R_BAD_FIELDS;
    return TIDE_OK;
}

/* 归档尾识别: 给定文件偏移, 判断是否为合法 TEOF 尾 */
static int footer_at(int fd, uint64_t filesize, uint64_t off) {
    if (off + TIDE_FOOTER_SIZE != filesize) return 0;
    uint8_t ff[TIDE_FOOTER_SIZE];
    if (bf_read_at(fd, off, ff, TIDE_FOOTER_SIZE) != 0) return 0;
    return get_u32(ff+FF_MAGIC) == TIDE_EOF_MAGIC &&
           tide_crc32(ff, FF_FOOTER_CRC) == get_u32(ff+FF_FOOTER_CRC) &&
           get_u16(ff+FF_VERSION) == TIDE_VERSION;
}

/* 从 start+1 起线性扫描下一个合法片段头; 每个字节只流过缓冲一次 */
static int resync(bfile_t *bf, int fd, uint64_t filesize, uint64_t start,
                  uint64_t *next_off) {
    uint64_t scan = start + 1;
    if (bf_seek(bf, scan)) return TIDE_ERR_IO;
    while (scan + TIDE_HEADER_SIZE <= filesize) {
        uint8_t b;
        int e = bf_read(bf, &b, 1);
        if (e == 1) break;
        if (e < 0) return e;
        if (b == (uint8_t)(TIDE_MAGIC & 0xFFu)) {
            uint8_t cand[TIDE_HEADER_SIZE];
            frag_hdr_t ch;
            if (bf_read_at(fd, scan, cand, TIDE_HEADER_SIZE) == 0 &&
                decode_header(cand, &ch) == TIDE_OK &&
                !footer_at(fd, filesize, scan)) {
                *next_off = scan;
                if (bf_seek(bf, scan)) return TIDE_ERR_IO;
                return 0;
            }
        }
        scan++;
    }
    return 1; /* 未找到 */
}

/* ================================================================== */
/* 索引条目 / 设备清单 / 读端                                          */
/* ================================================================== */

typedef struct {
    uint64_t offset;
    uint32_t device_id;
    uint32_t install_cycle;
    uint32_t first_seq;
    uint32_t seq_modulus;
    uint32_t record_count;
    uint32_t fragment_seq;
    int32_t  precision;
    uint8_t  flags;
} idx_entry_t;

struct tide_reader {
    int      fd;
    bfile_t  bf;
    uint64_t file_size;
    int      complete;          /* 合法归档尾存在且自洽 */
    uint64_t footer_data_len;
    uint32_t footer_archive_crc;

    idx_entry_t *idx;
    size_t       idx_n, idx_cap;
    int          idx_overflow;
    int          idx_built;

    uint32_t *devices;
    size_t    device_n, device_cap;

    tide_summary_t summary;
    int            summary_done;
};

tide_reader_t *tide_reader_open(const char *path) {
    tide_reader_t *r = (tide_reader_t *)xcalloc(sizeof(*r));
    if (!r) return NULL;
    r->fd = open(path, O_RDONLY);
    if (r->fd < 0) { xfree(r); return NULL; }
    struct stat st;
    if (fstat(r->fd, &st) < 0) { close(r->fd); xfree(r); return NULL; }
    r->file_size = (uint64_t)st.st_size;

    if (r->file_size >= TIDE_FOOTER_SIZE) {
        uint8_t ff[TIDE_FOOTER_SIZE];
        if (bf_read_at(r->fd, r->file_size - TIDE_FOOTER_SIZE, ff,
                       TIDE_FOOTER_SIZE) == 0 &&
            get_u32(ff+FF_MAGIC) == TIDE_EOF_MAGIC &&
            tide_crc32(ff, FF_FOOTER_CRC) == get_u32(ff+FF_FOOTER_CRC) &&
            get_u16(ff+FF_VERSION) == TIDE_VERSION) {
            r->footer_data_len = get_u64(ff+FF_DATA_LEN);
            r->footer_archive_crc = get_u32(ff+FF_ARCHIVE_CRC);
            /* 长度自相矛盾则归档尾不可信, 按不完整归档处理 */
            if (r->footer_data_len + TIDE_FOOTER_SIZE == r->file_size)
                r->complete = 1;
        }
    }
    int bfd = dup(r->fd);
    if (bfd < 0 || bf_open_fd(&r->bf, bfd)) {
        if (bfd >= 0) close(bfd);
        close(r->fd); xfree(r); return NULL;
    }
    r->idx_cap = INDEX_CAP_DEFAULT;
    r->idx = (idx_entry_t *)xmalloc(r->idx_cap * sizeof(idx_entry_t));
    r->device_cap = 16;
    r->devices = (uint32_t *)xmalloc(r->device_cap * sizeof(uint32_t));
    if (!r->idx || !r->devices) {
        tide_reader_close(r);
        return NULL;
    }
    return r;
}

int tide_reader_is_complete(const tide_reader_t *r) { return r->complete; }

static void remember_device(tide_reader_t *r, uint32_t dev) {
    for (size_t i = 0; i < r->device_n; i++)
        if (r->devices[i] == dev) return;
    if (r->device_n >= DEVICE_CAP) return;
    if (r->device_n == r->device_cap) {
        size_t nc = r->device_cap * 2;
        if (nc > DEVICE_CAP) nc = DEVICE_CAP;
        uint32_t *nd = (uint32_t *)xrealloc(r->devices,
                                            nc * sizeof(uint32_t));
        if (!nd) return;
        r->devices = nd; r->device_cap = nc;
    }
    r->devices[r->device_n++] = dev;
}

/* 仅扫片段头建索引; 损坏区线性重同步, 内存有界, 每字节只读一次 */
static int build_index(tide_reader_t *r) {
    if (r->idx_built) return 0;
    bfile_t *bf = &r->bf;
    if (bf_seek(bf, 0)) return TIDE_ERR_IO;
    uint64_t pos = 0;
    uint8_t hbuf[TIDE_HEADER_SIZE];
    while (pos + TIDE_HEADER_SIZE <= r->file_size) {
        if (footer_at(r->fd, r->file_size, pos)) break;
        int e = bf_read(bf, hbuf, TIDE_HEADER_SIZE);
        if (e) break;
        frag_hdr_t fh;
        if (decode_header(hbuf, &fh) != TIDE_OK) {
            uint64_t nxt;
            e = resync(bf, r->fd, r->file_size, pos, &nxt);
            if (e == 1) break;
            if (e < 0) return e;
            pos = nxt;
            continue;
        }
        remember_device(r, fh.device_id);
        if (r->idx_n < r->idx_cap) {
            idx_entry_t *ie = &r->idx[r->idx_n++];
            ie->offset = pos;
            ie->device_id = fh.device_id;
            ie->install_cycle = fh.install_cycle;
            ie->first_seq = fh.first_seq;
            ie->seq_modulus = fh.seq_modulus;
            ie->record_count = fh.record_count;
            ie->fragment_seq = fh.fragment_seq;
            ie->precision = fh.precision;
            ie->flags = fh.flags;
        } else {
            r->idx_overflow = 1;
        }
        pos += TIDE_HEADER_SIZE + fh.payload_len;
        if (pos > r->file_size) {
            /* 声明载荷越界(物理截断): 索引仍保留该片段, 查询泵重读时
               会按短读处理, 完整槽可抢救、残槽判无法确认; 到此结束 */
            break;
        }
        if (bf_seek(bf, pos)) return TIDE_ERR_IO;
    }
    r->idx_built = 1;
    return 0;
}

int tide_list_devices(tide_reader_t *r, uint32_t **ids, size_t *count) {
    if (!r || !ids || !count) return TIDE_ERR_ARG;
    int e = build_index(r);
    if (e) return e;
    if (r->device_n == 0) { *ids = NULL; *count = 0; return 0; }
    uint32_t *out = (uint32_t *)xmalloc(r->device_n * sizeof(uint32_t));
    if (!out) return TIDE_ERR_NOMEM;
    memcpy(out, r->devices, r->device_n * sizeof(uint32_t));
    *ids = out; *count = r->device_n;
    return 0;
}

/* ================================================================== */
/* 游标: 物理顺序 / 索引跳查 两种模式, 统一事件口径                     */
/* ================================================================== */

typedef struct {
    uint32_t device_id;
    uint32_t install_cycle;
    uint32_t last_seq;
    uint32_t seq_modulus;
    int      seen;
} key_state_t;

/* (设备,周期) -> 已声明精度; 单数组一次 realloc 原子增长, 避免并行数组
   分步重分配在内存压力下产生悬垂指针 */
typedef struct {
    uint32_t device_id;
    uint32_t install_cycle;
    int32_t  precision;
} prec_state_t;

struct tide_cursor {
    tide_reader_t *r;
    bfile_t bf;
    uint64_t pos;
    int finished;
    int index_mode;     /* 1=索引跳查, 0=物理顺序 */

    /* 过滤条件 (索引模式 + 物理退化路径共用) */
    int      filter_on;
    uint32_t f_dev;
    int64_t  f_cycle;   /* -1 任意周期 */
    uint32_t f_lo, f_hi;

    /* 事件队列 */
    tide_event_t *q;
    size_t qn, qcap;

    /* 间断跟踪 / 精度跟踪 */
    key_state_t *gs;
    size_t gsn, gscap;
    prec_state_t *ps;
    size_t   ps_n, ps_cap;

    /* 片段载荷缓冲 (有界) */
    uint8_t *payload;

    /* 摘要累加 (可选) */
    tide_summary_t *sum;
    uint32_t running_arch_crc;
};

static int ev_push(tide_cursor_t *c, const tide_event_t *ev) {
    if (c->qn == c->qcap) {
        size_t nc = c->qcap ? c->qcap * 2 : 32;
        tide_event_t *nq = (tide_event_t *)xrealloc(c->q,
                                                    nc * sizeof(*nq));
        if (!nq) return TIDE_ERR_NOMEM;
        c->q = nq; c->qcap = nc;
    }
    c->q[c->qn++] = *ev;
    return 0;
}

/* 入队并在内存失败时立即上抛, 杜绝静默丢事件 */
#define PUSH(c, evp) do { int _prc = ev_push((c), (evp)); \
                          if (_prc) return _prc; } while (0)

static key_state_t *state_find(key_state_t **arr, size_t *n, size_t *cap,
                               uint32_t dev, uint32_t cyc) {
    for (size_t i = 0; i < *n; i++)
        if ((*arr)[i].device_id == dev && (*arr)[i].install_cycle == cyc)
            return &(*arr)[i];
    if (*n == *cap) {
        size_t nc = *cap ? *cap * 2 : 16;
        key_state_t *ng = (key_state_t *)xrealloc(*arr, nc * sizeof(*ng));
        if (!ng) return NULL;
        *arr = ng; *cap = nc;
    }
    key_state_t *g = &(*arr)[(*n)++];
    memset(g, 0, sizeof(*g));
    g->device_id = dev; g->install_cycle = cyc;
    return g;
}

/* 同 (设备,周期) 精度必须一致; 矛盾时记录首个矛盾偏移。
   返回 TIDE_OK / TIDE_R_PRECISION_CONFLICT / TIDE_ERR_NOMEM */
static int precision_check(tide_cursor_t *c, uint32_t dev, uint32_t cyc,
                           int32_t prec, uint64_t off) {
    for (size_t i = 0; i < c->ps_n; i++) {
        if (c->ps[i].device_id == dev && c->ps[i].install_cycle == cyc) {
            if (c->ps[i].precision != prec) {
                if (c->sum &&
                    c->sum->precision_conflict_offset == UINT64_MAX)
                    c->sum->precision_conflict_offset = off;
                return TIDE_R_PRECISION_CONFLICT;
            }
            return TIDE_OK;
        }
    }
    if (c->ps_n == c->ps_cap) {
        size_t nc = c->ps_cap ? c->ps_cap * 2 : 16;
        prec_state_t *np = (prec_state_t *)xrealloc(c->ps,
                                                    nc * sizeof(*np));
        if (!np) return TIDE_ERR_NOMEM;   /* 单数组, 旧指针仍有效 */
        c->ps = np; c->ps_cap = nc;
    }
    c->ps[c->ps_n].device_id = dev;
    c->ps[c->ps_n].install_cycle = cyc;
    c->ps[c->ps_n].precision = prec;
    c->ps_n++;
    return TIDE_OK;
}

static int seq_in_filter(tide_cursor_t *c, uint32_t dev, uint32_t cyc,
                         uint32_t seq) {
    if (!c->filter_on) return 1;
    if (dev != c->f_dev) return 0;
    if (c->f_cycle >= 0 && (uint32_t)c->f_cycle != cyc) return 0;
    return seq >= c->f_lo && seq <= c->f_hi;
}

static tide_event_t base_ev(tide_event_kind_t k, uint64_t off,
                            uint32_t dev, uint32_t cyc) {
    tide_event_t e;
    memset(&e, 0, sizeof(e));
    e.kind = k; e.file_offset = off;
    e.device_id = dev; e.install_cycle = cyc;
    e.seq_start = e.seq_end = UINT32_MAX;
    return e;
}

/* 64 位计算编号区间, 饱和到 uint32, 防损坏头字段导致回绕 */
static uint32_t seq_sat_add(uint32_t base, uint64_t delta) {
    uint64_t v = (uint64_t)base + delta;
    return v > UINT32_MAX ? UINT32_MAX : (uint32_t)v;
}
/* 填 seq_start=first+slot0, seq_end=first+slot0+cnt-1, 均饱和 */
static void set_seq_span(tide_event_t *e, uint32_t first,
                         uint32_t slot0, uint32_t cnt) {
    e->seq_start = seq_sat_add(first, (uint64_t)slot0);
    e->seq_end = (cnt == 0) ? e->seq_start
                            : seq_sat_add(first,
                                          (uint64_t)slot0 + cnt - 1);
}

/* 依据模数, 在两条已确认编号之间产出 GAP 事件 (含回绕的两段)。
   所有区间边界用 64 位计算后饱和, 防损坏字段致 uint32 回绕。 */
static int emit_gaps(tide_cursor_t *c, uint32_t dev, uint32_t cyc,
                     uint32_t prev, uint32_t cur, uint32_t mod,
                     int wrapped, uint64_t off) {
    if (!wrapped) {
        /* cur 必须严格大于 prev+1 才有缺号; 64 位比较防 prev+1 回绕 */
        if ((uint64_t)cur <= (uint64_t)prev + 1u) return 0;
        tide_event_t e = base_ev(TIDE_EV_GAP, off, dev, cyc);
        e.seq_start = seq_sat_add(prev, 1);
        e.seq_end = cur - 1;   /* cur>prev+1>=1, 故 cur 不可能为 0 */
        if (seq_in_filter(c, dev, cyc, e.seq_start) ||
            seq_in_filter(c, dev, cyc, e.seq_end))
            return ev_push(c, &e);
        return 0;
    }
    if (mod != 0 && (uint64_t)prev + 1 < mod) {
        tide_event_t e = base_ev(TIDE_EV_GAP, off, dev, cyc);
        e.seq_start = seq_sat_add(prev, 1);
        e.seq_end = mod - 1;
        if (seq_in_filter(c, dev, cyc, e.seq_start) ||
            seq_in_filter(c, dev, cyc, e.seq_end)) {
            int rc = ev_push(c, &e); if (rc) return rc;
        }
    }
    if (cur > 0) {
        tide_event_t e = base_ev(TIDE_EV_GAP, off, dev, cyc);
        e.seq_start = 0; e.seq_end = cur - 1;
        if (seq_in_filter(c, dev, cyc, 0) ||
            seq_in_filter(c, dev, cyc, e.seq_end))
            return ev_push(c, &e);
    }
    return 0;
}

static tide_cursor_t *cursor_alloc(tide_reader_t *r) {
    tide_cursor_t *c = (tide_cursor_t *)xcalloc(sizeof(*c));
    if (!c) return NULL;
    c->r = r;
    c->qcap = 32;
    c->q = (tide_event_t *)xmalloc(c->qcap * sizeof(tide_event_t));
    c->payload = (uint8_t *)xmalloc(MAX_PAYLOAD_BYTES);
    if (!c->q || !c->payload) {
        xfree(c->q); xfree(c->payload); xfree(c);
        return NULL;
    }
    c->f_cycle = -1;
    return c;
}

tide_cursor_t *tide_cursor_open(tide_reader_t *r) {
    tide_cursor_t *c = cursor_alloc(r);
    if (!c) return NULL;
    int fd = dup(r->fd);
    if (fd < 0 || bf_open_fd(&c->bf, fd)) {
        if (fd >= 0) close(fd);
        xfree(c->q); xfree(c->payload); xfree(c);
        return NULL;
    }
    c->pos = 0;
    return c;
}

/* ================================================================== */
/* 物理顺序扫描                                                        */
/* ================================================================== */

static int cursor_pump(tide_cursor_t *c) {
    tide_reader_t *r = c->r;
    if (c->finished) return 0;

    while (c->qn == 0) {
        if (c->pos + TIDE_HEADER_SIZE > r->file_size) {
            /* 残尾连一个头都放不下: 缺尾/断头 (合法归档尾已在下方识别) */
            if (c->pos < r->file_size) {
                tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED, c->pos, 0, 0);
                ev.reason = TIDE_R_TRUNCATED_HEADER;
                if (c->sum) {
                    c->sum->unconfirmed_slots++;
                    if (c->sum->first_bad_offset == UINT64_MAX) {
                        c->sum->first_bad_offset = c->pos;
                        c->sum->first_bad_reason = ev.reason;
                    }
                }
                if (!c->filter_on) PUSH(c, &ev);
            }
            c->finished = 1;
            return 0;
        }
        if (footer_at(r->fd, r->file_size, c->pos)) {
            c->finished = 1;
            return 0;
        }
        uint8_t hbuf[TIDE_HEADER_SIZE];
        int e = bf_read(&c->bf, hbuf, TIDE_HEADER_SIZE);
        if (e) { c->finished = 1; return 0; }
        frag_hdr_t fh;
        tide_reason_t why = decode_header(hbuf, &fh);
        uint64_t frag_off = c->pos;

        if (why != TIDE_OK) {
            tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED, frag_off, 0, 0);
            ev.reason = why;
            if (c->sum) {
                c->sum->unconfirmed_slots++;
                if (c->sum->first_bad_offset == UINT64_MAX) {
                    c->sum->first_bad_offset = frag_off;
                    c->sum->first_bad_reason = why;
                }
            }
            if (!c->filter_on) PUSH(c, &ev);
            uint64_t nxt;
            e = resync(&c->bf, r->fd, r->file_size, frag_off, &nxt);
            if (e == 1) { c->pos = r->file_size; c->finished = 1; return 0; }
            if (e < 0) return e;
            c->pos = nxt;
            continue;
        }

        /* 合法片段头: 读载荷, 允许物理截断 */
        uint64_t want64 = fh.payload_len;
        size_t want = (size_t)want64;
        size_t got = 0;
        e = bf_read(&c->bf, c->payload, want);
        if (e < 0) return e;
        if (e == 1) {
            uint64_t avail = r->file_size - (frag_off + TIDE_HEADER_SIZE);
            got = (size_t)(avail < want64 ? avail : want64);
            int rr = bf_read_at(r->fd, frag_off + TIDE_HEADER_SIZE,
                                c->payload, got);
            if (rr < 0) return rr;
        } else {
            got = want;
        }
        c->pos = frag_off + TIDE_HEADER_SIZE + want64;
        if (c->pos > r->file_size) c->pos = r->file_size;
        if (bf_seek(&c->bf, c->pos)) return TIDE_ERR_IO;

        if (c->sum) c->sum->fragment_count++;
        c->running_arch_crc = tide_crc32_update(c->running_arch_crc,
                                                hbuf, TIDE_HEADER_SIZE);
        c->running_arch_crc = tide_crc32_update(c->running_arch_crc,
                                                c->payload, got);

        int truncated = (got < want);
        uint32_t complete_slots = (uint32_t)(got / TIDE_RECORD_SIZE);
        int payload_crc_ok = !truncated &&
                             tide_crc32(c->payload, got) == fh.payload_crc;

        int prec_rc = precision_check(c, fh.device_id, fh.install_cycle,
                                      fh.precision, frag_off);
        if (prec_rc < 0) return prec_rc;   /* NOMEM 等致命错误上抛 */
        int prec_conflict = (prec_rc == TIDE_R_PRECISION_CONFLICT);

        /* 先扫一遍槽位, 判定是否存在坏槽 */
        int any_bad = 0;
        tide_reason_t first_slot_reason = TIDE_OK;
        uint64_t first_bad_slot_off = 0;
        for (uint32_t s = 0; s < complete_slots; s++) {
            tide_record_t tmp;
            tide_reason_t sr = decode_record(
                c->payload + (size_t)s * TIDE_RECORD_SIZE, &fh, &tmp);
            if (sr != TIDE_OK) {
                any_bad = 1;
                if (first_slot_reason == TIDE_OK) {
                    first_slot_reason = sr;
                    first_bad_slot_off = frag_off + TIDE_HEADER_SIZE +
                                         (size_t)s * TIDE_RECORD_SIZE;
                }
            }
        }
        (void)first_bad_slot_off;

        /* 载荷 CRC 不符但单记录 CRC 全过: 片段级整体不信任 */
        if (!payload_crc_ok && !truncated && !any_bad) {
            tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED,
                                      frag_off + TIDE_HEADER_SIZE,
                                      fh.device_id, fh.install_cycle);
            ev.reason = TIDE_R_BAD_PAYLOAD_CRC;
            ev.slot_count = fh.record_count;
            ev.seq_start = fh.first_seq;
            ev.seq_end = seq_sat_add(fh.first_seq,
                                     (uint64_t)fh.record_count - 1);
            if (c->sum) {
                c->sum->unconfirmed_slots += fh.record_count;
                if (c->sum->first_bad_offset == UINT64_MAX) {
                    c->sum->first_bad_offset = ev.file_offset;
                    c->sum->first_bad_reason = TIDE_R_BAD_PAYLOAD_CRC;
                }
            }
            if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                              fh.first_seq))
                PUSH(c, &ev);            continue;
        }

        if (prec_conflict) {
            /* 与历史片段精度矛盾: 整片段判无法确认 */
            tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED, frag_off,
                                      fh.device_id, fh.install_cycle);
            ev.reason = TIDE_R_PRECISION_CONFLICT;
            ev.slot_count = fh.record_count;
            ev.seq_start = fh.first_seq;
            ev.seq_end = seq_sat_add(fh.first_seq,
                                     (uint64_t)fh.record_count - 1);
            if (c->sum) c->sum->unconfirmed_slots += fh.record_count;
            if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                              fh.first_seq))
                PUSH(c, &ev);            continue;
        }

        /* RESTART: 周期首片段 (区别于编号回绕) */
        if (fh.flags & TIDE_F_FIRST_EPOCH) {
            tide_event_t ev = base_ev(TIDE_EV_RESTART, frag_off,
                                      fh.device_id, fh.install_cycle);
            if (c->sum) c->sum->restart_events++;
            if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                              fh.first_seq))
                PUSH(c, &ev);        }

        key_state_t *g = state_find(&c->gs, &c->gsn, &c->gscap,
                                    fh.device_id, fh.install_cycle);
        if (!g) return TIDE_ERR_NOMEM;
        if (fh.seq_modulus) g->seq_modulus = fh.seq_modulus;

        /* 片段间间断。
           若本片段首槽自带 WRAP 标志, 回绕事件由该记录负责, 边界不再重复发。
           边界回绕要求编号严格变小; 相等是重复编号, 不是回绕。 */
        int first_slot_wraps = (complete_slots > 0 &&
                                (c->payload[RC_FLAGS] & TIDE_R_WRAP));
        if (g->seen && !(fh.flags & TIDE_F_FIRST_EPOCH)) {
            int boundary_wrap = (fh.seq_modulus != 0 &&
                                 fh.first_seq < g->last_seq &&
                                 !first_slot_wraps);
            if (boundary_wrap) {
                tide_event_t we = base_ev(TIDE_EV_WRAP, frag_off,
                                          fh.device_id, fh.install_cycle);
                if (c->sum) c->sum->wrap_events++;
                if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                                  fh.first_seq))
                    PUSH(c, &we);            }
            /* 回绕型间断: 首槽自带 WRAP 时仍需补回绕两侧的 GAP */
            emit_gaps(c, fh.device_id, fh.install_cycle, g->last_seq,
                      fh.first_seq, fh.seq_modulus,
                      boundary_wrap || first_slot_wraps, frag_off);
        }

        /* 逐槽: 连续坏槽合并为一个 UNCONFIRMED */
        int in_bad = 0;
        tide_reason_t bad_reason = TIDE_OK;
        uint64_t bad_off = 0;
        uint32_t bad_slots = 0, bad_s0 = 0;

        for (uint32_t s = 0; s < fh.record_count; s++) {
            uint64_t slot_off = frag_off + TIDE_HEADER_SIZE +
                                (size_t)s * TIDE_RECORD_SIZE;
            if (s >= complete_slots) {
                if (!in_bad) {
                    in_bad = 1; bad_reason = TIDE_R_TRUNCATED_RECORD;
                    bad_off = slot_off; bad_slots = 0; bad_s0 = s;
                }
                bad_slots++;
                continue;
            }
            tide_record_t rec;
            tide_reason_t sr = decode_record(
                c->payload + (size_t)s * TIDE_RECORD_SIZE, &fh, &rec);
            if (sr != TIDE_OK) {
                if (!in_bad) {
                    in_bad = 1; bad_reason = sr; bad_off = slot_off;
                    bad_slots = 0; bad_s0 = s;
                }
                bad_slots++;
                continue;
            }
            if (in_bad) {
                tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED, bad_off,
                                          fh.device_id, fh.install_cycle);
                ev.reason = bad_reason;
                ev.slot_count = bad_slots;
                set_seq_span(&ev, fh.first_seq, bad_s0, bad_slots);
                if (c->sum) {
                    c->sum->unconfirmed_slots += bad_slots;
                    if (c->sum->first_bad_offset == UINT64_MAX) {
                        c->sum->first_bad_offset = bad_off;
                        c->sum->first_bad_reason = bad_reason;
                    }
                }
                if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                                  ev.seq_start))
                    PUSH(c, &ev);                in_bad = 0;
            }
            if (rec.flags & TIDE_R_WRAP) {
                tide_event_t we = base_ev(TIDE_EV_WRAP, slot_off,
                                          fh.device_id, fh.install_cycle);
                if (c->sum) c->sum->wrap_events++;
                if (seq_in_filter(c, fh.device_id, fh.install_cycle, rec.seq))
                    PUSH(c, &we);                if (g->seen)
                    emit_gaps(c, fh.device_id, fh.install_cycle,
                              g->last_seq, rec.seq, fh.seq_modulus, 1,
                              slot_off);
            } else if (g->seen) {
                emit_gaps(c, fh.device_id, fh.install_cycle,
                          g->last_seq, rec.seq, fh.seq_modulus, 0, slot_off);
            }
            g->seen = 1;
            g->last_seq = rec.seq;
            if (c->sum) c->sum->confirmed_records++;
            if (seq_in_filter(c, fh.device_id, fh.install_cycle, rec.seq)) {
                tide_event_t ev = base_ev(TIDE_EV_RECORD, slot_off,
                                          fh.device_id, fh.install_cycle);
                ev.record = rec;
                ev.seq_start = ev.seq_end = rec.seq;
                PUSH(c, &ev);            }
        }
        if (in_bad) {
            tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED, bad_off,
                                      fh.device_id, fh.install_cycle);
            ev.reason = bad_reason;
            ev.slot_count = bad_slots;
            set_seq_span(&ev, fh.first_seq, bad_s0, bad_slots);
            if (c->sum) {
                c->sum->unconfirmed_slots += bad_slots;
                if (c->sum->first_bad_offset == UINT64_MAX) {
                    c->sum->first_bad_offset = bad_off;
                    c->sum->first_bad_reason = bad_reason;
                }
            }
            if (seq_in_filter(c, fh.device_id, fh.install_cycle, ev.seq_start))
                PUSH(c, &ev);        }
    }
    return 0;
}

/* ================================================================== */
/* 索引跳查扫描                                                        */
/* ================================================================== */

static int query_pump(tide_cursor_t *c) {
    tide_reader_t *r = c->r;
    while (c->qn == 0) {
        idx_entry_t *ie = NULL;
        while (c->pos < r->idx_n) {
            idx_entry_t *cand = &r->idx[c->pos++];
            if (cand->device_id != c->f_dev) continue;
            if (c->f_cycle >= 0 &&
                cand->install_cycle != (uint32_t)c->f_cycle)
                continue;
            ie = cand;
            break;
        }
        if (!ie) { c->finished = 1; return 0; }

        uint8_t hbuf[TIDE_HEADER_SIZE];
        if (bf_read_at(r->fd, ie->offset, hbuf, TIDE_HEADER_SIZE))
            continue;
        frag_hdr_t fh;
        if (decode_header(hbuf, &fh) != TIDE_OK)
            continue;
        size_t want = (size_t)fh.payload_len;
        int e = bf_read_at(r->fd, ie->offset + TIDE_HEADER_SIZE,
                           c->payload, want);
        size_t got = want;
        int truncated = 0;
        if (e == 1) {
            uint64_t avail = r->file_size - (ie->offset + TIDE_HEADER_SIZE);
            got = (size_t)(avail < fh.payload_len ? avail : fh.payload_len);
            truncated = 1;
            if (bf_read_at(r->fd, ie->offset + TIDE_HEADER_SIZE,
                           c->payload, got))
                continue;
        } else if (e < 0) continue;

        uint32_t complete_slots = (uint32_t)(got / TIDE_RECORD_SIZE);
        int payload_ok = !truncated &&
                         tide_crc32(c->payload, got) == fh.payload_crc;

        int any_bad = 0;
        for (uint32_t s = 0; s < complete_slots; s++) {
            tide_record_t tmp;
            if (decode_record(c->payload + (size_t)s * TIDE_RECORD_SIZE,
                              &fh, &tmp) != TIDE_OK) {
                any_bad = 1;
                break;
            }
        }
        int whole_frag_bad = !payload_ok && !truncated && !any_bad;

        if (fh.flags & TIDE_F_FIRST_EPOCH) {
            tide_event_t ev = base_ev(TIDE_EV_RESTART, ie->offset,
                                      fh.device_id, fh.install_cycle);
            if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                              fh.first_seq))
                PUSH(c, &ev);        }

        key_state_t *g = state_find(&c->gs, &c->gsn, &c->gscap,
                                    fh.device_id, fh.install_cycle);
        if (!g) return TIDE_ERR_NOMEM;
        if (fh.seq_modulus) g->seq_modulus = fh.seq_modulus;

        int in_bad = 0; uint32_t bad = 0, bad_s0 = 0;
        uint64_t bad_off = 0; tide_reason_t br = TIDE_OK;

        for (uint32_t s = 0; s < fh.record_count; s++) {
            uint64_t slot_off = ie->offset + TIDE_HEADER_SIZE +
                                (size_t)s * TIDE_RECORD_SIZE;
            if (whole_frag_bad || s >= complete_slots) {
                if (!in_bad) {
                    in_bad = 1;
                    br = whole_frag_bad ? TIDE_R_BAD_PAYLOAD_CRC
                                        : TIDE_R_TRUNCATED_RECORD;
                    bad_off = slot_off; bad = 0; bad_s0 = s;
                }
                bad++;
                continue;
            }
            tide_record_t rec;
            tide_reason_t sr = decode_record(
                c->payload + (size_t)s * TIDE_RECORD_SIZE, &fh, &rec);
            if (sr != TIDE_OK) {
                if (!in_bad) {
                    in_bad = 1; br = sr; bad_off = slot_off;
                    bad = 0; bad_s0 = s;
                }
                bad++;
                continue;
            }
            if (in_bad) {
                tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED, bad_off,
                                          fh.device_id, fh.install_cycle);
                ev.reason = br; ev.slot_count = bad;
                set_seq_span(&ev, fh.first_seq, bad_s0, bad);
                if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                                  ev.seq_start) ||
                    seq_in_filter(c, fh.device_id, fh.install_cycle,
                                  ev.seq_end))
                    PUSH(c, &ev);                in_bad = 0;
            }
            if (g->seen && rec.seq != g->last_seq + 1) {
                /* 严格变小才算推断回绕; 相等是重复编号, 走普通分支 */
                int wrapped = (rec.flags & TIDE_R_WRAP) ||
                    (g->seq_modulus && rec.seq < g->last_seq);
                if (wrapped) {
                    tide_event_t we = base_ev(TIDE_EV_WRAP, slot_off,
                                              fh.device_id, fh.install_cycle);
                    if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                                      rec.seq))
                        PUSH(c, &we);                    if (g->seq_modulus &&
                        (uint64_t)g->last_seq + 1 < g->seq_modulus) {
                        tide_event_t ge = base_ev(TIDE_EV_GAP, slot_off,
                                                  fh.device_id,
                                                  fh.install_cycle);
                        ge.seq_start = seq_sat_add(g->last_seq, 1);
                        ge.seq_end = g->seq_modulus - 1;
                        if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                                          ge.seq_start) ||
                            seq_in_filter(c, fh.device_id, fh.install_cycle,
                                          ge.seq_end))
                            PUSH(c, &ge);                    }
                    if (rec.seq > 0) {
                        tide_event_t ge = base_ev(TIDE_EV_GAP, slot_off,
                                                  fh.device_id,
                                                  fh.install_cycle);
                        ge.seq_start = 0; ge.seq_end = rec.seq - 1;
                        if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                                          0) ||
                            seq_in_filter(c, fh.device_id, fh.install_cycle,
                                          ge.seq_end))
                            PUSH(c, &ge);                    }
                } else if ((uint64_t)rec.seq >
                           (uint64_t)g->last_seq + 1u) {
                    tide_event_t ge = base_ev(TIDE_EV_GAP, slot_off,
                                              fh.device_id, fh.install_cycle);
                    ge.seq_start = seq_sat_add(g->last_seq, 1);
                    ge.seq_end = rec.seq - 1;
                    if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                                      ge.seq_start) ||
                        seq_in_filter(c, fh.device_id, fh.install_cycle,
                                      ge.seq_end))
                        PUSH(c, &ge);                }
            }
            g->seen = 1; g->last_seq = rec.seq;
            if (seq_in_filter(c, fh.device_id, fh.install_cycle, rec.seq)) {
                tide_event_t ev = base_ev(TIDE_EV_RECORD, slot_off,
                                          fh.device_id, fh.install_cycle);
                ev.record = rec;
                ev.seq_start = ev.seq_end = rec.seq;
                PUSH(c, &ev);            }
        }
        if (in_bad) {
            tide_event_t ev = base_ev(TIDE_EV_UNCONFIRMED, bad_off,
                                      fh.device_id, fh.install_cycle);
            ev.reason = br; ev.slot_count = bad;
            set_seq_span(&ev, fh.first_seq, bad_s0, bad);
            if (seq_in_filter(c, fh.device_id, fh.install_cycle,
                              ev.seq_start) ||
                seq_in_filter(c, fh.device_id, fh.install_cycle, ev.seq_end))
                PUSH(c, &ev);        }
    }
    return 0;
}

int tide_cursor_next(tide_cursor_t *c, tide_event_t *ev) {
    if (!c || !ev) return TIDE_ERR_ARG;
    while (c->qn == 0) {
        if (c->finished) return 0;
        int e = c->index_mode ? query_pump(c) : cursor_pump(c);
        if (e) return e;
        if (c->finished && c->qn == 0) return 0;
    }
    *ev = c->q[0];
    c->qn--;
    if (c->qn) memmove(c->q, c->q + 1, c->qn * sizeof(tide_event_t));
    return 1;
}

void tide_cursor_close(tide_cursor_t *c) {
    if (!c) return;
    bf_close(&c->bf);
    xfree(c->q); xfree(c->gs); xfree(c->ps);
    xfree(c->payload);
    xfree(c);
}

/* ================================================================== */
/* 摘要                                                                */
/* ================================================================== */

int tide_reader_summary(tide_reader_t *r, tide_summary_t *out) {
    if (!r || !out) return TIDE_ERR_ARG;
    if (r->summary_done) { *out = r->summary; return 0; }

    tide_cursor_t *c = tide_cursor_open(r);
    if (!c) return TIDE_ERR_NOMEM;

    tide_summary_t s;
    memset(&s, 0, sizeof(s));
    s.complete = r->complete;
    s.file_size = r->file_size;
    s.first_bad_offset = UINT64_MAX;
    s.precision_conflict_offset = UINT64_MAX;
    c->sum = &s;

    tide_event_t ev;
    int rc;
    while ((rc = tide_cursor_next(c, &ev)) > 0) {
        if (ev.kind == TIDE_EV_GAP) s.gaps++;
    }
    if (rc < 0) { tide_cursor_close(c); return rc; }

    /* 归档尾数据区 CRC 复核: 片段级全绿但整体不符, 仍按无法确认报告 */
    if (r->complete && s.first_bad_offset == UINT64_MAX &&
        c->running_arch_crc != r->footer_archive_crc) {
        s.first_bad_offset = 0;
        s.first_bad_reason = TIDE_R_BAD_PAYLOAD_CRC;
    }
    s.peak_memory_bytes = tide_memory_peak();
    tide_cursor_close(c);

    r->summary = s;
    r->summary_done = 1;
    *out = s;
    return 0;
}

/* ================================================================== */
/* 跳查打开                                                            */
/* ================================================================== */

tide_cursor_t *tide_query_open(tide_reader_t *r, uint32_t device_id,
                               int64_t install_cycle,
                               uint32_t seq_lo, uint32_t seq_hi) {
    if (!r || seq_lo > seq_hi) return NULL;
    int e = build_index(r);
    if (e) return NULL;

    tide_cursor_t *c;
    if (r->idx_overflow) {
        /* 索引超限: 退化为带过滤的物理顺序扫描, 内存仍有界 */
        c = tide_cursor_open(r);
        if (!c) return NULL;
    } else {
        c = cursor_alloc(r);
        if (!c) return NULL;
        int fd = dup(r->fd);
        if (fd < 0 || bf_open_fd(&c->bf, fd)) {
            if (fd >= 0) close(fd);
            xfree(c->q); xfree(c->payload); xfree(c);
            return NULL;
        }
        c->index_mode = 1;
        c->pos = 0; /* 索引游标中 pos 复用为索引扫描位置 */
    }
    c->filter_on = 1;
    c->f_dev = device_id;
    c->f_cycle = install_cycle;
    c->f_lo = seq_lo; c->f_hi = seq_hi;
    return c;
}

/* ================================================================== */
/* 写端                                                                */
/* ================================================================== */

typedef struct {
    uint32_t device_id;
    uint32_t install_cycle;
    int32_t  precision;
    uint32_t seq_modulus;
    uint32_t last_seq;
    uint32_t next_frag_seq;
    int      seen;
} wstream_t;

struct tide_writer {
    int fd;
    uint32_t rpf;
    uint8_t *frag;              /* 头 + 载荷缓冲 */
    size_t   frag_cap;          /* 缓冲总容量 */
    size_t   frag_bytes;        /* 当前已用 (含头占位) */
    uint32_t payload_crc;
    uint32_t arch_crc;
    uint64_t total_frags;
    uint64_t total_recs;
    uint64_t data_len;
    int      open;
    wstream_t cur;
    wstream_t *streams;
    size_t     stream_n, stream_cap;
};

tide_writer_t *tide_writer_open(const char *path, uint32_t records_per_fragment) {
    tide_writer_t *w = (tide_writer_t *)xcalloc(sizeof(*w));
    if (!w) return NULL;
    w->fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (w->fd < 0) { xfree(w); return NULL; }
    w->rpf = records_per_fragment == 0 ? 1024u : records_per_fragment;
    if (w->rpf > 65536u) w->rpf = 65536u;
    w->frag_cap = TIDE_HEADER_SIZE + (size_t)w->rpf * TIDE_RECORD_SIZE;
    w->frag = (uint8_t *)xmalloc(w->frag_cap);
    w->stream_cap = 16;
    w->streams = (wstream_t *)xmalloc(w->stream_cap * sizeof(wstream_t));
    if (!w->frag || !w->streams) {
        close(w->fd); xfree(w->frag); xfree(w->streams); xfree(w);
        return NULL;
    }
    w->arch_crc = 0;
    return w;
}

static wstream_t *find_stream(tide_writer_t *w, uint32_t dev, uint32_t cyc) {
    for (size_t i = 0; i < w->stream_n; i++)
        if (w->streams[i].device_id == dev &&
            w->streams[i].install_cycle == cyc)
            return &w->streams[i];
    return NULL;
}

int tide_writer_flush(tide_writer_t *w) {
    if (!w->open) return 0;
    uint32_t nrec = (uint32_t)((w->frag_bytes - TIDE_HEADER_SIZE) /
                               TIDE_RECORD_SIZE);
    /* 模数可能在本片段内由后续记录首次给出, 取实时流状态而非打开时快照 */
    wstream_t *live = find_stream(w, w->cur.device_id, w->cur.install_cycle);
    uint32_t live_mod = live ? live->seq_modulus : w->cur.seq_modulus;
    frag_hdr_t fh;
    memset(&fh, 0, sizeof(fh));
    fh.flags = (w->cur.next_frag_seq == 0) ? TIDE_F_FIRST_EPOCH : 0;
    fh.device_id     = w->cur.device_id;
    fh.install_cycle = w->cur.install_cycle;
    fh.first_seq     = get_u32(w->frag + TIDE_HEADER_SIZE + RC_SEQ);
    fh.seq_modulus   = live_mod;
    fh.precision     = w->cur.precision;
    fh.record_count  = nrec;
    fh.payload_len   = (uint64_t)nrec * TIDE_RECORD_SIZE;
    fh.fragment_seq  = w->cur.next_frag_seq;
    fh.payload_crc   = w->payload_crc;
    for (uint32_t i = 0; i < nrec; i++) {
        const uint8_t *rp = w->frag + TIDE_HEADER_SIZE +
                            (size_t)i * TIDE_RECORD_SIZE;
        if (rp[RC_FLAGS] & TIDE_R_WRAP) {
            fh.flags |= TIDE_F_HAS_WRAP;
            break;
        }
    }
    uint8_t hdr[TIDE_HEADER_SIZE];
    encode_header(hdr, &fh);
    memcpy(w->frag, hdr, TIDE_HEADER_SIZE);

    size_t total = TIDE_HEADER_SIZE + (size_t)fh.payload_len;
    const uint8_t *p = w->frag;
    while (total) {
        ssize_t n = write(w->fd, p, total);
        if (n < 0) {
            if (errno == EINTR) continue;
            return TIDE_ERR_IO;
        }
        if (n == 0) return TIDE_ERR_IO;
        p += n; total -= (size_t)n;
    }
    w->arch_crc = tide_crc32_update(w->arch_crc, w->frag,
                                    TIDE_HEADER_SIZE + (size_t)fh.payload_len);
    w->data_len += TIDE_HEADER_SIZE + (size_t)fh.payload_len;
    w->total_frags++;

    wstream_t *real = find_stream(w, w->cur.device_id, w->cur.install_cycle);
    if (real) real->next_frag_seq = w->cur.next_frag_seq + 1;
    w->open = 0;
    return 0;
}

int tide_writer_put(tide_writer_t *w, const tide_record_t *rec) {
    if (!w || !rec) return TIDE_ERR_ARG;
    if (rec->precision < -18 || rec->precision > 18) return TIDE_ERR_ARG;
    if (rec->flags & ~TIDE_R_WRAP) return TIDE_ERR_ARG;

    wstream_t *st = find_stream(w, rec->device_id, rec->install_cycle);
    if (!st) {
        if (w->stream_n == w->stream_cap) {
            size_t nc = w->stream_cap * 2;
            wstream_t *ns = (wstream_t *)xrealloc(w->streams,
                                                  nc * sizeof(wstream_t));
            if (!ns) return TIDE_ERR_NOMEM;
            w->streams = ns; w->stream_cap = nc;
        }
        st = &w->streams[w->stream_n++];
        memset(st, 0, sizeof(*st));
        st->device_id = rec->device_id;
        st->install_cycle = rec->install_cycle;
        st->precision = rec->precision;
        st->seq_modulus = rec->seq_modulus;
    } else {
        if (st->precision != rec->precision) return TIDE_ERR_CONFLICT;
        if (rec->seq_modulus != 0) st->seq_modulus = rec->seq_modulus;
    }

    tide_record_t adj = *rec;
    /* 编号回绕: 同周期内编号变小且给出模数 -> 回绕, 区别于重启 */
    if (st->seen && adj.seq < st->last_seq) {
        if (st->seq_modulus == 0) return TIDE_ERR_ARG;
        adj.flags |= TIDE_R_WRAP;
    }

    if (w->open) {
        uint32_t have = (uint32_t)((w->frag_bytes - TIDE_HEADER_SIZE) /
                                   TIDE_RECORD_SIZE);
        int same = (w->cur.device_id == rec->device_id &&
                    w->cur.install_cycle == rec->install_cycle);
        if (have >= w->rpf || !same) {
            int e = tide_writer_flush(w);
            if (e) return e;
        }
    }
    if (!w->open) {
        w->open = 1;
        w->cur = *st;
        w->frag_bytes = TIDE_HEADER_SIZE;
        w->payload_crc = 0;
        memset(w->frag, 0, TIDE_HEADER_SIZE);
    }

    if (w->frag_bytes + TIDE_RECORD_SIZE > w->frag_cap)
        return TIDE_ERR_RANGE;

    uint8_t rb[TIDE_RECORD_SIZE];
    encode_record(rb, &adj);
    memcpy(w->frag + w->frag_bytes, rb, TIDE_RECORD_SIZE);
    w->frag_bytes += TIDE_RECORD_SIZE;
    w->payload_crc = tide_crc32_update(w->payload_crc, rb, TIDE_RECORD_SIZE);
    w->total_recs++;

    st->seen = 1;
    st->last_seq = adj.seq;
    return 0;
}

int tide_writer_close(tide_writer_t *w) {
    if (!w) return TIDE_ERR_ARG;
    int rc = 0;
    if (w->open) rc = tide_writer_flush(w);
    if (rc == 0) {
        uint8_t footer[TIDE_FOOTER_SIZE];
        memset(footer, 0, sizeof(footer));
        put_u32(footer+FF_MAGIC, TIDE_EOF_MAGIC);
        put_u16(footer+FF_VERSION, TIDE_VERSION);
        put_u64(footer+FF_DATA_LEN, w->data_len);
        put_u64(footer+FF_FRAG_COUNT, w->total_frags);
        put_u64(footer+FF_REC_COUNT, w->total_recs);
        put_u32(footer+FF_ARCHIVE_CRC, w->arch_crc);
        uint32_t fc = tide_crc32(footer, FF_FOOTER_CRC);
        put_u32(footer+FF_FOOTER_CRC, fc);
        size_t n = TIDE_FOOTER_SIZE;
        const uint8_t *p = footer;
        while (n) {
            ssize_t k = write(w->fd, p, n);
            if (k < 0) {
                if (errno == EINTR) continue;
                rc = TIDE_ERR_IO;
                break;
            }
            if (k == 0) { rc = TIDE_ERR_IO; break; }
            p += k; n -= (size_t)k;
        }
    }
    close(w->fd);
    xfree(w->frag);
    xfree(w->streams);
    xfree(w);
    return rc;
}

/* ================================================================== */
/* 杂项                                                                */
/* ================================================================== */

const char *tide_strerror(int code) {
    switch (code) {
    case 0: return "ok";
    case TIDE_ERR_IO:       return "I/O error";
    case TIDE_ERR_NOMEM:    return "memory limit reached";
    case TIDE_ERR_FORMAT:   return "archive format error";
    case TIDE_ERR_CONFLICT: return "precision declaration conflict";
    case TIDE_ERR_ARG:      return "invalid argument";
    case TIDE_ERR_RANGE:    return "range exceeded";
    default:                return "unknown error";
    }
}

const char *tide_reason_str(tide_reason_t reason) {
    switch (reason) {
    case TIDE_OK:                   return "ok";
    case TIDE_R_TRUNCATED_HEADER:   return "truncated fragment header";
    case TIDE_R_BAD_HEADER_CRC:     return "fragment header CRC mismatch";
    case TIDE_R_BAD_MAGIC:          return "bad magic / misaligned fragment";
    case TIDE_R_TRUNCATED_RECORD:   return "truncated in the middle of a record";
    case TIDE_R_BAD_RECORD_CRC:     return "record CRC mismatch";
    case TIDE_R_BAD_PAYLOAD_CRC:    return "fragment payload CRC mismatch";
    case TIDE_R_PRECISION_CONFLICT: return "precision declaration conflict";
    case TIDE_R_BAD_FIELDS:         return "record fields inconsistent with header";
    }
    return "unknown";
}

int tide_reader_close(tide_reader_t *r) {
    if (!r) return TIDE_ERR_ARG;
    bf_close(&r->bf);
    if (r->fd >= 0) close(r->fd);
    xfree(r->idx); xfree(r->devices);
    xfree(r);
    return 0;
}
