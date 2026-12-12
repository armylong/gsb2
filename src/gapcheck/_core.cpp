// gapcheck._core — batch longest-missing-segment queries on a circular roll.
//
// Semantics (see README.md for the full spec):
//  * A roll has `length` integer positions 0..L-1 on a circle, a set of mark
//    positions, disabled (temporarily unavailable) inclusive segments, a
//    reference point and a reading direction (+1/-1) recorded with the roll.
//  * Internally everything is transformed to reading coordinates
//    (y = p for direction +1, y = (L - p) mod L for -1) and processed forward.
//  * Marks on disabled positions are dropped. Overlapping or exactly abutting
//    disabled segments are merged. A missing segment ("gap") is the open arc
//    between two consecutive valid marks inside one maximal enabled arc; it
//    may wrap across the roll head but never across a disabled segment.
//  * Query (id, start, range, min_len): window is the closed arc [S, S+R] in
//    reading coordinates (R >= L means the whole circle). Candidate gaps are
//    fully contained in the window and have length >= min_len. The longest
//    length wins; all ties are reported, ordered by (gap_start - ref) mod L
//    ascending along the reading direction.

#include <pybind11/pybind11.h>
#include <pybind11/numpy.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <numeric>
#include <string>
#include <utility>
#include <vector>

namespace py = pybind11;

namespace {

inline int32_t bswap32(int32_t v) {
    uint32_t u = static_cast<uint32_t>(v);
    u = __builtin_bswap32(u);
    return static_cast<int32_t>(u);
}

// Zero-copy view over an int32 numpy array of either byte order.
struct I32View {
    const int32_t* p;
    size_t n;
    bool sw;
    int32_t operator[](size_t i) const { return sw ? bswap32(p[i]) : p[i]; }
};

I32View view_i32(const py::array& a, const char* name) {
    if (a.dtype().kind() != 'i' || a.dtype().itemsize() != 4)
        throw py::type_error(std::string(name) + ": expected an int32 array, got " +
                             std::string(py::str(a.dtype())));
    if (!(a.flags() & py::array::c_style))
        throw py::value_error(std::string(name) + ": expected a C-contiguous array");
    const char bo = a.dtype().byteorder();
#if __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
    const bool sw = (bo == '<');
#else
    const bool sw = (bo == '>');
#endif
    return I32View{static_cast<const int32_t*>(a.data()), static_cast<size_t>(a.size()), sw};
}

py::array_t<int32_t> to_array(const std::vector<int32_t>& v) {
    py::array_t<int32_t> out(static_cast<py::ssize_t>(v.size()));
    if (!v.empty())
        std::memcpy(out.mutable_data(), v.data(), v.size() * sizeof(int32_t));
    return out;
}

// LSD radix sort for non-negative int32 values (4 x 8-bit passes).
// Much faster than std::sort for the multi-million mark arrays.
void radix_sort_i32(std::vector<int32_t>& v) {
    const size_t n = v.size();
    if (n < 4096) {
        std::sort(v.begin(), v.end());
        return;
    }
    std::vector<uint32_t> buf(n);
    uint32_t* a = reinterpret_cast<uint32_t*>(v.data());
    uint32_t* b = buf.data();
    for (int pass = 0; pass < 4; ++pass) {
        const int shift = pass * 8;
        uint32_t cnt[256] = {0};
        for (size_t i = 0; i < n; ++i) ++cnt[(a[i] >> shift) & 0xFF];
        uint32_t sum = 0;
        for (int d = 0; d < 256; ++d) {
            const uint32_t c = cnt[d];
            cnt[d] = sum;
            sum += c;
        }
        for (size_t i = 0; i < n; ++i) b[cnt[(a[i] >> shift) & 0xFF]++] = a[i];
        std::swap(a, b);
    }
    if (a != reinterpret_cast<uint32_t*>(v.data()))
        std::memcpy(v.data(), a, n * sizeof(uint32_t));
}

// LSD radix sort for uint64 keys (8 x 8-bit passes).
void radix_sort_u64(std::vector<uint64_t>& v) {
    const size_t n = v.size();
    if (n < 4096) {
        std::sort(v.begin(), v.end());
        return;
    }
    std::vector<uint64_t> buf(n);
    uint64_t* a = v.data();
    uint64_t* b = buf.data();
    for (int pass = 0; pass < 8; ++pass) {
        const int shift = pass * 8;
        uint32_t cnt[256] = {0};
        for (size_t i = 0; i < n; ++i) ++cnt[(a[i] >> shift) & 0xFF];
        uint32_t sum = 0;
        for (int d = 0; d < 256; ++d) {
            const uint32_t c = cnt[d];
            cnt[d] = sum;
            sum += c;
        }
        for (size_t i = 0; i < n; ++i) b[cnt[(a[i] >> shift) & 0xFF]++] = a[i];
        std::swap(a, b);
    }
    if (a != v.data())
        std::memcpy(v.data(), a, n * sizeof(uint64_t));
}

}  // namespace

