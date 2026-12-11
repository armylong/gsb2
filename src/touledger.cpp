#include "touledger.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <new>
#include <unordered_map>
#include <utility>
#include <vector>

namespace {

constexpr int64_t kDay = 86400;
constexpr uint32_t kMaxSessions = 1u << 23; // 8.39M live sessions
constexpr int64_t kCentAu = 1000000;        // one cent expressed in au

inline int64_t floor_div(int64_t a, int64_t b) {
    int64_t q = a / b;
    if ((a % b != 0) && ((a < 0) != (b < 0))) --q;
    return q;
}

inline uint64_t mix64(uint64_t x) {
    x += 0x9E3779B97F4A7C15ULL;
    x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ULL;
    x = (x ^ (x >> 27)) * 0x94D049BB133111EBULL;
    return x ^ (x >> 31);
}

// One allocated slice: a maximal run of seconds inside a single local day and
// a single tariff segment.  Slices carry energy only; money is rounded once per
// (day, class, segment) cell, which keeps cents additive across any partition
// of the day range while keeping the rounding residual to well under a cent per
// cell.
struct Slice {
    int64_t day;
    int32_t seg;
    int32_t _pad;
    int64_t energy;
    int64_t seconds;
};

struct Cell {
    int64_t energy = 0;
    int64_t sessions = 0; // a session contributes at most one slice per cell
};

struct Key {
    int64_t day;
    int32_t cls;
    int32_t seg;
    bool operator==(const Key &o) const {
        return day == o.day && cls == o.cls && seg == o.seg;
    }
};

inline bool key_less(const Key &a, const Key &b) {
    if (a.day != b.day) return a.day < b.day;
    if (a.cls != b.cls) return a.cls < b.cls;
    return a.seg < b.seg;
}

struct KeyHash {
    size_t operator()(const Key &k) const {
        uint64_t h = mix64(static_cast<uint64_t>(k.day));
        h ^= mix64(static_cast<uint64_t>(static_cast<uint32_t>(k.cls)) +
                   0x9E3779B97F4A7C15ULL);
        h ^= mix64(static_cast<uint64_t>(static_cast<uint32_t>(k.seg)) +
                   0xC2B2AE3D27D4EB4FULL);
        return static_cast<size_t>(mix64(h));
    }
};

// Corrections replay in this order onto the captured baseline.
struct Amend {
    int64_t at;
    int64_t seq;
    int64_t start;
    int64_t end;
    int64_t energy;
    uint8_t has;
};

int cmp_amend(const Amend &a, const Amend &b) {
    if (a.at != b.at) return a.at < b.at ? -1 : 1;
    if (a.seq != b.seq) return a.seq < b.seq ? -1 : 1;
    if (a.has != b.has) return a.has < b.has ? -1 : 1;
    if (a.start != b.start) return a.start < b.start ? -1 : 1;
    if (a.end != b.end) return a.end < b.end ? -1 : 1;
    if (a.energy != b.energy) return a.energy < b.energy ? -1 : 1;
    return 0;
}

struct AmendState {
    int64_t base_start = 0;
    int64_t base_end = 0;
    int64_t base_energy = 0;
    std::vector<Amend> list; // sorted by cmp_amend
};

// Open-addressing id -> session index map.  Slots store (index + 1); the key
// lives in the session table, so the table costs four bytes per slot.  Sessions
// are never removed, so there are no tombstones.
class IdMap {
  public:
    static constexpr uint32_t kNil = 0xFFFFFFFFu;

    void reserve(size_t n, const std::vector<int64_t> &keys) {
        size_t cap = 1024;
        while (cap * 10 < (n + 1) * 14) cap <<= 1;
        if (cap > slots_.size()) rehash(cap, &keys);
    }

    uint32_t find(const std::vector<int64_t> &keys, int64_t id) const {
        if (slots_.empty()) return kNil;
        const size_t mask = slots_.size() - 1;
        size_t i = static_cast<size_t>(mix64(static_cast<uint64_t>(id))) & mask;
        for (;;) {
            const uint32_t v = slots_[i];
            if (v == 0) return kNil;
            if (keys[v - 1] == id) return v - 1;
            i = (i + 1) & mask;
        }
    }

    void insert(const std::vector<int64_t> &keys, int64_t id, uint32_t idx) {
        if ((count_ + 1) * 10 >= slots_.size() * 7)
            rehash(slots_.empty() ? 2048 : slots_.size() * 2, &keys);
        const size_t mask = slots_.size() - 1;
        size_t i = static_cast<size_t>(mix64(static_cast<uint64_t>(id))) & mask;
        while (slots_[i] != 0) i = (i + 1) & mask;
        slots_[i] = idx + 1;
        ++count_;
    }

    size_t size() const { return count_; }

