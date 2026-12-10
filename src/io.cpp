#include "io.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <iomanip>
#include <sstream>

namespace windstat {

namespace {

std::string lower(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(),
                   [](unsigned char ch) { return std::tolower(ch); });
    return s;
}

std::string trim(const std::string& s) {
    std::size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    std::size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

std::vector<std::string> split_line(const std::string& line) {
    std::vector<std::string> cells;
    std::string cur;
    std::stringstream ss(line);
    while (std::getline(ss, cur, ',')) cells.push_back(trim(cur));
    return cells;
}

// 状态列：空或 1/true 为有效；0/false 按“无法确定方向”处理；
// M/NA/NAN/NONE/-9999 等为缺测。
bool parse_status(const std::string& cell, Kind& kind) {
    std::string v = lower(cell);
    if (v.empty() || v == "1" || v == "true" || v == "t" || v == "valid" ||
        v == "ok") {
        kind = Kind::Valid;
        return true;
    }
    if (v == "0" || v == "false" || v == "f" || v == "undef" ||
        v == "undefined" || v == "indeterminate" || v == "invalid") {
        kind = Kind::Undefined;
        return true;
    }
    if (v == "m" || v == "na" || v == "n/a" || v == "nan" || v == "none" ||
        v == "null" || v == "missing" || v == "-9999" || v == "-999") {
        kind = Kind::Missing;
        return true;
    }
    return false;
}

}  // namespace

double effective_angle_deg(const InputRecord& r, const ParseOptions& opts) {
    return wrap360(to_degrees(r.raw_angle, opts.unit) +
                   opts.origin_offset_deg);
}

ParseReport parse_csv(std::istream& in, const ParseOptions& opts,
                      std::vector<InputRecord>& out) {
    ParseReport report;
    std::string line;

    int col_period = 0, col_angle = 1, col_weight = 2, col_status = 3;

    bool first = true;
    while (std::getline(in, line)) {
        if (line.empty()) continue;
        std::vector<std::string> cells = split_line(line);

        if (first) {
            first = false;
            bool looks_header = false;
            for (const auto& c : cells) {
                std::string h = lower(c);
                if (h == "period" || h == "segment" || h == "bucket" ||
                    h == "group" || h == "angle" || h == "direction" ||
                    h == "dir" || h == "theta" || h == "weight" ||
                    h == "w" || h == "strength" || h == "status" ||
                    h == "flag" || h == "kind" || h == "state") {
                    looks_header = true;
                    break;
                }
            }
            if (opts.has_header && looks_header) {
                col_period = col_angle = col_weight = col_status = -1;
                for (std::size_t i = 0; i < cells.size(); ++i) {
                    std::string h = lower(cells[i]);
                    if (h == "period" || h == "segment" || h == "bucket" ||
                        h == "group")
                        col_period = static_cast<int>(i);
                    else if (h == "angle" || h == "direction" || h == "dir" ||
                             h == "theta")
                        col_angle = static_cast<int>(i);
                    else if (h == "weight" || h == "w" || h == "strength")
                        col_weight = static_cast<int>(i);
                    else if (h == "status" || h == "flag" || h == "kind" ||
                             h == "state")
                        col_status = static_cast<int>(i);
                }
                continue;  // 跳过表头行
            }
        }

        auto cell = [&](int idx) -> std::string {
            if (idx < 0 || static_cast<std::size_t>(idx) >= cells.size())
                return "";
            return cells[idx];
        };

        InputRecord rec;
        rec.weight = 1.0;
        rec.kind = Kind::Valid;

        try {
            rec.period = std::stol(cell(col_period));
            std::string angle_cell = cell(col_angle);
            std::string status_cell = cell(col_status);

            if (!status_cell.empty()) {
                if (!parse_status(status_cell, rec.kind)) {
                    ++report.bad_rows;
                    continue;
                }
            }
            // 角度列本身出现 NA 等缺测标记。
            std::string a = lower(angle_cell);
            if (a == "na" || a == "n/a" || a == "nan" || a == "none" ||
                a == "missing" || a == "-9999" || a == "-999") {
                rec.kind = Kind::Missing;
                rec.raw_angle = 0.0;
            } else {
                if (rec.kind != Kind::Valid) {
                    rec.raw_angle = 0.0;
                } else {
                    rec.raw_angle = std::stod(angle_cell);
                }
            }

            std::string wcell = cell(col_weight);
            if (!wcell.empty()) {
                rec.weight = std::stod(wcell);
                if (rec.kind == Kind::Valid && !(rec.weight > 0.0)) {
                    // 权重非正视为无法确定方向（记录存在但不参与矢量合成）。
                    rec.kind = Kind::Undefined;
                }
            }
        } catch (const std::exception&) {
            ++report.bad_rows;
            continue;
        }

        out.push_back(rec);
        ++report.rows;
    }
    return report;
}

PeriodMap group_by_period(const std::vector<InputRecord>& records,
                          const ParseOptions& opts) {
    PeriodMap groups;
    for (const auto& r : records) {
        CircAcc& acc = groups[r.period];
        if (r.kind == Kind::Valid)
            acc.add_valid(effective_angle_deg(r, opts), r.weight);
        else
            acc.add(r.kind);
    }
    return groups;
}

namespace {

void emit_state(std::ostream& out, const Stats& st, double rel_tol) {
    const char* label = state_label(st, rel_tol);
    double dir = st.direction_deg(rel_tol);
    if (std::isnan(dir))
        out << label << ",NA";
    else
        out << label << ',' << std::fixed << std::setprecision(6) << dir;
}

}  // namespace

void print_period_header(std::ostream& out) {
    out << "period,state,direction_deg,concentration,resultant,weight_sum,"
           "n_valid,n_missing,n_undefined,n_total";
}

void print_rolling_header(std::ostream& out) {
    out << "report,window_start,window_end,state,direction_deg,concentration,"
           "resultant,weight_sum,n_valid,n_missing,n_undefined,n_total";
}

void print_period_row(std::ostream& out, long period, const Stats& st,
                      const Stats* ref, const PrintOptions& po) {
    out << period << ',';
    emit_state(out, st, po.rel_tol);
    out << ',' << std::fixed << std::setprecision(12) << st.concentration()
        << ',' << st.resultant() << ',' << st.weight_sum << ','
        << st.n_valid << ',' << st.n_missing << ',' << st.n_undefined << ','
        << st.total();
    if (ref) {
        double dir = ref->direction_deg(po.rel_tol);
        out << ',';
        if (std::isnan(dir))
            out << "NA";
        else
            out << std::fixed << std::setprecision(6) << dir;
        out << ',' << std::fixed << std::setprecision(12)
            << ref->concentration() << ',' << ref->weight_sum << ','
            << ref->n_valid << ',' << ref->n_missing << ','
            << ref->n_undefined;
    }
    out << '\n';
}

void print_rolling_row(std::ostream& out, long window_index,
                       std::size_t window_start, std::size_t window_end,
                       const Stats& st, const Stats* ref,
                       const PrintOptions& po) {
    out << window_index << ',' << window_start << ',' << window_end << ',';
    emit_state(out, st, po.rel_tol);
    out << ',' << std::fixed << std::setprecision(12) << st.concentration()
        << ',' << st.resultant() << ',' << st.weight_sum << ','
        << st.n_valid << ',' << st.n_missing << ',' << st.n_undefined << ','
        << st.total();
    if (ref) {
        double dir = ref->direction_deg(po.rel_tol);
        out << ',';
        if (std::isnan(dir))
            out << "NA";
        else
            out << std::fixed << std::setprecision(6) << dir;
        out << ',' << std::fixed << std::setprecision(12)
            << ref->concentration() << ',' << ref->weight_sum;
    }
    out << '\n';
}

}  // namespace windstat
