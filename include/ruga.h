/*
 * ruga.h — RUGA 织毯退样档 离线读写与核对工具公共接口
 *
 * 格式版本: RUGA v1（见 docs/FORMAT.md）
 * 仅依赖 C11 + POSIX，所有多字节整数均以小端显式编解码，不依赖结构体布局。
 */
#ifndef RUGA_H
#define RUGA_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define RUGA_VERSION_MAJOR 1
#define RUGA_VERSION_MINOR 0
#define RUGA_VERSION_STRING "1.0.0"

#define RUGA_MAGIC        "RUGAARC1"   /* 8 字节档头魔数 */
#define RUGA_FRAME_MAGIC  "RGR1"       /* 4 字节记录帧魔数 */

#define RUGA_FILE_HEADER_SIZE 64u
#define RUGA_FRAME_HEADER_SIZE 32u
#define RUGA_PALETTE_ENTRIES  256u
#define RUGA_PALETTE_BYTES    (RUGA_PALETTE_ENTRIES * 3u) /* 768 */

/* 记录类型 */
enum ruga_rec_type {
    RUGA_REC_INFO    = 1, /* 档级信息（名称等 TLV） */
    RUGA_REC_PATTERN = 2, /* 独立花样 */
    RUGA_REC_BASE    = 3, /* 原样（完整底稿，含自有调色表） */
    RUGA_REC_CHANGE  = 4, /* 变更事件（每块补版归属的那次变更） */
    RUGA_REC_PATCH   = 5, /* 局部补版（矩形 + 像素 + 自有调色表 + 精确来源） */
    RUGA_REC_NOTE    = 6, /* 补充说明（可为读者暂不能解释的任意字节） */
    RUGA_REC_INDEX   = 7  /* 尾部索引 */
};

/* 已知 TLV 标签；未知标签一律原样保留 */
enum ruga_tlv_tag {
    RUGA_TLV_NAME   = 0x0001, /* UTF-8 名称 */
    RUGA_TLV_DESC   = 0x0002, /* UTF-8 描述 */
    RUGA_TLV_NOTE   = 0x0003, /* UTF-8 说明（如原样说明） */
    RUGA_TLV_AUTHOR = 0x0004, /* UTF-8 作者/工艺员 */
    RUGA_TLV_TOOL   = 0x0005  /* 产生工具标识 */
};

/* 像素格式 */
enum ruga_pixel_format {
    RUGA_PF_INDEX8 = 1 /* 每像素 1 字节调色板索引，配 256 项 RGB 调色表 */
};

/* 补版来源种类 */
enum ruga_underlay_kind {
    RUGA_UNDERLAY_BASE  = 1, /* 直接来自某版原样 */
    RUGA_UNDERLAY_PATCH = 2  /* 叠在另一块补版之上（补版链） */
};

/* 诊断码（JSON/文本报告共用的稳定机器码） */
enum ruga_diag_code {
    RUGA_DIAG_NONE = 0,
    RUGA_DIAG_FILE_HEADER_SHORT,     /* 档头不足 64 字节 */
    RUGA_DIAG_FILE_HEADER_MAGIC,     /* 档头魔数错误 */
    RUGA_DIAG_FILE_HEADER_CRC,       /* 档头 CRC 不符 */
    RUGA_DIAG_FRAME_HEADER_SHORT,   /* 记录帧固定头不足 32 字节 */
    RUGA_DIAG_FRAME_BAD_MAGIC,        /* 记录帧魔数错误（含重同步缺口） */
    RUGA_DIAG_FRAME_LENGTH_SANITY,    /* 长度字段非法/溢出 */
    RUGA_DIAG_FRAME_TRUNCATED,        /* 声明的记录范围超出 EOF（尾部没收完） */
    RUGA_DIAG_FRAME_META_CRC,         /* 帧元数据/头体 CRC 不符 */
    RUGA_DIAG_FRAME_PAYLOAD_CRC,      /* 像素/载荷 CRC 不符 */
    RUGA_DIAG_HDR_PARSE,              /* 记录头体无法按类型解析 */
    RUGA_DIAG_INDEX_MISSING,          /* 档头未指向索引或索引记录缺失 */
    RUGA_DIAG_INDEX_BAD_FRAME,        /* 索引帧本身损坏/截断 */
    RUGA_DIAG_INDEX_BAD_CRC,          /* 索引 CRC 不符 */
    RUGA_DIAG_INDEX_COUNT,            /* 索引条目数与载荷长度不符 */
    RUGA_DIAG_INDEX_ENTRY_MISMATCH,   /* 索引条目与物理扫描结果不一致 */
    RUGA_DIAG_PATTERN_MISSING,        /* 引用的花样不存在 */
    RUGA_DIAG_SOURCE_MISSING,         /* 补版声明的底样/上层版本找不到 */
    RUGA_DIAG_SOURCE_KIND,            /* 来源记录类型不是原样/补版 */
    RUGA_DIAG_SOURCE_FINGERPRINT,     /* 来源内容指纹(载荷CRC)对不上：疑似拿错底样 */
    RUGA_DIAG_RECT_OUT_OF_BOUNDS,     /* 矩形超出画布 */
    RUGA_DIAG_PIXEL_LENGTH,           /* 像素字节数与宽高/矩形不符 */
    RUGA_DIAG_PALETTE_INVALID,        /* 调色表长度/条目非法 */
    RUGA_DIAG_CHAIN_CYCLE,            /* 补版来源链成环 */
    RUGA_DIAG_CHAIN_BROKEN,           /* 链上某节点不可信/缺失 */
    RUGA_DIAG_PATTERN_MISMATCH,       /* 补版与来源不属于同一花样 */
    RUGA_DIAG_RECORD_DUPLICATE_ID,    /* 记录 id 重复 */
    RUGA_DIAG_IO_ERROR                /* 底层读取/写入 IO 失败 */
};

