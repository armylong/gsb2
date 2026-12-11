/*
 * regcheck.h — 印刷线色标套准核对 C++ 核心的稳定 C ABI。
 *
 * 坐标约定（所有坐标均为“当前读入方向”下的像素坐标，原点在图像左上角，
 * x 向右增大，y 向下增大）：
 *   - 色标预计位置 (x, y) 是 64x64（或 pw x ph）校样窗口的左上角；
 *   - 候选位置左上角为 (x + dx, y + dy)，dx、dy 取 [-radius, radius] 内整数；
 *   - 校样字节 proof[row * pw + col]（当前版本支持 pw <= 64，本任务全部为 64）：
 *       0 = 该像素不参与核对（其余位置不用核对）
 *       1 = 校样要求“深”（扫描灰度 < 该卷 threshold 判为深）
 *       2 = 校样要求“浅”（扫描灰度 >= threshold 判为浅）
 *   - invalid 掩码长度 img_w*img_h，非 0 表示失效位置（漏拍条带 / 接缝等）；
 *     超出图边的像素天然按失效处理，不会被当作浅色。
 *
 * 判定规则：
 *   T = 校样待核对像素总数；
 *   对每个候选位置，V = 落在“有效像素”（图内且不在失效掩码）上的待核对像素数，
 *   M = 其中扫描深浅与校样一致的像素数；
 *   候选有效当且仅当 4*V >= 3*T（有效像素不足四分之三 -> 该位置无效）；
 *   在所有有效候选中按精确有理数 M/V 取最大；比例相同的候选全部保留；
 *   最佳候选只有 1 个 -> unique；>=2 个 -> ambiguous（无法唯一定位）；
 *   没有任何有效候选 -> no_valid（与“有候选但比例低”严格区分）。
 *
 * 本头文件不依赖任何第三方库，可被 C / C++ / Python ctypes / 其他 FFI 直接调用。
 */
#ifndef REGCHECK_H
#define REGCHECK_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(_WIN32)
#  define RC_API __declspec(dllexport)
#else
#  define RC_API __attribute__((visibility("default")))
#endif

/* 结果状态码 */
enum rc_status {
    RC_UNIQUE     = 0, /* 恰好一个比例最高的有效位置 */
    RC_AMBIGUOUS  = 1, /* 两个或更多位置并列最高，无法唯一定位 */
    RC_NO_VALID   = 2  /* 范围内没有任何通过 3/4 有效像素门槛的位置 */
};

typedef struct rc_candidate {
    int32_t dx;            /* 相对预计位置的 x 偏移（像素） */
    int32_t dy;            /* 相对预计位置的 y 偏移（像素） */
    int32_t valid;         /* 该位置实际核对到的有效像素数 V */
    int32_t matches;       /* 深浅对上的像素数 M */
    int32_t total_checked; /* 校样待核对像素总数 T（同一色标各候选相同） */
    double  ratio;         /* M / V；V==0 时为 0（该候选本就不会成为有效候选） */
} rc_candidate;

typedef struct rc_mark_result {
    int32_t mark_id;                 /* 原样回传调用方给的色标编号 */
    int32_t status;                  /* rc_status */
    int32_t best_count;              /* best 数组长度（并列最佳的全部位置） */
    rc_candidate* best;              /* 长度 best_count，按 (dy, dx) 字典序 */
    int32_t valid_candidate_count;   /* 通过 3/4 门槛的候选位置总数 */
} rc_mark_result;

typedef struct rc_result_set {
    int32_t count;            /* 等于输入 n_marks */
    rc_mark_result* marks;    /* 长度 count，与输入 marks 同序 */
} rc_result_set;

typedef struct rc_mark_input {
    int32_t mark_id;
    int32_t x;                /* 预计左上角 x */
    int32_t y;                /* 预计左上角 y */
    int32_t radius;           /* 横纵允许偏移半径（>=0） */
    int32_t pw;               /* 校样宽 */
    int32_t ph;               /* 校样高 */
    const uint8_t* proof;     /* 长度 pw*ph，取值 0/1/2，行优先 */
} rc_mark_input;

/*
 * 核对一个色版上的一批色标。
 *   image   : img_w*img_h 字节灰度图（0..255，行优先），调用期间保持有效；
 *   invalid : img_w*img_h 字节失效掩码，可为 NULL（表示整版无失效记录）；
 *   threshold: 该卷登记的深浅分界值，gray < threshold 判深，否则判浅；
 *   marks   : n_marks 个色标描述；
 *   out     : 输出 rc_result_set*，调用方必须用 rc_free_result_set 释放。
 * 返回 0 成功；负数为参数错误（可用 rc_last_error 取线程局部错误信息）。
 * 该函数线程安全：只读输入，所有输出为新分配内存。
 */
RC_API int rc_check_plate(const uint8_t* image,
                          int32_t img_w, int32_t img_h,
                          const uint8_t* invalid,
                          uint32_t threshold,
                          const rc_mark_input* marks, int32_t n_marks,
                          rc_result_set** out);

RC_API void rc_free_result_set(rc_result_set* rs);

/* 设置并行工作线程数（0 或 1 = 串行；默认 = 硬件并发数，上限 8）。 */
RC_API void rc_set_threads(int32_t n);

RC_API int32_t rc_get_threads(void);

RC_API const char* rc_version(void);

/* 最近一次参数错误的描述（线程局部，永不为 NULL）。 */
RC_API const char* rc_last_error(void);

#ifdef __cplusplus
}
#endif

#endif /* REGCHECK_H */
