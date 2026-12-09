// fastsearch_engine.hpp
//
// High-performance boolean + phrase + BM25 retrieval engine.
//
// Design goals:
//   * compact, cache-friendly inverted index stored in flat arrays (no
//     per-posting C++ objects, so the resident footprint stays small on
//     100k-document / tens-of-millions-of-token corpora);
//   * all boolean set algebra, phrase matching and BM25 scoring run in
//     native code over sorted integer postings;
//   * deterministic ranking identical to the pure-Python reference:
//     higher score first, ties broken by ascending docid.
//
// This header is deliberately independent of CPython so the algorithmic
// core can be unit-tested without the interpreter.

#ifndef FASTSEARCH_ENGINE_HPP
#define FASTSEARCH_ENGINE_HPP

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

namespace fastsearch {

constexpr double DEFAULT_K1 = 1.2;
constexpr double DEFAULT_B = 0.75;

// --------------------------------------------------------------------- tokens
// A token is just a string interned into the engine dictionary.
using TermId = uint32_t;
using DocId = uint32_t;

// ------------------------------------------------------------- compact index
// One record per distinct term. All postings live in engine-wide flat
// arrays; the offsets below slice them.
struct TermInfo {
    uint32_t doc_begin = 0;   // first index in doc_ids[] / term_freqs[]
    uint32_t doc_end = 0;     // one past the last index
    uint32_t pos_begin = 0;   // first index in positions[]
    uint32_t pos_end = 0;     // one past the last index
    uint32_t offset_begin = 0; // first index in pos_offsets_; the per-posting
                               // start offsets for this term live at
                               // [offset_begin, offset_begin + (doc_end-doc_begin)]
                               // and the closing terminator is the entry after.
};

// Mutable per-term state used only while documents are streaming in.
struct TermBuilder {
    std::vector<DocId> docs;                 // appended in docid order
    std::vector<uint32_t> freqs;             // parallel to docs
    std::vector<uint32_t> position_offsets;  // one start offset per posting,
                                             // parallel to docs
    std::vector<uint32_t> positions;         // flat per-doc token positions
};

enum class NodeKind : uint8_t { TERM, AND, OR, NOT, PHRASE };

struct QueryNode {
    NodeKind kind = NodeKind::TERM;
    std::vector<std::string> words;  // term/phrase text; empty for boolean ops
    std::vector<QueryNode> children; // and/or/not operands
};

class Engine {
public:
    explicit Engine(double k1 = DEFAULT_K1, double b = DEFAULT_B)
        : k1_(k1), b_(b) {}

    // ------------------------------------------------------------- building
    void add_doc(DocId docid, const std::vector<std::string>& tokens) {
        if (frozen_) {
            // Adding after freeze starts a fresh index (mirrors reset()).
            reset();
        }
        if (docid != static_cast<DocId>(doc_lengths_.size())) {
            throw std::invalid_argument(
                "docid must be sequential starting at 0");
        }
        doc_lengths_.push_back(static_cast<uint32_t>(tokens.size()));
        total_length_ += static_cast<uint64_t>(tokens.size());

        // Reuse a small hash table for local term frequency / first positions.
        local_terms_.clear();
        local_order_.clear();
        for (uint32_t position = 0; position < tokens.size(); ++position) {
            const std::string& tok = tokens[position];
            auto found = term_index_.find(tok);
            TermId tid;
            if (found == term_index_.end()) {
                if (builders_.size() >=
                    std::numeric_limits<TermId>::max()) {
                    throw std::length_error("too many distinct terms");
                }
                tid = static_cast<TermId>(builders_.size());
                term_index_.emplace(tok, tid);
                builders_.emplace_back();
                term_texts_.push_back(tok);
            } else {
                tid = found->second;
            }
            auto local = local_terms_.find(tid);
            if (local == local_terms_.end()) {
                local_terms_.emplace(tid, 1u);
                local_order_.push_back(tid);
            } else {
                ++local->second;
            }
            builders_[tid].positions.push_back(position);
        }
        // One posting entry per distinct term appearing in this document.
        for (TermId tid : local_order_) {
            TermBuilder& tb = builders_[tid];
            uint32_t freq = local_terms_[tid];
            tb.docs.push_back(docid);
            tb.freqs.push_back(freq);
            // Start offset of this document's positions within the term's
            // flat builder array; one entry per posting, parallel to docs.
            tb.position_offsets.push_back(
                static_cast<uint32_t>(tb.positions.size() - freq));
        }
    }