/* 库返回状态 */
typedef enum {
    RUGA_OK = 0,
    RUGA_ERR_ARG,
    RUGA_ERR_NOMEM,
    RUGA_ERR_IO,
    RUGA_ERR_TRUNC,
    RUGA_ERR_FORMAT,
    RUGA_ERR_CRC,
    RUGA_ERR_REF,
    RUGA_ERR_RANGE
} ruga_status;

const char *ruga_status_str(ruga_status st);

/* 标准 CRC-32/ISO-HDLC（与 zlib/PNG 一致）；ruga_crc32("123456789",9)==0xCBF43926 */
uint32_t ruga_crc32(const void *data, size_t len);

/* ---------------- 诊断 ---------------- */

typedef struct ruga_diag {
    int      code;     /* enum ruga_diag_code */
    uint64_t offset;   /* 相关字节范围起点（文件绝对偏移） */
    uint64_t end;      /* 相关字节范围终点（不含） */
    uint64_t rec_id;   /* 相关记录 id，没有则 0 */
    uint64_t arg0;     /* 码相关参数（如声明长度/实到长度） */
    uint64_t arg1;
    uint64_t arg2;
} ruga_diag;

typedef struct ruga_diag_list {
    ruga_diag *items;
    size_t      count;
    size_t      cap;
} ruga_diag_list;

void ruga_diag_list_init(ruga_diag_list *l);
void ruga_diag_list_free(ruga_diag_list *l);
int  ruga_diag_add(ruga_diag_list *l, int code, uint64_t off, uint64_t end,
                   uint64_t rec_id, uint64_t a0, uint64_t a1, uint64_t a2);
/* 把诊断码翻译成中文一句话（写入 buf，保证 NUL 结尾） */
void ruga_diag_message(const ruga_diag *d, char *buf, size_t buflen);
const char *ruga_diag_code_name(int code);

/* ---------------- TLV（未知扩展原样保留） ---------------- */

typedef struct ruga_tlv {
    uint16_t tag;
    uint16_t flags;
    uint32_t len;
    uint8_t *data; /* 自有副本 */
} ruga_tlv;

typedef struct ruga_tlv_list {
    ruga_tlv *items;
    size_t     count;
    size_t     cap;
} ruga_tlv_list;

void ruga_tlv_list_init(ruga_tlv_list *l);
void ruga_tlv_list_free(ruga_tlv_list *l);
int  ruga_tlv_add(ruga_tlv_list *l, uint16_t tag, uint16_t flags,
                  const void *data, uint32_t len);
/* 取某标签的 UTF-8 字符串副本（不存在返回 NULL） */
char *ruga_tlv_dup_string(const ruga_tlv_list *l, uint16_t tag);

/* ---------------- 解析后的记录 ---------------- */