  private:
    void rehash(size_t cap, const std::vector<int64_t> *keys) {
        std::vector<uint32_t> next(cap, 0);
        const size_t mask = cap - 1;
        if (keys != nullptr) {
            for (size_t i = 0; i < slots_.size(); ++i) {
                const uint32_t v = slots_[i];
                if (v == 0) continue;
                size_t j = static_cast<size_t>(
                               mix64(static_cast<uint64_t>((*keys)[v - 1]))) & mask;
                while (next[j] != 0) j = (j + 1) & mask;
                next[j] = v;
            }
        }
        slots_.swap(next);
    }

    std::vector<uint32_t> slots_;
    size_t count_ = 0;
};

struct AggRow {
    int64_t day;
    int32_t cls;
    int32_t seg;
    int64_t energy;
    int64_t cents;
    int64_t sessions;
};

} // namespace

struct Ledger {
    std::vector<int32_t> seg_starts;
    std::vector<int64_t> seg_prices;
    bool has_tariff = false;
    int32_t tz_offset = 0;

    std::vector<int64_t> dev_ids; // sorted ascending
    std::vector<int32_t> dev_cls;
    int32_t default_class = -1;
    int32_t nclasses = 0;

    // Live sessions; these always hold the effective state.
    std::vector<int64_t> sess_id;
    std::vector<int64_t> sess_start;
    std::vector<uint32_t> sess_dur;
    std::vector<int64_t> sess_energy;
    std::vector<int32_t> sess_cls;

    IdMap ids;
    std::unordered_map<uint32_t, AmendState> amend_state;
    std::unordered_map<Key, Cell, KeyHash> cells;
    // Populated days per (class, segment), ascending; lets a cell query jump
    // straight to the matching days instead of probing every day in the range.
    std::unordered_map<uint64_t, std::vector<int64_t>> day_series;

    static uint64_t series_key(int32_t cls, int32_t seg) {
        return (static_cast<uint64_t>(static_cast<uint32_t>(cls)) << 32) |
               static_cast<uint32_t>(seg);
    }

    void index_day(int32_t cls, int32_t seg, int64_t day) {
        std::vector<int64_t> &days = day_series[series_key(cls, seg)];
        if (!days.empty() && days.back() == day) return;
        if (!days.empty() && days.back() > day) {
            if (std::binary_search(days.begin(), days.end(), day)) return;
            days.insert(std::lower_bound(days.begin(), days.end(), day), day);
            return;
        }
        days.push_back(day);
    }
    // Checkpoint baseline for tl_changes(): (day, cls, seg) -> (energy, cents).
    std::unordered_map<Key, std::pair<int64_t, int64_t>, KeyHash> checkpoint;

    TLStats stats{};
    std::vector<Slice> scratch_old;
    std::vector<Slice> scratch_new;

    size_t session_count() const { return sess_id.size(); }

    int32_t class_of(int64_t device) const {
        size_t lo = 0, hi = dev_ids.size();
        while (lo < hi) {
            const size_t mid = (lo + hi) / 2;
            if (dev_ids[mid] < device)
                lo = mid + 1;
            else
                hi = mid;
        }
        if (lo < dev_ids.size() && dev_ids[lo] == device) return dev_cls[lo];
        return default_class;
    }

    int64_t seg_index(int64_t sod) const {
        size_t lo = 0, hi = seg_starts.size();
        while (lo < hi) {
            const size_t mid = (lo + hi) / 2;
            if (seg_starts[mid] <= sod)
                lo = mid + 1;
            else
                hi = mid;
        }
        return static_cast<int64_t>(lo) - 1;
    }

    void local_parts(int64_t ts, int64_t &day, int64_t &sod) const {
        const int64_t local = ts + tz_offset;
        day = floor_div(local, kDay);
        sod = local - day * kDay;
    }

    int64_t price_of(int32_t seg) const {
        if (seg < 0 || seg >= static_cast<int32_t>(seg_prices.size())) return 0;
        return seg_prices[static_cast<size_t>(seg)];
    }

    static int64_t cents_of(int64_t energy_eu, int64_t price_pu) {
        if (energy_eu == 0 || price_pu == 0) return 0;
        const __int128 au = static_cast<__int128>(energy_eu) * price_pu;
        return static_cast<int64_t>((au + kCentAu / 2) / kCentAu);
    }

    static int64_t amount_of(int64_t energy_eu, int64_t price_pu) {
        return static_cast<int64_t>(static_cast<__int128>(energy_eu) * price_pu);
    }

