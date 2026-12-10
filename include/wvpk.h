/*
 * wvpk.h - 本地波形包(Waveform Package, WVPK)读写接口
 *
 * 格式要点见 FORMAT.md。所有多字节整数均为小端; 采样值为交错排列的
 * int16 (帧优先, 一帧内按通道顺序)。
 *
 * 读取器只返回"完整确认"的记录: magic、长度合理性、负载 CRC、整记录
 * CRC 全部通过且字节完整落在文件内。无法确认的字节区间通过 damage
 * 列表上报, 调用方可继续处理后续记录或下一份文件。
 */
#ifndef WVPK_H
#define WVPK_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define WVPK_FILE_MAGIC "WVPK1HDR"
#define WVPK_REC_MAGIC  "WVPK1REC"
#define WVPK_VERSION    1u
#define WVPK_SAMPLE_INT16 1u
#define WVPK_MAX_CHANNELS 256u
#define WVPK_NAME_MAX     255u
#define WVPK_FILE_HDR_SIZE 96u
#define WVPK_REC_HDR_SIZE  32u
#define WVPK_CRC_SIZE       4u
#define WVPK_SAMPLE_BYTES   2u

typedef enum {
    WVPK_OK = 0,
    WVPK_ERR_INVAL = 1,      /* 参数非法 */
    WVPK_ERR_IO = 2,         /* 系统 IO 错误, 见 errno */
    WVPK_ERR_FORMAT = 3,     /* 容器格式不合法/文件头损坏 */
    WVPK_ERR_CRC = 4,        /* CRC 校验失败 */
    WVPK_ERR_NOMEM = 5,      /* 内存分配失败 */
    WVPK_ERR_RANGE = 6,      /* 查询越界或输出容量不足 */
    WVPK_ERR_INCOMPLETE = 7  /* 文件被截断, 末尾记录不完整 */
} wvpk_status;

const char *wvpk_strerror(wvpk_status s);

typedef struct wvpk_file wvpk_file;

/* ---------------- 写入 ---------------- */

typedef struct {
    uint32_t sample_rate_hz;                 /* 必须 > 0 */
    uint32_t n_channels;                     /* 1..WVPK_MAX_CHANNELS */
    const char *const *channel_names;        /* 可为 NULL, 自动命名 ch0,ch1,... */
} wvpk_create_opts;

/* 创建(覆盖)一个只写句柄。 */
wvpk_status wvpk_create(const char *path, const wvpk_create_opts *opts,
                        wvpk_file **out);

/*
 * 追加一条记录。
 * - frame_index: 该记录第一帧的绝对采样位置(自录制起点的帧号)。
 * - interleaved: n_frames*n_channels 个 int16, 交错排列。
 * - 允许 frame_index 倒退/重叠(多源数据), 读取器会原样保留并标注重叠,
 *   不会把位置不同的数据拼成连续信号。
 */
wvpk_status wvpk_write_record(wvpk_file *w, uint64_t frame_index,
                              const int16_t *interleaved, uint32_t n_frames);

wvpk_status wvpk_sync(wvpk_file *w);

/* ---------------- 读取 / 生命周期 ---------------- */

typedef struct {
    uint64_t byte_offset; /* 无法确认的字节区间(左闭右开) */
    uint64_t byte_length;
    const char *reason;   /* 静态字符串, 无需释放 */
} wvpk_damage;

typedef struct {
    uint32_t version;
    uint32_t sample_rate_hz;
    uint32_t n_channels;
    uint32_t sample_type;
    uint64_t file_size;
    uint64_t record_count;
    uint32_t damage_count;
    uint32_t has_overlap;       /* 存在帧范围重叠的记录 */
    uint64_t min_frame;         /* 已知记录覆盖的最小帧号 */
    uint64_t max_frame;         /* 已知记录覆盖的最大帧号(排他) */
} wvpk_info;

