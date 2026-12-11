// windowstats C++ core.
//
// The Python layer validates arguments and allocates the output arrays.  This
// file only touches raw buffers, releases the GIL and keeps no global state,
// so repeated calls and concurrent calls are safe.
//
// Supported input dtype codes:
//   0 int8   1 int16  2 int32  3 int64
//   4 uint8  5 uint16 6 uint32
//   8 bool
//
// Window modes:
//   0  centre + inclusive half sizes: [r-hr, r+hr] x [c-hc, c+hc]
//   1  explicit half-open bounds:     [r0, r1) x [c0, c1)
//   2  centre + full sizes:           [r0, r0+h) x [c0, c0+w), r0 = r - h/2
//
// Missing readings are represented either by a mask buffer (non-zero =
// missing) or by one or more sentinel integer values (or both).  Every valid
// cell is counted, including repeated values.

#include <Python.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <exception>
#include <limits>
#include <thread>
#include <vector>

namespace {

enum DTypeCode {
  DT_I8 = 0,
  DT_I16 = 1,
  DT_I32 = 2,
  DT_I64 = 3,
  DT_U8 = 4,
  DT_U16 = 5,
  DT_U32 = 6,
  DT_BOOL = 8,
};

enum QuantileMethod {
  QM_INVERTED_CDF = 0,
  QM_AVERAGED_INVERTED_CDF = 1,
  QM_CLOSEST_OBSERVATION = 2,
  QM_INTERPOLATED_INVERTED_CDF = 3,
  QM_HAZEN = 4,
  QM_WEIBULL = 5,
  QM_LINEAR = 6,
  QM_MEDIAN_UNBIASED = 7,
  QM_NORMAL_UNBIASED = 8,
  QM_LOWER = 9,
  QM_HIGHER = 10,
  QM_MIDPOINT = 11,
  QM_NEAREST = 12,
};

constexpr int kMaxThreads = 32;
// Windows with at most this many cells are gathered and selected directly.
// Larger 8/16-bit windows use a 65536-bin histogram; larger wide-dtype windows
// use the narrowing selector.  The gather buffer is per thread, so this cap
// bounds thread memory: 65536 * 8 bytes = 512 KiB for int64 readings.
constexpr int64_t kGatherCap = 1 << 16;
// Stop narrowing once the surviving bin has at most this many cells and
// gather it directly.  Must be <= kGatherCap so the gather buffer suffices.
constexpr int64_t kNarrowGather = 1 << 14;

struct Buffer {
  Py_buffer view;
  bool held = false;
  const char* ptr = nullptr;

