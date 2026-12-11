// et/io.hpp — input parsing and report rendering (text and JSON).
//
// Input format (whitespace separated, one record per line, '#' comments):
//     t  y  [w]  [col0 col1 ...]
//   t : unsigned integer timestamp (any monotone clock; seconds convention)
//   y : double, or `-` / `nan` / `missing` / `NA` for MISSING
//   w : non-negative weight (default 1)
// Special directive lines (before data):
//     #columns name,name,...    declare auxiliary column names
//     #segment  lo hi           request a before/after segment [lo,hi)
//
// Loading is a single implementation shared by the CLI and tests, so the
// documented format and the accepted format cannot drift apart.
#pragma once

#include "et/engine.hpp"
#include "et/types.hpp"

#include <cstdint>
#include <istream>
#include <ostream>
#include <string>
#include <vector>

namespace et {

struct InputStats {
    std::uint64_t lines_read = 0;
    std::uint64_t records = 0;
    std::uint64_t rejected = 0;
    std::uint64_t blank_or_comment = 0;
    std::uint64_t parse_errors = 0;
    std::string first_error;
};

struct ParseOptions {
    bool no_weight = false;    // third token is a column, not a weight
    std::size_t columns = 0;   // declared column arity (0 = unknown)
};

// Feed every record in `in` to `engine` (streaming; no per-row buffering).
// If `out_rows` is non-null, every accepted row is also appended (used for
// rolling windows, which need the rows).  Returns the number of accepted rows.
std::uint64_t load_stream(std::istream& in, const ParseOptions& opt, Engine& engine,
                          InputStats* stats, std::vector<Record>* out_rows = nullptr);

// Extract `#columns` / `#segment` directives from the head of a seekable
// stream and rewind it.  Returns false if the stream is not seekable.
bool scan_directives(std::istream& in, std::vector<std::string>* column_names,
                     std::vector<Range>* segments);

// Render.
void render_text(std::ostream& os, const Report& rep, const InputStats& stats,
                 bool verbose);
void render_json(std::ostream& os, const Report& rep);

// Token parsing helpers (shared with tests).
bool is_nan_token(const std::string& s);
bool parse_u64(const std::string& s, std::uint64_t* v);
bool parse_double(const std::string& s, double* v);

// Human-readable status strings.
const char* trend_status_name(TrendStatus s) noexcept;
const char* column_status_name(ColumnStatus s) noexcept;

} // namespace et
