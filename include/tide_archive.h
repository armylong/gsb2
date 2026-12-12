/*
 * tide_archive.h — 离线潮位盒读数归档读写库 (C11)
 *
 * 设计目标:
 *   - 固定 32 字节记录, 携带设备号/安装周期/采样编号/本地记录时间/
 *     读数精度/原始整数读数, 写读往返保持读数与顺序
 *   - 一份归档混合多台设备; 可按 设备号+安装周期+编号区间 查询,
 *     编号归零(回绕)与设备重启(新安装周期)是两类不同事件
 *   - 每个片段(fragment)带独立 CRC, 可独立校验; 缺尾/断在记录中间/
 *     精度声明矛盾都能给出首个无法确认的位置, 下一个可独立确认片段仍可读
 *   - 完整与不完整归档使用同一套读取口径: 完整记录 / 间断 / 无法确认
 *   - 读取、跳查、建索引均为流式 + 有界内存 (硬上限 32MB), 坏输入必终止
 */
#ifndef TIDE_ARCHIVE_H
#define TIDE_ARCHIVE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ------------------------------------------------------------------ */
/* 格式常量                                                            */
/* ------------------------------------------------------------------ */

#define TIDE_MAGIC        0x45444954u   /* "TIDE" 片段魔数, 小端 */
#define TIDE_EOF_MAGIC    0x464f4554u   /* "TEOF" 归档尾魔数        */
#define TIDE_VERSION      1u
#define TIDE_HEADER_SIZE  64u           /* 片段头 64 字节           */
#define TIDE_RECORD_SIZE  32u           /* 记录 32 字节             */
#define TIDE_FOOTER_SIZE  64u           /* 归档尾 64 字节           */

/* 片段头 flags */
#define TIDE_F_FIRST_EPOCH 0x01u  /* 本片段是该 (设备,安装周期) 的首个片段 */
#define TIDE_F_HAS_WRAP    0x02u  /* 本片段内含一次采样编号回绕           */

/* 记录 flags */
#define TIDE_R_WRAP        0x01u  /* 本记录是回绕后的第一条 (编号变小)    */

/* ------------------------------------------------------------------ */
/* 基本数据结构                                                        */
/* ------------------------------------------------------------------ */

/* 一条读数记录, 32 字节线缆格式见 docs/FORMAT.md */
typedef struct tide_record {
    uint32_t device_id;       /* 设备号                                   */
    uint32_t install_cycle;   /* 安装周期: 每次设备重启/重装单调 +1      */
    uint32_t seq;             /* 采样编号 (可能回绕到 0)                  */
    uint32_t seq_modulus;     /* 编号模数: 回绕后最大编号+1 (0 表示未知) */
    int64_t  local_time_ms;   /* 本地记录时间, 毫秒 (本地纪元, 不做时区) */
    int64_t  raw_reading;     /* 原始整数读数                             */
    int32_t  precision;       /* 精度: 10 的指数, 实际值=raw*10^prec     */
    uint8_t  flags;           /* TIDE_R_*                                 */
    uint8_t  reserved[3];
} tide_record_t;

/* 读取事件分类 —— 完整归档与不完整归档同一口径 */
typedef enum tide_event_kind {
    TIDE_EV_RECORD = 0,  /* 完整可确认记录                       */
    TIDE_EV_GAP,         /* 间断: 编号缺失 (数据没写进来)        */
    TIDE_EV_UNCONFIRMED, /* 无法确认: 字节存在但校验失败/被截断  */
    TIDE_EV_RESTART,     /* 事件: 设备重启 -> 新安装周期         */
    TIDE_EV_WRAP,        /* 事件: 采样编号在周期内回绕到 0       */
} tide_event_kind_t;

/* 无法确认的具体原因 */
typedef enum tide_reason {
    TIDE_OK = 0,
    TIDE_R_TRUNCATED_HEADER,  /* 片段头被截断 / 缺尾                 */
    TIDE_R_BAD_HEADER_CRC,    /* 片段头 CRC 不符                     */
    TIDE_R_BAD_MAGIC,         /* 对齐位置不是片段魔数 (中间损坏)     */
    TIDE_R_TRUNCATED_RECORD,  /* 断在一条记录中间                    */
    TIDE_R_BAD_RECORD_CRC,    /* 单记录 CRC 不符                     */
    TIDE_R_BAD_PAYLOAD_CRC,   /* 片段载荷 CRC 不符                   */
    TIDE_R_PRECISION_CONFLICT,/* 同 (设备,周期) 精度声明矛盾         */
    TIDE_R_BAD_FIELDS,        /* 记录字段与其片段头不一致等          */
} tide_reason_t;

typedef struct tide_event {
    tide_event_kind_t kind;
    tide_reason_t     reason;       /* 仅 UNCONFIRMED 有效            */
    tide_record_t     record;       /* kind == RECORD 时有效          */
    uint64_t          file_offset;  /* 事件对应文件偏移 (尽力而为)    */
    uint32_t          device_id;    /* GAP/RESTART/UNCONFIRMED 亦填充 */
    uint32_t          install_cycle;
    uint32_t          seq_start;    /* GAP/UNCONFIRMED 区间起始编号   */
    uint32_t          seq_end;      /* 区间结束编号 (含)              */
    uint32_t          slot_count;   /* UNCONFIRMED 占用的记录槽位数   */
} tide_event_t;

