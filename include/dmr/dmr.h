/*
 * dmr.h — 桌面测距仪批次存取组件 (DMR batch archive)
 *
 * 一个无外部依赖的 C11 库 + 命令行工具, 用于读写离线的测距批次档:
 *   - 同一批次内每条记录都自带采样精度、倍数、坐标原点与精确读数;
 *     不存在文件级/会话级的"当前精度", 因此两个历史批次合并后,
 *     后写入的高精度记录不会被前一批的低精度污染。
 *   - 帧是自描述、带 CRC32 的长度前缀分帧; 不认识的帧/仪器说明可以
 *     原样跳过, 转存时按原始帧字节保留。
 *   - 流式拉取解析, 内存有界; 每条有效记录带确切来源标签与字节范围。
 *
 * 线格式见 docs/FORMAT.md。所有多字节整数均为小端。
 *
 * 典型用法:
 *
 *   dmr_writer_t *w = dmr_writer_open_file("batch.dmr");
 *   dmr_archive_info_t info = {...};
 *   dmr_writer_begin(w, &info);
 *   dmr_record_t rec = {...};
 *   dmr_writer_write_record(w, &rec);
 *   dmr_writer_end(w);
 *   dmr_writer_close(w);
 *
 *   dmr_reader_t *r = dmr_reader_open_file("batch.dmr", NULL);
 *   dmr_event_t ev;
 *   while (dmr_reader_next(r, &ev) == DMR_OK) {
 *       if (ev.kind == DMR_EV_RECORD) { ... ev.record ... ev.prov ... }
 *       if (ev.kind == DMR_EV_DIAGNOSTIC) { ... ev.diag ... }
 *   }
 *   dmr_reader_close(r);
 */
#ifndef DMR_H
#define DMR_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define DMR_MAGIC_BYTES "DMRB"
#define DMR_MAGIC0 0x44u /* 'D' */
#define DMR_MAGIC1 0x4Du /* 'M' */
#define DMR_MAGIC2 0x52u /* 'R' */
#define DMR_MAGIC3 0x42u /* 'B' */

#define DMR_FORMAT_VERSION 1u

/* 长度上限与缓冲预算。2GB 固定采集档里的记录帧只有几十字节,
 * 解析器内部只读缓冲固定 64KiB, 负载缓冲按单帧实际长度复用。 */
#define DMR_READ_BUF_SIZE       (64u * 1024u)
#define DMR_MAX_FRAME_PAYLOAD   (16u * 1024u * 1024u)
#define DMR_RECORD_PAYLOAD_MAX  512u

#define DMR_SOURCE_LABEL_MAX 256
#define DMR_BATCH_ID_MAX     64
#define DMR_BATCH_NAME_MAX   128
#define DMR_INSTR_ID_MAX     64
#define DMR_LABEL_MAX        64
#define DMR_TAG_MAX          96
#define DMR_DIAG_MSG_MAX     192

/* 帧类型 (u16)。0x0010 以下为档案结构帧, 0x0020 为仪器说明,
 * 其它任何类型都按不透明原始帧处理 (前向兼容)。 */
#define DMR_FRAME_ARCHIVE_HEADER 0x0001u
#define DMR_FRAME_ARCHIVE_END    0x0002u
#define DMR_FRAME_MEASUREMENT    0x0010u
#define DMR_FRAME_INSTRUMENT     0x0020u

#define DMR_PREC_CUSTOM 0u

/* 返回码。DMR_OK / DMR_EOF 是正常流控; 其余为错误或诊断类别。 */
typedef enum {
    DMR_OK = 0,
    DMR_EOF = 1,             /* 输入正常结束 */
    DMR_ERR_IO = 2,          /* 底层读写失败 */
    DMR_ERR_TRUNCATED = 3,   /* 帧/负载/CRC 尾部读不全 */
    DMR_ERR_BAD_MAGIC = 4,   /* 帧同步标记缺失, 已尝试重新同步 */
    DMR_ERR_BAD_FRAME = 5,    /* 帧头非法 (长度越界等) */
    DMR_ERR_CRC = 6,         /* 帧 CRC32 校验失败 */
    DMR_ERR_BAD_RECORD = 7,  /* 帧完整但负载语义无法识别 */
    DMR_ERR_NOMEM = 8,
    DMR_ERR_USAGE = 9,
    DMR_ERR_PATH = 10
} dmr_status_t;

const char *dmr_status_str(int code);