typedef struct ruga_rec {
    uint64_t rec_id;
    uint8_t  type;
    ruga_tlv_list tlvs;

    /* 常用文本（从 TLV 方便取值，均为自有副本，可能为 NULL） */
    char *name;
    char *desc;
    char *note;
    char *author;

    /* PATTERN / BASE / CHANGE / PATCH 公共 */
    uint64_t pattern_ref;

    /* BASE */
    uint32_t width;
    uint32_t height;
    uint8_t  pixel_format;
    uint32_t palette_entries; /* 1..256 */
    uint8_t  palette[RUGA_PALETTE_BYTES]; /* 每项 RGB 三字节，按 entries 有效 */

    /* CHANGE */
    uint32_t seq;
    uint64_t created_unix;

    /* PATCH */
    uint64_t change_ref;
    uint64_t underlay_ref;
    uint8_t  underlay_kind;
    uint32_t rect_x, rect_y, rect_w, rect_h;
    uint32_t underlay_payload_crc; /* 建版时锁定的来源载荷指纹 */
} ruga_rec;

void ruga_rec_init(ruga_rec *r);
void ruga_rec_free(ruga_rec *r);

/* ---------------- 只读档句柄 ---------------- */

typedef struct ruga_archive ruga_archive;

/* 打开档并读取/校验 64 字节档头。档头魔数/CRC 坏时返回 RUGA_ERR_FORMAT，
 * 并在 err 中给出 [0,64) 范围诊断；其它 IO 错误返回 RUGA_ERR_IO。 */
ruga_status ruga_open(const char *path, ruga_archive **out, char *err, size_t errlen);
void         ruga_close(ruga_archive *a);

const char  *ruga_archive_path(const ruga_archive *a);
uint64_t     ruga_archive_size(const ruga_archive *a);
uint64_t     ruga_archive_id(const ruga_archive *a);
uint64_t     ruga_archive_created(const ruga_archive *a);
uint64_t     ruga_index_offset(const ruga_archive *a);
int          ruga_index_present(const ruga_archive *a); /* 档头声称有索引 */

/* 帧元数据（来自 32 字节固定帧头） */
typedef struct ruga_frame_info {
    uint64_t offset;        /* 帧起始文件偏移 */
    uint64_t hdr_offset;    /* 头体起始 */
    uint64_t payload_offset;/* 载荷起始 */
    uint64_t declared_end;  /* offset + 32 + hdr_len + payload_len */
    uint64_t frame_bytes;   /* 同上的总帧长 */
    uint8_t  type;
    uint8_t  flags;
    uint16_t hdr_len;
    uint32_t payload_len;
    uint32_t meta_crc;
    uint32_t payload_crc;
    uint64_t rec_id;
} ruga_frame_info;

/* 按 id 定位记录：优先用尾部索引（分块流式，不整档入内存）；
 * 索引不可用/未命中时物理顺序扫描（找到即停）。 */
ruga_status ruga_locate(ruga_archive *a, uint64_t rec_id, ruga_frame_info *fi);

/* 读取某帧的头体（调用方提供 cap 缓冲；需要 hdr_len） */
ruga_status ruga_read_header_body(ruga_archive *a, const ruga_frame_info *fi,
                                 uint8_t *buf, size_t cap);

/* 精确读载荷片段（短读返回 RUGA_ERR_TRUNC） */
ruga_status ruga_pread(ruga_archive *a, uint64_t off, void *buf, size_t n);

/* 解析帧头体为 ruga_rec；失败时向 diags（可 NULL）追加 HDR_PARSE 诊断 */
ruga_status ruga_parse_record(const ruga_frame_info *fi,
                              const uint8_t *hdr, size_t hdr_len,
                              ruga_rec *out, ruga_diag_list *diags);

/* 读取并解析整条记录的头（不读载荷像素）；诊断追加到 diags（可为 NULL） */
ruga_status ruga_load_record(ruga_archive *a, uint64_t rec_id,
                             ruga_rec *out, ruga_frame_info *fi_out,
                             ruga_diag_list *diags);

/* 本次打开后累计的物理读取字节数（用于证明局部读取不碰整档） */
uint64_t ruga_bytes_read(const ruga_archive *a);

/* ---------------- 物理扫描（损坏索引兜底 / 核对 / 抢救） ---------------- */