    // Splits [start,end) on every local-day and tariff boundary and apportions
    // `energy` by elapsed seconds with a cumulative floor:
    //   slice i gets floor(E*cum_i/T) - floor(E*cum_{i-1}/T)
    // so slices always sum exactly to E and the residual lands on the last
    // slice.  The split depends only on the session, never on batching.
    void allocate(int64_t start, int64_t end, int64_t energy,
                  std::vector<Slice> &out) const {
        out.clear();
        if (!has_tariff || end <= start || energy <= 0) return;
        const int64_t total = end - start;
        int64_t cur = start;
        int64_t elapsed = 0;
        int64_t prev = 0;
        while (cur < end) {
            int64_t day, sod;
            local_parts(cur, day, sod);
            const int64_t seg = seg_index(sod);
            const int64_t next_day_ts = (day + 1) * kDay - tz_offset;
            int64_t next_seg_ts;
            if (seg + 1 < static_cast<int64_t>(seg_starts.size()))
                next_seg_ts =
                    day * kDay + seg_starts[static_cast<size_t>(seg + 1)] - tz_offset;
            else
                next_seg_ts = next_day_ts;
            int64_t cut = end;
            if (next_day_ts < cut) cut = next_day_ts;
            if (next_seg_ts < cut) cut = next_seg_ts;
            if (cut <= cur) cut = end; // defensive; impossible for a valid tariff
            const int64_t dur = cut - cur;
            elapsed += dur;
            const int64_t now = static_cast<int64_t>(
                (static_cast<__int128>(energy) * elapsed) / total);
            Slice s;
            s.day = day;
            s.seg = static_cast<int32_t>(seg);
            s._pad = 0;
            s.energy = now - prev;
            s.seconds = dur;
            prev = now;
            if (!out.empty() && out.back().day == s.day && out.back().seg == s.seg) {
                out.back().energy += s.energy;
                out.back().seconds += s.seconds;
            } else {
                out.push_back(s);
            }
            cur = cut;
        }
    }

    void add_slice(const Slice &s, int32_t cls) {
        const Key k{s.day, cls, s.seg};
        const auto inserted = cells.emplace(k, Cell{});
        Cell &c = inserted.first->second;
        if (inserted.second) index_day(cls, s.seg, s.day);
        c.energy += s.energy;
        c.sessions += 1;
        stats.cells_touched++;
        stats.slices_added++;
    }

    void remove_slice(const Slice &s, int32_t cls) {
        const Key k{s.day, cls, s.seg};
        auto it = cells.find(k);
        if (it == cells.end()) return;
        it->second.energy -= s.energy;
        it->second.sessions -= 1;
        stats.cells_touched++;
        stats.slices_removed++;
        if (it->second.sessions <= 0) cells.erase(it);
    }

    // Replaces the applied allocation with the allocation of the new effective
    // state.  Only cells whose aggregate actually changes are written, so
    // untouched periods are never re-accumulated.
    void reconcile(const std::vector<Slice> &old_sl, int32_t old_cls,
                   const std::vector<Slice> &new_sl, int32_t new_cls) {
        size_t i = 0, j = 0;
        const size_t na = old_sl.size();
        const size_t nb = new_sl.size();
        while (i < na || j < nb) {
            const bool old_less =
                j >= nb || (i < na && (old_sl[i].day < new_sl[j].day ||
                                       (old_sl[i].day == new_sl[j].day &&
                                        old_sl[i].seg < new_sl[j].seg)));
            const bool new_less =
                i >= na || (j < nb && (new_sl[j].day < old_sl[i].day ||
                                       (new_sl[j].day == old_sl[i].day &&
                                        new_sl[j].seg < old_sl[i].seg)));
            if (old_less) {
                remove_slice(old_sl[i], old_cls);
                ++i;
            } else if (new_less) {
                add_slice(new_sl[j], new_cls);
                ++j;
            } else {
                const Slice &o = old_sl[i];
                const Slice &n = new_sl[j];
                if (o.energy != n.energy || old_cls != new_cls) {
                    if (old_cls != new_cls) {
                        remove_slice(o, old_cls);
                        add_slice(n, new_cls);
                    } else {
                        const Key k{n.day, new_cls, n.seg};
                        auto it = cells.find(k);
                        if (it != cells.end()) {
                            it->second.energy += n.energy - o.energy;
                            stats.cells_touched++;
                        }
                    }
                }
                ++i;
                ++j;
            }
        }
        stats.sessions_recomputed++;
    }

    // Re-derives the effective state by replaying the correction log onto the
    // captured baseline.  Replaying onto the baseline rather than onto the last
    // effective state keeps the result independent of correction order and of
    // intermediate clamping.
    void effective(uint32_t idx, int64_t &st, int64_t &en, int64_t &en_e) const {
        const auto it = amend_state.find(idx);
        if (it == amend_state.end()) {
            st = sess_start[idx];
            en = st + static_cast<int64_t>(sess_dur[idx]);
            en_e = sess_energy[idx];
            return;
        }
        st = it->second.base_start;
        en = it->second.base_end;
        en_e = it->second.base_energy;
        for (const Amend &a : it->second.list) {
            if (a.has & TL_HAS_START) st = a.start;
            if (a.has & TL_HAS_END) en = a.end;
            if (a.has & TL_HAS_ENERGY) en_e = a.energy;
        }
    }

    // Captures (or refreshes) the baseline a correction log replays onto.
    void capture_baseline(uint32_t idx, int64_t start, int64_t end, int64_t energy) {
        AmendState &st = amend_state[idx];
        st.base_start = start;
        st.base_end = end;
        st.base_energy = energy;
    }

    static void clamp_state(int64_t &st, int64_t &en, int64_t &en_e) {
        if (en < st) en = st;
        if (en_e < 0) en_e = 0;
        if (st == en) en_e = 0;
        if (en - st > static_cast<int64_t>(0xFFFFFFFFu))
            en = st + static_cast<int64_t>(0xFFFFFFFFu);
    }