/* ------------------------------------------------------------------ */
/* 精确十进制量: 物理值 = mantissa * 10^exp, 单位约定为米。            */
/* 用整数+指数承载, 精度信息与读数都不经过 double, 往返逐位一致。      */
/* ------------------------------------------------------------------ */
typedef struct {
    int64_t mantissa;
    int8_t  exp;
} dmr_decimal_t;

typedef enum {
    DMR_ORIGIN_DEVICE = 0, /* 仪器原点 (设备零位) */
    DMR_ORIGIN_CUSTOM = 1, /* 自定义坐标原点, offset 给出其在设备坐标下的位置 */
    DMR_ORIGIN_BATCH  = 2  /* 批次统一原点 */
} dmr_origin_kind_t;

typedef struct {
    uint8_t        kind;   /* dmr_origin_kind_t */
    dmr_decimal_t  offset; /* 原点偏移 (米), DEVICE 时为 0 */
    char           label[DMR_LABEL_MAX];
} dmr_origin_t;

typedef struct {
    uint16_t       code;     /* 精度表编号; DMR_PREC_CUSTOM 表示显式量子 */
    dmr_decimal_t  quantum;  /* 权威采样精度 (最小分辨量, 米), 逐项随记录存储 */
    uint8_t        digits;   /* 建议以米显示时的小数位数 (往返保留) */
    char           name[32]; /* 表内名称; 自定义时为空串 */
} dmr_precision_t;

typedef struct {
    int32_t num; /* 倍数 = num / den, den > 0 */
    int32_t den;
} dmr_ratio_t;

typedef struct {
    uint64_t        seq;            /* 批次内记录序号 */
    int64_t         timestamp_ms; /* Unix 毫秒 */
    dmr_precision_t precision;      /* 本条记录自己的采样精度 */
    dmr_ratio_t     multiplier;     /* 本条记录的倍数 */
    dmr_origin_t    origin;         /* 本条记录的坐标原点 */
    dmr_decimal_t   reading;       /* 读数 (米, 精确十进制) */
    char            tag[DMR_TAG_MAX];
} dmr_record_t;

typedef struct {
    uint16_t schema; /* ARCHIVE_HEADER 负载 schema, 当前为 1 */
    char     batch_id[DMR_BATCH_ID_MAX];
    char     batch_name[DMR_BATCH_NAME_MAX];
    char     instrument_id[DMR_INSTR_ID_MAX];
    int64_t  created_ms;
} dmr_archive_info_t;

typedef struct {
    uint16_t schema;                 /* INSTRUMENT 负载 schema, 当前为 1 */
    uint16_t kind;                  /* 仪器说明类别码 */
    char     instrument_id[DMR_INSTR_ID_MAX];
    char     model[DMR_BATCH_NAME_MAX];
    const uint8_t *description;     /* 指向事件负载内部, 仅在下次 next 前有效 */
    size_t   description_len;
} dmr_instrument_t;

/* 精度表: 几十种常见采样精度。查找以 (mantissa, exp) 为准, code 仅为标签。 */
typedef struct {
    uint16_t       code;
    const char    *name;
    dmr_decimal_t quantum;
    uint8_t        digits;
} dmr_precision_named_t;

#define DMR_PRECISION_COUNT 48u
extern const dmr_precision_named_t dmr_precision_table[DMR_PRECISION_COUNT];
const dmr_precision_named_t *dmr_precision_find(const dmr_decimal_t *quantum);
const dmr_precision_named_t *dmr_precision_by_code(uint16_t code);

/* ------------------------------------------------------------------ */
/* 诊断与来源/字节范围                                                  */
/* ------------------------------------------------------------------ */
typedef struct {
    int      code;                 /* dmr_status_t */
    uint64_t offset;               /* 问题帧在来源字节流中的起始偏移; UINT64_MAX 表示不可定位 */
    uint64_t resume_offset;        /* 重新同步到的候选帧偏移; 无则 UINT64_MAX */
    uint32_t segment;              /* 当时所处档案段 */
    uint16_t frame_type;            /* 相关帧类型; 0xFFFF 表示不适用 */
    char     source[DMR_SOURCE_LABEL_MAX];
    char     message[DMR_DIAG_MSG_MAX];
} dmr_diagnostic_t;

#define DMR_OFFSET_UNKNOWN UINT64_MAX

