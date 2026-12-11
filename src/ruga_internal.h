/*
 * ruga_internal.h — 库内部共享定义（不对外安装）
 */
#ifndef RUGA_INTERNAL_H
#define RUGA_INTERNAL_H

#include "ruga.h"

#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/types.h>

#define RUGA_BLOCK_SIZE ((size_t)1 << 16) /* 64 KiB 流式块 */

/* 诊断码对应的机器码短名（与 JSON "code" 一致） */
const char *ruga_diag_code_name(int code);

/* ---------------- 小端编解码（显式，绝不依赖主机字节序/对齐） ---------------- */

/* 流式 CRC32：running 初值 0xFFFFFFFF，结束后异或 0xFFFFFFFF 得标准 CRC */
uint32_t ruga_crc32_stream(uint32_t running, const void *data, size_t len);

static inline void ruga_put_u16le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
}
static inline void ruga_put_u32le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu);
    p[3] = (uint8_t)((v >> 24) & 0xffu);
}
static inline void ruga_put_u64le(uint8_t *p, uint64_t v) {
    for (int i = 0; i < 8; ++i) p[i] = (uint8_t)((v >> (8 * i)) & 0xffu);
}
static inline uint16_t ruga_get_u16le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}
static inline uint32_t ruga_get_u32le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline uint64_t ruga_get_u64le(const uint8_t *p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v |= (uint64_t)p[i] << (8 * i);
    return v;
}

/* ---------------- 动态数组辅助 ---------------- */

void *ruga_xmalloc(size_t n);
void *ruga_xcalloc(size_t n, size_t sz);
void *ruga_xrealloc(void *p, size_t n);
char *ruga_xstrdup(const char *s);

int ruga_diag_addf(ruga_diag_list *l, int code, uint64_t off, uint64_t end,
                   uint64_t rec_id, uint64_t a0, uint64_t a1, uint64_t a2);

/* ---------------- IO 封装 ---------------- */

typedef struct ruga_io {
    int      fd;
    char    *path;
    uint64_t size;
    uint64_t bytes_read;  /* pread/read 成功读取的字节累计 */
    uint64_t bytes_written;
    int      is_write;
} ruga_io;

ruga_status ruga_io_open_read(const char *path, ruga_io *io, char *err, size_t errlen);
ruga_status ruga_io_open_write(const char *path, ruga_io *io, char *err, size_t errlen);
void        ruga_io_close(ruga_io *io);

/* 精确读 n 字节；EOF/短读返回 RUGA_ERR_TRUNC（已读字节不计？照常累计） */
ruga_status ruga_io_pread_exact(ruga_io *io, uint64_t off, void *buf, size_t n);
/* 尽力读（返回实际读到数），用于扫描重同步 */
ssize_t     ruga_io_pread_some(ruga_io *io, uint64_t off, void *buf, size_t n);
ruga_status ruga_io_write_all(ruga_io *io, const void *buf, size_t n);
ruga_status ruga_io_pwrite_all(ruga_io *io, uint64_t off, const void *buf, size_t n);
ruga_status ruga_io_truncate(ruga_io *io, uint64_t size);
ruga_status ruga_io_fsync(ruga_io *io);

int ruga_tlv_parse_block(const uint8_t *buf, size_t len, ruga_tlv_list *out);
int ruga_tlv_encode_list(const ruga_tlv_list *l, uint8_t **out, uint32_t *out_len);

/* ---------------- 帧 ---------------- */

/* 从 32 字节原始帧头解析；magic_ok 输出魔数是否正确 */
void ruga_frame_decode(const uint8_t raw[RUGA_FRAME_HEADER_SIZE],
                       ruga_frame_info *fi, int *magic_ok);

/* 计算元数据 CRC：对“帧头 32 字节中 meta_crc 字段清零后的内容 + 头体” */
uint32_t ruga_frame_meta_crc(const uint8_t frame_raw[RUGA_FRAME_HEADER_SIZE],
                             const uint8_t *hdr, uint32_t hdr_len);

/* 把 fi 编码成 32 字节帧头（meta_crc/payload_crc 直接取 fi 中值） */
void ruga_frame_encode(const ruga_frame_info *fi, uint8_t raw[RUGA_FRAME_HEADER_SIZE]);

/* ---------------- 索引 ---------------- */

#define RUGA_INDEX_ENTRY_SIZE 40u
#define RUGA_INDEX_HDR_FIXED  16u

typedef struct ruga_index_reader {
    ruga_archive *a;
    int      valid;          /* 索引帧完整且 CRC/计数通过 */
    uint64_t frame_off;
    uint64_t hdr_off;
    uint64_t payload_off;
    uint32_t count;
    ruga_diag_list diags;    /* 索引自身诊断 */
} ruga_index_reader;

