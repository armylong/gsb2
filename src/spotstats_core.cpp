// spotstats_core.cpp
//
// 高速窗口局部统计核心（有效像素数 / 最小值 / 最大值 / 中位数）。
// 对外只暴露纯 C ABI，由 Python 通过 ctypes 调用；ctypes 在调用期间
// 会释放 GIL，因此多个 Python 线程可以并发发起批次。
//
// 设计要点：
//   - 图像创建时拷贝一份到底层存储，按字节 stride 寻址，天然支持
//     连续/带间距（非连续视图）的灰度区域。
//   - 窗口统一做越界裁剪，统计的是窗口与图像的交集；空窗口输出 NaN。
//   - uint8 中位数：每线程 256 bin 直方图，O(n + 256)，无动态分配。
//   - uint16 中位数：每线程代戳（generation stamp）稀疏直方图 + touched
//     列表，避免每窗口清零 65536 项，线程内缓冲跨窗口复用。
//   - 全局固定线程池 + 全局句柄注册表（shared_ptr 管理生命周期），
//     批次结束后图像句柄可立即销毁回收，并发批次之间无全局锁竞争
//     （仅取句柄时短暂持锁）。
//
// 中位数约定：取下中位数，即排序后下标 floor((count-1)/2) 的元素，
// 偶数个像素时不取两个中间值的平均。Python 侧对照实现遵循同一约定。

#include <algorithm>
#include <array>
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <functional>
#include <limits>
#include <memory>
#include <mutex>
#include <queue>
#include <thread>
#include <unordered_map>
#include <vector>

#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif

namespace {

constexpr int DTYPE_U8 = 0;
constexpr int DTYPE_U16 = 1;

struct Image {
    int dtype = DTYPE_U8;
    int height = 0;
    int width = 0;
    int64_t row_stride = 0;  // 字节
    int64_t col_stride = 0;  // 字节
    std::vector<uint8_t> storage;
    const uint8_t* base = nullptr;
};

// ---------------- 全局固定线程池 ----------------

class ThreadPool {
public:
    static ThreadPool& instance() {
        static ThreadPool pool;
        return pool;
    }

    size_t size() const { return workers_.size(); }

    void submit(std::function<void()> task) {
        {
            std::lock_guard<std::mutex> lk(mu_);
            tasks_.push(std::move(task));
        }
        cv_.notify_one();
    }

    // 等待全局空闲：多个批次并发提交时，任一等待者在全局队列排空时
    // 被唤醒，此时它自己的任务必然也已完成。
    void wait_idle() {
        std::unique_lock<std::mutex> lk(mu_);
        done_.wait(lk, [&] { return tasks_.empty() && active_ == 0; });
    }

private:
    ThreadPool() {
        unsigned n = 0;
#if defined(__APPLE__)
        // Apple Silicon 为 P/E 异构核：线程数超过性能核数后，多出的线程
        // 落到能效核并引入争用，收益迅速递减。优先按性能核数建池。
        uint32_t value = 0;
        size_t size = sizeof(value);
        if (sysctlbyname("hw.perflevel0.physicalcpu", &value, &size,
                         nullptr, 0) == 0 &&
            value > 0) {
            n = value;
        }
#endif
        if (n == 0) {
            n = std::thread::hardware_concurrency();
        }
        if (n == 0) n = 4;
        if (n > 16) n = 16;
        workers_.reserve(n);
        for (unsigned i = 0; i < n; ++i) {
            workers_.emplace_back([this] { worker_loop(); });
        }
    }

