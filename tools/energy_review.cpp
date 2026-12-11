// tools/energy_review.cpp — command-line front end.
//
// Input (one record per line, whitespace-separated, '#' comments):
//
//     t y [w] [col0 col1 ...]
//
//   * t is an unsigned integer timestamp.
//   * y is a number, or `-`/`nan`/`missing`/`NA` for a MISSING measurement.
//   * w is a non-negative weight; it is present when the line has at least
//     three numeric fields *and* a `#columns` declaration or `--columns`
//     option fixes the column arity.  Use `--no-weight` to treat the third
//     token as a column instead.
//   * Remaining tokens are auxiliary columns.
//
// Directives:
//     #columns a,b,c        declare column names (fixes arity)
//     #segment lo hi        before/after split request, [lo,hi) per segment
//
// Options:
//     --columns a,b,c       same as #columns
//     --no-weight           records are `t y [cols...]`
//     --origin O            display origin (uint64, mod 2^64); slopes unaffected
//     --split T             report two segments [..,T) and [T,..)
//     --range LO HI         restrict the whole report to [LO,HI)
//     --window W            rolling window of W seconds; emits one report per
//                           distinct window start, containing only in-window rows
//     --merge a,b,...       merge several input files instead of reading one
//     --json                machine-readable output
//     --verbose             extra diagnostics (condition number, counts)
#include "et/engine.hpp"
#include "et/io.hpp"

#include <algorithm>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace et;

namespace {

struct Options {
    std::vector<std::string> columns;
    bool no_weight = false;
    bool json = false;
    bool verbose = false;
    bool use_origin = false;
    std::uint64_t origin = 0;
    bool use_split = false;
    std::uint64_t split = 0;
    bool use_range = false;
    std::uint64_t range_lo = 0, range_hi = 0;
    bool use_window = false;
    std::uint64_t window = 0;
    bool merge_mode = false; // one Engine per input file, then Engine::merge
    std::vector<std::string> inputs; // "-" for stdin
};

void usage(const char* prog) {
    std::fprintf(stderr,
        "usage: %s [options] <input|- ...>\n"
        "  --columns a,b,c   declare auxiliary column names\n"
        "  --no-weight       rows are `t y [cols...]` (no weight field)\n"
        "  --origin O        display origin (uint64; only affects timestamps)\n"
        "  --split T         report segments [..,T) and [T,..)\n"
        "  --range LO HI     restrict report to [LO,HI)\n"
        "  --window W        rolling window report (seconds)\n"
        "  --merge           build one accumulator per input, then merge them exactly\n"
        "  --json            JSON output\n"
        "  --verbose         print diagnostics\n", prog);
}

} // namespace