void ruga_index_reader_init(ruga_index_reader *ir, ruga_archive *a);
void ruga_index_reader_free(ruga_index_reader *ir);
/* 校验索引帧并定位载荷；失败时 ir->valid=0 且 diags 有诊断 */
ruga_status ruga_index_reader_open(ruga_index_reader *ir);

/* 索引条目（磁盘 40 字节） */
typedef struct ruga_index_entry {
    uint64_t rec_id;
    uint64_t offset;
    uint64_t frame_bytes;
    uint32_t rec_type;
    uint32_t payload_len;
    uint32_t payload_crc;
    uint32_t meta_crc;
} ruga_index_entry;

typedef int (*ruga_index_iter_cb)(void *ctx, const ruga_index_entry *e);
int ruga_index_iterate(ruga_index_reader *ir, ruga_index_iter_cb cb, void *ctx);
int ruga_index_find_entry(ruga_index_reader *ir, uint64_t rec_id, ruga_index_entry *out);

/* 物理扫描中按 id 定位（索引坏/缺时兜底）；找到返回 RUGA_OK */
ruga_status ruga_scan_locate(ruga_archive *a, uint64_t rec_id, ruga_frame_info *fi,
                             uint8_t **hdr_out, size_t *hdr_len_out);

/* ---------------- 档句柄内部 ---------------- */

struct ruga_archive {
    ruga_io io;
    uint8_t file_header[RUGA_FILE_HEADER_SIZE];
    int     file_header_ok;
    uint64_t index_offset;
    uint64_t index_frame_bytes;
    uint64_t archive_id;
    uint64_t created_unix;
    uint32_t header_crc;
};

/* ---------------- 链路/核对内部复用 ---------------- */

typedef struct ruga_chain_node {
    ruga_rec        rec;
    ruga_frame_info fi;
    int             frame_complete;      /* 帧完整且元数据 CRC 通过 */
    int             payload_checked;     /* 是否做过载荷全量 CRC */
    int             payload_crc_ok;
    uint32_t        payload_crc_actual;
    int             range_complete;        /* 声明记录范围未超出 EOF */
    uint64_t        payload_have;         /* 载荷实际可见字节 */
    uint64_t        file_size;
} ruga_chain_node;

typedef struct ruga_chain {
    ruga_chain_node *nodes; /* nodes[0] 为根原样，末尾为目标 */
    size_t count;
    ruga_diag_list diags;
    int trusted;
} ruga_chain;

void ruga_chain_init(ruga_chain *c);
void ruga_chain_free(ruga_chain *c);

/* 节点提供者：审计可复用扫描缓存，定向读取走文件随机读 */
typedef struct ruga_node_provider {
    void *ctx;
    /* 成功时填充 *out（out->rec 所有权归调用方链）；id 不存在返回 RUGA_ERR_REF */
    ruga_status (*fetch)(void *ctx, uint64_t id, ruga_chain_node *out);
} ruga_node_provider;

/* 解析目标版本的精确来源链并做全部元数据/引用/矩形/指纹检查 */
ruga_status ruga_chain_build(uint64_t target_id, const ruga_node_provider *prov,
                            ruga_chain *chain);
/* 基于归档随机读的提供者封装；full_crc=1 时流式校验链上每条载荷 CRC */
ruga_status ruga_resolve_chain(ruga_archive *a, uint64_t target_id,
                               int full_crc, ruga_chain *chain);

/* 版本报告填充（audit 与 check_version 共用） */
ruga_version_report *ruga_version_report_new(const ruga_rec *rec,
                                            const ruga_frame_info *fi);
void ruga_version_report_append_diags(ruga_version_report *vr,
                                     const ruga_diag_list *src);

/* ---------------- 报告输出 ---------------- */

void ruga_report_human(FILE *out, const ruga_report *rep);
void ruga_report_json(FILE *out, const ruga_report *rep);
void ruga_version_human(FILE *out, const ruga_version_report *vr, int indent);
void ruga_version_json(FILE *out, const ruga_version_report *vr);
void ruga_diag_human_line(FILE *out, const ruga_diag *d);
void ruga_json_write_escaped(FILE *out, const char *s);

/* ---------------- 清单解析（公共接口见 ruga_build_manifest） ---------------- */

/* 查询已写入记录的载荷 CRC（manifest 构造补版指纹用） */
uint32_t ruga_writer_payload_crc(ruga_writer *w, uint64_t rec_id);
/* 不写索引、不回填 CRC，直接关闭并释放（故障夹具构造真实 EOF 截断用） */
void ruga_writer_abort(ruga_writer *w);

#endif /* RUGA_INTERNAL_H */
