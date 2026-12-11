// et/io.cpp — input parsing and report rendering.
#include "et/io.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <sstream>

namespace et {

const char* trend_status_name(TrendStatus s) noexcept {
    switch (s) {
        case TrendStatus::Missing: return "missing";
        case TrendStatus::AllMissing: return "all_missing";
        case TrendStatus::NonFiniteOnly: return "non_finite_only";
        case TrendStatus::CoincidentTimes: return "coincident_times";
        case TrendStatus::TooFewEffective: return "too_few_effective";
        case TrendStatus::IllConditioned: return "ill_conditioned";
        case TrendStatus::Constant: return "constant";
        case TrendStatus::Trend: return "trend";
    }
    return "unknown";
}

const char* column_status_name(ColumnStatus s) noexcept {
    switch (s) {
        case ColumnStatus::NotPresent: return "not_present";
        case ColumnStatus::AllMissing: return "all_missing";
        case ColumnStatus::NonFiniteOnly: return "non_finite_only";
        case ColumnStatus::Indeterminate: return "indeterminate";
        case ColumnStatus::Constant: return "constant";
        case ColumnStatus::Varying: return "varying";
        case ColumnStatus::Mixed: return "mixed";
    }
    return "unknown";
}

bool is_nan_token(const std::string& s) {
    return s == "-" || s == "nan" || s == "NaN" || s == "NAN" ||
           s == "missing" || s == "NA" || s == "na" || s == "." ;
}

bool parse_u64(const std::string& s, std::uint64_t* v) {
    if (s.empty()) return false;
    // reject signs / floats; timestamps are unsigned integers
    if (!std::isdigit(static_cast<unsigned char>(s[0]))) return false;
    char* end = nullptr;
    errno = 0;
    unsigned long long ull = std::strtoull(s.c_str(), &end, 10);
    if (errno || !end || *end) return false;
    *v = static_cast<std::uint64_t>(ull);
    return true;
}

bool parse_double(const std::string& s, double* v) {
    char* end = nullptr;
    errno = 0;
    double val = std::strtod(s.c_str(), &end);
    if (!end || *end || errno == ERANGE) {
        // allow inf spellings
        if (s == "inf" || s == "+inf" || s == "Inf") { *v = INFINITY; return true; }
        if (s == "-inf" || s == "-Inf") { *v = -INFINITY; return true; }
        return false;
    }
    *v = val;
    return true;
}

void split_commas(const std::string& s, std::vector<std::string>* out) {
    out->clear();
    std::stringstream ss(s);
    std::string item;
    while (std::getline(ss, item, ',')) {
        // trim
        size_t a = item.find_first_not_of(" \t");
        size_t b = item.find_last_not_of(" \t");
        if (a == std::string::npos) { out->push_back(""); continue; }
        out->push_back(item.substr(a, b - a + 1));
    }
}

bool scan_directives(std::istream& in, std::vector<std::string>* column_names,
                     std::vector<Range>* segments) {
    std::streampos start = in.tellg();
    if (start == std::streampos(-1)) return false; // not seekable
    std::string line;
    while (std::getline(in, line)) {
        size_t p = line.find_first_not_of(" \t\r");
        if (p == std::string::npos) continue;
        if (line[p] != '#') break; // directives must precede data
        std::stringstream ss(line.substr(p + 1));
        std::string tag;
        ss >> tag;
        if (tag == "columns") {
            std::string names;
            std::getline(ss >> std::ws, names);
            std::vector<std::string> cs;
            split_commas(names, &cs);
            column_names->clear();
            for (auto& c : cs) {
                size_t a = c.find_first_not_of(" \t\r");
                size_t b = c.find_last_not_of(" \t\r");
                if (a != std::string::npos) column_names->push_back(c.substr(a, b - a + 1));
            }
        } else if (tag == "segment") {
            std::uint64_t lo = 0, hi = 0;
            if (ss >> lo >> hi) {
                Range r; r.has_lo = true; r.lo = lo; r.has_hi = true; r.hi = hi;
                segments->push_back(r);
            }
        }
    }
    in.clear();
    in.seekg(start);
    return true;
}

std::uint64_t load_stream(std::istream& in, const ParseOptions& opt, Engine& engine,
                          InputStats* stats, std::vector<Record>* out_rows) {
    const std::size_t declared = opt.columns;
    std::string line;
    std::uint64_t line_no = 0;
    std::uint64_t accepted = 0;
    while (std::getline(in, line)) {
        ++line_no;
        if (stats) ++stats->lines_read;
        size_t p = line.find_first_not_of(" \t\r");
        if (p == std::string::npos) { if (stats) ++stats->blank_or_comment; continue; }
        if (line[p] == '#') { if (stats) ++stats->blank_or_comment; continue; }

        std::vector<std::string> toks;
        std::stringstream ss(line);
        std::string tok;
        while (ss >> tok) { if (!tok.empty() && tok[0] == '#') break; toks.push_back(tok); }
        if (toks.size() < 2) {
            if (stats) { ++stats->parse_errors;
                if (stats->first_error.empty())
                    stats->first_error = "line " + std::to_string(line_no) + ": too few fields"; }
            continue;
        }
        Record r;
        if (!parse_u64(toks[0], &r.t)) {
            if (stats) { ++stats->parse_errors;
                if (stats->first_error.empty())
                    stats->first_error = "line " + std::to_string(line_no) + ": bad timestamp"; }
            continue;
        }
        if (is_nan_token(toks[1])) r.y = std::numeric_limits<double>::quiet_NaN();
        else if (!parse_double(toks[1], &r.y)) {
            if (stats) { ++stats->parse_errors;
                if (stats->first_error.empty())
                    stats->first_error = "line " + std::to_string(line_no) + ": bad y"; }
            continue;
        }

        std::size_t idx = 2;
        r.w = 1.0;
        std::size_t remaining = toks.size() - 2;
        // Weight present iff not suppressed and the remaining count matches
        // (declared columns + 1) — or, with no declared schema, whenever there
        // is at least one extra field (third token is then the weight).
        bool has_w = false;
        if (!opt.no_weight) {
            if (declared > 0) has_w = (remaining == declared + 1);
            else has_w = (remaining >= 1);
        }
        if (has_w) {
            if (!parse_double(toks[idx], &r.w)) {
                if (stats) { ++stats->parse_errors;
                    if (stats->first_error.empty())
                        stats->first_error = "line " + std::to_string(line_no) + ": bad weight"; }
                continue;
            }
            ++idx;
        }
        for (; idx < toks.size(); ++idx) {
            double c;
            if (is_nan_token(toks[idx])) c = std::numeric_limits<double>::quiet_NaN();
            else if (!parse_double(toks[idx], &c)) c = std::numeric_limits<double>::quiet_NaN();
            r.cols.push_back(c);
        }
        std::string reason;
        if (!engine.add(r, &reason)) {
            if (stats) { ++stats->rejected;
                if (stats->first_error.empty())
                    stats->first_error = "line " + std::to_string(line_no) + ": " + reason; }
            continue;
        }
        if (stats) ++stats->records;
        ++accepted;
        if (out_rows) out_rows->push_back(r);
    }
    return accepted;
}

// --- rendering ----------------------------------------------------------

static std::string fmt_double(double v, int prec = 12) {
    if (v != v) return "NaN";
    if (v == INFINITY) return "inf";
    if (v == -INFINITY) return "-inf";
    char buf[64];
    std::snprintf(buf, sizeof buf, "%.*g", prec, v);
    return buf;
}

void render_text(std::ostream& os, const Report& rep, const InputStats& stats,
                 bool verbose) {
    const TrendReport& w = rep.whole;
    os << "status:        " << trend_status_name(w.status) << "\n";
    if (!w.reason.empty()) os << "reason:        " << w.reason << "\n";
    os << "determinate:   " << (w.determinate ? "yes" : "no") << "\n";
    if (w.determinate) {
        os << "slope:         " << fmt_double(w.slope) << "  (per second)\n";
        os << "slope_err:     " << fmt_double(w.slope_err) << "\n";
        os << "ci95:          [" << fmt_double(w.ci_lo) << ", " << fmt_double(w.ci_hi) << "]\n";
        if (w.weight_sign_flip)
            os << "WARNING:       weighted slope sign differs from unweighted\n";
        os << "change:        " << (w.slope == 0.0 ? "none" : (w.slope > 0 ? "increase" : "decrease")) << "\n";
    }
    os << "total_weighted:   " << fmt_double(w.total_weighted) << "\n";
    os << "total_unweighted: " << fmt_double(w.total_unweighted) << "\n";
    os << "records:       " << w.n << " (usable " << w.n_usable
       << ", missing " << w.n_missing << ", non-finite " << w.n_nonfinite
       << ", invalid-weight " << w.n_invalid << ")\n";
    os << "range:         ";
    if (w.n_usable > 0) {
        std::uint64_t lo = display_t(w.first_t, rep.origin);
        std::uint64_t hi = display_t(w.last_t, rep.origin);
        os << "[" << lo << ", " << hi << "] (" << w.span_s << " s)";
    } else {
        os << "none (no usable records)";
    }
    os << "\n";
    os << "distinct_times:" << w.distinct_times << (w.distinct_capped ? "+" : "") << "\n";
    if (verbose) {
        os << "condition:     " << fmt_double(w.condition) << "\n";
        os << "weight_eff:    " << fmt_double(w.weight_eff) << "\n";
        os << "weight_max_sh: " << fmt_double(w.weight_max_share) << "\n";
        os << "slope_unw:     " << fmt_double(w.slope_unweighted) << "\n";
    }

    if (!rep.segments.empty()) {
        os << "\nsegments:\n";
        for (size_t i = 0; i < rep.segments.size(); ++i) {
            const auto& seg = rep.segments[i];
            os << "  [" << (seg.range.has_lo ? std::to_string(display_t(seg.range.lo, rep.origin)) : "-inf")
               << ", " << (seg.range.has_hi ? std::to_string(display_t(seg.range.hi, rep.origin)) : "inf")
               << "): status=" << trend_status_name(seg.trend.status)
               << " det=" << (seg.trend.determinate ? "yes" : "no")
               << " n=" << seg.trend.n_usable;
            if (seg.trend.determinate)
                os << " slope=" << fmt_double(seg.trend.slope)
                   << " err=" << fmt_double(seg.trend.slope_err);
            if (!seg.trend.reason.empty()) os << " (" << seg.trend.reason << ")";
            os << "\n";
        }
    }

    if (!rep.columns.empty()) {
        os << "\ncolumns:\n";
        for (auto& c : rep.columns) {
            os << "  " << (c.name.empty() ? "?" : c.name)
               << ": status=" << column_status_name(c.status)
               << " n=" << c.n
               << " first=" << fmt_double(c.first) << " last=" << fmt_double(c.last);
            if (c.determinate) os << " slope=" << fmt_double(c.slope);
            if (!c.reason.empty()) os << " (" << c.reason << ")";
            os << "\n";
        }
    }

    os << "\ninput: records=" << stats.records << " rejected=" << stats.rejected
       << " parse_errors=" << stats.parse_errors;
    if (!stats.first_error.empty()) os << " (" << stats.first_error << ")";
    os << "\n";
}

static std::string json_str(const std::string& s) {
    std::string o;
    for (char c : s) {
        if (c == '"' || c == '\\') { o += '\\'; o += c; }
        else if (c == '\n') o += "\\n";
        else o += c;
    }
    return o;
}
static void jnum(std::ostream& os, double v) {
    if (v != v) os << "null";
    else if (v == INFINITY) os << "1e999";
    else if (v == -INFINITY) os << "-1e999";
    else { char b[64]; std::snprintf(b, sizeof b, "%.17g", v); os << b; }
}

void render_json(std::ostream& os, const Report& rep) {
    const TrendReport& w = rep.whole;
    os << "{";
    os << "\"status\":\"" << trend_status_name(w.status) << "\",";
    os << "\"determinate\":" << (w.determinate ? "true" : "false") << ",";
    os << "\"reason\":\"" << json_str(w.reason) << "\",";
    os << "\"slope\":"; jnum(os, w.slope); os << ",";
    os << "\"slope_err\":"; jnum(os, w.slope_err); os << ",";
    os << "\"ci_lo\":"; jnum(os, w.ci_lo); os << ",";
    os << "\"ci_hi\":"; jnum(os, w.ci_hi); os << ",";
    os << "\"weight_sign_flip\":" << (w.weight_sign_flip ? "true" : "false") << ",";
    os << "\"total_weighted\":"; jnum(os, w.total_weighted); os << ",";
    os << "\"total_unweighted\":"; jnum(os, w.total_unweighted); os << ",";
    os << "\"n\":" << w.n << ",\"n_usable\":" << w.n_usable
       << ",\"n_missing\":" << w.n_missing << ",\"n_nonfinite\":" << w.n_nonfinite
       << ",\"n_invalid\":" << w.n_invalid << ",";
    os << "\"first_t\":" << w.first_t << ",\"last_t\":" << w.last_t << ",";
    os << "\"span_s\":"; jnum(os, w.span_s); os << ",";
    os << "\"distinct_times\":" << w.distinct_times << ",";
    os << "\"distinct_capped\":" << (w.distinct_capped ? "true" : "false") << ",";
    os << "\"condition\":"; jnum(os, w.condition); os << ",";
    os << "\"weight_eff\":"; jnum(os, w.weight_eff);

    os << ",\"segments\":[";
    for (size_t i = 0; i < rep.segments.size(); ++i) {
        const auto& s = rep.segments[i];
        if (i) os << ",";
        os << "{\"lo_set\":" << (s.range.has_lo ? "true" : "false")
           << ",\"lo\":" << s.range.lo
           << ",\"hi_set\":" << (s.range.has_hi ? "true" : "false")
           << ",\"hi\":" << s.range.hi
           << ",\"status\":\"" << trend_status_name(s.trend.status) << "\""
           << ",\"determinate\":" << (s.trend.determinate ? "true" : "false")
           << ",\"slope\":"; jnum(os, s.trend.slope);
        os << ",\"slope_err\":"; jnum(os, s.trend.slope_err);
        os << ",\"n_usable\":" << s.trend.n_usable;
        os << ",\"reason\":\"" << json_str(s.trend.reason) << "\"}";
    }
    os << "]";

    os << ",\"columns\":[";
    for (size_t i = 0; i < rep.columns.size(); ++i) {
        const auto& c = rep.columns[i];
        if (i) os << ",";
        os << "{\"name\":\"" << json_str(c.name) << "\","
           << "\"status\":\"" << column_status_name(c.status) << "\","
           << "\"determinate\":" << (c.determinate ? "true" : "false") << ",";
        os << "\"n\":" << c.n << ",\"n_missing\":" << c.n_missing
           << ",\"n_nonfinite\":" << c.n_nonfinite << ",";
        os << "\"first\":"; jnum(os, c.first); os << ",\"last\":"; jnum(os, c.last);
        os << ",\"min\":"; jnum(os, c.min); os << ",\"max\":"; jnum(os, c.max);
        os << ",\"spread\":"; jnum(os, c.spread);
        os << ",\"slope\":"; jnum(os, c.slope);
        os << ",\"near_constant\":" << (c.near_constant ? "true" : "false");
        os << ",\"reason\":\"" << json_str(c.reason) << "\"}";
    }
    os << "]";
    os << "}\n";
}

} // namespace et