int main(int argc, char** argv) {
    Options opt;
    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        auto need = [&](const char* name) -> std::string {
            if (i + 1 >= argc) { std::fprintf(stderr, "%s needs an argument\n", name); std::exit(2); }
            return argv[++i];
        };
        if (a == "--columns") {
            std::string s = need("--columns");
            std::stringstream ss(s); std::string it;
            while (std::getline(ss, it, ',')) opt.columns.push_back(it);
        } else if (a == "--no-weight") opt.no_weight = true;
        else if (a == "--json") opt.json = true;
        else if (a == "--verbose") opt.verbose = true;
        else if (a == "--origin") { opt.use_origin = true; et::parse_u64(need("--origin"), &opt.origin); }
        else if (a == "--split") { opt.use_split = true; et::parse_u64(need("--split"), &opt.split); }
        else if (a == "--range") {
            opt.use_range = true;
            et::parse_u64(need("--range"), &opt.range_lo);
            et::parse_u64(need("--range"), &opt.range_hi);
        } else if (a == "--window") { opt.use_window = true; et::parse_u64(need("--window"), &opt.window); }
        else if (a == "--merge") opt.merge_mode = true;
        else if (a == "--help" || a == "-h") { usage(argv[0]); return 0; }
        else if (a.size() > 1 && a[0] == '-') { std::fprintf(stderr, "unknown option %s\n", a.c_str()); return 2; }
        else if (a == "-") opt.inputs.push_back(a);
        else opt.inputs.push_back(a);
    }
    if (opt.inputs.empty()) opt.inputs.push_back("-");

    // Pre-scan directive lines (#columns, #segment) from seekable inputs so
    // the Engine's schema and segments are known before any row is fed.
    std::vector<Range> directive_segments;
    std::vector<std::string> directive_columns;
    if (opt.inputs.size() == 1 && opt.inputs[0] != "-") {
        std::ifstream probe(opt.inputs[0]);
        if (probe) scan_directives(probe, &directive_columns, &directive_segments);
    }
    if (opt.columns.empty()) opt.columns = directive_columns;

    std::vector<ColumnSpec> specs;
    for (auto& c : opt.columns) specs.push_back(ColumnSpec{c});
    ParseOptions popt;
    popt.no_weight = opt.no_weight;
    popt.columns = opt.columns.size();

    Engine engine(specs);
    if (opt.use_split) {
        // If a range is also requested, the split is intersected with it so
        // the two segments partition exactly the reported range.
        Range before; before.has_hi = true; before.hi = opt.split;
        Range after; after.has_lo = true; after.lo = opt.split;
        if (opt.use_range) {
            before.has_lo = true; before.lo = opt.range_lo;
            if (before.hi > opt.range_hi) before.hi = opt.range_hi;
            after.has_hi = true; after.hi = opt.range_hi;
            if (after.lo < opt.range_lo) after.lo = opt.range_lo;
        }
        engine.add_segment("before", before);
        engine.add_segment("after", after);
    }
    for (auto& r : directive_segments) engine.add_segment("segment", r);
    // --range is routed into its own exact accumulator so the report is
    // confined to [lo,hi) without retaining rows.
    if (opt.use_range) {
        Range rr; rr.has_lo = true; rr.lo = opt.range_lo;
        rr.has_hi = true; rr.hi = opt.range_hi;
        engine.add_segment("range", rr, /*internal=*/true);
    }
    InputStats stats;
    std::vector<Record> rows; // only kept for --window

    if (opt.merge_mode && !opt.use_window) {
        // One independent Engine per input, then exact Engine::merge.
        std::vector<Engine> parts;
        for (const auto& path : opt.inputs) {
            Engine part(specs);
            if (opt.use_split) {
                Range b; b.has_hi = true; b.hi = opt.split;
                Range af; af.has_lo = true; af.lo = opt.split;
                if (opt.use_range) {
                    b.has_lo = true; b.lo = opt.range_lo;
                    if (b.hi > opt.range_hi) b.hi = opt.range_hi;
                    af.has_hi = true; af.hi = opt.range_hi;
                    if (af.lo < opt.range_lo) af.lo = opt.range_lo;
                }
                part.add_segment("before", b);
                part.add_segment("after", af);
            }
            InputStats ps;
            if (path == "-") load_stream(std::cin, popt, part, &ps, nullptr);
            else {
                std::ifstream f(path);
                if (!f) { std::fprintf(stderr, "cannot open %s\n", path.c_str()); return 2; }
                load_stream(f, popt, part, &ps, nullptr);
            }
            stats.records += ps.records; stats.rejected += ps.rejected;
            stats.parse_errors += ps.parse_errors;
            if (stats.first_error.empty()) stats.first_error = ps.first_error;
            stats.lines_read += ps.lines_read;
            parts.push_back(std::move(part));
        }
        for (auto& p : parts) engine.merge(p);
        Range range2;
        if (opt.use_range) { range2.has_lo = true; range2.lo = opt.range_lo;
                             range2.has_hi = true; range2.hi = opt.range_hi; }
        Report repm = engine.report(range2, opt.origin);
        if (opt.json) render_json(std::cout, repm);
        else render_text(std::cout, repm, stats, opt.verbose);
        return 0;
    }

    for (const auto& path : opt.inputs) {
        if (path == "-") {
            load_stream(std::cin, popt, engine, &stats, opt.use_window ? &rows : nullptr);
        } else {
            std::ifstream f(path);
            if (!f) { std::fprintf(stderr, "cannot open %s\n", path.c_str()); return 2; }
            load_stream(f, popt, engine, &stats, opt.use_window ? &rows : nullptr);
        }
    }

    if (opt.use_window) {
        std::sort(rows.begin(), rows.end(),
                  [](const Record& a, const Record& b) { return a.t < b.t; });
        rolling_windows(rows, opt.window, specs, opt.origin, [&](std::uint64_t lo, const Report& rep) {
            if (opt.json) render_json(std::cout, rep);
            else {
                std::cout << "# window starts " << lo << "\n";
                render_text(std::cout, rep, stats, opt.verbose);
            }
        });
        return 0;
    }

    Range range;
    if (opt.use_range) { range.has_lo = true; range.lo = opt.range_lo; range.has_hi = true; range.hi = opt.range_hi; }
    Report rep = engine.report(range, opt.origin);
    if (opt.json) render_json(std::cout, rep);
    else render_text(std::cout, rep, stats, opt.verbose);
    return 0;
}