  Buffer() { std::memset(&view, 0, sizeof(view)); }
  Buffer(const Buffer&) = delete;
  Buffer& operator=(const Buffer&) = delete;
  Buffer(Buffer&& other) noexcept : view(other.view), held(other.held), ptr(other.ptr) {
    other.held = false;
    std::memset(&other.view, 0, sizeof(other.view));
  }
  Buffer& operator=(Buffer&& other) noexcept {
    if (this != &other) {
      if (held) PyBuffer_Release(&view);
      view = other.view;
      held = other.held;
      ptr = other.ptr;
      other.held = false;
      std::memset(&other.view, 0, sizeof(other.view));
    }
    return *this;
  }
  ~Buffer() {
    if (held) PyBuffer_Release(&view);
  }
};

bool acquire(PyObject* obj, Buffer& buf, int flags, const char* what, bool optional) {
  if (obj == nullptr || obj == Py_None) {
    if (optional) return true;
    PyErr_Format(PyExc_TypeError, "%s must not be None", what);
    return false;
  }
  if (PyObject_GetBuffer(obj, &buf.view, flags) != 0) {
    PyErr_Format(PyExc_TypeError, "%s does not expose a buffer", what);
    return false;
  }
  buf.held = true;
  buf.ptr = static_cast<const char*>(buf.view.buf);
  return true;
}

inline int64_t load_code(int code, const char* p) {
  switch (code) {
    case DT_I8: return *reinterpret_cast<const int8_t*>(p);
    case DT_I16: return *reinterpret_cast<const int16_t*>(p);
    case DT_I32: return *reinterpret_cast<const int32_t*>(p);
    case DT_I64: return *reinterpret_cast<const int64_t*>(p);
    case DT_U8: return *reinterpret_cast<const uint8_t*>(p);
    case DT_U16: return *reinterpret_cast<const uint16_t*>(p);
    case DT_U32: return static_cast<int64_t>(*reinterpret_cast<const uint32_t*>(p));
    case DT_BOOL: return *reinterpret_cast<const uint8_t*>(p) != 0;
    default: return 0;
  }
}

// The result is always  lo*(1-frac) + hi*frac  with lo <= hi.
struct RankPair {
  int64_t lo;
  int64_t hi;
  double frac;
};

inline int64_t clamp_index(int64_t k, int64_t n) {
  if (k < 0) return 0;
  if (k >= n) return n - 1;
  return k;
}

// Mirrors numpy.quantile's index rules for every supported method.
RankPair rank_pair(double q, int64_t n, int method) {
  if (n <= 1) return RankPair{0, 0, 0.0};
  const double nd = static_cast<double>(n);
  switch (method) {
    case QM_INVERTED_CDF: {
      double u = nd * q - 1.0;
      int64_t k = clamp_index(static_cast<int64_t>(std::ceil(u)), n);
      return RankPair{k, k, 0.0};
    }
    case QM_AVERAGED_INVERTED_CDF: {
      double u = nd * q - 1.0;
      if (u >= nd - 1.0) return RankPair{n - 1, n - 1, 0.0};
      if (u < 0.0) return RankPair{0, 0, 0.0};
      double fl = std::floor(u);
      int64_t prev = static_cast<int64_t>(fl);
      double gamma = u - fl;
      if (gamma == 0.0) return RankPair{prev, prev + 1, 0.5};
      return RankPair{prev + 1, prev + 1, 0.0};
    }
    case QM_CLOSEST_OBSERVATION: {
      double u = nd * q - 1.5;
      if (u >= nd - 1.0) return RankPair{n - 1, n - 1, 0.0};
      if (u < 0.0) return RankPair{0, 0, 0.0};
      double fl = std::floor(u);
      int64_t prev = static_cast<int64_t>(fl);
      double gamma = u - fl;
      if (gamma == 0.0 && (prev % 2 == 1)) return RankPair{prev, prev, 0.0};
      return RankPair{prev + 1, prev + 1, 0.0};
    }
    case QM_LOWER: {
      double u = (nd - 1.0) * q;
      int64_t k = clamp_index(static_cast<int64_t>(std::floor(u)), n);
      return RankPair{k, k, 0.0};
    }
    case QM_HIGHER: {
      double u = (nd - 1.0) * q;
      int64_t k = clamp_index(static_cast<int64_t>(std::ceil(u)), n);
      return RankPair{k, k, 0.0};
    }
    case QM_MIDPOINT: {
      double u = (nd - 1.0) * q;
      double fl = std::floor(u);
      double ce = std::ceil(u);
      int64_t lo = clamp_index(static_cast<int64_t>(fl), n);
      int64_t hi = clamp_index(static_cast<int64_t>(ce), n);
      return RankPair{lo, hi, lo == hi ? 0.0 : 0.5};
    }
    case QM_NEAREST: {
      double u = (nd - 1.0) * q;
      double fl = std::floor(u);
      double diff = u - fl;
      int64_t k;
      if (diff < 0.5) {
        k = static_cast<int64_t>(fl);
      } else if (diff > 0.5) {
        k = static_cast<int64_t>(fl) + 1;
      } else {
        int64_t base = static_cast<int64_t>(fl);
        k = (base % 2 == 0) ? base : base + 1;
      }
      return RankPair{clamp_index(k, n), clamp_index(k, n), 0.0};
    }
    default:
      break;
  }

  // Continuous interpolation methods, in numpy's virtual-index form.
  double v;
  switch (method) {
    case QM_INTERPOLATED_INVERTED_CDF: v = nd * q - 1.0; break;
    case QM_HAZEN: v = nd * q - 0.5; break;
    case QM_WEIBULL: v = (nd + 1.0) * q - 1.0; break;
    case QM_MEDIAN_UNBIASED:
      v = nd * q + (1.0 / 3.0) + q * (1.0 / 3.0) - 1.0;
      break;
    case QM_NORMAL_UNBIASED: v = nd * q + 0.375 + q * 0.25 - 1.0; break;
    case QM_LINEAR:
    default: v = (nd - 1.0) * q; break;
  }
  if (v >= nd - 1.0) return RankPair{n - 1, n - 1, 0.0};
  if (v < 0.0) return RankPair{0, 0, 0.0};
  double fl = std::floor(v);
  int64_t lo = static_cast<int64_t>(fl);
  return RankPair{lo, lo + 1, v - fl};
}

template <typename T>
inline T select_kth(T* data, int64_t n, int64_t k) {
  std::nth_element(data, data + k, data + n);
  return data[k];
}

// Reproduce numpy's _lerp bit for bit: the difference is formed in the
// integer domain first, then scaled, and the >= 0.5 branch subtracts from the
// upper end.  This matters for int64 readings beyond 2**53.
inline double numpy_lerp(int64_t a, int64_t b, double t) {
  if (t == 0.0) return static_cast<double>(a);
  const int64_t diff = static_cast<int64_t>(static_cast<uint64_t>(b) -
                                            static_cast<uint64_t>(a));
  const double delta = static_cast<double>(diff);
  if (t >= 0.5) return static_cast<double>(b) - delta * (1.0 - t);
  return static_cast<double>(a) + delta * t;
}

template <typename T>
double quantile_from_sample(T* data, int64_t n, double q, int method) {
  if (n <= 1) return static_cast<double>(data[0]);
  RankPair r = rank_pair(q, n, method);
  if (r.lo == r.hi) return static_cast<double>(select_kth(data, n, r.lo));
  const int64_t lo = static_cast<int64_t>(select_kth(data, n, r.lo));
  const int64_t hi = static_cast<int64_t>(select_kth(data, n, r.hi));
  return numpy_lerp(lo, hi, r.frac);
}

struct Histogram {
  std::vector<uint32_t> counts;
  int offset;
  int nbins;

