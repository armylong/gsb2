// factory_time_matcher — deterministic timestamp pairing across factory lines.
//
// Fixed matching convention (shared bit-for-bit with python/time_matcher_ref.py):
//   * Candidate pair (i, j) exists iff fabs(L[i] - R[j]) <= tol, evaluated in
//     IEEE-754 double precision. NaN timestamps never produce candidates.
//   * All candidate pairs are ordered by (error, left index, right index),
//     ascending, and assigned greedily in that order. Each left record and
//     each right record is used at most once.
//   * Per-left status: 0 = MATCHED, 1 = NO_CANDIDATE (no right within tol),
//     2 = TAKEN (had candidates, but all were consumed by higher-priority
//     pairs).
//
// The convention is total and deterministic: identical inputs always produce
// identical outputs, regardless of how the inputs were split into batches.

#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <vector>

namespace py = pybind11;

namespace {

constexpr int8_t kMatched = 0;
constexpr int8_t kNoCandidate = 1;
constexpr int8_t kTaken = 2;

struct TimedIndex {
  double t;
  int64_t idx;
};

struct Candidate {
  double err;
  int32_t i;
  int32_t j;
};

struct MatchOutput {
  std::vector<int64_t> right_index;  // -1 when unmatched
  std::vector<double> err;           // NaN when unmatched
  std::vector<int8_t> status;
  std::vector<int64_t> unmatched_right;
  int64_t match_count = 0;
};

// Pure computation — no Python objects touched, safe to run without the GIL.
MatchOutput run_match(const std::vector<double>& L, const std::vector<double>& R,
                      double tol) {
  const int64_t n = static_cast<int64_t>(L.size());
  const int64_t m = static_cast<int64_t>(R.size());
  if (n > std::numeric_limits<int32_t>::max() ||
      m > std::numeric_limits<int32_t>::max()) {
    throw std::overflow_error("more than 2^31-1 records on one side");
  }

  MatchOutput out;
  out.right_index.assign(n, -1);
  out.err.assign(n, std::numeric_limits<double>::quiet_NaN());
  out.status.assign(n, kNoCandidate);

  // Right records with a usable timestamp, ordered by (time, index).
  std::vector<TimedIndex> rs;
  rs.reserve(m);
  for (int64_t j = 0; j < m; ++j) {
    if (!std::isnan(R[j])) rs.push_back({R[j], j});
  }
  std::sort(rs.begin(), rs.end(), [](const TimedIndex& a, const TimedIndex& b) {
    return a.t < b.t || (a.t == b.t && a.idx < b.idx);
  });
  std::vector<double> rt;
  rt.reserve(rs.size());
  for (const auto& e : rs) rt.push_back(e.t);

  // Enumerate candidate pairs with a two-pointer sweep over left records in
  // ascending time order (the window bounds are monotone). Produces exactly
  // the candidate set of the convention: fabs(l - r) <= tol.
  std::vector<TimedIndex> ls;
  ls.reserve(n);
  for (int64_t i = 0; i < n; ++i) {
    if (!std::isnan(L[i])) ls.push_back({L[i], i});
  }
  std::sort(ls.begin(), ls.end(), [](const TimedIndex& a, const TimedIndex& b) {
    return a.t < b.t || (a.t == b.t && a.idx < b.idx);
  });

  std::vector<Candidate> cands;
  size_t win_lo = 0, win_hi = 0;
  const size_t nr = rt.size();
  for (const auto& le : ls) {
    const double lo = le.t - tol;
    const double hi = le.t + tol;
    while (win_lo < nr && rt[win_lo] < lo) ++win_lo;
    if (win_hi < win_lo) win_hi = win_lo;
    while (win_hi < nr && rt[win_hi] <= hi) ++win_hi;
    for (size_t p = win_lo; p < win_hi; ++p) {
      const double e = std::fabs(le.t - rs[p].t);
      if (e <= tol) {
        cands.push_back({e, static_cast<int32_t>(le.idx),
                         static_cast<int32_t>(rs[p].idx)});
      }
    }
  }

  // Total deterministic order: (error, left index, right index).
  std::sort(cands.begin(), cands.end(),
            [](const Candidate& a, const Candidate& b) {
              if (a.err != b.err) return a.err < b.err;
              if (a.i != b.i) return a.i < b.i;
              return a.j < b.j;
            });

  std::vector<char> left_used(n, 0), right_used(m, 0), had_candidate(n, 0);
  for (const auto& c : cands) had_candidate[c.i] = 1;
  for (const auto& c : cands) {
    if (left_used[c.i] || right_used[c.j]) continue;
    left_used[c.i] = 1;
    right_used[c.j] = 1;
    out.right_index[c.i] = c.j;
    out.err[c.i] = c.err;
    out.status[c.i] = kMatched;
    ++out.match_count;
  }
  for (int64_t i = 0; i < n; ++i) {
    if (out.status[i] == kNoCandidate && had_candidate[i]) {
      out.status[i] = kTaken;
    }
  }
  for (int64_t j = 0; j < m; ++j) {
    if (!right_used[j]) out.unmatched_right.push_back(j);
  }
  return out;
}

template <typename T>
py::array_t<T> to_numpy(std::vector<T>&& v) {
  auto* heap = new std::vector<T>(std::move(v));
  py::capsule owner(heap, [](void* p) { delete reinterpret_cast<std::vector<T>*>(p); });
  return py::array_t<T>({static_cast<py::ssize_t>(heap->size())},
                        {static_cast<py::ssize_t>(sizeof(T))}, heap->data(), owner);
}

py::dict wrap_output(MatchOutput&& out, int64_t n_left) {
  py::dict d;
  auto left_index = std::vector<int64_t>();
  left_index.reserve(n_left);
  for (int64_t i = 0; i < n_left; ++i) left_index.push_back(i);
  d["left_index"] = to_numpy(std::move(left_index));
  d["right_index"] = to_numpy(std::move(out.right_index));
  d["err"] = to_numpy(std::move(out.err));
  d["status"] = to_numpy(std::move(out.status));
  d["unmatched_right"] = to_numpy(std::move(out.unmatched_right));
  d["match_count"] = out.match_count;
  return d;
}

std::vector<double> to_vector(
    const py::array_t<double, py::array::c_style | py::array::forcecast>& arr) {
  auto buf = arr.request();
  const auto* p = static_cast<const double*>(buf.ptr);
  return std::vector<double>(p, p + buf.size);
}

class TimeMatcher {
 public:
  explicit TimeMatcher(double tol) : tol_(tol) {
    if (std::isnan(tol) || tol < 0.0) {
      throw std::invalid_argument("tol must be a non-negative number");
    }
  }

