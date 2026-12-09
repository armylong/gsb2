// Minimal CSV / whitespace matrix I/O (header-only, standard C++17).
//
// Accepted delimiters: comma, semicolon, tab, and runs of whitespace.
// A leading header row whose first field is not parseable as a number is
// skipped automatically.  Rows may have trailing empty fields.
#pragma once

#include <cmath>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "gmm_hmm/matrix.hpp"

namespace gmh {

namespace detail {

inline bool parseDouble(const std::string& token, double& out) {
    if (token.empty()) return false;
    try {
        std::size_t used = 0;
        out = std::stod(token, &used);
        // Reject trailing junk such as "1.2abc".
        while (used < token.size() &&
               (token[used] == ' ' || token[used] == '\r' || token[used] == '\n' ||
                token[used] == '\t')) {
            ++used;
        }
        return used == token.size() && std::isfinite(out);
    } catch (...) {
        return false;
    }
}

inline std::vector<std::string> splitRow(const std::string& line) {
    std::vector<std::string> fields;
    std::string cur;
    for (char ch : line) {
        if (ch == ',' || ch == ';' || ch == '\t' || ch == ' ') {
            if (!cur.empty()) {
                fields.push_back(cur);
                cur.clear();
            }
            // Consecutive whitespace delimiters collapse; commas are treated
            // as separators too (empty fields at line ends are irrelevant for
            // numeric matrices).
        } else if (ch == '\r' || ch == '\n') {
            // skip
        } else {
            cur.push_back(ch);
        }
    }
    if (!cur.empty()) fields.push_back(cur);
    return fields;
}

}  // namespace detail

// Read a numeric matrix from a file.  Throws std::runtime_error on I/O or
// inconsistent / non-numeric content (apart from an optional text header).
inline Matrix readCsvMatrix(const std::string& path) {
    std::ifstream in(path);
    if (!in) throw std::runtime_error("readCsvMatrix: cannot open " + path);

    std::vector<std::vector<double>> rows;
    std::string line;
    bool header_checked = false;
    while (std::getline(in, line)) {
        if (line.empty()) continue;
        std::vector<std::string> tokens = detail::splitRow(line);
        if (tokens.empty()) continue;

        std::vector<double> values;
        values.reserve(tokens.size());
        bool all_numeric = true;
        for (const std::string& tok : tokens) {
            double v = 0.0;
            if (!detail::parseDouble(tok, v)) {
                all_numeric = false;
                break;
            }
            values.push_back(v);
        }

        if (!all_numeric) {
            // First non-numeric row is assumed to be a header.  Any later
            // non-numeric row is a hard error.
            if (!header_checked && rows.empty()) {
                header_checked = true;
                continue;
            }
            throw std::runtime_error("readCsvMatrix: non-numeric row in " + path);
        }
        header_checked = true;
        rows.push_back(std::move(values));
    }

    if (rows.empty()) throw std::runtime_error("readCsvMatrix: no numeric rows in " + path);
    const int d = static_cast<int>(rows[0].size());
    for (const auto& r : rows) {
        if (static_cast<int>(r.size()) != d) {
            throw std::runtime_error("readCsvMatrix: inconsistent column count in " + path);
        }
    }
    Matrix X(static_cast<int>(rows.size()), d);
    for (int i = 0; i < static_cast<int>(rows.size()); ++i) {
        for (int j = 0; j < d; ++j) X(i, j) = rows[i][static_cast<std::size_t>(j)];
    }
    return X;
}

// Write a matrix as comma-separated values with full precision.
inline void writeCsvMatrix(const std::string& path, const Matrix& X) {
    std::ofstream out(path);
    if (!out) throw std::runtime_error("writeCsvMatrix: cannot open " + path);
    out.setf(std::ios::scientific);
    out.precision(17);
    for (int i = 0; i < X.rows(); ++i) {
        for (int j = 0; j < X.cols(); ++j) {
            if (j > 0) out << ',';
            out << X(i, j);
        }
        out << '\n';
    }
}

}  // namespace gmh