    void apply_effective(uint32_t idx, int32_t old_cls, int64_t old_start,
                         int64_t old_dur, int64_t old_energy) {
        int64_t st, en, en_e;
        effective(idx, st, en, en_e);
        clamp_state(st, en, en_e);
        const int32_t new_cls = sess_cls[idx];

        allocate(old_start, old_start + old_dur, old_energy, scratch_old);
        allocate(st, en, en_e, scratch_new);

        sess_start[idx] = st;
        sess_dur[idx] = static_cast<uint32_t>(en - st);
        sess_energy[idx] = en_e;
        stats.total_energy_eu += en_e - old_energy;
        reconcile(scratch_old, old_cls, scratch_new, new_cls);
    }

    void insert_session(int64_t id, int32_t cls, int64_t start, int64_t end,
                        int64_t energy) {
        const uint32_t idx = static_cast<uint32_t>(sess_id.size());
        sess_id.push_back(id);
        sess_start.push_back(start);
        sess_dur.push_back(static_cast<uint32_t>(end - start));
        sess_energy.push_back(energy);
        sess_cls.push_back(cls);
        ids.insert(sess_id, id, idx);
        apply_effective(idx, cls, start, 0, 0);
    }

    void resolve_range(int64_t d0, int64_t d1, int64_t &lo, int64_t &hi) const {
        if (d1 > d0) {
            lo = d0;
            hi = d1;
            return;
        }
        bool any = false;
        lo = hi = 0;
        for (const auto &kv : cells) {
            if (!any) {
                lo = hi = kv.first.day;
                any = true;
            } else {
                lo = std::min(lo, kv.first.day);
                hi = std::max(hi, kv.first.day);
            }
        }
        ++hi;
    }
};

namespace {

Ledger *as_ledger(TLHandle h) { return static_cast<Ledger *>(h); }

int64_t report_impl(Ledger *L, int64_t d0, int64_t d1, int32_t cls_filter,
                    int32_t seg_filter, TLReportRow *rows, int64_t cap,
                    TLReport *out, bool daily) {
    int64_t lo = 0, hi = 0;
    L->resolve_range(d0, d1, lo, hi);
    // Group cells into report rows.  For the aggregate report the group is
    // (class, segment); for the daily report it is (day, class, segment).
    std::unordered_map<Key, AggRow, KeyHash> agg;
    agg.reserve(L->cells.size() / 4 + 16);
    for (const auto &kv : L->cells) {
        const Key &k = kv.first;
        if (k.day < lo || k.day >= hi) continue;
        if (cls_filter >= 0 && k.cls != cls_filter) continue;
        if (seg_filter >= 0 && k.seg != seg_filter) continue;
        const Key gk{daily ? k.day : 0, k.cls, k.seg};
        AggRow &g = agg[gk];
        g.day = daily ? k.day : -1;
        g.cls = k.cls;
        g.seg = k.seg;
        g.energy += kv.second.energy;
        // Round once per (day, class, segment) cell and add: cell cents are
        // additive, so any partition of the day range reproduces the total.
        g.cents += Ledger::cents_of(kv.second.energy, L->price_of(k.seg));
        g.sessions += kv.second.sessions;
    }
    std::vector<AggRow> v;
    v.reserve(agg.size());
    for (auto &kv : agg) v.push_back(kv.second);
    std::sort(v.begin(), v.end(), [](const AggRow &a, const AggRow &b) {
        if (a.day != b.day) return a.day < b.day;
        if (a.cls != b.cls) return a.cls < b.cls;
        return a.seg < b.seg;
    });
    // Money is rounded once per report row: a row's cents are the rounded sum
    // of its exact per-cell amounts, and per-cell amounts are additive, so any
    // partition of the day range reproduces the same row totals.
    int64_t total_energy = 0;
    int64_t total_au = 0;
    int64_t total_cents = 0;
    int64_t total_sessions = 0;
    for (const AggRow &r : v) {
        total_energy += r.energy;
        total_au += Ledger::amount_of(r.energy, L->price_of(r.seg));
        total_cents += r.cents;
        total_sessions += r.sessions;
    }
    if (out) {
        out->total_energy_eu = total_energy;
        out->total_amount_au = total_au;
        out->total_amount_cents = total_cents;
        out->rounding_au = total_cents * kCentAu - total_au;
        out->session_count = total_sessions;
        out->day_begin = lo;
        out->day_end = hi;
        out->rows = static_cast<int64_t>(v.size());
    }
    const int64_t need = static_cast<int64_t>(v.size());
    if (rows == nullptr || cap < need) return need;
    for (int64_t i = 0; i < need; ++i) {
        const AggRow &r = v[static_cast<size_t>(i)];
        const int64_t au = Ledger::amount_of(r.energy, L->price_of(r.seg));
        const int64_t cents = r.cents;
        rows[i].cls = r.cls;
        rows[i].seg = r.seg;
        rows[i].energy_eu = r.energy;
        rows[i].amount_au = au;
        rows[i].amount_cents = cents;
        rows[i].rounding_au = cents * kCentAu - au;
        rows[i].session_count = r.sessions;
        rows[i].day = r.day;
    }
    return need;
}

} // namespace