typedef struct {
    char     source[DMR_SOURCE_LABEL_MAX]; /* 来源标签 (通常是文件路径) */
    char     batch_id[DMR_BATCH_ID_MAX];   /* 当前档案段的批次号, 可能为空 */
    uint32_t source_id;                    /* 调用方分配的来源编号, 默认 0 */
    uint32_t segment;                      /* 同一来源内第几个档案段 (连续拼接时递增) */
    uint64_t frame_offset;                /* 帧魔数起始字节偏移 (半开区间起点) */
    uint64_t frame_length;                /* 整帧线上字节数 = 16 + payload_len */
    uint64_t payload_offset;              /* 负载起始偏移 */
    uint64_t payload_length;              /* 负载字节数 */
} dmr_provenance_t;

typedef enum {
    DMR_EV_NONE = 0,
    DMR_EV_ARCHIVE_HEADER,
    DMR_EV_ARCHIVE_END,
    DMR_EV_RECORD,
    DMR_EV_INSTRUMENT,
    DMR_EV_RAW_FRAME,
    DMR_EV_DIAGNOSTIC
} dmr_event_kind_t;

typedef struct {
    dmr_event_kind_t kind;
    dmr_provenance_t  prov;
    dmr_record_t      record;     /* DMR_EV_RECORD */
    dmr_archive_info_t header;     /* DMR_EV_ARCHIVE_HEADER */
    dmr_instrument_t  instrument;  /* DMR_EV_INSTRUMENT (指针指向事件负载) */
    uint16_t          frame_type;  /* 帧类型 (所有事件都带) */
    uint16_t          frame_flags;
    const uint8_t    *payload;     /* 帧负载原始字节, 读者内部缓冲, 下次 next 后失效 */
    size_t            payload_len;
    dmr_diagnostic_t  diag;        /* DMR_EV_DIAGNOSTIC */
    uint64_t          end_record_count; /* DMR_EV_ARCHIVE_END 中声明的记录数 */
} dmr_event_t;

/* ------------------------------------------------------------------ */
/* 抽象字节源 / 字节槽, 便于文件、内存、管道、任意切分块复用同一套解析器 */
/* ------------------------------------------------------------------ */
typedef struct dmr_byte_source dmr_byte_source_t;
struct dmr_byte_source {
    void *ctx;
    /* 返回 0 且 *n=读到的字节数; *n=0 表示 EOF; 返回负值表示 I/O 错误。 */
    int (*read)(dmr_byte_source_t *self, uint8_t *buf, size_t cap, size_t *n);
};

typedef struct dmr_sink dmr_sink_t;
struct dmr_sink {
    void *ctx;
    int (*write)(dmr_sink_t *self, const void *buf, size_t n); /* 0 成功, 负失败 */
};

/* 内存字节源 (数据由调用方持有, 生命周期需覆盖读取过程)。 */
typedef struct {
    const uint8_t *data;
    size_t         len;
    size_t         pos;
} dmr_memory_source_t;
dmr_byte_source_t dmr_memory_source_init(dmr_memory_source_t *m);

/* 按固定小块返回的字节源, 用于模拟任意粒度切分/慢速流。 */
typedef struct {
    const uint8_t *data;
    size_t         len;
    size_t         pos;
    size_t         chunk; /* 每次 read 最多返回的字节数, 0 视为 1 */
} dmr_chunk_source_t;
dmr_byte_source_t dmr_chunk_source_init(dmr_chunk_source_t *c, size_t chunk);

/* 动态内存槽 (测试/转码用)。 */
typedef struct {
    uint8_t *data;
    size_t   len;
    size_t   cap;
} dmr_mem_sink_t;
dmr_sink_t dmr_mem_sink_init(dmr_mem_sink_t *m);
/* 取出内部缓冲所有权 (调用方 free); 之后 m 重置为空。 */
uint8_t *dmr_mem_sink_take(dmr_mem_sink_t *m, size_t *out_len);

/* ------------------------------------------------------------------ */
/* 读取器                                                              */
/* ------------------------------------------------------------------ */
typedef struct dmr_reader dmr_reader_t;

/* label 为 NULL 时用 path 作为来源标签。 */
dmr_reader_t *dmr_reader_open_file(const char *path, const char *source_label);
/* 用自定义字节源打开; source 结构按值拷贝, 其 ctx 生命周期由调用方保证。 */
dmr_reader_t *dmr_reader_open_source(dmr_byte_source_t source,
                                     const char *source_label,
                                     uint32_t source_id);
dmr_reader_t *dmr_reader_open_memory(const uint8_t *data, size_t len,
                                     const char *source_label);
void          dmr_reader_close(dmr_reader_t *r);