  Histogram(int bins, int off)
      : counts(static_cast<size_t>(bins), 0), offset(off), nbins(bins) {}

  inline void clear() { std::memset(counts.data(), 0, counts.size() * sizeof(uint32_t)); }

  inline int64_t select(int64_t k) const {
    int64_t seen = 0;
    for (int i = 0; i < nbins; ++i) {
      seen += static_cast<int64_t>(counts[static_cast<size_t>(i)]);
      if (seen > k) return static_cast<int64_t>(i) - offset;
    }
    return static_cast<int64_t>(nbins - 1) - offset;
  }
};

struct QueryArgs {
  const char* data;
  Py_ssize_t data_stride0;
  Py_ssize_t data_stride1;
  int data_code;
  int64_t rows;
  int64_t cols;

  const char* mask;
  Py_ssize_t mask_stride0;
  Py_ssize_t mask_stride1;
  bool has_mask;

  const char* points;
  Py_ssize_t point_stride0;
  Py_ssize_t point_stride1;
  int point_code;
  const char* rows_arr;
  Py_ssize_t rows_stride;
  int rows_code;
  const char* cols_arr;
  Py_ssize_t cols_stride;
  int cols_code;
  bool has_points;
  bool has_rows_cols;

  int mode;
  const char* half_rows;
  Py_ssize_t half_rows_stride;
  int half_rows_code;
  const char* half_cols;
  Py_ssize_t half_cols_stride;
  int half_cols_code;
  bool half_rows_buffer;
  bool half_cols_buffer;
  int64_t half_rows_scalar;
  int64_t half_cols_scalar;

  const char* bounds;
  Py_ssize_t bounds_stride0;
  Py_ssize_t bounds_stride1;
  int bounds_code;

  const char* sizes;
  Py_ssize_t sizes_stride0;
  Py_ssize_t sizes_stride1;
  int sizes_code;

  const char* qmat;
  Py_ssize_t qmat_stride0;
  Py_ssize_t qmat_stride1;
  int nq;

  int64_t* out_count;
  Py_ssize_t out_count_stride;
  int64_t* out_min;
  Py_ssize_t out_min_stride;
  int64_t* out_max;
  Py_ssize_t out_max_stride;
  double* out_q;
  Py_ssize_t out_q_stride0;
  Py_ssize_t out_q_stride1;
  uint8_t* out_empty;
  Py_ssize_t out_empty_stride;

  const int64_t* sentinels;
  int n_sentinels;
  int method;
  int64_t nqueries;