typedef enum {
    RUGA_SCAN_RECORD = 1, /* 一个帧边界完整的记录（已读头体；verify_crc 时已算载荷 CRC） */
    RUGA_SCAN_GAP    = 2, /* 魔数损坏区间，已重同步到下一帧 */
    RUGA_SCAN_TRUNC  = 3, /* 帧头/头体齐全但声明范围超出 EOF（尾部没收完） */
    RUGA_SCAN_TAIL   = 4  /* 文件末尾不足 32 字节的残头 */
} ruga_scan_event_kind;

typedef struct ruga_scan_event {
    ruga_scan_event_kind kind;
    uint64_t offset;       /* 事件起点 */
    uint64_t end;          /* 事件终点（GAP/TRUNC/TAIL 的诊断范围） */
    const ruga_frame_info *frame; /* RECORD/TRUNC 时有效 */
    const uint8_t *hdr;    /* RECORD/TRUNC 时指向头体（回调期间有效） */
    size_t         hdr_len;
    int            meta_crc_ok;
    int            payload_present;
    uint32_t       payload_crc_actual; /* verify_payload_crc=1 且载荷完整时 */
    int            payload_crc_ok;
    uint64_t       resync_offset;      /* GAP：重同步到的偏移 */
} ruga_scan_event;

/* 顺序扫描全档。verify_payload_crc 非 0 时流式读完每条载荷并校验 CRC
 * （内存恒定为块大小）。回调返回非 0 可提前中止（返回该值）。 */
int ruga_scan(ruga_archive *a, int verify_payload_crc,
              int (*cb)(void *ctx, const ruga_scan_event *ev), void *ctx);

/* ---------------- 信任判定 / 核对报告 ---------------- */

typedef struct ruga_version_report {
    uint64_t id;
    uint8_t  kind;                 /* RUGA_REC_BASE / RUGA_REC_PATCH */
    uint64_t pattern_ref;
    uint64_t change_ref;           /* BASE 为 0 */
    char    *name;                 /* 名称（自有） */
    char    *note;                 /* 说明（自有） */
    uint64_t range_off, range_end; /* 整条记录的文件范围 */
    int      trusted;              /* 可交付 */
    ruga_diag_list diags;
    uint64_t root_base_id;         /* 还原链路的根原样 */
    uint64_t *chain;               /* 自根到目标的记录 id 链 */
    size_t    chain_len;
} ruga_version_report;

typedef struct ruga_report {
    int      file_header_ok;
    int      index_state;          /* 0=完好 1=缺失 2=损坏/不可信 */
    ruga_diag_list index_diags;
    ruga_diag_list scan_diags;     /* 帧级/扫描级问题 */
    ruga_version_report *versions;
    size_t    version_count;
    size_t    trusted_count;
    size_t    count_pattern;
    size_t    count_base;
    size_t    count_change;
    size_t    count_patch;
    size_t    count_note;
    size_t    count_other;
    uint64_t  file_size;
} ruga_report;

/* 执行完整核对（物理扫描 + CRC + 索引交叉校验 + 来源链/矩形/指纹）。
 * 无论发现多少问题都返回 RUGA_OK（报告里体现）；仅档头致命错误返回错误。 */
ruga_status ruga_audit(ruga_archive *a, ruga_report *rep);
void        ruga_report_free(ruga_report *rep);

/* 只核对一个版本（render 前的元数据级快速判定；full_crc=1 时还会
 * 流式校验链上全部载荷 CRC）。RUGA_OK 且 trusted=1 才可交付/还原。 */
ruga_status ruga_check_version(ruga_archive *a, uint64_t version_id,
                                ruga_version_report *vr, int full_crc);
void        ruga_version_report_free(ruga_version_report *vr);

/* ---------------- 还原（流式 RGB，内存有界） ---------------- */

typedef struct ruga_region {
    int x, y, w, h; /* 画布坐标子矩形；w/h<=0 表示整幅 */
} ruga_region;

/* 每输出一行回调一次；rgb 为 width*3 字节（R,G,B 顺序）。
 * 行缓冲在调用期间有效，回调不得保存指针。 */
typedef int (*ruga_row_callback)(void *ctx, uint32_t row_index,
                                 const uint8_t *rgb, uint32_t width);

/* 按目标版本的精确来源链还原完整稿（或 region 子稿）。
 * map_mode=0：按各版调色表还原真彩；
 * map_mode=1：输出来源区块图（根原样灰底，每层补版按变更着色）。
 * 目标不可信时返回 RUGA_ERR_REF 并填充 diags。 */