extern "C" {

TLHandle tl_create(const int32_t *seg_starts, int32_t nseg,
                   const int64_t *seg_prices,
                   const int64_t *device_ids, const int32_t *device_classes,
                   int32_t ndev, int32_t default_class, int32_t nclasses,
                   int32_t tz_offset) {
    if (nseg < 0 || (nseg > 0 && (seg_starts == nullptr || seg_prices == nullptr)))
        return nullptr;
    for (int32_t i = 0; i < nseg; ++i) {
        if (seg_starts[i] < 0 || seg_starts[i] >= kDay) return nullptr;
        if (i == 0 && seg_starts[i] != 0) return nullptr;
        if (i > 0 && seg_starts[i] <= seg_starts[i - 1]) return nullptr;
        if (seg_prices[i] < 0) return nullptr;
    }
    if (ndev < 0 || (ndev > 0 && (device_ids == nullptr || device_classes == nullptr)))
        return nullptr;
    if (default_class < -1 || nclasses < 0) return nullptr;
    if (default_class >= 0 && nclasses > 0 && default_class >= nclasses)
        return nullptr;
    Ledger *L = new (std::nothrow) Ledger();
    if (L == nullptr) return nullptr;
    L->seg_starts.assign(seg_starts, seg_starts + nseg);
    L->seg_prices.assign(seg_prices, seg_prices + nseg);
    L->has_tariff = nseg > 0;
    L->default_class = default_class;
    L->nclasses = nclasses;
    L->tz_offset = tz_offset;
    if (ndev > 0) {
        std::vector<int32_t> order(static_cast<size_t>(ndev));
        for (int32_t i = 0; i < ndev; ++i) order[static_cast<size_t>(i)] = i;
        std::sort(order.begin(), order.end(), [&](int32_t a, int32_t b) {
            return device_ids[a] < device_ids[b];
        });
        L->dev_ids.reserve(static_cast<size_t>(ndev));
        L->dev_cls.reserve(static_cast<size_t>(ndev));
        for (int32_t i = 0; i < ndev; ++i) {
            const int32_t src = order[static_cast<size_t>(i)];
            if (device_classes[src] < 0) {
                delete L;
                return nullptr;
            }
            if (nclasses > 0 && device_classes[src] >= nclasses) {
                delete L;
                return nullptr;
            }
            L->dev_ids.push_back(device_ids[src]);
            L->dev_cls.push_back(device_classes[src]);
        }
    }
    return reinterpret_cast<TLHandle>(L);
}

void tl_destroy(TLHandle h) { delete as_ledger(h); }

int32_t tl_reserve(TLHandle h, int64_t n) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || n < 0 || n > static_cast<int64_t>(kMaxSessions))
        return TL_ERR_INVALID;
    try {
        L->sess_id.reserve(static_cast<size_t>(n));
        L->sess_start.reserve(static_cast<size_t>(n));
        L->sess_dur.reserve(static_cast<size_t>(n));
        L->sess_energy.reserve(static_cast<size_t>(n));
        L->sess_cls.reserve(static_cast<size_t>(n));
        L->ids.reserve(static_cast<size_t>(n), L->sess_id);
        L->cells.reserve(65536);
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
    return TL_OK;
}

int64_t tl_ingest(TLHandle h, const int64_t *ids_, const int64_t *devices,
                  const int64_t *starts, const int64_t *ends,
                  const int64_t *energies, int64_t n) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || n < 0) return TL_ERR_INVALID;
    if (n > 0 && (ids_ == nullptr || devices == nullptr || starts == nullptr ||
                  ends == nullptr || energies == nullptr))
        return TL_ERR_INVALID;
    if (!L->has_tariff && n > 0) return TL_ERR_INVALID;
    // Validate the whole batch first so a bad record applies nothing.
    for (int64_t i = 0; i < n; ++i) {
        if (starts[i] > ends[i]) return TL_ERR_INVALID;
        if (ends[i] - starts[i] > static_cast<int64_t>(0xFFFFFFFFu))
            return TL_ERR_INVALID;
        if (energies[i] < 0) return TL_ERR_INVALID;
        if (starts[i] == ends[i] && energies[i] != 0) return TL_ERR_INVALID;
        const int32_t cls = L->class_of(devices[i]);
        if (cls < 0) return TL_ERR_UNKNOWN_DEVICE;
        if (L->nclasses > 0 && cls >= L->nclasses) return TL_ERR_INVALID;
    }
    try {
        for (int64_t i = 0; i < n; ++i) {
            const int32_t cls = L->class_of(devices[i]);
            const uint32_t idx = L->ids.find(L->sess_id, ids_[i]);
            if (idx == IdMap::kNil) {
                if (L->session_count() >= kMaxSessions) return TL_ERR_CAPACITY;
                L->insert_session(ids_[i], cls, starts[i], ends[i], energies[i]);
            } else {
                const int32_t old_cls = L->sess_cls[idx];
                const int64_t old_start = L->sess_start[idx];
                const uint32_t old_dur = L->sess_dur[idx];
                const int64_t old_energy = L->sess_energy[idx];
                L->sess_cls[idx] = cls;
                L->sess_start[idx] = starts[i];
                L->sess_dur[idx] = static_cast<uint32_t>(ends[i] - starts[i]);
                L->sess_energy[idx] = energies[i];
                // A re-ingest is a fresh baseline; corrections on file stay
                // attached and are replayed onto the new baseline.
                if (L->amend_state.find(idx) != L->amend_state.end())
                    L->capture_baseline(idx, starts[i], ends[i], energies[i]);
                L->apply_effective(idx, old_cls, old_start, old_dur, old_energy);
            }
            L->stats.ingested++;
        }
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
    L->stats.session_count = static_cast<int64_t>(L->session_count());
    return n;
}

