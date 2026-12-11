// et/engine.cpp — streaming accumulation, segments, reports, rolling windows.
#include "et/engine.hpp"

#include <algorithm>
#include <deque>

namespace et {

bool Engine::add(const Record& r, std::string* reason) {
    if (r.cols.size() > specs_.size()) {
        // Extra columns are a schema mismatch, not silently dropped.
        if (reason) *reason = "record has more columns than the engine's schema";
        return false;
    }
    // Pad short records with missing so every row shares one arity.
    Record row = r;
    if (row.cols.size() < specs_.size())
        row.cols.resize(specs_.size(), std::numeric_limits<double>::quiet_NaN());

    state_.add(row);
    for (auto& seg : segments_)
        if (seg.range.contains(row.t)) seg.state.add(row);
    return true;
}

bool Engine::merge(const Engine& other, std::string* reason) {
    if (other.specs_.size() != specs_.size()) {
        if (reason) *reason = "column schema mismatch";
        return false;
    }
    state_.merge_from(other.state_);
    // Segments are matched by label so chunk-local segment sets combine.
    for (const auto& oseg : other.segments_) {
        bool found = false;
        for (auto& seg : segments_) {
            if (seg.label == oseg.label) { seg.state.merge_from(oseg.state); found = true; break; }
        }
        if (!found) segments_.push_back(oseg); // adopt
    }
    return true;
}

void Engine::add_segment(const std::string& label, Range r, bool internal) {
    NamedSegment s;
    s.label = label;
    s.range = r;
    s.internal = internal;
    segments_.push_back(std::move(s));
}

Report Engine::report(Range range, std::uint64_t display_origin) {
    Report rep;
    rep.origin = display_origin;

    // If the requested range matches a pre-declared segment exactly, report
    // that segment's own (exactly accumulated) state as the whole result.  This
    // is how --range confines the report to [lo,hi) without retaining rows.
    const State* whole_state = &state_;
    bool range_bound = range.has_lo || range.has_hi;
    for (const auto& seg : segments_) {
        if (seg.range.has_lo == range.has_lo && seg.range.lo == range.lo &&
            seg.range.has_hi == range.has_hi && seg.range.hi == range.hi) {
            whole_state = &seg.state;
            break;
        }
    }

    // Whole-range trend.
    rep.whole = make_trend_report(*whole_state, range.has_lo ? range.lo : 0,
                                  range.has_hi ? range.hi : 0, range_bound);
    rep.whole.first_t = whole_state->has_time ? whole_state->first_t : 0;
    rep.whole.last_t = whole_state->has_time ? whole_state->last_t : 0;
    rep.whole.span_s = whole_state->has_time
                           ? static_cast<double>(whole_state->last_t - whole_state->first_t) : 0.0;
    rep.whole.empty_range = whole_state->n_usable == 0;

    // Columns over the whole range.
    rep.columns.clear();
    for (size_t i = 0; i < specs_.size(); ++i) {
        const ColumnState* cs = (i < whole_state->cols.size()) ? &whole_state->cols[i] : nullptr;
        rep.columns.push_back(cs ? make_column_report(*cs, specs_[i].name)
                                 : make_column_report(ColumnState{}, specs_[i].name));
    }

    // Declared segments.
    rep.segments.clear();
    rep.segment_columns.clear();
    for (const auto& seg : segments_) {
        if (seg.internal) continue;
        SegmentedReport sr;
        sr.range = seg.range;
        sr.trend = make_trend_report(seg.state, seg.range.has_lo ? seg.range.lo : 0,
                                     seg.range.has_hi ? seg.range.hi : 0,
                                     seg.range.has_lo || seg.range.has_hi);
        sr.trend.first_t = seg.state.has_time ? seg.state.first_t : 0;
        sr.trend.last_t = seg.state.has_time ? seg.state.last_t : 0;
        sr.trend.span_s = seg.state.has_time
                              ? static_cast<double>(seg.state.last_t - seg.state.first_t) : 0.0;
        rep.segments.push_back(sr);
        std::vector<ColumnReport> sc;
        for (size_t i = 0; i < specs_.size(); ++i) {
            const ColumnState* cs = (i < seg.state.cols.size()) ? &seg.state.cols[i] : nullptr;
            sc.push_back(cs ? make_column_report(*cs, specs_[i].name)
                            : make_column_report(ColumnState{}, specs_[i].name));
        }
        rep.segment_columns.push_back(std::move(sc));
    }
    return rep;
}

void rolling_windows(const std::vector<Record>& records, std::uint64_t window_s,
                     const std::vector<ColumnSpec>& cols, std::uint64_t origin,
                     const std::function<void(std::uint64_t, const Report&)>& cb) {
    if (records.empty() || window_s == 0) return;
    // records are sorted ascending by t (the CLI guarantees this).  Exact
    // moments come from the incremental State; provenance (first/last time,
    // value range) is maintained separately because it must recede when a row
    // leaves the window — the State's add-only provenance would go stale.
    State window;
    window.ensure_cols(cols.size());

    std::size_t live_lo = 0;            // first live index [live_lo, live_hi)
    std::size_t live_hi = 0;
    std::size_t start_idx = 0;
    const std::size_t n = records.size();

    while (start_idx < n) {
        const std::uint64_t start = records[start_idx].t;
        const std::uint64_t end = start + window_s; // half-open

        // Enter rows with t in [start, end).  (Rows with t < start were never
        // added because every start we visit is a record timestamp.)
        while (live_hi < n && records[live_hi].t < end) {
            const Record& r = records[live_hi];
            window.add(r);
            ++live_hi;
        }
        // Exit rows with t < start.
        while (live_lo < live_hi && records[live_lo].t < start) {
            window.remove(records[live_lo]);
            ++live_lo;
        }

        Report rep;
        rep.origin = origin;
        rep.whole = make_trend_report(window, start, end, true);
        rep.whole.empty_range = (window.n_usable == 0);
        // weight_max is add-only in State; recompute from the live slice so
        // the diagnostic share never references a departed row.
        double live_wmax = 0.0;
        for (std::size_t k = live_lo; k < live_hi; ++k) {
            const Record& r = records[k];
            if (r.y == r.y && std::isfinite(r.y) && r.w == r.w && r.w >= 0.0 &&
                std::isfinite(r.w) && r.w > live_wmax)
                live_wmax = r.w;
        }
        rep.whole.weight_max_share =
            (rep.whole.weight > 0.0) ? live_wmax / rep.whole.weight : 0.0;
        if (live_lo < live_hi) {
            const Record& fr = records[live_lo];
            const Record& bk = records[live_hi - 1];
            rep.whole.first_t = fr.t;
            rep.whole.last_t = bk.t;
            rep.whole.span_s = static_cast<double>(bk.t - fr.t);
        }
        for (size_t i = 0; i < cols.size(); ++i) {
            const ColumnState* cs = (i < window.cols.size()) ? &window.cols[i] : nullptr;
            rep.columns.push_back(cs ? make_column_report(*cs, cols[i].name)
                                     : make_column_report(ColumnState{}, cols[i].name));
        }
        // The State keeps only add-only value provenance, which goes stale when
        // a row leaves a window.  Overwrite first/last/min/max with values
        // computed from exactly the live slice [live_lo, live_hi) so the
        // window report never shows data from outside the window.
        for (size_t i = 0; i < cols.size(); ++i) {
            ColumnReport& cr = rep.columns[i];
            bool seen = false;
            double cfirst = 0, clast = 0, cmin = 0, cmax = 0;
            std::uint64_t cfirst_t = 0, clast_t = 0;
            for (std::size_t k = live_lo; k < live_hi; ++k) {
                double c = (i < records[k].cols.size())
                               ? records[k].cols[i]
                               : std::numeric_limits<double>::quiet_NaN();
                if (!(c == c) || !std::isfinite(c)) continue;
                if (!seen) {
                    seen = true; cfirst = clast = cmin = cmax = c;
                    cfirst_t = clast_t = records[k].t;
                } else {
                    if (records[k].t < cfirst_t) { cfirst = c; cfirst_t = records[k].t; }
                    if (records[k].t > clast_t) { clast = c; clast_t = records[k].t; }
                    if (c < cmin) cmin = c;
                    if (c > cmax) cmax = c;
                }
            }
            cr.first = cfirst; cr.last = clast;
            cr.first_t = cfirst_t; cr.last_t = clast_t;
            cr.min = cmin; cr.max = cmax;
            cr.spread = cmax - cmin;
            // near_constant is a display heuristic keyed on relative spread;
            // refresh it against the live values (the status itself is proven
            // from exact moments and is unaffected).
            double maxabs = std::max(std::fabs(cmin), std::fabs(cmax));
            if (maxabs > 0.0 && cr.spread != 0.0)
                cr.near_constant = (std::fabs(cr.spread) / maxabs < 1e-13);
        }
        cb(start, rep);

        const std::uint64_t s0 = records[start_idx].t;
        while (start_idx < n && records[start_idx].t == s0) ++start_idx;
    }
}

} // namespace et