ruga_status ruga_render(ruga_archive *a, uint64_t target_id,
                       const ruga_region *region, int map_mode, int strict_crc,
                       ruga_row_callback on_row, void *ctx,
                       ruga_diag_list *diags);

/* 把还原结果写成 P6 PPM 文件（流式） */
ruga_status ruga_render_ppm(ruga_archive *a, uint64_t target_id,
                             const ruga_region *region, int map_mode,
                             int strict_crc, const char *out_path,
                             ruga_diag_list *diags, uint64_t *bytes_written);

/* 计算某次还原 RGB 光栅的 FNV-1a64 与 CRC32（供往返复核）。
 * 通过行回调包装实现；返回的哈希只覆盖 RGB 像素字节（不含 PPM 头）。 */
typedef struct ruga_hash_ctx {
    uint64_t fnv;
    uint32_t crc;
    uint64_t nbytes;
} ruga_hash_ctx;
void ruga_hash_init(ruga_hash_ctx *h);
int  ruga_hash_row_cb(void *ctx, uint32_t row_index, const uint8_t *rgb, uint32_t width);

/* ---------------- 流式打包 / 抢救往返 ---------------- */

typedef struct ruga_pack_result {
    uint64_t records_copied;
    uint64_t records_skipped;
    uint64_t bytes_out;
    ruga_diag_list diags;
} ruga_pack_result;

/* 把源档中所有帧完整且 CRC/元数据合格的记录按原字节流复制到 out_path，
 * 重建尾部索引与档头。损坏/截断记录跳过并给出范围诊断。
 * 内存恒定（64KiB 块），可处理远超 1GB 的档。 */
ruga_status ruga_pack(const char *in_path, const char *out_path,
                      ruga_pack_result *res);
void ruga_pack_result_free(ruga_pack_result *res);

/* ---------------- 写档（流式记录构建） ---------------- */

typedef struct ruga_writer ruga_writer;
typedef struct ruga_record_writer ruga_record_writer;

ruga_status ruga_writer_create(const char *path, uint64_t archive_id,
                               uint64_t created_unix, ruga_writer **w,
                               char *err, size_t errlen);
void        ruga_writer_close(ruga_writer *w); /* 写索引+修档头并释放 */

/* 开始一条记录。hdr 为已编码头体；payload_len 必须事先知道。
 * 返回的 record writer 用于分块写载荷；结束时回填载荷 CRC 与元数据 CRC。 */
ruga_status ruga_writer_begin(ruga_writer *w, uint8_t rec_type, uint64_t rec_id,
                              const uint8_t *hdr, uint32_t hdr_len,
                              uint32_t payload_len, ruga_record_writer **rw);
ruga_status ruga_record_payload(ruga_record_writer *rw, const void *buf, size_t n);
ruga_status ruga_writer_end(ruga_record_writer *rw);

/* 便捷封装：无载荷记录（INFO/PATTERN/CHANGE/NOTE），文本以 TLV 传入 */
ruga_status ruga_writer_put_simple(ruga_writer *w, uint8_t type, uint64_t id,
                                   const ruga_tlv_list *tlvs,
                                   const uint8_t *fixed, uint32_t fixed_len);

/* 内存像素便捷封装（测试/小型档用；大像素请用 begin 分块） */
ruga_status ruga_writer_put_base_mem(ruga_writer *w, const ruga_rec *r,
                                     const uint8_t *pixels, uint32_t pixels_len);
ruga_status ruga_writer_put_patch_mem(ruga_writer *w, const ruga_rec *r,
                                      const uint8_t *pixels, uint32_t pixels_len);

/* 头体编码（供 manifest/工具复用）。成功返回 malloc 缓冲 *out，调用方 free。 */
ruga_status ruga_encode_header(const ruga_rec *r, uint8_t **out, uint32_t *out_len);

/* ---------------- 文本清单构建（CLI build 用） ---------------- */

/* 解析 manifest 文本并构建归档；manifest 中像素/调色表路径相对清单所在目录。
 * 进度/诊断通过 stderr 打印由 CLI 层完成；致命错误返回非 OK 并写 err。 */
ruga_status ruga_build_manifest(const char *manifest_path, const char *out_path,
                                char *err, size_t errlen);

#ifdef __cplusplus
}
#endif

#endif /* RUGA_H */
