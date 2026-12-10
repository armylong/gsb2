#include "windstat.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace windstat {

constexpr double kPi = 3.14159265358979323846;

Unit parse_unit(const std::string& s) {
    if (s == "deg" || s == "degree" || s == "degrees") return Unit::Deg;
    if (s == "rad" || s == "radian" || s == "radians") return Unit::Rad;
    if (s == "grad" || s == "gon" || s == "grads") return Unit::Grad;
    if (s == "turn" || s == "turns" || s == "rev" || s == "cycle") return Unit::Turn;
    throw std::invalid_argument("unknown angle unit: " + s);
}

const char* unit_name(Unit u) {
    switch (u) {
        case Unit::Deg: return "deg";
        case Unit::Rad: return "rad";
        case Unit::Grad: return "grad";
        case Unit::Turn: return "turn";
    }
    return "?";
}

double to_degrees(double v, Unit u) {
    switch (u) {
        case Unit::Deg:  return v;
        case Unit::Rad:  return v * 180.0 / kPi;
        case Unit::Grad: return v * 360.0 / 400.0;
        case Unit::Turn: return v * 360.0;
    }
    return v;
}

double wrap360(double deg) {
    double r = std::fmod(deg, 360.0);
    if (r < 0.0) r += 360.0;
    // atan2 的浮点残差可能落在 360 的一两个 ULP 内，钳回 0 保证报告
    // 永远落在 [0,360)，且 0° 两侧合成的方向打印为 0 而不是 360。
    if (r >= 360.0 - 1e-12) r = 0.0;
    return r;
}

double circular_distance_deg(double a, double b) {
    double d = std::fabs(wrap360(a) - wrap360(b));
    d = std::fmod(d, 360.0);
    if (d > 180.0) d = 360.0 - d;
    return d;
}

double Stats::resultant() const { return std::hypot(s, c); }

double Stats::concentration() const {
    if (!(weight_sum > 0.0)) return 0.0;
    return std::hypot(s, c) / weight_sum;
}

bool Stats::direction_defined(double rel_tol) const {
    if (!(weight_sum > 0.0)) return false;
    return std::hypot(s, c) > rel_tol * weight_sum;
}

double Stats::direction_deg(double rel_tol) const {
    if (!direction_defined(rel_tol))
        return std::numeric_limits<double>::quiet_NaN();
    return wrap360(std::atan2(s, c) * 180.0 / kPi);
}

const char* state_label(const Stats& st, double rel_tol) {
    if (st.total() == 0) return "EMPTY";
    if (st.n_valid == 0) return "MISSING";
    if (!st.direction_defined(rel_tol)) return "UNDEFINED";
    return "OK";
}

// ---------------------------------------------------------------------------
// CircAcc
// ---------------------------------------------------------------------------

void CircAcc::neumaier(double& sum, double& corr, double x) {
    double t = sum + x;
    if (std::fabs(sum) >= std::fabs(x))
        corr += (sum - t) + x;
    else
        corr += (x - t) + sum;
    sum = t;
}

void CircAcc::add_valid(double angle_deg, double weight) {
    if (!(weight > 0.0))
        throw std::invalid_argument("valid sample requires positive weight");
    double rad = angle_deg * kPi / 180.0;
    double w = weight;
    neumaier(w_sum_, w_corr_, w);
    neumaier(s_sum_, s_corr_, w * std::sin(rad));
    neumaier(c_sum_, c_corr_, w * std::cos(rad));
    ++n_valid_;
}

void CircAcc::add(Kind kind) {
    if (kind == Kind::Missing) ++n_missing_;
    else if (kind == Kind::Undefined) ++n_undefined_;
    else throw std::invalid_argument("use add_valid for valid samples");
}