    void freeze() {
        if (frozen_) return;
        const uint32_t term_count =
            static_cast<uint32_t>(builders_.size());

        // Sort terms lexicographically so scoring iteration order matches the
        // Python reference (which iterates sorted(term_strings)).
        order_.resize(term_count);
        for (uint32_t i = 0; i < term_count; ++i) order_[i] = i;
        std::sort(order_.begin(), order_.end(),
                  [&](TermId a, TermId b) {
                      return term_texts_[a] < term_texts_[b];
                  });

        uint32_t total_postings = 0;
        uint64_t total_positions = 0;
        for (const TermBuilder& tb : builders_) {
            total_postings += static_cast<uint32_t>(tb.docs.size());
            total_positions += tb.positions.size();
        }
        if (total_positions >
            std::numeric_limits<uint32_t>::max()) {
            throw std::length_error("position index exceeds 32-bit range");
        }

        terms_.resize(term_count);
        doc_ids_.reserve(total_postings);
        term_freqs_.reserve(total_postings);
        pos_offsets_.reserve(total_postings + term_count);
        positions_.reserve(static_cast<size_t>(total_positions));

        compact_texts_.resize(term_count);
        compact_index_.clear();
        compact_index_.reserve(term_count * 2);

        for (uint32_t slot = 0; slot < term_count; ++slot) {
            TermId tid = order_[slot];
            TermBuilder& tb = builders_[tid];
            TermInfo& info = terms_[slot];

            info.doc_begin = static_cast<uint32_t>(doc_ids_.size());
            doc_ids_.insert(doc_ids_.end(), tb.docs.begin(), tb.docs.end());
            term_freqs_.insert(term_freqs_.end(),
                               tb.freqs.begin(), tb.freqs.end());
            info.doc_end = static_cast<uint32_t>(doc_ids_.size());

            info.pos_begin = static_cast<uint32_t>(positions_.size());
            // Builder positions are already document-local token positions
            // (the position recorded while streaming the document). All of a
            // term's per-document slices are concatenated back to back.
            positions_.insert(positions_.end(),
                              tb.positions.begin(), tb.positions.end());
            info.pos_end = static_cast<uint32_t>(positions_.size());

            // Global index into positions[] for every posting's start, one
            // entry per posting and parallel to this term's doc_ids slice.
            // Build-time offsets are builder-local; translate by the term's
            // global base. Spans are closed by the *next* entry, or by
            // pos_end for the term's final posting (handled in
            // position_span via the terminator pushed below).
            info.offset_begin = static_cast<uint32_t>(pos_offsets_.size());
            for (uint32_t off : tb.position_offsets) {
                pos_offsets_.push_back(info.pos_begin + off);
            }
            pos_offsets_.push_back(info.pos_end);

            compact_texts_[slot] = std::move(term_texts_[tid]);
            compact_index_.emplace(compact_texts_[slot], slot);
        }

        // Release all build-time scratch memory.
        std::vector<TermBuilder>().swap(builders_);
        std::vector<std::string>().swap(term_texts_);
        std::unordered_map<std::string, TermId>().swap(term_index_);
        local_terms_.clear();
        local_terms_.rehash(0);
        local_order_.clear();
        local_order_.shrink_to_fit();
        order_.clear();
        order_.shrink_to_fit();

        // Precompute each term's IDF once; queries reuse it directly.
        const double n = static_cast<double>(doc_lengths_.size());
        idf_.resize(terms_.size());
        for (uint32_t slot = 0; slot < terms_.size(); ++slot) {
            double df = static_cast<double>(
                terms_[slot].doc_end - terms_[slot].doc_begin);
            idf_[slot] = std::log(1.0 + (n - df + 0.5) / (df + 0.5));
        }

        frozen_ = true;
        prepare_query_buffers();
    }

