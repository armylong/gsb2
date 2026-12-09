// Native unit tests for the algorithmic core, independent of CPython.
// Build:  clang++ -O2 -std=c++17 -I fastsearch tests/native_core_test.cpp -o /tmp/native_core_test
#include <cassert>
#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>

#include "fastsearch_engine.hpp"

using namespace fastsearch;

static int failures = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        if (!(cond)) {                                                  \
            printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);     \
            ++failures;                                                 \
        }                                                               \
    } while (0)

static QueryNode term(const std::string& w) {
    QueryNode n;
    n.kind = NodeKind::TERM;
    n.words = {w};
    return n;
}

static QueryNode phrase(std::vector<std::string> words) {
    QueryNode n;
    n.kind = NodeKind::PHRASE;
    n.words = std::move(words);
    return n;
}

static QueryNode op(NodeKind kind, std::vector<QueryNode> kids) {
    QueryNode n;
    n.kind = kind;
    n.children = std::move(kids);
    return n;
}

static std::vector<DocId> ids(const std::vector<Engine::Hit>& hits) {
    std::vector<DocId> out;
    for (auto h : hits) out.push_back(h.docid);
    return out;
}

int main() {
    Engine eng;
    std::vector<std::vector<std::string>> docs = {
        {"alpha", "beta", "gamma", "alpha"},
        {"beta", "gamma", "delta"},
        {"alpha", "alpha", "beta"},
        {"gamma", "delta", "epsilon", "alpha", "beta"},
        {},
        {"beta"},
    };
    for (uint32_t i = 0; i < docs.size(); ++i) eng.add_doc(i, docs[i]);
    eng.freeze();
    CHECK(eng.doc_count() == 6);

    // Term postings.
    CHECK(ids(eng.search(term("alpha"), 10)) == std::vector<DocId>({2, 0, 3}));
    // Missing term -> empty.
    CHECK(eng.search(term("nope"), 10).empty());
    // Phrase adjacency, including a repeated word.
    CHECK(ids(eng.search(phrase({"alpha", "beta"}), 10)) ==
          std::vector<DocId>({2, 0, 3}));
    CHECK(ids(eng.search(phrase({"alpha", "alpha"}), 10)) ==
          std::vector<DocId>({2}));
    // AND / OR. Compare as id sets because output is BM25-ranked, not id-sorted.
    CHECK(ids(eng.search(op(NodeKind::AND, {term("alpha"), term("gamma")}), 10))
          == std::vector<DocId>({0, 3}));
    {
        auto got = ids(eng.search(
            op(NodeKind::OR, {term("delta"), term("epsilon")}), 10));
        std::sort(got.begin(), got.end());
        CHECK(got == std::vector<DocId>({1, 3}));
    }
    // NOT complement over the whole corpus (pure exclusion).
    CHECK(ids(eng.search(op(NodeKind::NOT, {term("alpha")}), 10)) ==
          std::vector<DocId>({1, 4, 5}));
    // Double negation cancels.
    CHECK(ids(eng.search(op(NodeKind::NOT,
                            {op(NodeKind::NOT, {term("alpha")})}), 10)) ==
          std::vector<DocId>({2, 0, 3}));
    // NOT over OR matches reference polarity semantics.
    CHECK(ids(eng.search(
                  op(NodeKind::NOT,
                     {op(NodeKind::OR, {term("alpha"), term("gamma")})}), 10))
          == std::vector<DocId>({1, 2, 4, 5}));

    // Determinism: identical repeated searches.
    auto first = ids(eng.search(term("beta"), 10));
    for (int i = 0; i < 100; ++i) {
        CHECK(ids(eng.search(term("beta"), 10)) == first);
    }

    // Empty index safety.
    Engine empty;
    empty.freeze();
    CHECK(empty.search(term("x"), 10).empty());
    CHECK(empty.search(op(NodeKind::NOT, {term("x")}), 10).empty());

    // Reset / rebuild safety.
    eng.reset();
    CHECK(eng.doc_count() == 0);
    CHECK(eng.search(term("alpha"), 10).empty());
    for (uint32_t i = 0; i < docs.size(); ++i) eng.add_doc(i, docs[i]);
    eng.freeze();
    CHECK(ids(eng.search(term("alpha"), 10)) ==
          std::vector<DocId>({2, 0, 3}));

    if (failures == 0) {
        printf("native core tests: ALL PASSED\n");
        return 0;
    }
    printf("native core tests: %d FAILURE(S)\n", failures);
    return 1;
}