/*
 * 取下一个事件。
 *   DMR_OK  : ev 已填充 (可能是 DIAGNOSTIC 事件, 也可能是正常记录/帧)
 *   DMR_EOF : 流干净结束, 没有更多事件
 *   其它    : 致命错误 (I/O / 内存), 此前已交付的事件仍然有效
 * 诊断是事件而不是致命返回: 坏帧/截断会产出 DIAGNOSTIC, 然后尽量继续。
 * 每个 reader 实例持有全部解析状态; 交错使用两个 reader 互不影响。
 */
int dmr_reader_next(dmr_reader_t *r, dmr_event_t *ev);

const char *dmr_reader_error(dmr_reader_t *r); /* 最近致命错误信息 */

/* ------------------------------------------------------------------ */
/* 写入器                                                              */
/* ------------------------------------------------------------------ */
typedef struct dmr_writer dmr_writer_t;

dmr_writer_t *dmr_writer_open_file(const char *path);
dmr_writer_t *dmr_writer_open_sink(dmr_sink_t sink);
void          dmr_writer_close(dmr_writer_t *w); /* 刷新并释放; 不自动写 END */

/* 写档案头帧。info 为 NULL 时写入全零/默认信息。成功返回 DMR_OK。 */
int dmr_writer_begin(dmr_writer_t *w, const dmr_archive_info_t *info);
int dmr_writer_write_record(dmr_writer_t *w, const dmr_record_t *rec);
int dmr_writer_write_instrument(dmr_writer_t *w, const dmr_instrument_t *inst,
                               const uint8_t *description, size_t description_len);
/* 写任意原始帧 (包括未知类型), 负载按原样封装并重算 CRC。 */
int dmr_writer_write_raw(dmr_writer_t *w, uint16_t type, uint16_t flags,
                          const void *payload, size_t payload_len);
/* 写档案结束帧, record_count 为本次 begin 后写出的 MEASUREMENT 数。 */
int dmr_writer_end(dmr_writer_t *w);
uint64_t dmr_writer_record_count(const dmr_writer_t *w);

/* 把一帧完整编码到 out (魔数+头+负载+CRC), 返回所需/实际长度。
 * 用于需要单次 write 的高性能生成场景; outcap 不足返回 DMR_ERR_USAGE。 */
int dmr_frame_build(uint8_t *out, size_t outcap, size_t *out_len,
                    uint16_t type, uint16_t flags,
                    const void *payload, uint32_t payload_len);

/* ------------------------------------------------------------------ */
/* 完整转存: 语义重写测量记录, 其余帧 (头/结束/仪器/未知说明) 原样复制。  */
/* 尾部截断/坏帧会产出诊断计数, 但此前完整帧都已落盘。                  */
/* ------------------------------------------------------------------ */
typedef struct {
    uint64_t records_written;
    uint64_t raw_frames_copied;
    uint64_t diagnostics;
} dmr_convert_stats_t;

int dmr_convert_file(const char *in_path, const char *out_path,
                     dmr_convert_stats_t *stats);

/* ------------------------------------------------------------------ */
/* 无状态编解码原语 (便于测试与外部绑定)                                */
/* ------------------------------------------------------------------ */
uint32_t dmr_crc32_update(uint32_t crc, const void *p, size_t n);
uint32_t dmr_crc32_buf(const void *p, size_t n); /* 标准 IEEE CRC32 */

/* 把记录编码为 MEASUREMENT 帧负载 (不含帧头/CRC)。 */
int dmr_encode_record(const dmr_record_t *rec, uint8_t *out, size_t outcap,
                      size_t *out_len);
/* 解码 MEASUREMENT 帧负载; 成功 DMR_OK, 语义错误返回 DMR_ERR_BAD_RECORD。 */
int dmr_decode_record(const uint8_t *p, size_t n, dmr_record_t *out);

int dmr_encode_archive_info(const dmr_archive_info_t *info, uint8_t *out,
                            size_t outcap, size_t *out_len);
int dmr_decode_archive_info(const uint8_t *p, size_t n, dmr_archive_info_t *out);

/* 仪器说明负载编解码; decode 成功后 inst->description 指向传入缓冲。 */
int dmr_encode_instrument(const dmr_instrument_t *inst,
                          const uint8_t *desc, size_t desc_len,
                          uint8_t *out, size_t outcap, size_t *out_len);
int dmr_decode_instrument(const uint8_t *p, size_t n, dmr_instrument_t *out);

/* 把精确十进制格式化为十进制字符串 (如 12345678e-6 -> "12.345678");
 * 写入 buf (含 NUL), 返回写入长度(不含 NUL), 空间不足返回 -1。 */
int dmr_decimal_format(const dmr_decimal_t *d, char *buf, size_t cap);

#ifdef __cplusplus
}
#endif

#endif /* DMR_H */
