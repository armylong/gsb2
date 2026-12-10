// CSV 输入输出：记录解析、时段分组、报告打印。
#pragma once

#include <iosfwd>
#include <map>
#include <string>

#include "windstat.hpp"

namespace windstat {

struct InputRecord {
    long period = 0;
    double raw_angle = 0.0;  // 输入单位下的原始读数
    double weight = 1.0;
    Kind kind = Kind::Valid;
};

struct ParseOptions {
    Unit unit = Unit::Deg;
    double origin_offset_deg = 0.0;  // 起算角整体平移（度）
    bool has_header = true;
};

struct ParseReport {
    long rows = 0;
    long bad_rows = 0;
};

// 从流解析 CSV。列名（有表头时）支持 period/segment/bucket/group、
// angle/direction/dir/theta、weight/w/strength、status/flag/kind/state。
// 无表头时固定列序：period, angle, weight, status（后两列可缺省）。
ParseReport parse_csv(std::istream& in, const ParseOptions& opts,
                      std::vector<InputRecord>& out);

// 折算并平移后的有效角度（度）。缺测/无法定向记录不使用该值。
double effective_angle_deg(const InputRecord& r, const ParseOptions& opts);

// 按时段分组（std::map 保证顺序稳定，可做顺序无关复核）。
using PeriodMap = std::map<long, CircAcc>;
PeriodMap group_by_period(const std::vector<InputRecord>& records,
                          const ParseOptions& opts);

struct PrintOptions {
    double rel_tol = kDefaultRelTol;
    bool show_ref = false;  // 额外打印复核列
};

void print_period_header(std::ostream& out);
void print_period_row(std::ostream& out, long period, const Stats& st,
                      const Stats* ref, const PrintOptions& po);

void print_rolling_header(std::ostream& out);
void print_rolling_row(std::ostream& out, long window_index,
                       std::size_t window_start, std::size_t window_end,
                       const Stats& st, const Stats* ref,
                       const PrintOptions& po);

}  // namespace windstat