    ~ThreadPool() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            stop_ = true;
        }
        cv_.notify_all();
        for (auto& t : workers_) {
            if (t.joinable()) t.join();
        }
    }

    void worker_loop() {
        for (;;) {
            std::function<void()> task;
            {
                std::unique_lock<std::mutex> lk(mu_);
                cv_.wait(lk, [&] { return stop_ || !tasks_.empty(); });
                if (stop_ && tasks_.empty()) return;
                task = std::move(tasks_.front());
                tasks_.pop();
                ++active_;
            }
            try {
                task();
            } catch (...) {
                // C ABI 无法上抛异常；统计任务本身也不应抛出。
            }
            {
                std::lock_guard<std::mutex> lk(mu_);
                --active_;
            }
            done_.notify_all();
        }
    }

    std::vector<std::thread> workers_;
    std::queue<std::function<void()>> tasks_;
    std::mutex mu_;
    std::condition_variable cv_;
    std::condition_variable done_;
    size_t active_ = 0;
    bool stop_ = false;
};

// ---------------- 句柄注册表 ----------------

std::mutex& registry_mutex() {
    static std::mutex mu;
    return mu;
}

std::unordered_map<uint64_t, std::shared_ptr<Image>>& registry() {
    static std::unordered_map<uint64_t, std::shared_ptr<Image>> reg;
    return reg;
}

std::atomic<uint64_t>& next_handle() {
    static std::atomic<uint64_t> h{1};
    return h;
}

// ---------------- 单窗口统计 ----------------

template <typename T>
void compute_window(const Image& img, int y0, int x0, int win_h, int win_w,
                    int64_t& out_count, double& out_min, double& out_max,
                    double& out_median) {
    // 与图像求交集
    const int ya = std::max(y0, 0);
    const int yb = std::min(y0 + win_h, img.height);
    const int xa = std::max(x0, 0);
    const int xb = std::min(x0 + win_w, img.width);

    if (yb <= ya || xb <= xa) {
        out_count = 0;
        const double nan = std::numeric_limits<double>::quiet_NaN();
        out_min = out_max = out_median = nan;
        return;
    }

    const int64_t count = static_cast<int64_t>(yb - ya) * (xb - xa);
    out_count = count;
    const int64_t target_rank = (count - 1) / 2;  // 下中位数

    T mn = std::numeric_limits<T>::max();
    T mx = std::numeric_limits<T>::min();

    if constexpr (sizeof(T) == 1) {
        // uint8：固定 256 bin，每窗口清零，线程内复用无分配。
        thread_local std::array<uint32_t, 256> hist{};
        hist.fill(0);

        for (int y = ya; y < yb; ++y) {
            const uint8_t* p =
                img.base + static_cast<int64_t>(y) * img.row_stride +
                static_cast<int64_t>(xa) * img.col_stride;
            for (int x = xa; x < xb; ++x) {
                T v = *reinterpret_cast<const T*>(p);
                p += img.col_stride;
                ++hist[static_cast<unsigned>(v)];
                if (v < mn) mn = v;
                if (v > mx) mx = v;
            }
        }

        int64_t cum = 0;
        unsigned median = 0;
        for (unsigned b = 0; b < 256; ++b) {
            cum += hist[b];
            if (cum > target_rank) {
                median = b;
                break;
            }
        }
        out_min = static_cast<double>(mn);
        out_max = static_cast<double>(mx);
        out_median = static_cast<double>(median);
    } else {
        // uint16：代戳稀疏直方图，避免每窗口清零 65536 项。
        thread_local std::vector<uint32_t> hist(65536, 0);
        thread_local std::vector<uint32_t> stamp(65536, 0);
        thread_local std::vector<uint16_t> touched;
        thread_local uint32_t generation = 0;

        touched.reserve(1024);
        ++generation;
        if (generation == 0) {  // 理论上的回绕保护
            std::fill(stamp.begin(), stamp.end(), 0u);
            generation = 1;
        }
        touched.clear();

        for (int y = ya; y < yb; ++y) {
            const uint8_t* p =
                img.base + static_cast<int64_t>(y) * img.row_stride +
                static_cast<int64_t>(xa) * img.col_stride;
            for (int x = xa; x < xb; ++x) {
                uint16_t v = *reinterpret_cast<const T*>(p);
                p += img.col_stride;
                if (stamp[v] != generation) {
                    stamp[v] = generation;
                    hist[v] = 0;
                    touched.push_back(v);
                }
                ++hist[v];
                if (v < mn) mn = v;
                if (v > mx) mx = v;
            }
        }

        std::sort(touched.begin(), touched.end());
        int64_t cum = 0;
        uint16_t median = 0;
        for (uint16_t b : touched) {
            cum += hist[b];
            if (cum > target_rank) {
                median = b;
                break;
            }
        }
        out_min = static_cast<double>(mn);
        out_max = static_cast<double>(mx);
        out_median = static_cast<double>(median);
    }
}