void CircAcc::merge(const CircAcc& o) {
    // 两个 Neumaier 累加器的 (sum,corr) 可直接合并：
    // 合并后的真实值 = (sum1+corr1)+(sum2+corr2)。
    neumaier(w_sum_, w_corr_, o.w_sum_);
    neumaier(w_sum_, w_corr_, o.w_corr_);
    neumaier(s_sum_, s_corr_, o.s_sum_);
    neumaier(s_sum_, s_corr_, o.s_corr_);
    neumaier(c_sum_, c_corr_, o.c_sum_);
    neumaier(c_sum_, c_corr_, o.c_corr_);
    n_valid_ += o.n_valid_;
    n_missing_ += o.n_missing_;
    n_undefined_ += o.n_undefined_;
}

Stats CircAcc::snapshot() const {
    Stats st;
    st.n_valid = n_valid_;
    st.n_missing = n_missing_;
    st.n_undefined = n_undefined_;
    st.weight_sum = w_sum_ + w_corr_;
    st.s = s_sum_ + s_corr_;
    st.c = c_sum_ + c_corr_;
    return st;
}

// ---------------------------------------------------------------------------
// RollingWindow
// ---------------------------------------------------------------------------

RollingWindow::RollingWindow(std::size_t capacity)
    : ring_(capacity), cap_(capacity) {
    if (capacity == 0) throw std::invalid_argument("window capacity must be > 0");
}

void RollingWindow::evict_oldest() {
    // 最旧记录位于 head_（环形中写入位置即最旧位置）。
    const Entry& e = ring_[head_];
    if (e.weight > 0.0) {
        double rad = e.angle_deg * kPi / 180.0;
        W_ -= e.weight;
        S_ -= e.weight * std::sin(rad);
        C_ -= e.weight * std::cos(rad);
        --n_valid_;
    } else if (e.weight == -1.0) {
        --n_missing_;
    } else {
        --n_undefined_;
    }
    head_ = (head_ + 1) % cap_;
    --size_;
}

void RollingWindow::push_valid(double angle_deg, double weight) {
    if (!(weight > 0.0))
        throw std::invalid_argument("valid sample requires positive weight");
    if (size_ == cap_) evict_oldest();
    std::size_t pos = (head_ + size_) % cap_;
    ring_[pos] = Entry{angle_deg, weight};
    double rad = angle_deg * kPi / 180.0;
    W_ += weight;
    S_ += weight * std::sin(rad);
    C_ += weight * std::cos(rad);
    ++n_valid_;
    ++size_;
}

void RollingWindow::push(Kind kind) {
    if (size_ == cap_) evict_oldest();
    std::size_t pos = (head_ + size_) % cap_;
    ring_[pos] = Entry{0.0, kind == Kind::Missing ? -1.0 : -2.0};
    if (kind == Kind::Missing) ++n_missing_;
    else if (kind == Kind::Undefined) ++n_undefined_;
    else throw std::invalid_argument("use push_valid for valid samples");
    ++size_;
}

Stats RollingWindow::stats() const {
    Stats st;
    st.n_valid = n_valid_;
    st.n_missing = n_missing_;
    st.n_undefined = n_undefined_;
    st.weight_sum = W_;
    st.s = S_;
    st.c = C_;
    return st;
}

Stats RollingWindow::recompute() const {
    long double W = 0, S = 0, C = 0;
    recompute_long_double(W, S, C);
    Stats st;
    st.n_valid = n_valid_;
    st.n_missing = n_missing_;
    st.n_undefined = n_undefined_;
    st.weight_sum = static_cast<double>(W);
    st.s = static_cast<double>(S);
    st.c = static_cast<double>(C);
    return st;
}

void RollingWindow::recompute_long_double(long double& W, long double& S,
                                          long double& C) const {
    W = S = C = 0;
    for (std::size_t i = 0; i < size_; ++i) {
        const Entry& e = ring_[(head_ + i) % cap_];
        if (e.weight > 0.0) {
            long double rad =
                static_cast<long double>(e.angle_deg) * kPi / 180.0L;
            long double w = static_cast<long double>(e.weight);
            W += w;
            S += w * std::sinl(rad);
            C += w * std::cosl(rad);
        }
    }
}

}  // namespace windstat