class Roll {
  public:
    Roll(int32_t length, const py::array& marks, const py::array& disabled,
         int32_t ref_point, int32_t direction) {
        if (length <= 0)
            throw py::value_error("length must be positive");
        if (direction != 1 && direction != -1)
            throw py::value_error("direction must be +1 or -1");
        if (ref_point < 0 || ref_point >= length)
            throw py::value_error("ref_point out of range [0, length)");
        L_ = length;
        dir_ = direction;
        ref_ = to_read(ref_point);

        if (marks.ndim() != 1)
            throw py::value_error("marks must be a 1-D array");
        if (disabled.ndim() == 2) {
            if (disabled.shape(1) != 2)
                throw py::value_error("disabled must have shape (k, 2)");
        } else if (disabled.ndim() != 1) {
            throw py::value_error("disabled must be a (k, 2) or flat (2k,) array");
        }

        load_marks(marks);
        load_disabled(disabled);
        build_gaps();
        build_tree();
    }

    size_t num_gaps() const { return g_.size(); }

    // (starts, lengths) of all gaps in reading coordinates, sorted by start.
    py::tuple gaps() const {
        std::vector<int32_t> s, l;
        s.reserve(g_.size());
        l.reserve(g_.size());
        for (const auto& g : g_) {
            s.push_back(g.first);
            l.push_back(g.second);
        }
        return py::make_tuple(to_array(s), to_array(l));
    }