    void reset() {
        frozen_ = false;
        std::vector<TermBuilder>().swap(builders_);
        std::vector<std::string>().swap(term_texts_);
        std::unordered_map<std::string, TermId>().swap(term_index_);
        std::vector<TermInfo>().swap(terms_);
        std::vector<std::string>().swap(compact_texts_);
        std::unordered_map<std::string, TermId>().swap(compact_index_);
        std::vector<uint32_t>().swap(doc_ids_);
        std::vector<uint32_t>().swap(term_freqs_);
        std::vector<uint32_t>().swap(pos_offsets_);
        std::vector<uint32_t>().swap(positions_);
        std::vector<uint32_t>().swap(doc_lengths_);
        std::vector<uint8_t>().swap(member_);
        std::vector<double>().swap(scores_);
        std::vector<DocId>().swap(candidate_);
        std::vector<double>().swap(idf_);
        std::vector<uint64_t>().swap(bits_a_);
        bits_words_ = 0;
        total_length_ = 0;
        local_terms_.clear();
    }

    // ----------------------------------------------------------------- stats
    uint32_t doc_count() const {
        return static_cast<uint32_t>(doc_lengths_.size());
    }
    uint32_t term_count() const {
        return static_cast<uint32_t>(terms_.size());
    }
    bool is_frozen() const { return frozen_; }

    size_t index_bytes() const {
        size_t total = 0;
        total += terms_.capacity() * sizeof(TermInfo);
        total += doc_ids_.capacity() * sizeof(uint32_t);
        total += term_freqs_.capacity() * sizeof(uint32_t);
        total += pos_offsets_.capacity() * sizeof(uint32_t);
        total += positions_.capacity() * sizeof(uint32_t);
        total += doc_lengths_.capacity() * sizeof(uint32_t);
        total += member_.capacity() * sizeof(uint8_t);
        total += scores_.capacity() * sizeof(double);
        total += candidate_.capacity() * sizeof(DocId);
        total += bits_a_.capacity() * sizeof(uint64_t);
        for (const auto& text : compact_texts_) {
            total += text.capacity() + sizeof(std::string);
        }
        total += compact_texts_.capacity() * sizeof(std::string);
        // Approximate hash table bucket/entry overhead (~24 bytes/entry).
        total += compact_index_.size() * 24;
        if (!frozen_) {
            for (const TermBuilder& tb : builders_) {
                total += tb.docs.capacity() * sizeof(DocId);
                total += tb.freqs.capacity() * sizeof(uint32_t);
                total += tb.position_offsets.capacity() * sizeof(uint32_t);
                total += tb.positions.capacity() * sizeof(uint32_t);
            }
            total += builders_.capacity() * sizeof(TermBuilder);
            for (const auto& text : term_texts_) {
                total += text.capacity() + sizeof(std::string);
            }
        }
        return total;
    }

    // ------------------------------------------------------------- retrieval
    // Result pair (docid, score). Output is already ranked.
    struct Hit {
        DocId docid;
        double score;
    };