int64_t tl_amend(TLHandle h, const int64_t *ids_, const int64_t *at,
                 const int64_t *seq, const uint8_t *has,
                 const int64_t *starts, const int64_t *ends,
                 const int64_t *energies, int64_t n) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || n < 0) return TL_ERR_INVALID;
    if (n > 0 && (ids_ == nullptr || at == nullptr || seq == nullptr ||
                  has == nullptr || starts == nullptr || ends == nullptr ||
                  energies == nullptr))
        return TL_ERR_INVALID;
    try {
        for (int64_t i = 0; i < n; ++i) {
            const uint32_t idx = L->ids.find(L->sess_id, ids_[i]);
            if (idx == IdMap::kNil) return TL_ERR_UNKNOWN_ID;
            const Amend a{at[i], seq[i], starts[i], ends[i], energies[i], has[i]};
            if (L->amend_state.find(idx) == L->amend_state.end())
                L->capture_baseline(idx, L->sess_start[idx],
                                    L->sess_start[idx] +
                                        static_cast<int64_t>(L->sess_dur[idx]),
                                    L->sess_energy[idx]);
            AmendState &st = L->amend_state[idx];
            auto pos = std::lower_bound(
                st.list.begin(), st.list.end(), a,
                [](const Amend &x, const Amend &y) { return cmp_amend(x, y) < 0; });
            if (pos != st.list.end() && cmp_amend(*pos, a) == 0) {
                L->stats.duplicate_amendments++;
                continue;
            }
            // Validation is local to the correction, so acceptance never
            // depends on arrival order or on how corrections are batched.
            if ((a.has & TL_HAS_ENERGY) && a.energy < 0) {
                L->stats.rejected_amendments++;
                continue;
            }
            if ((a.has & TL_HAS_START) && (a.has & TL_HAS_END) && a.start > a.end) {
                L->stats.rejected_amendments++;
                continue;
            }
            const int32_t old_cls = L->sess_cls[idx];
            const int64_t old_start = L->sess_start[idx];
            const uint32_t old_dur = L->sess_dur[idx];
            const int64_t old_energy = L->sess_energy[idx];
            st.list.insert(pos, a);
            L->apply_effective(idx, old_cls, old_start, old_dur, old_energy);
            L->stats.amendments++;
        }
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
    L->stats.session_count = static_cast<int64_t>(L->session_count());
    return n;
}

int64_t tl_report(TLHandle h, int64_t d0, int64_t d1, int32_t cls_filter,
                  int32_t seg_filter, TLReportRow *rows, int64_t cap,
                  TLReport *out) {
    Ledger *L = as_ledger(h);
    if (L == nullptr) return TL_ERR_INVALID;
    try {
        return report_impl(L, d0, d1, cls_filter, seg_filter, rows, cap, out, false);
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
}

int64_t tl_report_daily(TLHandle h, int64_t d0, int64_t d1, int32_t cls_filter,
                        int32_t seg_filter, TLReportRow *rows, int64_t cap,
                        TLReport *out) {
    Ledger *L = as_ledger(h);
    if (L == nullptr) return TL_ERR_INVALID;
    try {
        return report_impl(L, d0, d1, cls_filter, seg_filter, rows, cap, out, true);
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
}

int64_t tl_cell_query(TLHandle h, const int32_t *cls, const int32_t *seg,
                      const int64_t *d0, const int64_t *d1, int64_t n,
                      TLReportRow *out) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || n < 0) return TL_ERR_INVALID;
    if (n > 0 && (cls == nullptr || seg == nullptr || d0 == nullptr ||
                  d1 == nullptr || out == nullptr))
        return TL_ERR_INVALID;
    for (int64_t i = 0; i < n; ++i) {
        // Each query is answered from the per-day cells, so a range of days is
        // a contiguous walk of that (class, segment) series.
        int64_t energy = 0;
        int64_t sessions = 0;
        int64_t cents = 0;
        const auto series = L->day_series.find(Ledger::series_key(cls[i], seg[i]));
        if (series != L->day_series.end()) {
            const std::vector<int64_t> &days = series->second;
            auto it = std::lower_bound(days.begin(), days.end(), d0[i]);
            for (; it != days.end() && *it < d1[i]; ++it) {
                const auto found = L->cells.find(Key{*it, cls[i], seg[i]});
                if (found == L->cells.end()) continue;
                energy += found->second.energy;
                sessions += found->second.sessions;
                cents += Ledger::cents_of(found->second.energy,
                                          L->price_of(seg[i]));
            }
        }
        const int64_t au = Ledger::amount_of(energy, L->price_of(seg[i]));
        out[i].day = -1;
        out[i].cls = cls[i];
        out[i].seg = seg[i];
        out[i].energy_eu = energy;
        out[i].amount_au = au;
        out[i].amount_cents = cents;
        out[i].rounding_au = cents * kCentAu - au;
        out[i].session_count = sessions;
    }
    return n;
}