    // Batch query. All four arrays are int32 (native or big-endian), equal length.
    // Returns a dict with per-query `counts` (aligned with the input order) and
    // flat row arrays `id`, `end1`, `end2`, `length`; rows of one query are
    // contiguous and ties follow the reference-point/reading-direction order.
    py::dict query(const py::array& ids_a, const py::array& starts_a,
                   const py::array& ranges_a, const py::array& minlens_a) {
        for (const py::array* a : {&ids_a, &starts_a, &ranges_a, &minlens_a})
            if (a->ndim() != 1)
                throw py::value_error("query arrays must be 1-D");
        const I32View ids = view_i32(ids_a, "ids");
        const I32View starts = view_i32(starts_a, "starts");
        const I32View ranges = view_i32(ranges_a, "ranges");
        const I32View minlens = view_i32(minlens_a, "min_lens");
        const size_t nq = ids.n;
        if (starts.n != nq || ranges.n != nq || minlens.n != nq)
            throw py::value_error("query arrays must have equal length");

        // Read and validate all queries up front.
        std::vector<int32_t> q_id(nq), q_S(nq), q_rng(nq), q_min(nq);
        for (size_t q = 0; q < nq; ++q) {
            const int32_t start = starts[q];
            const int32_t rng = ranges[q];
            if (start < 0 || start >= L_)
                throw py::value_error("query start out of range [0, length)");
            if (rng < 0)
                throw py::value_error("query range must be >= 0");
            q_id[q] = ids[q];
            q_S[q] = static_cast<int32_t>(to_read(start));
            q_rng[q] = rng;
            q_min[q] = minlens[q];
        }

        // Process queries ordered by window start: consecutive queries then
        // share most of their binary-search / tree-walk cache lines. Results
        // are still emitted in the input order below.
        std::vector<uint32_t> ord(nq);
        std::iota(ord.begin(), ord.end(), 0);
        std::sort(ord.begin(), ord.end(),
                  [&](uint32_t a, uint32_t b) { return q_S[a] < q_S[b]; });

        const size_t n = g_.size();
        std::vector<int32_t> counts(nq, 0);
        std::vector<size_t> off(nq, 0);
        std::vector<int32_t> pool;  // tie gap indices, grouped per query
        pool.reserve(nq);
        std::vector<int32_t> ties;

        for (size_t t = 0; t < nq; ++t) {
            const size_t q = ord[t];
            const int32_t rng = q_rng[q];
            const int32_t minlen = q_min[q];
            const int64_t S = q_S[q];

            size_t lA = 0, rA = 0, lB = 0, rB = 0;
            int32_t best = -1;
            if (n > 0) {
                if (static_cast<int64_t>(rng) >= L_) {
                    lA = 0;
                    rA = n;
                } else {
                    const int64_t hi = S + rng;
                    const size_t iA = lower_start(S);
                    // Gaps starting in [S, L): contained iff end <= S + R.
                    const size_t jA = upper_end(iA, n, hi);
                    // Gaps starting in [0, S): lifted by +L, contained iff end <= hi - L.
                    const size_t jB = upper_end(0, iA, hi - L_);
                    lA = iA; rA = jA; lB = 0; rB = jB;
                }
                if (rA > lA || rB > lB) {
                    best = std::max(range_max(lA, rA), range_max(lB, rB));
                    if (best < minlen)
                        best = -1;
                }
            }
            if (best < 0)
                continue;

            ties.clear();
            if (rA > lA)
                collect(1, 0, n2_, lA, rA, best, ties);
            if (rB > lB)
                collect(1, 0, n2_, lB, rB, best, ties);
            if (ties.size() > 1) {
                std::stable_sort(ties.begin(), ties.end(), [&](int32_t a, int32_t b) {
                    int64_t ka = static_cast<int64_t>(g_[a].first) - ref_;
                    if (ka < 0) ka += L_;
                    int64_t kb = static_cast<int64_t>(g_[b].first) - ref_;
                    if (kb < 0) kb += L_;
                    return ka < kb;
                });
            }
            off[q] = pool.size();
            counts[q] = static_cast<int32_t>(ties.size());
            pool.insert(pool.end(), ties.begin(), ties.end());
        }

        // Emit rows grouped per query in the input order.
        std::vector<int32_t> o_id, o_e1, o_e2, o_len;
        o_id.reserve(pool.size());
        o_e1.reserve(pool.size());
        o_e2.reserve(pool.size());
        o_len.reserve(pool.size());
        for (size_t q = 0; q < nq; ++q) {
            const int32_t id = q_id[q];
            const size_t end = off[q] + static_cast<size_t>(counts[q]);
            for (size_t i = off[q]; i < end; ++i) {
                const int32_t g = pool[i];
                o_id.push_back(id);
                o_e1.push_back(to_orig(g_[g].first));
                o_e2.push_back(to_orig(static_cast<int64_t>(g_[g].first) + g_[g].second));
                o_len.push_back(g_[g].second);
            }
        }

        py::dict out;
        out["counts"] = to_array(counts);
        out["id"] = to_array(o_id);
        out["end1"] = to_array(o_e1);
        out["end2"] = to_array(o_e2);
        out["length"] = to_array(o_len);
        return out;
    }

  private:
    int32_t L_ = 0;
    int32_t dir_ = 1;
    int32_t ref_ = 0;   // reference point in reading coordinates
    int32_t n2_ = 1;    // segment-tree base size (power of two)

    std::vector<int32_t> marks_;                          // sorted unique valid marks, reading coords (transient)
    std::vector<std::pair<int32_t, int32_t>> disabled_;   // merged inclusive disabled segs, reading coords (transient)
    std::vector<std::pair<int32_t, int32_t>> g_;  // gaps (start, length), sorted by start;
                                                  // start + length is non-decreasing
    std::vector<int32_t> st_;  // pow-2 segment tree over gap lengths (range max)

    int64_t to_read(int64_t p) const { return dir_ == 1 ? p : (L_ - p) % L_; }

    int32_t to_orig(int64_t y) const {
        int64_t m = y % L_;
        if (m < 0)
            m += L_;
        return dir_ == 1 ? static_cast<int32_t>(m)
                         : static_cast<int32_t>((L_ - m) % L_);
    }

    void load_marks(const py::array& marks) {
        const I32View m = view_i32(marks, "marks");
        marks_.reserve(m.n);
        for (size_t i = 0; i < m.n; ++i) {
            const int32_t v = m[i];
            if (v < 0 || v >= L_)
                throw py::value_error("marks out of range [0, length)");
            marks_.push_back(static_cast<int32_t>(to_read(v)));
        }
        radix_sort_i32(marks_);
        marks_.erase(std::unique(marks_.begin(), marks_.end()), marks_.end());
    }

