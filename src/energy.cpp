// et/state.cpp — exact row insertion/removal and moment merging.
#include "et/state.hpp"

#include <algorithm>

namespace et {

void State::ensure_cols(size_t k) {
    if (cols.size() < k) cols.resize(k);
}

static void acc_merge(Acc& a, const Acc& b) {
    a.pos.add_to(b.pos);
    a.neg.add_to(b.neg);
}

// --- ColumnState -----------------------------------------------------------

void ColumnState::add_value(double c, std::uint64_t t, int sign) {
    if (c != c) {
        if (sign > 0) ++n_missing; else if (n_missing) --n_missing;
        return;
    }
    if (!std::isfinite(c)) {
        if (sign > 0) ++n_nonfinite; else if (n_nonfinite) --n_nonfinite;
        return;
    }
    const bool negative = sign < 0;
    acc_add_double(s1, c, negative);
    acc_add_double_t(st, c, t, negative);
    acc_add_double_t2(st2, c, t, negative);
    acc_add_two_double(s2, c, c, negative);
    acc_add_double_t(ct1, 1.0, t, negative);
    acc_add_double_t2(ct2, 1.0, t, negative);
    if (sign > 0) {
        n += 1;
        if (!has_val) {
            has_val = true;
            first = last = min = max = c;
            first_t = last_t = min_t = max_t = t;
        } else {
            if (t < first_t) { first = c; first_t = t; }
            if (t > last_t) { last = c; last_t = t; }
            if (c < min) { min = c; min_t = t; }
            if (c > max) { max = c; max_t = t; }
        }
    } else {
        if (n) --n;
    }
}

void ColumnState::merge_from(const ColumnState& o) {
    acc_merge(s1, o.s1); acc_merge(st, o.st); acc_merge(st2, o.st2); acc_merge(s2, o.s2);
    acc_merge(ct1, o.ct1); acc_merge(ct2, o.ct2);
    n += o.n; n_missing += o.n_missing; n_nonfinite += o.n_nonfinite;
    if (!o.has_val) return;
    if (!has_val) {
        has_val = true;
        first = o.first; last = o.last; min = o.min; max = o.max;
        first_t = o.first_t; last_t = o.last_t; min_t = o.min_t; max_t = o.max_t;
        return;
    }
    if (o.first_t < first_t) { first = o.first; first_t = o.first_t; }
    if (o.last_t > last_t) { last = o.last; last_t = o.last_t; }
    if (o.min_t < min_t) { min = o.min; min_t = o.min_t; }
    if (o.max_t > max_t) { max = o.max; max_t = o.max_t; }
}

// --- State -----------------------------------------------------------------

void State::apply(const Record& r, int sign) {
    const bool missing = r.y_missing();
    const bool nonfinite = !missing && !r.y_finite();
    const bool wok = r.weight_ok();

    if (sign > 0) {
        ++n;
        if (missing) ++n_missing;
        else if (nonfinite) ++n_nonfinite;
        else if (!wok) ++n_invalid;
    } else {
        if (n) --n;
        if (missing) { if (n_missing) --n_missing; }
        else if (nonfinite) { if (n_nonfinite) --n_nonfinite; }
        else if (!wok) { if (n_invalid) --n_invalid; }
    }

    if (!missing && !nonfinite && wok) {
        if (sign > 0) {
            ++n_usable;
            if (r.w == 0.0) ++n_zero_weight;
        } else {
            if (n_usable) --n_usable;
            if (r.w == 0.0 && n_zero_weight) --n_zero_weight;
        }
        accumulate_usable(r, sign);
    }

    ensure_cols(r.cols.size());
    for (size_t i = 0; i < cols.size(); ++i) {
        double c = (i < r.cols.size()) ? r.cols[i] : std::numeric_limits<double>::quiet_NaN();
        cols[i].add_value(c, r.t, sign);
    }
}

void State::accumulate_usable(const Record& r, int sign) {
    const bool neg = sign < 0;
    const double w = r.w, y = r.y;
    const std::uint64_t t = r.t;

    acc_add_w(A, w, neg);
    acc_add_double_t(B, w, t, neg);
    acc_add_wt2(C, w, t, neg);
    acc_add_two_double(D, w, y, neg);
    acc_add_wyt(E, w, y, t, neg);
    acc_add_wy2(F, w, y, neg);
    acc_add_w2(G, w, neg);

    acc_add_double(A0, 1.0, neg);
    acc_add_double_t(B0, 1.0, t, neg);
    acc_add_double_t2(C0, 1.0, t, neg);
    acc_add_double(D0, y, neg);
    acc_add_double_t(E0, y, t, neg);
    acc_add_two_double(F0, y, y, neg);

    if (sign > 0) {
        if (r.w > weight_max) weight_max = r.w;
        if (!has_time) {
            has_time = true;
            first_t = last_t = min_t = max_t = t;
        } else {
            if (t < first_t) first_t = t;
            if (t > last_t) last_t = t;
            if (t < min_t) min_t = t;
            if (t > max_t) max_t = t;
        }
        if (!times_capped) {
            auto it = std::lower_bound(times.begin(), times.end(), t);
            if (it == times.end() || *it != t) {
                times.insert(it, t);
                if (times.size() > kTimesCap) {
                    times_capped = true;
                    times.erase(times.begin() + static_cast<std::ptrdiff_t>(kTimesCap), times.end());
                }
            }
        }
    }
}

void State::merge_from(const State& o) {
    acc_merge(A, o.A); acc_merge(B, o.B); acc_merge(C, o.C); acc_merge(D, o.D);
    acc_merge(E, o.E); acc_merge(F, o.F); acc_merge(G, o.G);
    acc_merge(A0, o.A0); acc_merge(B0, o.B0); acc_merge(C0, o.C0); acc_merge(D0, o.D0);
    acc_merge(E0, o.E0); acc_merge(F0, o.F0);

    n += o.n; n_usable += o.n_usable; n_missing += o.n_missing;
    n_nonfinite += o.n_nonfinite; n_invalid += o.n_invalid;
    n_zero_weight += o.n_zero_weight;
    if (o.weight_max > weight_max) weight_max = o.weight_max;

    if (o.has_time) {
        if (!has_time) {
            has_time = true;
            first_t = o.first_t; last_t = o.last_t; min_t = o.min_t; max_t = o.max_t;
        } else {
            if (o.first_t < first_t) first_t = o.first_t;
            if (o.last_t > last_t) last_t = o.last_t;
            if (o.min_t < min_t) min_t = o.min_t;
            if (o.max_t > max_t) max_t = o.max_t;
        }
    }

    // merge distinct-time bookkeeping (approximate when either side capped)
    if (!times_capped && !o.times_capped) {
        std::vector<std::uint64_t> merged;
        merged.reserve(times.size() + o.times.size() + 1);
        std::set_union(times.begin(), times.end(), o.times.begin(), o.times.end(),
                       std::back_inserter(merged));
        if (merged.size() > kTimesCap) {
            merged.resize(kTimesCap);
            times_capped = true;
        }
        times.swap(merged);
    } else {
        times_capped = true;
    }

    ensure_cols(o.cols.size());
    for (size_t i = 0; i < o.cols.size(); ++i) cols[i].merge_from(o.cols[i]);
}

} // namespace et