    std::vector<Hit> search(const QueryNode& root, uint32_t k) {
        std::vector<Hit> hits;
        if (k == 0 || doc_lengths_.empty()) return hits;
        if (!frozen_) freeze();

        // 1) Boolean candidate set (sorted, unique) via bitset evaluation.
        //    Word-wise AND/OR/NOT avoid materialising large intermediate id
        //    vectors, which is what made pure-exclusion and wide-OR queries
        //    expensive; set bits are then enumerated in ascending docid order.
        eval_bitset(root, false, bits_a_);
        bitset_to_candidates(bits_a_);

        if (candidate_.empty()) return hits;

        const double n = static_cast<double>(doc_lengths_.size());
        const double avgdl =
            static_cast<double>(total_length_) / n;

        // 2) Distinct positive scoring terms, sorted by text.
        collect_positive(root, false, positive_scratch_);
        std::sort(positive_scratch_.begin(), positive_scratch_.end(),
                  [&](TermId a, TermId b) {
                      return compact_texts_[a] < compact_texts_[b];
                  });
        positive_scratch_.erase(
            std::unique(positive_scratch_.begin(), positive_scratch_.end()),
            positive_scratch_.end());

        // 3) Mark candidates in a bitmap, then accumulate BM25 term by term.
        //    Postings are stored in ascending docid order, so each scoring
        //    term is consumed with a single linear merge instead of a binary
        //    search per candidate. This turns the dominant hot-term cost from
        //    O(candidates * terms * log df) into O(sum of touched postings).
        for (DocId docid : candidate_) member_[docid] = 1;

        const double k1_plus_1 = k1_ + 1.0;
        const double inv_avgdl = 1.0 / avgdl;
        for (TermId slot : positive_scratch_) {
            const TermInfo& info = terms_[slot];
            const double idf = idf_[slot];
            for (uint32_t idx = info.doc_begin; idx < info.doc_end; ++idx) {
                DocId docid = doc_ids_[idx];
                if (!member_[docid]) continue;
                double tf = static_cast<double>(term_freqs_[idx]);
                double norm = 1.0 - b_ +
                    b_ * static_cast<double>(doc_lengths_[docid]) * inv_avgdl;
                double denom = tf + k1_ * norm;
                scores_[docid] += idf * (tf * k1_plus_1) / denom;
            }
        }
        // Every candidate is ranked, including pure-exclusion matches whose
        // score stays 0. Clear the bitmap here; the score array is reset by
        // walking candidate_ directly below, avoiding a 100k-element copy.
        for (DocId docid : candidate_) member_[docid] = 0;

        // Fast path: no positive scoring term (pure-exclusion / complement
        // queries). All candidates tie at score 0 and candidate_ is already
        // sorted by docid, so the top-k are simply the first k documents.
        if (positive_scratch_.empty()) {
            uint32_t take = std::min<uint32_t>(
                static_cast<uint32_t>(candidate_.size()), k);
            hits.reserve(take);
            for (uint32_t i = 0; i < take; ++i) {
                hits.push_back(Hit{candidate_[i], 0.0});
            }
            candidate_.clear();
            return hits;
        }

        // 4) Top-k with a heap whose root is the *worst* kept hit.
        //    Ranking is (-score, docid) ascending: a hit is better when it
        //    has a higher score, or an equal score with a smaller docid.
        struct HeapItem {
            double score;
            DocId docid;
        };
        auto better = [](const HeapItem& x, const HeapItem& y) {
            if (x.score != y.score) return x.score > y.score;
            return x.docid < y.docid;
        };
        const uint32_t heap_cap =
            std::min<uint32_t>(k, static_cast<uint32_t>(candidate_.size()));
        std::vector<HeapItem> heap;
        heap.reserve(heap_cap + 1);
        // Fill the heap once, then heapify in a single linear pass instead
        // of paying push_heap (log k) for every one of the 100k candidates.
        for (uint32_t i = 0; i < heap_cap; ++i) {
            DocId docid = candidate_[i];
            heap.push_back(HeapItem{scores_[docid], docid});
        }
        std::make_heap(heap.begin(), heap.end(), better);
        for (uint32_t i = heap_cap; i < candidate_.size(); ++i) {
            DocId docid = candidate_[i];
            HeapItem item{scores_[docid], docid};
            if (better(item, heap.front())) {
                // New item beats the current worst -> evict the worst.
                std::pop_heap(heap.begin(), heap.end(), better);
                heap.back() = item;
                std::push_heap(heap.begin(), heap.end(), better);
            }
        }
        std::sort(heap.begin(), heap.end(), better);

        hits.reserve(heap.size());
        for (const HeapItem& item : heap) {
            hits.push_back(Hit{item.docid, item.score});
        }

        // Reset touched score slots for the next query by walking the
        // candidate list directly (no separate touched_ copy needed).
        for (DocId docid : candidate_) scores_[docid] = 0.0;
        candidate_.clear();
        positive_scratch_.clear();
        return hits;
    }