    void load_disabled(const py::array& disabled) {
        const I32View d = view_i32(disabled, "disabled");
        if (d.n % 2 != 0)
            throw py::value_error("disabled must contain (start, end) pairs");
        std::vector<std::pair<int32_t, int32_t>> segs;
        bool covered = false;
        for (size_t i = 0; i < d.n; i += 2) {
            const int32_t a = d[i], b = d[i + 1];
            if (a < 0 || b < a || b >= L_)
                throw py::value_error("disabled segment out of range: need 0 <= start <= end < length");
            const int64_t len = static_cast<int64_t>(b) - a + 1;
            if (len >= L_) {  // whole circle disabled
                covered = true;
                break;
            }
            // In reading coords the segment is the arc of `len` positions
            // starting at lo (may wrap across the origin -> split it).
            const int64_t lo = (dir_ == 1) ? a : (static_cast<int64_t>(L_) - b) % L_;
            const int64_t hi = lo + len - 1;
            if (hi >= L_) {
                segs.emplace_back(static_cast<int32_t>(lo), L_ - 1);
                segs.emplace_back(0, static_cast<int32_t>(hi - L_));
            } else {
                segs.emplace_back(static_cast<int32_t>(lo), static_cast<int32_t>(hi));
            }
        }
        if (covered) {
            disabled_.assign(1, {0, L_ - 1});
            return;
        }
        // Sort by (start, end) via a packed 64-bit key, then merge overlapping
        // and exactly abutting segments.
        std::vector<uint64_t> keys;
        keys.reserve(segs.size());
        for (const auto& s : segs)
            keys.push_back((static_cast<uint64_t>(static_cast<uint32_t>(s.first)) << 32) |
                           static_cast<uint32_t>(s.second));
        radix_sort_u64(keys);
        for (const uint64_t k : keys) {
            const int32_t lo = static_cast<int32_t>(k >> 32);
            const int32_t hi = static_cast<int32_t>(k & 0xFFFFFFFFu);
            if (!disabled_.empty() &&
                static_cast<int64_t>(lo) <= static_cast<int64_t>(disabled_.back().second) + 1)
                disabled_.back().second = std::max(disabled_.back().second, hi);
            else
                disabled_.emplace_back(lo, hi);
        }
    }

    using MarkIt = std::vector<int32_t>::const_iterator;

    void emit_range(MarkIt b, MarkIt e,
                    std::vector<std::pair<int32_t, int32_t>>& gaps) const {
        for (auto it = b; it + 1 < e; ++it) {
            const int64_t s = *it;
            const int64_t t = *(it + 1);
            gaps.emplace_back(static_cast<int32_t>(s), static_cast<int32_t>(t - s));
        }
    }

    // Enabled arc that wraps the origin: marks in (lo, L) followed by marks in
    // [0, hi-L) lifted by +L, so the cross-head gap is emitted too.
    void emit_wrapped(MarkIt suffix_begin, MarkIt prefix_end,
                      std::vector<std::pair<int32_t, int32_t>>& gaps) const {
        const auto& ms = marks_;
        int64_t prev = 0;
        bool has = false;
        auto emit = [&](int64_t cur) {
            if (has)
                gaps.emplace_back(static_cast<int32_t>(prev % L_), static_cast<int32_t>(cur - prev));
            prev = cur;
            has = true;
        };
        for (auto it = suffix_begin; it != ms.end(); ++it) emit(*it);
        for (auto it = ms.begin(); it != prefix_end; ++it) emit(static_cast<int64_t>(*it) + L_);
    }