  // Append a batch of left/right timestamps. Returns the global base index of
  // this batch (indices are cumulative across batches, in arrival order).
  int64_t add_left(const py::array_t<double, py::array::c_style | py::array::forcecast>& times) {
    const int64_t base = static_cast<int64_t>(left_.size());
    auto v = to_vector(times);
    left_.insert(left_.end(), v.begin(), v.end());
    return base;
  }

  int64_t add_right(const py::array_t<double, py::array::c_style | py::array::forcecast>& times) {
    const int64_t base = static_cast<int64_t>(right_.size());
    auto v = to_vector(times);
    right_.insert(right_.end(), v.begin(), v.end());
    return base;
  }

  // Match everything buffered so far. Batching never changes the result:
  // the output equals a one-shot match over the concatenated inputs.
  py::dict finalize() {
    MatchOutput out;
    const int64_t n = static_cast<int64_t>(left_.size());
    {
      py::gil_scoped_release release;
      out = run_match(left_, right_, tol_);
    }
    return wrap_output(std::move(out), n);
  }

  void reset() {
    left_.clear();
    right_.clear();
    left_.shrink_to_fit();
    right_.shrink_to_fit();
  }

  int64_t left_count() const { return static_cast<int64_t>(left_.size()); }
  int64_t right_count() const { return static_cast<int64_t>(right_.size()); }
  double tol() const { return tol_; }

 private:
  double tol_;
  std::vector<double> left_;
  std::vector<double> right_;
};

py::dict match_once(
    const py::array_t<double, py::array::c_style | py::array::forcecast>& left,
    const py::array_t<double, py::array::c_style | py::array::forcecast>& right,
    double tol) {
  TimeMatcher m(tol);
  m.add_left(left);
  m.add_right(right);
  return m.finalize();
}

}  // namespace

PYBIND11_MODULE(factory_time_matcher, mod) {
  mod.doc() = "Deterministic cross-line timestamp matcher (factory clock alignment)";
  mod.attr("MATCHED") = kMatched;
  mod.attr("NO_CANDIDATE") = kNoCandidate;
  mod.attr("TAKEN") = kTaken;

  py::class_<TimeMatcher>(mod, "TimeMatcher")
      .def(py::init<double>(), py::arg("tol"))
      .def("add_left", &TimeMatcher::add_left, py::arg("times"),
           "Append a batch of left timestamps; returns the batch's global base index.")
      .def("add_right", &TimeMatcher::add_right, py::arg("times"),
           "Append a batch of right timestamps; returns the batch's global base index.")
      .def("finalize", &TimeMatcher::finalize,
           "Match all buffered records. Result is independent of batching.")
      .def("reset", &TimeMatcher::reset)
      .def("left_count", &TimeMatcher::left_count)
      .def("right_count", &TimeMatcher::right_count)
      .def("tol", &TimeMatcher::tol);

  mod.def("match", &match_once, py::arg("left"), py::arg("right"), py::arg("tol"),
          "One-shot match of two timestamp arrays under the fixed convention.");
}