int64_t tl_related(TLHandle h, int32_t cls, int32_t seg, int64_t d0, int64_t d1,
                   int64_t *out, int64_t cap) {
    Ledger *L = as_ledger(h);
    if (L == nullptr) return TL_ERR_INVALID;
    try {
        int64_t lo = 0, hi = 0;
        L->resolve_range(d0, d1, lo, hi);
        std::vector<int64_t> found;
        std::vector<Slice> sl;
        for (size_t idx = 0; idx < L->sess_id.size(); ++idx) {
            if (L->sess_cls[idx] != cls) continue;
            L->allocate(L->sess_start[idx],
                        L->sess_start[idx] + static_cast<int64_t>(L->sess_dur[idx]),
                        L->sess_energy[idx], sl);
            for (const Slice &s : sl) {
                if (s.seg != seg || s.day < lo || s.day >= hi) continue;
                found.push_back(L->sess_id[idx]);
                break;
            }
        }
        std::sort(found.begin(), found.end());
        found.erase(std::unique(found.begin(), found.end()), found.end());
        const int64_t need = static_cast<int64_t>(found.size());
        if (out == nullptr || cap < need) return need;
        std::copy(found.begin(), found.end(), out);
        return need;
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
}

int64_t tl_alloc(TLHandle h, int64_t id, TLAlloc *out, int64_t cap) {
    Ledger *L = as_ledger(h);
    if (L == nullptr) return TL_ERR_INVALID;
    const uint32_t idx = L->ids.find(L->sess_id, id);
    if (idx == IdMap::kNil) return TL_ERR_UNKNOWN_ID;
    try {
        std::vector<Slice> sl;
        L->allocate(L->sess_start[idx],
                    L->sess_start[idx] + static_cast<int64_t>(L->sess_dur[idx]),
                    L->sess_energy[idx], sl);
        const int64_t need = static_cast<int64_t>(sl.size());
        if (out == nullptr || cap < need) return need;
        for (int64_t i = 0; i < need; ++i) {
            const Slice &s = sl[static_cast<size_t>(i)];
            out[i].day = s.day;
            out[i].seg = s.seg;
            out[i]._pad = 0;
            out[i].seconds = s.seconds;
            out[i].energy_eu = s.energy;
        }
        return need;
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
}

int32_t tl_session_get(TLHandle h, int64_t id, TLSessionInfo *out) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || out == nullptr) return TL_ERR_INVALID;
    const uint32_t idx = L->ids.find(L->sess_id, id);
    if (idx == IdMap::kNil) return TL_ERR_UNKNOWN_ID;
    out->id = L->sess_id[idx];
    out->start = L->sess_start[idx];
    out->end = L->sess_start[idx] + static_cast<int64_t>(L->sess_dur[idx]);
    out->energy_eu = L->sess_energy[idx];
    out->cls = L->sess_cls[idx];
    std::vector<Slice> sl;
    L->allocate(out->start, out->end, out->energy_eu, sl);
    out->n_slices = static_cast<int32_t>(sl.size());
    const auto ai = L->amend_state.find(idx);
    out->amendments =
        ai == L->amend_state.end() ? 0 : static_cast<int64_t>(ai->second.list.size());
    return TL_OK;
}

int32_t tl_segment_at(TLHandle h, const int64_t *ts, int64_t n, int32_t *out) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || n < 0 || !L->has_tariff) return TL_ERR_INVALID;
    if (n > 0 && (ts == nullptr || out == nullptr)) return TL_ERR_INVALID;
    for (int64_t i = 0; i < n; ++i) {
        int64_t day, sod;
        L->local_parts(ts[i], day, sod);
        out[i] = static_cast<int32_t>(L->seg_index(sod));
    }
    return TL_OK;
}

int32_t tl_segment_price(TLHandle h, int32_t seg, int64_t *price_pu) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || price_pu == nullptr || seg < 0 ||
        seg >= static_cast<int32_t>(L->seg_prices.size()))
        return TL_ERR_INVALID;
    *price_pu = L->seg_prices[static_cast<size_t>(seg)];
    return TL_OK;
}