/* 归档整体校验摘要 */
typedef struct tide_summary {
    int      complete;                 /* 见到合法归档尾             */
    uint64_t file_size;
    uint64_t confirmed_records;
    uint64_t unconfirmed_slots;
    uint64_t gaps;
    uint64_t restart_events;
    uint64_t wrap_events;
    uint64_t fragment_count;
    uint64_t first_bad_offset;         /* 首个无法确认位置, -1 若无   */
    tide_reason_t first_bad_reason;
    uint64_t precision_conflict_offset;/* 首个精度矛盾位置, -1 若无   */
    uint64_t peak_memory_bytes;        /* 库自身内存峰值 (不含调用端) */
} tide_summary_t;

/* ------------------------------------------------------------------ */
/* 内存记账: 硬上限 32MB, 超出分配返回 NULL, 保证有界                  */
/* ------------------------------------------------------------------ */

#define TIDE_MEMORY_LIMIT (32u * 1024u * 1024u)
size_t tide_memory_peak(void);
size_t tide_memory_current(void);

/* ------------------------------------------------------------------ */
/* 写端                                                                */
/* ------------------------------------------------------------------ */

typedef struct tide_writer tide_writer_t;

/*
 * 创建/截断归档。records_per_fragment 为 0 时取默认 1024。
 * 写端按片段缓冲, 片段落盘即带独立头/载荷 CRC, 掉电最多损失当前片段。
 */
tide_writer_t *tide_writer_open(const char *path, uint32_t records_per_fragment);

/*
 * 追加一条记录。
 *  - device_id / install_cycle 决定归属; 同设备新 install_cycle 自动
 *    生成 RESTART 语义 (首个片段打 FIRST_EPOCH)
 *  - seq 较同周期上一条变小时, 本记录自动打 WRAP 标志并要求 seq_modulus>0
 *  - 同 (设备,周期) 的 precision 必须一致, 矛盾返回 TIDE_ERR_CONFLICT
 * 返回 0 成功, 负数为错误码。
 */
int tide_writer_put(tide_writer_t *w, const tide_record_t *rec);

/* 冲刷当前片段 (正常情况无需手调, close 会处理) */
int tide_writer_flush(tide_writer_t *w);

/* 写归档尾并关闭; 不调用 close 直接退出 => 归档为"不完整"但仍可读 */
int tide_writer_close(tide_writer_t *w);

/* ------------------------------------------------------------------ */
/* 读端                                                                */
/* ------------------------------------------------------------------ */

typedef struct tide_reader tide_reader_t;

/* 错误码 */
#define TIDE_ERR_IO        (-1)
#define TIDE_ERR_NOMEM     (-2)
#define TIDE_ERR_FORMAT    (-3)
#define TIDE_ERR_CONFLICT  (-4)
#define TIDE_ERR_ARG       (-5)
#define TIDE_ERR_RANGE     (-6)

/* 打开归档 (只读)。不载入全文件, 仅分配有界缓冲。 */
tide_reader_t *tide_reader_open(const char *path);

int  tide_reader_is_complete(const tide_reader_t *r);
int  tide_reader_summary(tide_reader_t *r, tide_summary_t *out); /* 触发一次全扫描/缓存 */
const char *tide_strerror(int code);
const char *tide_reason_str(tide_reason_t reason);

/*
 * 全量顺序游标: 按文件物理顺序产出事件, 不依赖索引。
 * RECORD 事件即为可确认记录; GAP/UNCONFIRMED/RESTART/WRAP 同口径给出。
 * 返回 1=产出事件, 0=归档结束, <0=错误。
 */
typedef struct tide_cursor tide_cursor_t;
tide_cursor_t *tide_cursor_open(tide_reader_t *r);
int tide_cursor_next(tide_cursor_t *c, tide_event_t *ev);
void tide_cursor_close(tide_cursor_t *c);

/*
 * 跳查: 一台设备某段编号的所有结果。
 *  - install_cycle >= 0: 限定安装周期, 不同周期绝不会串
 *  - install_cycle == -1: 遍历该设备全部周期, 事件里带周期号
 *  - seq_lo/seq_hi 为闭区间; 回绕周期按模数展开后匹配
 * 走有界索引 (条目超限时自动退化为顺序扫描, 内存仍有界)。
 */
tide_cursor_t *tide_query_open(tide_reader_t *r, uint32_t device_id,
                               int64_t install_cycle,
                               uint32_t seq_lo, uint32_t seq_hi);

/* 查询设备清单; 返回设备数, *ids 由库分配 (调用端 tide_free) */
int tide_list_devices(tide_reader_t *r, uint32_t **ids, size_t *count);
void tide_free(void *p);

int tide_reader_close(tide_reader_t *r);

#ifdef __cplusplus
}
#endif
#endif /* TIDE_ARCHIVE_H */