    void build_gaps() {
        std::vector<std::pair<int32_t, int32_t>> gaps;
        const auto& ms = marks_;
        const size_t n = ms.size();
        if (n >= 2) {
            if (disabled_.empty()) {
                // Whole circle is one enabled arc: consecutive marks plus the
                // wrap gap from the last mark to the first (+L).
                gaps.reserve(n);
                for (size_t i = 0; i + 1 < n; ++i)
                    gaps.emplace_back(ms[i], ms[i + 1] - ms[i]);
                gaps.emplace_back(ms[n - 1],
                                  static_cast<int32_t>(static_cast<int64_t>(ms[0]) + L_ - ms[n - 1]));
            } else {
                const size_t k = disabled_.size();
                for (size_t i = 0; i < k; ++i) {
                    const int64_t lo = disabled_[i].second;  // enabled arc is (lo, hi), exclusive
                    const int64_t hi = (i + 1 < k) ? disabled_[i + 1].first
                                                   : static_cast<int64_t>(disabled_[0].first) + L_;
                    if (lo + 1 >= hi)
                        continue;  // no integer position strictly between
                    if (hi <= L_) {
                        emit_range(std::upper_bound(ms.begin(), ms.end(), static_cast<int32_t>(lo)),
                                   std::lower_bound(ms.begin(), ms.end(), static_cast<int32_t>(hi)),
                                   gaps);
                    } else {
                        emit_wrapped(std::upper_bound(ms.begin(), ms.end(), static_cast<int32_t>(lo)),
                                     std::lower_bound(ms.begin(), ms.end(), static_cast<int32_t>(hi - L_)),
                                     gaps);
                    }
                }
            }
        }
        std::sort(gaps.begin(), gaps.end());
        g_ = std::move(gaps);
        std::vector<int32_t>().swap(marks_);
        std::vector<std::pair<int32_t, int32_t>>().swap(disabled_);
    }

    void build_tree() {
        const size_t n = g_.size();
        int32_t base = 1;
        while (static_cast<size_t>(base) < n)
            base <<= 1;
        n2_ = base;
        st_.assign(static_cast<size_t>(2) * n2_, 0);
        for (size_t i = 0; i < n; ++i)
            st_[n2_ + i] = g_[i].second;
        for (size_t i = static_cast<size_t>(n2_); i-- > 1;)
            st_[i] = std::max(st_[2 * i], st_[2 * i + 1]);
    }

    int32_t range_max(size_t l, size_t r) const {
        int32_t m = 0;  // gap lengths are >= 1, so 0 is a safe identity
        size_t ll = l + n2_, rr = r + n2_;
        while (ll < rr) {
            if (ll & 1) m = std::max(m, st_[ll++]);
            if (rr & 1) m = std::max(m, st_[--rr]);
            ll >>= 1;
            rr >>= 1;
        }
        return m;
    }

    // First index whose gap start is >= s.
    size_t lower_start(int64_t s) const {
        size_t l = 0, r = g_.size();
        while (l < r) {
            const size_t m = l + (r - l) / 2;
            if (g_[m].first < s)
                l = m + 1;
            else
                r = m;
        }
        return l;
    }

    // First index in [lo, hi) whose gap end (start + length) exceeds `limit`.
    // Gap ends are non-decreasing, so this is a plain binary search.
    size_t upper_end(size_t lo, size_t hi, int64_t limit) const {
        size_t l = lo, r = hi;
        while (l < r) {
            const size_t m = l + (r - l) / 2;
            if (static_cast<int64_t>(g_[m].first) + g_[m].second <= limit)
                l = m + 1;
            else
                r = m;
        }
        return l;
    }

    // Append all indices in [l, r) whose gap length == target, ascending.
    void collect(size_t node, size_t nl, size_t nr, size_t l, size_t r,
                 int32_t target, std::vector<int32_t>& out) const {
        if (r <= nl || nr <= l || st_[node] < target)
            return;
        if (nr - nl == 1) {
            if (nl < g_.size())
                out.push_back(static_cast<int32_t>(nl));
            return;
        }
        const size_t mid = nl + (nr - nl) / 2;
        collect(2 * node, nl, mid, l, r, target, out);
        collect(2 * node + 1, mid, nr, l, r, target, out);
    }
};

PYBIND11_MODULE(_core, m) {
    m.doc() = "Batch longest-missing-segment queries on a circular marked roll";
    py::class_<Roll>(m, "Roll")
        .def(py::init<int32_t, const py::array&, const py::array&, int32_t, int32_t>(),
             py::arg("length"), py::arg("marks"), py::arg("disabled"),
             py::arg("ref_point") = 0, py::arg("direction") = 1)
        .def("query", &Roll::query, py::arg("ids"), py::arg("starts"),
             py::arg("ranges"), py::arg("min_lens"))
        .def_property_readonly("num_gaps", &Roll::num_gaps)
        .def("gaps", &Roll::gaps);
}