  inline int64_t point_row(int64_t i) const {
    if (has_points) return load_code(point_code, points + i * point_stride0);
    return load_code(rows_code, rows_arr + i * rows_stride);
  }
  inline int64_t point_col(int64_t i) const {
    if (has_points) return load_code(point_code, points + i * point_stride0 + point_stride1);
    return load_code(cols_code, cols_arr + i * cols_stride);
  }
  inline int64_t half_row(int64_t i) const {
    if (!half_rows_buffer) return half_rows_scalar;
    return load_code(half_rows_code, half_rows + i * half_rows_stride);
  }
  inline int64_t half_col(int64_t i) const {
    if (!half_cols_buffer) return half_cols_scalar;
    return load_code(half_cols_code, half_cols + i * half_cols_stride);
  }
  inline int64_t bound(int64_t i, int j) const {
    return load_code(bounds_code, bounds + i * bounds_stride0 + j * bounds_stride1);
  }
  inline int64_t size(int64_t i, int j) const {
    return load_code(sizes_code, sizes + i * sizes_stride0 + j * sizes_stride1);
  }
  inline double quantile(int64_t i, int j) const {
    return *reinterpret_cast<const double*>(
        qmat + i * qmat_stride0 + j * qmat_stride1);
  }
};

struct Rect {
  int64_t r0, r1, c0, c1;
  inline bool empty() const { return r0 >= r1 || c0 >= c1; }
  inline int64_t area() const { return empty() ? 0 : (r1 - r0) * (c1 - c0); }
};

inline Rect clipped_rect(const QueryArgs& a, int64_t i) {
  int64_t r0, r1, c0, c1;
  if (a.mode == 1) {
    r0 = a.bound(i, 0);
    r1 = a.bound(i, 1);
    c0 = a.bound(i, 2);
    c1 = a.bound(i, 3);
  } else if (a.mode == 2) {
    int64_t pr = a.point_row(i);
    int64_t pc = a.point_col(i);
    int64_t sr = a.size(i, 0);
    int64_t sc = a.size(i, 1);
    r0 = pr - sr / 2;
    r1 = r0 + sr;
    c0 = pc - sc / 2;
    c1 = c0 + sc;
  } else {
    int64_t pr = a.point_row(i);
    int64_t pc = a.point_col(i);
    int64_t hr = a.half_row(i);
    int64_t hc = a.half_col(i);
    r0 = pr - hr;
    r1 = pr + hr + 1;
    c0 = pc - hc;
    c1 = pc + hc + 1;
  }
  if (r0 < 0) r0 = 0;
  if (c0 < 0) c0 = 0;
  if (r1 > a.rows) r1 = a.rows;
  if (c1 > a.cols) c1 = a.cols;
  return Rect{r0, r1, c0, c1};
}

inline bool is_sentinel(const QueryArgs& a, int64_t value) {
  for (int s = 0; s < a.n_sentinels; ++s)
    if (a.sentinels[s] == value) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Wide dtypes: two-pass narrowing selection for windows that do not fit in the
// gather buffer.  Memory stays at 65536 counters per thread.
// ---------------------------------------------------------------------------

// Select the k-th smallest valid reading of `rect` without materialising the
// window.  Each pass buckets [lo, hi] into at most 65536 bins and keeps the
// bin holding rank k; because a bin with width > 1 still contains >= 1 value
// the loop terminates as soon as the surviving range is narrow.  Cost is
// O(area * ceil(log_range(65536)) + 65536) per call.
// Select the k-th smallest valid reading of `rect` without materialising the
// window.  Each pass buckets [lo, hi] into at most 65536 bins and keeps the bin
// holding rank k, so the surviving range shrinks by ~2**16 per pass until it
// is a single value.  The bin index clamps into [0, bins) so that a stray
// negative offset (only possible when lo is wider than v) cannot corrupt the
// counter array.
// Select the k-th smallest valid reading of `rect` without materialising the
// window.  Each pass buckets [lo, hi] into at most 65536 bins and keeps the bin
// holding rank k, narrowing the range by ~2**16 per pass.  The pass also
// records the exact smallest and largest value inside the chosen bin; those
// become the next range, so the loop always makes real progress and stops at
// the k-th value itself.
// Select the k-th smallest valid reading of `rect` without materialising the
// whole window.  Each pass buckets [lo, hi] into at most 65536 bins and keeps
// the bin holding rank k.  Once the chosen bin is small the surviving values
// are gathered and selected directly, so the answer is exact.
template <int CODE>
int64_t narrow_select(const QueryArgs& a, const Rect& rect, int64_t k, int64_t vmin,
                      int64_t vmax, std::vector<uint32_t>& counts,
                      std::vector<int64_t>& bucket) {
  // __int128 keeps `hi - lo + 1` exact even for the full int64 range.
  __int128 lo = vmin;
  __int128 hi = vmax;
  for (;;) {
    const __int128 range = hi - lo + 1;
    const __int128 width = (range + 65535) / 65536;
    const int bins = static_cast<int>((range + width - 1) / width);
    counts.assign(static_cast<size_t>(bins), 0);
    for (int64_t r = rect.r0; r < rect.r1; ++r) {
      const char* rowp = a.data + r * a.data_stride0;
      const char* mrowp = a.has_mask ? a.mask + r * a.mask_stride0 : nullptr;
      for (int64_t c = rect.c0; c < rect.c1; ++c) {
        if (a.has_mask && mrowp[c * a.mask_stride1] != 0) continue;
        const int64_t v = load_code(CODE, rowp + c * a.data_stride1);
        if (a.n_sentinels && is_sentinel(a, v)) continue;
        const __int128 rel = static_cast<__int128>(v) - lo;
        int64_t idx = static_cast<int64_t>(rel / width);
        if (idx < 0) idx = 0;
        if (idx >= bins) idx = bins - 1;
        counts[static_cast<size_t>(idx)] += 1;
      }
    }
    int64_t seen = 0;
    int bin = 0;
    for (; bin < bins; ++bin) {
      const int64_t next = seen + static_cast<int64_t>(counts[static_cast<size_t>(bin)]);
      if (next > k) break;
      seen = next;
    }
    if (bin >= bins) bin = bins - 1;
    k -= seen;
    const __int128 bin_lo_w = lo + static_cast<__int128>(bin) * width;
    const __int128 bin_hi_w = (bin == bins - 1) ? hi : std::min<__int128>(hi, bin_lo_w + width - 1);
    const int64_t bin_lo = static_cast<int64_t>(bin_lo_w);
    const int64_t bin_hi = static_cast<int64_t>(bin_hi_w);
    const int64_t bucket_size = static_cast<int64_t>(counts[static_cast<size_t>(bin)]);

    if (bucket_size <= kNarrowGather) {
      // Gather exactly the chosen bin and select in place.
      bucket.clear();
      for (int64_t r = rect.r0; r < rect.r1; ++r) {
        const char* rowp = a.data + r * a.data_stride0;
        const char* mrowp = a.has_mask ? a.mask + r * a.mask_stride0 : nullptr;
        for (int64_t c = rect.c0; c < rect.c1; ++c) {
          if (a.has_mask && mrowp[c * a.mask_stride1] != 0) continue;
          const int64_t v = load_code(CODE, rowp + c * a.data_stride1);
          if (a.n_sentinels && is_sentinel(a, v)) continue;
          if (v < bin_lo || v > bin_hi) continue;
          bucket.push_back(v);
        }
      }
      std::nth_element(bucket.begin(), bucket.begin() + k, bucket.end());
      return bucket[static_cast<size_t>(k)];
    }
    lo = bin_lo;
    hi = bin_hi;
  }
}

// ---------------------------------------------------------------------------
// Per-query processing
// ---------------------------------------------------------------------------

struct WorkerScratch {
  Histogram hist{65536, 0};
  std::vector<uint32_t> counts;  // wide-dtype narrowing
  std::vector<int64_t> bucket;   // values inside the narrowed bin
  std::vector<int64_t> wide;
};

template <int CODE>
void process_query(const QueryArgs& a, int64_t qi, WorkerScratch& s) {
  constexpr bool kSmall = (CODE == DT_I8 || CODE == DT_I16 || CODE == DT_U8 ||
                           CODE == DT_U16 || CODE == DT_BOOL);
  const int hist_offset =
      (CODE == DT_I16) ? 32768 : ((CODE == DT_I8) ? 128 : 0);

  const Rect rect = clipped_rect(a, qi);
  const int64_t area = rect.area();
  int64_t count = 0;
  int64_t vmin = std::numeric_limits<int64_t>::max();
  int64_t vmax = std::numeric_limits<int64_t>::min();

  const bool use_hist = kSmall && area > kGatherCap;
  if (use_hist) {
    s.hist.offset = hist_offset;
    s.hist.clear();
  }
  const bool gather = !use_hist && area <= kGatherCap;
  if (gather && area > static_cast<int64_t>(s.wide.size()))
    s.wide.resize(static_cast<size_t>(area));

  for (int64_t r = rect.r0; r < rect.r1; ++r) {
    const char* rowp = a.data + r * a.data_stride0;
    const char* mrowp = a.has_mask ? a.mask + r * a.mask_stride0 : nullptr;
    if (!a.has_mask && !a.n_sentinels) {
      for (int64_t c = rect.c0; c < rect.c1; ++c) {
        const int64_t v = load_code(CODE, rowp + c * a.data_stride1);
        if (use_hist) {
          s.hist.counts[static_cast<size_t>(v + hist_offset)] += 1;
        } else if (gather) {
          s.wide[static_cast<size_t>(count)] = v;
        }
        ++count;
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
    } else {
      for (int64_t c = rect.c0; c < rect.c1; ++c) {
        if (a.has_mask && mrowp[c * a.mask_stride1] != 0) continue;
        const int64_t v = load_code(CODE, rowp + c * a.data_stride1);
        if (a.n_sentinels && is_sentinel(a, v)) continue;
        if (use_hist) {
          s.hist.counts[static_cast<size_t>(v + hist_offset)] += 1;
        } else if (gather) {
          s.wide[static_cast<size_t>(count)] = v;
        }
        ++count;
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
    }
  }

  const int64_t out_q0 = qi * a.out_q_stride0;
  if (count == 0) {
    *reinterpret_cast<int64_t*>(reinterpret_cast<char*>(a.out_count) +
                                qi * a.out_count_stride) = 0;
    *reinterpret_cast<int64_t*>(reinterpret_cast<char*>(a.out_min) +
                                qi * a.out_min_stride) = 0;
    *reinterpret_cast<int64_t*>(reinterpret_cast<char*>(a.out_max) +
                                qi * a.out_max_stride) = 0;
    a.out_empty[qi * a.out_empty_stride] = 1;
    for (int j = 0; j < a.nq; ++j) {
      *reinterpret_cast<double*>(reinterpret_cast<char*>(a.out_q) + out_q0 +
                                 j * a.out_q_stride1) = std::nan("");
    }
    return;
  }

  *reinterpret_cast<int64_t*>(reinterpret_cast<char*>(a.out_count) +
                              qi * a.out_count_stride) = count;
  *reinterpret_cast<int64_t*>(reinterpret_cast<char*>(a.out_min) +
                              qi * a.out_min_stride) = vmin;
  *reinterpret_cast<int64_t*>(reinterpret_cast<char*>(a.out_max) +
                              qi * a.out_max_stride) = vmax;
  a.out_empty[qi * a.out_empty_stride] = 0;

  int64_t* values = s.wide.data();
  const bool gathered = !use_hist && area <= kGatherCap;
  if (gathered && a.nq > 1) std::sort(values, values + count);

  for (int j = 0; j < a.nq; ++j) {
    const double q = a.quantile(qi, j);
    double out;
    if (!(q >= 0.0 && q <= 1.0)) {
      out = std::nan("");
    } else if (use_hist) {
      RankPair rp = rank_pair(q, count, a.method);
      const int64_t lo = s.hist.select(rp.lo);
      const int64_t hi = (rp.lo == rp.hi) ? lo : s.hist.select(rp.hi);
      out = numpy_lerp(lo, hi, rp.frac);
    } else if (gathered) {
      if (a.nq == 1) {
        out = quantile_from_sample(values, count, q, a.method);
      } else {
        RankPair rp = rank_pair(q, count, a.method);
        const int64_t lo = values[rp.lo];
        const int64_t hi = values[rp.hi];
        out = numpy_lerp(lo, hi, rp.frac);
      }
    } else {
      RankPair rp = rank_pair(q, count, a.method);
      const int64_t lo = narrow_select<CODE>(a, rect, rp.lo, vmin, vmax, s.counts, s.bucket);
      const int64_t hi = (rp.lo == rp.hi)
                             ? lo
                             : narrow_select<CODE>(a, rect, rp.hi, vmin, vmax, s.counts, s.bucket);
      out = numpy_lerp(lo, hi, rp.frac);
    }
    *reinterpret_cast<double*>(reinterpret_cast<char*>(a.out_q) + out_q0 +
                               j * a.out_q_stride1) = out;
  }
}

template <int CODE>
void run_queries(const QueryArgs& a, int nthreads, std::atomic<int>& failed) {
  auto worker = [&](int64_t begin, int64_t end) {
    try {
      // Buffers grow on demand; seeding them at kGatherCap would cost every
      // thread several megabytes before the first window.
      WorkerScratch scratch;
      if (begin < end) scratch.wide.reserve(4096);
      for (int64_t qi = begin; qi < end; ++qi) process_query<CODE>(a, qi, scratch);
    } catch (...) {
      failed.store(1, std::memory_order_relaxed);
    }
  };

  if (nthreads <= 1 || a.nqueries < 256) {
    worker(0, a.nqueries);
    return;
  }
  std::vector<std::thread> threads;
  threads.reserve(static_cast<size_t>(nthreads));
  const int64_t chunk = (a.nqueries + nthreads - 1) / nthreads;
  for (int t = 0; t < nthreads; ++t) {
    const int64_t begin = static_cast<int64_t>(t) * chunk;
    const int64_t end = std::min<int64_t>(a.nqueries, begin + chunk);
    if (begin >= end) break;
    threads.emplace_back(worker, begin, end);
  }
  for (auto& th : threads) th.join();
}

// ---------------------------------------------------------------------------
// Python entry point
// ---------------------------------------------------------------------------

PyObject* py_compute(PyObject*, PyObject* args) {
  PyObject* data_obj = nullptr;
  int data_code = DT_I16;
  PyObject* mask_obj = nullptr;
  PyObject* points_obj = nullptr;
  int point_code = DT_I32;
  PyObject* rows_obj = nullptr;
  PyObject* cols_obj = nullptr;
  int rows_code = DT_I32;
  int cols_code = DT_I32;
  PyObject* half_rows_obj = nullptr;
  PyObject* half_cols_obj = nullptr;
  int half_rows_code = DT_I32;
  int half_cols_code = DT_I32;
  PyObject* bounds_obj = nullptr;
  PyObject* sizes_obj = nullptr;
  int bounds_code = DT_I32;
  int sizes_code = DT_I32;
  PyObject* qmat_obj = nullptr;
  Py_ssize_t nqueries = 0;
  int nq = 1;
  PyObject* out_count_obj = nullptr;
  PyObject* out_min_obj = nullptr;
  PyObject* out_max_obj = nullptr;
  PyObject* out_q_obj = nullptr;
  PyObject* out_empty_obj = nullptr;
  PyObject* sentinels_obj = nullptr;
  int method = QM_LINEAR;
  int threads = 1;

  static const char* kwlist[] = {
      "data",       "data_code",    "mask",        "points",     "point_code",
      "rows",       "cols",         "rows_code",   "cols_code",  "half_rows",
      "half_cols",  "half_rows_code", "half_cols_code", "bounds", "sizes",
      "bounds_code", "sizes_code",  "qmat",        "nqueries",   "nq",
      "out_count",  "out_min",      "out_max",     "out_q",      "out_empty",
      "sentinels",  "method",       "threads",     nullptr};

  if (!PyArg_ParseTupleAndKeywords(
          args, nullptr, "OiOOiOOiiOOiiOOiiOniOOOOOOii", const_cast<char**>(kwlist),
          &data_obj, &data_code, &mask_obj, &points_obj, &point_code, &rows_obj,
          &cols_obj, &rows_code, &cols_code, &half_rows_obj, &half_cols_obj,
          &half_rows_code, &half_cols_code, &bounds_obj, &sizes_obj, &bounds_code,
          &sizes_code, &qmat_obj, &nqueries, &nq, &out_count_obj, &out_min_obj,
          &out_max_obj, &out_q_obj, &out_empty_obj, &sentinels_obj, &method,
          &threads))
    return nullptr;

  if (nqueries < 0 || nq < 0) {
    PyErr_SetString(PyExc_ValueError, "nqueries and nq must be non-negative");
    return nullptr;
  }
  if (threads < 1) threads = 1;
  if (threads > kMaxThreads) threads = kMaxThreads;
  if (nqueries == 0 || nq == 0) Py_RETURN_NONE;

  const int read_flags = PyBUF_ND | PyBUF_STRIDES;
  const int write_flags = PyBUF_ND | PyBUF_STRIDES | PyBUF_WRITABLE;

  struct Held {
    Buffer data, mask, points, rows, cols, half_rows, half_cols, bounds, sizes,
        qmat, out_count, out_min, out_max, out_q, out_empty, sentinels;
  } h;

  if (!acquire(data_obj, h.data, read_flags, "data", false)) return nullptr;
  if (h.data.view.ndim != 2) {
    PyErr_SetString(PyExc_ValueError, "data must be 2-D");
    return nullptr;
  }
  if (!acquire(mask_obj, h.mask, read_flags, "mask", true)) return nullptr;
  if (h.mask.held && h.mask.view.ndim != 2) {
    PyErr_SetString(PyExc_ValueError, "mask must be 2-D");
    return nullptr;
  }
  if (!acquire(points_obj, h.points, read_flags, "points", true)) return nullptr;
  if (!acquire(rows_obj, h.rows, read_flags, "rows", true)) return nullptr;
  if (!acquire(cols_obj, h.cols, read_flags, "cols", true)) return nullptr;
  const bool half_rows_is_buf = half_rows_obj && half_rows_obj != Py_None &&
                                PyObject_CheckBuffer(half_rows_obj);
  const bool half_cols_is_buf = half_cols_obj && half_cols_obj != Py_None &&
                                PyObject_CheckBuffer(half_cols_obj);
  if (half_rows_is_buf &&
      !acquire(half_rows_obj, h.half_rows, read_flags, "half_rows", false))
    return nullptr;
  if (half_cols_is_buf &&
      !acquire(half_cols_obj, h.half_cols, read_flags, "half_cols", false))
    return nullptr;
  if (!acquire(bounds_obj, h.bounds, read_flags, "bounds", true)) return nullptr;
  if (!acquire(sizes_obj, h.sizes, read_flags, "sizes", true)) return nullptr;
  if (!acquire(qmat_obj, h.qmat, read_flags, "qmat", false)) return nullptr;
  if (!acquire(out_count_obj, h.out_count, write_flags, "out_count", false))
    return nullptr;
  if (!acquire(out_min_obj, h.out_min, write_flags, "out_min", false))
    return nullptr;
  if (!acquire(out_max_obj, h.out_max, write_flags, "out_max", false))
    return nullptr;
  if (!acquire(out_q_obj, h.out_q, write_flags, "out_q", false)) return nullptr;
  if (!acquire(out_empty_obj, h.out_empty, write_flags, "out_empty", false))
    return nullptr;
  if (!acquire(sentinels_obj, h.sentinels, read_flags, "sentinels", true))
    return nullptr;

  QueryArgs a;
  std::memset(&a, 0, sizeof(a));
  a.data = h.data.ptr;
  a.data_stride0 = h.data.view.strides[0];
  a.data_stride1 = h.data.view.strides[1];
  a.data_code = data_code;
  a.rows = h.data.view.shape[0];
  a.cols = h.data.view.shape[1];
  a.has_mask = h.mask.held;
  if (a.has_mask) {
    if (h.mask.view.shape[0] < a.rows || h.mask.view.shape[1] < a.cols) {
      PyErr_SetString(PyExc_ValueError, "mask must cover data");
      return nullptr;
    }
    a.mask = h.mask.ptr;
    a.mask_stride0 = h.mask.view.strides[0];
    a.mask_stride1 = h.mask.view.strides[1];
  }

  a.has_points = h.points.held;
  a.points = h.points.ptr;
  a.point_stride0 = a.has_points ? h.points.view.strides[0] : 0;
  a.point_stride1 = a.has_points ? h.points.view.strides[1] : 0;
  a.point_code = point_code;
  a.has_rows_cols = h.rows.held && h.cols.held;
  a.rows_arr = h.rows.ptr;
  a.rows_stride = h.rows.held ? h.rows.view.strides[0] : 0;
  a.rows_code = rows_code;
  a.cols_arr = h.cols.ptr;
  a.cols_stride = h.cols.held ? h.cols.view.strides[0] : 0;
  a.cols_code = cols_code;
  if (!a.has_points && !a.has_rows_cols) {
    PyErr_SetString(PyExc_ValueError, "points or rows/cols are required");
    return nullptr;
  }

  a.mode = 0;
  if (h.bounds.held) a.mode = 1;
  else if (h.sizes.held) a.mode = 2;

  if (a.mode == 0) {
    a.half_rows_buffer = half_rows_is_buf;
    a.half_cols_buffer = half_cols_is_buf;
    if (half_rows_is_buf) {
      a.half_rows = h.half_rows.ptr;
      a.half_rows_stride = h.half_rows.view.strides[0];
      a.half_rows_code = half_rows_code;
    } else {
      long long v = PyLong_AsLongLong(half_rows_obj);
      if (v == -1 && PyErr_Occurred()) return nullptr;
      a.half_rows_scalar = v;
    }
    if (half_cols_is_buf) {
      a.half_cols = h.half_cols.ptr;
      a.half_cols_stride = h.half_cols.view.strides[0];
      a.half_cols_code = half_cols_code;
    } else {
      long long v = PyLong_AsLongLong(half_cols_obj);
      if (v == -1 && PyErr_Occurred()) return nullptr;
      a.half_cols_scalar = v;
    }
  }

  a.bounds = h.bounds.ptr;
  a.bounds_stride0 = h.bounds.held ? h.bounds.view.strides[0] : 0;
  a.bounds_stride1 = h.bounds.held ? h.bounds.view.strides[1] : 0;
  a.bounds_code = bounds_code;
  a.sizes = h.sizes.ptr;
  a.sizes_stride0 = h.sizes.held ? h.sizes.view.strides[0] : 0;
  a.sizes_stride1 = h.sizes.held ? h.sizes.view.strides[1] : 0;
  a.sizes_code = sizes_code;

  a.qmat = h.qmat.ptr;
  a.qmat_stride0 = h.qmat.view.strides[0];
  a.qmat_stride1 = h.qmat.view.strides[1];
  a.nq = nq;

  a.out_count = static_cast<int64_t*>(const_cast<void*>(static_cast<const void*>(h.out_count.ptr)));
  a.out_count_stride = h.out_count.view.strides[0];
  a.out_min = static_cast<int64_t*>(const_cast<void*>(static_cast<const void*>(h.out_min.ptr)));
  a.out_min_stride = h.out_min.view.strides[0];
  a.out_max = static_cast<int64_t*>(const_cast<void*>(static_cast<const void*>(h.out_max.ptr)));
  a.out_max_stride = h.out_max.view.strides[0];
  a.out_q = static_cast<double*>(const_cast<void*>(static_cast<const void*>(h.out_q.ptr)));
  a.out_q_stride0 = h.out_q.view.strides[0];
  a.out_q_stride1 = h.out_q.view.strides[1];
  a.out_empty = static_cast<uint8_t*>(const_cast<void*>(static_cast<const void*>(h.out_empty.ptr)));
  a.out_empty_stride = h.out_empty.view.strides[0];

  a.sentinels = h.sentinels.held
                    ? static_cast<const int64_t*>(static_cast<const void*>(h.sentinels.ptr))
                    : nullptr;
  a.n_sentinels = h.sentinels.held ? static_cast<int>(h.sentinels.view.shape[0]) : 0;
  a.method = method;
  a.nqueries = static_cast<int64_t>(nqueries);

  std::atomic<int> failed(0);
  Py_BEGIN_ALLOW_THREADS
  switch (data_code) {
    case DT_I8: run_queries<DT_I8>(a, threads, failed); break;
    case DT_I16: run_queries<DT_I16>(a, threads, failed); break;
    case DT_I32: run_queries<DT_I32>(a, threads, failed); break;
    case DT_I64: run_queries<DT_I64>(a, threads, failed); break;
    case DT_U8: run_queries<DT_U8>(a, threads, failed); break;
    case DT_U16: run_queries<DT_U16>(a, threads, failed); break;
    case DT_U32: run_queries<DT_U32>(a, threads, failed); break;
    case DT_BOOL: run_queries<DT_BOOL>(a, threads, failed); break;
    default: failed.store(1, std::memory_order_relaxed); break;
  }
  Py_END_ALLOW_THREADS

  if (failed.load()) {
    PyErr_SetString(PyExc_MemoryError, "windowstats computation failed");
    return nullptr;
  }
  Py_RETURN_NONE;
}

PyMethodDef kMethods[] = {
    {"compute", py_compute, METH_VARARGS | METH_KEYWORDS,
     "Low-level batch window statistics (used by the Python wrapper)."},
    {nullptr, nullptr, 0, nullptr},
};

PyModuleDef kModule = {
    PyModuleDef_HEAD_INIT,
    "_core",
    "C++ core for windowstats.",
    -1,
    kMethods,
    nullptr,
    nullptr,
    nullptr,
    nullptr,
};

}  // namespace

PyMODINIT_FUNC PyInit__core(void) { return PyModule_Create(&kModule); }