    // Dictionary lookup used by the binding layer.
    bool lookup_term(const std::string& text, TermId& slot_out) const {
        auto it = compact_index_.find(text);
        if (it == compact_index_.end()) return false;
        slot_out = it->second;
        return true;
    }

private:
    // -------------------------------------------------------- binary search
    static uint32_t lower_bound_u32(const uint32_t* base, uint32_t span,
                                    uint32_t target) {
        uint32_t lo = 0, hi = span;
        while (lo < hi) {
            uint32_t mid = lo + (hi - lo) / 2;
            if (base[mid] < target) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    static bool binary_search_u32(const uint32_t* base, uint32_t span,
                                  uint32_t target) {
        uint32_t lo = 0, hi = span;
        while (lo < hi) {
            uint32_t mid = lo + (hi - lo) / 2;
            uint32_t value = base[mid];
            if (value == target) return true;
            if (value < target) lo = mid + 1;
            else hi = mid;
        }
        return false;
    }

    void prepare_query_buffers() {
        uint32_t n = doc_lengths_.size();
        member_.assign(n, 0);
        scores_.assign(n, 0.0);
        candidate_.clear();
        bits_words_ = (n + 63u) / 64u;
        bits_a_.assign(bits_words_, 0);
    }

    // ------------------------------------------------- bitset boolean plan
    // Evaluate the query into a freshly cleared bitset `dst`. Semantics mirror
    // the reference exactly: polarity is forwarded through AND/OR (which keep
    // their operator) and flipped by NOT; leaves set or clear their bits.
    void eval_bitset(const QueryNode& node, bool negated,
                     std::vector<uint64_t>& dst) {
        std::fill(dst.begin(), dst.end(), 0);
        switch (node.kind) {
            case NodeKind::TERM:
                fill_term_bits(node.words[0], negated, dst);
                return;
            case NodeKind::PHRASE: {
                std::vector<DocId> matched;
                evaluate_phrase(node, matched);
                if (negated) {
                    fill_all_bits(dst);
                    for (DocId d : matched) dst[d >> 6] &= ~(1ULL << (d & 63));
                } else {
                    for (DocId d : matched) dst[d >> 6] |= 1ULL << (d & 63);
                }
                return;
            }
            case NodeKind::NOT:
                eval_bitset(node.children[0], !negated, dst);
                return;
            case NodeKind::AND:
                eval_bitset_children(node, negated, dst, true);
                return;
            case NodeKind::OR:
                eval_bitset_children(node, negated, dst, false);
                return;
        }
    }

    void eval_bitset_children(const QueryNode& node, bool negated,
                              std::vector<uint64_t>& dst, bool is_and) {
        std::fill(dst.begin(), dst.end(), 0);
        if (node.children.empty()) return;
        // First child into dst.
        eval_bitset(node.children[0], negated, dst);
        // Each subsequent child needs its own scratch that is safe against
        // deeper recursion, so allocate a local bitset rather than reusing a
        // shared member (nested AND/OR would otherwise clobber each other).
        for (size_t i = 1; i < node.children.size(); ++i) {
            std::vector<uint64_t> child(bits_words_, 0);
            eval_bitset(node.children[i], negated, child);
            if (is_and) {
                for (uint32_t w = 0; w < bits_words_; ++w) dst[w] &= child[w];
            } else {
                for (uint32_t w = 0; w < bits_words_; ++w) dst[w] |= child[w];
            }
        }
    }

    void fill_all_bits(std::vector<uint64_t>& dst) {
        uint32_t n = doc_lengths_.size();
        uint32_t full = n >> 6;
        for (uint32_t w = 0; w < full; ++w) dst[w] = ~0ULL;
        if (uint32_t rem = n & 63) dst[full] = (1ULL << rem) - 1;
    }

    void fill_term_bits(const std::string& text, bool negated,
                        std::vector<uint64_t>& dst) {
        if (negated) fill_all_bits(dst);
        auto it = compact_index_.find(text);
        if (it == compact_index_.end()) return;
        const TermInfo& info = terms_[it->second];
        if (negated) {
            for (uint32_t idx = info.doc_begin; idx < info.doc_end; ++idx) {
                DocId d = doc_ids_[idx];
                dst[d >> 6] &= ~(1ULL << (d & 63));
            }
        } else {
            for (uint32_t idx = info.doc_begin; idx < info.doc_end; ++idx) {
                DocId d = doc_ids_[idx];
                dst[d >> 6] |= 1ULL << (d & 63);
            }
        }
    }

    // Enumerate set bits in ascending docid order into candidate_.
    void bitset_to_candidates(const std::vector<uint64_t>& bits) {
        candidate_.clear();
        uint32_t n = doc_lengths_.size();
        uint32_t full = n >> 6;
        for (uint32_t w = 0; w < full; ++w) {
            uint64_t word = bits[w];
            while (word) {
                uint32_t bit = static_cast<uint32_t>(__builtin_ctzll(word));
                candidate_.push_back((w << 6) + bit);
                word &= word - 1;
            }
        }
        if (uint32_t rem = n & 63) {
            uint64_t word = bits[full] & ((1ULL << rem) - 1);
            while (word) {
                uint32_t bit = static_cast<uint32_t>(__builtin_ctzll(word));
                candidate_.push_back((full << 6) + bit);
                word &= word - 1;
            }
        }
    }

    // ------------------------------------------------- boolean set algebra
    // Sorted-vector merge primitives. Results are sorted and de-duplicated.
    static void intersect_sorted(const std::vector<DocId>& a,
                                 const std::vector<DocId>& b,
                                 std::vector<DocId>& out) {
        out.clear();
        out.reserve(std::min(a.size(), b.size()));
        size_t i = 0, j = 0;
        while (i < a.size() && j < b.size()) {
            if (a[i] == b[j]) {
                out.push_back(a[i]);
                ++i;
                ++j;
            } else if (a[i] < b[j]) {
                ++i;
            } else {
                ++j;
            }
        }
    }

    // -------------------------------------------------------------- matching
    void evaluate_term_postings(const std::string& text,
                                std::vector<DocId>& out) {
        out.clear();
        auto it = compact_index_.find(text);
        if (it == compact_index_.end()) return;
        const TermInfo& info = terms_[it->second];
        out.assign(doc_ids_.begin() + info.doc_begin,
                   doc_ids_.begin() + info.doc_end);
    }

    // Linear position lookup. ``cursor`` is a posting index advanced
    // monotonically as callers walk documents in ascending order,
    // turning the per-document binary search into an O(1) amortised step.
    // Returns nullptr (and leaves the cursor untouched) when the term is
    // absent from the document.
    const uint32_t* position_span_cursor(TermId slot, DocId docid,
                                         uint32_t& cursor,
                                         uint32_t& length_out) const {
        const TermInfo& info = terms_[slot];
        const DocId* dbase = doc_ids_.data() + info.doc_begin;
        uint32_t span = info.doc_end - info.doc_begin;
        while (cursor < span && dbase[cursor] < docid) ++cursor;
        if (cursor >= span || dbase[cursor] != docid) {
            length_out = 0;
            return nullptr;
        }
        uint32_t start = pos_offsets_[info.offset_begin + cursor];
        uint32_t end = pos_offsets_[info.offset_begin + cursor + 1];
        length_out = end - start;
        return positions_.data() + start;
    }

    void evaluate_phrase(const QueryNode& node,
                         std::vector<DocId>& out) {
        out.clear();
        const auto& words = node.words;
        if (words.empty()) return;
        if (words.size() == 1) {
            evaluate_term_postings(words[0], out);
            return;
        }

        // Resolve every phrase term; a missing term means no matches.
        std::vector<TermId> slots;
        slots.reserve(words.size());
        for (const std::string& word : words) {
            auto it = compact_index_.find(word);
            if (it == compact_index_.end()) return;
            slots.push_back(it->second);
        }
        // Anchor on the rarest term to minimise candidate documents.
        size_t anchor = 0;
        uint32_t anchor_df = std::numeric_limits<uint32_t>::max();
        for (size_t i = 0; i < slots.size(); ++i) {
            uint32_t df = terms_[slots[i]].doc_end -
                          terms_[slots[i]].doc_begin;
            if (df < anchor_df) {
                anchor_df = df;
                anchor = i;
            }
        }

        // Intersect the document sets of every phrase word first, starting
        // from the rarest word so the working set collapses immediately
        // (most phrases contain a term present in only a handful of docs).
        // The cheap sorted merges then leave only documents that contain
        // every word, which are the only ones worth positional checking.
        std::vector<DocId> candidates;
        {
            const TermInfo& seed = terms_[slots[anchor]];
            candidates.assign(doc_ids_.begin() + seed.doc_begin,
                              doc_ids_.begin() + seed.doc_end);
            std::vector<DocId> merged;
            for (size_t jj = 0; jj < slots.size(); ++jj) {
                if (jj == anchor) continue;
                const TermInfo& ti = terms_[slots[jj]];
                std::vector<DocId> other(
                    doc_ids_.begin() + ti.doc_begin,
                    doc_ids_.begin() + ti.doc_end);
                intersect_sorted(candidates, other, merged);
                candidates.swap(merged);
            }
        }

        // Reusable per-document position spans (one per phrase word). They
        // are fetched once per candidate document with monotonically
        // advancing cursors, so positional lookup is O(1) amortised rather
        // than a binary search per document.
        std::vector<const uint32_t*> span_ptr(slots.size(), nullptr);
        std::vector<uint32_t> span_len(slots.size(), 0);
        std::vector<uint32_t> cursors(slots.size(), 0);

        for (DocId docid : candidates) {
            bool have_all = true;
            for (size_t j = 0; j < slots.size(); ++j) {
                span_ptr[j] = position_span_cursor(
                    slots[j], docid, cursors[j], span_len[j]);
                if (span_ptr[j] == nullptr) {
                    have_all = false;
                    break;
                }
            }
            if (!have_all) continue;

            // For every anchor occurrence, the required start is fixed;
            // verify each other word holds the expected adjacent position
            // via a binary search inside its (small, per-document) span.
            const uint32_t* anchor_positions = span_ptr[anchor];
            uint32_t anchor_pos_len = span_len[anchor];
            bool matched = false;
            for (uint32_t ai = 0; ai < anchor_pos_len && !matched; ++ai) {
                uint32_t anchor_pos = anchor_positions[ai];
                if (anchor_pos < anchor) continue;
                uint32_t start =
                    anchor_pos - static_cast<uint32_t>(anchor);
                bool ok = true;
                for (size_t j = 0; j < slots.size(); ++j) {
                    if (j == anchor) continue;
                    uint32_t expected =
                        start + static_cast<uint32_t>(j);
                    if (!binary_search_u32(span_ptr[j], span_len[j],
                                           expected)) {
                        ok = false;
                        break;
                    }
                }
                if (ok) matched = true;
            }
            if (matched) out.push_back(docid);
        }
        // Anchor postings are visited in docid order -> out already sorted.
    }

    // -------------------------------------------------------------- scoring
    void collect_positive(const QueryNode& node, bool negated,
                          std::vector<TermId>& out) const {
        switch (node.kind) {
            case NodeKind::TERM:
                if (!negated) {
                    auto it = compact_index_.find(node.words[0]);
                    if (it != compact_index_.end()) out.push_back(it->second);
                }
                return;
            case NodeKind::PHRASE:
                if (!negated) {
                    for (const std::string& word : node.words) {
                        auto it = compact_index_.find(word);
                        if (it != compact_index_.end())
                            out.push_back(it->second);
                    }
                }
                return;
            case NodeKind::NOT:
                collect_positive(node.children[0], !negated, out);
                return;
            case NodeKind::AND:
            case NodeKind::OR:
                for (const QueryNode& child : node.children) {
                    collect_positive(child, negated, out);
                }
                return;
        }
    }

    // ---------------------------------------------------------------- state
    double k1_;
    double b_;
    bool frozen_ = false;
    uint64_t total_length_ = 0;

    // Build-time structures.
    std::vector<TermBuilder> builders_;
    std::vector<std::string> term_texts_;
    std::unordered_map<std::string, TermId> term_index_;
    std::unordered_map<TermId, uint32_t> local_terms_;
    std::vector<TermId> local_order_;
    std::vector<TermId> order_;

    // Compact, query-time structures.
    std::vector<TermInfo> terms_;
    std::vector<double> idf_;
    std::vector<std::string> compact_texts_;
    std::unordered_map<std::string, TermId> compact_index_;
    std::vector<uint32_t> doc_ids_;
    std::vector<uint32_t> term_freqs_;
    std::vector<uint32_t> pos_offsets_;
    std::vector<uint32_t> positions_;
    std::vector<uint32_t> doc_lengths_;

    // Reusable per-engine query scratch.
    std::vector<uint8_t> member_;
    std::vector<double> scores_;
    std::vector<DocId> candidate_;
    std::vector<TermId> positive_scratch_;

    // Bitset scratch for boolean evaluation. One bit per document; a set bit
    // marks a matching document. Complement is a word-wise NOT, so pure-
    // exclusion queries never materialise a 100k-element id vector.
    std::vector<uint64_t> bits_a_;
    uint32_t bits_words_ = 0;
};

}  // namespace fastsearch

#endif  // FASTSEARCH_ENGINE_HPP