template <typename T>
void run_chunk(const Image& img, const int32_t* ys, const int32_t* xs,
               const int32_t* hs, const int32_t* ws, int64_t lo, int64_t hi,
               int64_t* counts, double* mins, double* maxs, double* medians) {
    for (int64_t i = lo; i < hi; ++i) {
        compute_window<T>(img, ys[i], xs[i], hs[i], ws[i], counts[i], mins[i],
                          maxs[i], medians[i]);
    }
}

}  // namespace

// ---------------- C ABI ----------------

#if defined(_WIN32)
#define SS_EXPORT __declspec(dllexport)
#else
#define SS_EXPORT __attribute__((visibility("default")))
#endif

extern "C" {

// 错误码
enum {
    SS_OK = 0,
    SS_ERR_HANDLE = -1,
    SS_ERR_ARG = -2,
    SS_ERR_MEMORY = -3,
};

SS_EXPORT int ss_version(void) { return 1; }

// 创建图像（copy_data=1 时拷贝一份，调用方之后可释放原缓冲）。
// row_stride/col_stride 为 numpy 风格的带符号字节步长，允许为负
// （翻转/转置/跨步视图）。data 指向逻辑 [0,0] 元素。
SS_EXPORT int ss_create_image(const void* data, int32_t dtype, int32_t height,
                              int32_t width, int64_t row_stride,
                              int64_t col_stride, int64_t buffer_prefix,
                              int32_t copy_data, uint64_t* out_handle) {
    if (out_handle == nullptr || data == nullptr) return SS_ERR_ARG;
    if (height <= 0 || width <= 0) return SS_ERR_ARG;
    if (dtype != DTYPE_U8 && dtype != DTYPE_U16) return SS_ERR_ARG;

    const int64_t elem = (dtype == DTYPE_U8 ? 1 : 2);
    if (row_stride == 0 || col_stride == 0) return SS_ERR_ARG;
    (void)buffer_prefix;  // 保留参数位以稳定 ABI；本实现不使用。

    auto img = std::make_shared<Image>();
    img->dtype = dtype;
    img->height = height;
    img->width = width;

    const int64_t n_elems =
        static_cast<int64_t>(height) * static_cast<int64_t>(width);

    const bool contiguous_positive =
        col_stride == elem &&
        row_stride == static_cast<int64_t>(width) * elem;

    try {
        if (copy_data) {
            // 拷贝后统一重建成标准连续布局，后续批处理永远走最快的正步长路径。
            img->storage.resize(static_cast<size_t>(n_elems * elem));
            const uint8_t* src_base = static_cast<const uint8_t*>(data);
            uint8_t* dst_base = img->storage.data();

            if (contiguous_positive) {
                std::memcpy(dst_base, src_base,
                            static_cast<size_t>(n_elems * elem));
            } else if (elem == 1) {
                // 源按原始带符号 stride 读取（只访问原缓冲内的有效元素），
                // 目标连续写入。
                for (int y = 0; y < height; ++y) {
                    const uint8_t* src_row =
                        src_base + static_cast<int64_t>(y) * row_stride;
                    uint8_t* dst_row = dst_base +
                                       static_cast<int64_t>(y) * width;
                    for (int x = 0; x < width; ++x) {
                        dst_row[x] =
                            src_row[static_cast<int64_t>(x) * col_stride];
                    }
                }
            } else {
                for (int y = 0; y < height; ++y) {
                    const uint8_t* src_row =
                        src_base + static_cast<int64_t>(y) * row_stride;
                    uint16_t* dst_row = reinterpret_cast<uint16_t*>(
                        dst_base +
                        static_cast<int64_t>(y) * width * elem);
                    for (int x = 0; x < width; ++x) {
                        dst_row[x] = *reinterpret_cast<const uint16_t*>(
                            src_row +
                            static_cast<int64_t>(x) * col_stride);
                    }
                }
            }
            img->base = img->storage.data();
            img->row_stride = static_cast<int64_t>(width) * elem;
            img->col_stride = elem;
        } else {
            // 零拷贝要求源本身就是连续正布局，否则寻址语义无法保证。
            if (!contiguous_positive) return SS_ERR_ARG;
            img->base = static_cast<const uint8_t*>(data);
            img->row_stride = row_stride;
            img->col_stride = col_stride;
        }
    } catch (...) {
        return SS_ERR_MEMORY;
    }

    const uint64_t handle = next_handle().fetch_add(1, std::memory_order_relaxed);
    {
        std::lock_guard<std::mutex> lk(registry_mutex());
        registry().emplace(handle, std::move(img));
    }
    *out_handle = handle;
    return SS_OK;
}

SS_EXPORT int ss_destroy_image(uint64_t handle) {
    std::lock_guard<std::mutex> lk(registry_mutex());
    auto& reg = registry();
    auto it = reg.find(handle);
    if (it == reg.end()) return SS_ERR_HANDLE;
    reg.erase(it);  // 若批次仍在跑，shared_ptr 会保活到计算结束
    return SS_OK;
}

SS_EXPORT int64_t ss_alive_images(void) {
    std::lock_guard<std::mutex> lk(registry_mutex());
    return static_cast<int64_t>(registry().size());
}

// 批量统计。输出数组由调用方提供，长度均为 n。
// n_threads <= 0 表示使用线程池默认大小。
SS_EXPORT int ss_batch(uint64_t handle, int64_t n, const int32_t* ys,
                       const int32_t* xs, const int32_t* hs,
                       const int32_t* ws, int64_t* out_counts,
                       double* out_mins, double* out_maxs, double* out_medians,
                       int32_t n_threads) {
    if (n < 0) return SS_ERR_ARG;
    if (n > 0 && (ys == nullptr || xs == nullptr || hs == nullptr ||
                  ws == nullptr || out_counts == nullptr || out_mins == nullptr ||
                  out_maxs == nullptr || out_medians == nullptr)) {
        return SS_ERR_ARG;
    }
    if (n == 0) return SS_OK;

    std::shared_ptr<Image> img;
    {
        std::lock_guard<std::mutex> lk(registry_mutex());
        auto it = registry().find(handle);
        if (it == registry().end()) return SS_ERR_HANDLE;
        img = it->second;
    }

    auto dispatch = [&](int64_t lo, int64_t hi) {
        if (img->dtype == DTYPE_U8) {
            run_chunk<uint8_t>(*img, ys, xs, hs, ws, lo, hi, out_counts,
                               out_mins, out_maxs, out_medians);
        } else {
            run_chunk<uint16_t>(*img, ys, xs, hs, ws, lo, hi, out_counts,
                                out_mins, out_maxs, out_medians);
        }
    };

    const size_t pool_size = ThreadPool::instance().size();
    int64_t threads = n_threads <= 0 ? static_cast<int64_t>(pool_size)
                                     : std::min<int64_t>(n_threads, pool_size);

    // 小批量直接在调用线程跑，省掉入队/唤醒开销。
    if (threads <= 1 || n < 64) {
        dispatch(0, n);
        return SS_OK;
    }

    const int64_t chunks = std::min(n, std::max<int64_t>(4, threads * 4));
    const int64_t step = (n + chunks - 1) / chunks;
    int64_t submitted = 0;
    for (int64_t lo = 0; lo < n; lo += step) {
        const int64_t hi = std::min(n, lo + step);
        ThreadPool::instance().submit([&dispatch, lo, hi] { dispatch(lo, hi); });
        ++submitted;
    }
    (void)submitted;
    ThreadPool::instance().wait_idle();
    return SS_OK;
}

}  // extern "C"