/* 打开并完整扫描文件、建立索引。扫描使用定长缓冲, 内存与文件大小无关
 * (仅索引随记录数线性增长)。即使存在损坏/截断也返回 WVPK_OK, 详情见
 * damage 列表; 只有文件头都无法确认时才返回错误。 */
wvpk_status wvpk_open(const char *path, wvpk_file **out);
void wvpk_close(wvpk_file *w);

const wvpk_info *wvpk_get_info(const wvpk_file *w);
const char *wvpk_channel_name(const wvpk_file *w, uint32_t channel);
const wvpk_damage *wvpk_get_damage(const wvpk_file *w, uint32_t *count);

typedef struct {
    uint64_t frame_index;    /* 绝对帧号 */
    uint64_t n_frames;
    uint64_t byte_offset;    /* 记录 magic 在文件中的位置 */
    uint64_t payload_offset; /* 采样负载在文件中的位置 */
    uint64_t payload_bytes;
} wvpk_record;

const wvpk_record *wvpk_get_records(const wvpk_file *w, uint64_t *count);

/* ---------------- 范围查询 ---------------- */

typedef struct {
    uint64_t frame_index;    /* 本段第一帧的绝对位置 */
    uint64_t n_frames;
    uint64_t payload_offset; /* 本段样本在文件中的字节位置(可直接 pread) */
    uint64_t byte_length;    /* 本段样本字节数 */
    uint32_t record_index;   /* 来源记录在文件中的序号(单文件 < 2^32 条) */
} wvpk_segment;

typedef struct {
    uint64_t start_frame;    /* 空隙(左闭右开), 该绝对位置范围内无确认样本 */
    uint64_t end_frame;
    const char *reason;      /* 静态字符串 */
} wvpk_gap;

/*
 * 按绝对帧号查询 [start_frame, end_frame)。
 * - 命中的每个记录交集产生一个 segment(不跨记录拷贝、不重采样)。
 * - 停录空隙、损坏区间、查询范围内没有记录的部分统一作为 gap 上报,
 *   位置不同的相邻段永远不会被合并。
 * - 容量不足时返回 WVPK_ERR_RANGE, 并在 n_segs/n_gaps 中写入所需数量。
 */
wvpk_status wvpk_query(wvpk_file *w,
                       uint64_t start_frame, uint64_t end_frame,
                       wvpk_segment *segs, uint32_t cap_segs, uint32_t *n_segs,
                       wvpk_gap *gaps, uint32_t cap_gaps, uint32_t *n_gaps);

/* 时间(秒)版查询, 内部按采样率换算成帧号后调用 wvpk_query。 */
wvpk_status wvpk_query_time(wvpk_file *w,
                            double start_sec, double end_sec,
                            wvpk_segment *segs, uint32_t cap_segs, uint32_t *n_segs,
                            wvpk_gap *gaps, uint32_t cap_gaps, uint32_t *n_gaps);

/* ---------------- 样本读取 ---------------- */

/* 读取整条记录的全部交错样本。dst_sample_cap 以 int16 个数计。 */
wvpk_status wvpk_read_record(wvpk_file *w, uint32_t record_index,
                             int16_t *dst, size_t dst_sample_cap,
                             uint64_t *n_frames_out, uint64_t *frame_index_out);

/* 读取一个 segment 的全部通道交错样本。 */
wvpk_status wvpk_read_segment(wvpk_file *w, const wvpk_segment *seg,
                              int16_t *dst, size_t dst_sample_cap);

/* 只读取一个 segment 中的单通道(内部使用定长弹跳缓冲, 内存有界)。 */
wvpk_status wvpk_read_channel(wvpk_file *w, const wvpk_segment *seg,
                              uint32_t channel, int16_t *dst,
                              size_t dst_sample_cap);

/* ---------------- 换算辅助 ---------------- */
double wvpk_frames_to_seconds(const wvpk_file *w, uint64_t frames);
uint64_t wvpk_seconds_to_frames(const wvpk_file *w, double seconds);

#ifdef __cplusplus
}
#endif
#endif