int32_t tl_segment_bounds(TLHandle h, int32_t seg, int32_t *start_sod,
                          int32_t *end_sod) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || start_sod == nullptr || end_sod == nullptr || seg < 0 ||
        seg >= static_cast<int32_t>(L->seg_starts.size()))
        return TL_ERR_INVALID;
    *start_sod = L->seg_starts[static_cast<size_t>(seg)];
    *end_sod = seg + 1 < static_cast<int32_t>(L->seg_starts.size())
                   ? L->seg_starts[static_cast<size_t>(seg + 1)]
                   : static_cast<int32_t>(kDay);
    return TL_OK;
}

int32_t tl_segment_key(TLHandle h, int32_t seg, char *buf, int32_t cap) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || buf == nullptr || seg < 0 ||
        seg >= static_cast<int32_t>(L->seg_starts.size()))
        return TL_ERR_INVALID;
    char tmp[64];
    const int len = std::snprintf(
        tmp, sizeof(tmp), "%06d:%016llx",
        static_cast<int>(L->seg_starts[static_cast<size_t>(seg)]),
        static_cast<unsigned long long>(L->seg_prices[static_cast<size_t>(seg)]));
    if (len < 0) return TL_ERR_INVALID;
    if (cap <= len) return TL_ERR_CAPACITY;
    std::memcpy(buf, tmp, static_cast<size_t>(len) + 1);
    return len;
}

int32_t tl_outstanding(TLHandle h, int64_t *energy_eu, int64_t *session_count) {
    Ledger *L = as_ledger(h);
    if (L == nullptr) return TL_ERR_INVALID;
    if (energy_eu != nullptr) *energy_eu = L->stats.total_energy_eu;
    if (session_count != nullptr)
        *session_count = static_cast<int64_t>(L->session_count());
    return TL_OK;
}

int64_t tl_changes(TLHandle h, TLDeltaRow *rows, int64_t cap) {
    Ledger *L = as_ledger(h);
    if (L == nullptr) return TL_ERR_INVALID;
    try {
        // Compare the live cells against the checkpoint snapshot.  Only cells
        // whose (energy, cents) actually differ are reported, so a correction
        // that lands inside one day reports exactly that day.
        std::vector<AggRow> v;
        for (const auto &kv : L->cells) {
            const Key &k = kv.first;
            const int64_t cents = Ledger::cents_of(kv.second.energy,
                                                   L->price_of(k.seg));
            int64_t old_energy = 0;
            int64_t old_cents = 0;
            const auto it = L->checkpoint.find(k);
            if (it != L->checkpoint.end()) {
                old_energy = it->second.first;
                old_cents = it->second.second;
            }
            if (kv.second.energy == old_energy && cents == old_cents) continue;
            AggRow r{};
            r.day = k.day;
            r.cls = k.cls;
            r.seg = k.seg;
            r.energy = kv.second.energy - old_energy;
            r.cents = cents - old_cents;
            r.sessions = 0;
            v.push_back(r);
        }
        // Cells that disappeared since the checkpoint.
        for (const auto &kv : L->checkpoint) {
            if (L->cells.find(kv.first) != L->cells.end()) continue;
            AggRow r{};
            r.day = kv.first.day;
            r.cls = kv.first.cls;
            r.seg = kv.first.seg;
            r.energy = -kv.second.first;
            r.cents = -kv.second.second;
            v.push_back(r);
        }
        std::sort(v.begin(), v.end(), [](const AggRow &a, const AggRow &b) {
            const Key ka{a.day, a.cls, a.seg};
            const Key kb{b.day, b.cls, b.seg};
            return key_less(ka, kb);
        });
        const int64_t need = static_cast<int64_t>(v.size());
        if (rows == nullptr || cap < need) return need;
        for (int64_t i = 0; i < need; ++i) {
            const AggRow &r = v[static_cast<size_t>(i)];
            rows[i].day = r.day;
            rows[i].cls = r.cls;
            rows[i].seg = r.seg;
            rows[i].energy_eu_delta = r.energy;
            rows[i].amount_cents_delta = r.cents;
            rows[i].session_count_delta = r.sessions;
        }
        return need;
    } catch (const std::bad_alloc &) {
        return TL_ERR_NOMEM;
    }
}

void tl_checkpoint(TLHandle h) {
    Ledger *L = as_ledger(h);
    if (L == nullptr) return;
    L->checkpoint.clear();
    L->checkpoint.reserve(L->cells.size());
    for (const auto &kv : L->cells) {
        L->checkpoint.emplace(kv.first,
                              std::make_pair(kv.second.energy,
                                             Ledger::cents_of(kv.second.energy,
                                                              L->price_of(kv.first.seg))));
    }
}

void tl_get_stats(TLHandle h, TLStats *out) {
    Ledger *L = as_ledger(h);
    if (L == nullptr || out == nullptr) return;
    L->stats.session_count = static_cast<int64_t>(L->session_count());
    *out = L->stats;
}

} // extern "C"
