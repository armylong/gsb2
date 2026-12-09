// matching_engine/cpp/engine.h
//
// 高性能本地撮合回放引擎核心（C++17，无 Python 依赖，可独立单测 / fuzz）。
//
// 设计要点
// --------
// 1. 价格优先：买单/卖单各一棵 std::map<int64, int32>（红黑树），
//    O(log n) 取最优价。
// 2. 同价时间优先：每个价位是一条侵入式 FIFO 队列（订单结构内的
//    prev/next 下标），成交 / 撤单均为 O(1) 摘除。
// 3. 订单与价位均从 vector 内存池 + free-list 分配，全程无逐笔
//    new/delete；槽位循环复用，容量只增不减，极端委托量下内存
//    占用与"同时活跃订单数"同阶，而不是与累计事件数同阶。
// 4. order_id -> 订单槽 用自定义开放寻址哈希表，删除采用向后移位
//    （backward-shift deletion），无墓碑、查找永远 O(1) 期望。
// 5. 所有运算使用 64 位整数价格与数量，无浮点。
//
// 语义必须与 reference.ReferenceEngine 逐条一致，详见 events.py。

#pragma once

#include <cstdint>
#include <map>
#include <vector>

namespace me {

// ---- 与 events.py 保持一致的常量 ----
enum EventType : int64_t {
    EV_NEW = 0,
    EV_CANCEL = 1,
    EV_MODIFY = 2,
};
enum Side : int64_t {
    SIDE_BUY = 1,
    SIDE_SELL = -1,
};
enum OrderType : int64_t {
    TYPE_LIMIT = 0,
    TYPE_IOC = 1,
    TYPE_FOK = 2,
};
enum RejectReason : int64_t {
    REJ_BAD_EVENT = 0,
    REJ_BAD_SIDE = 1,
    REJ_BAD_TYPE = 2,
    REJ_BAD_PRICE = 3,
    REJ_BAD_QTY = 4,
    REJ_UNKNOWN_ID = 5,
    REJ_DUPLICATE_ID = 6,
    REJ_FOK_CANNOT_FILL = 7,
};

constexpr int32_t NIL = -1;
constexpr int64_t INT64_MIN_T = INT64_MIN;
constexpr int64_t INT64_MAX_T = INT64_MAX;

struct Trade {
    int64_t seq;
    int64_t taker_id;
    int64_t maker_id;
    int64_t side;
    int64_t price;
    int64_t qty;
};

struct Reject {
    int64_t seq;
    int64_t order_id;
    int64_t reason;
};

struct Snapshot {
    int64_t seq;
    // (price, total_qty)，bids 降序、asks 升序，由 binding 层转 Python 对象
    std::vector<std::pair<int64_t, int64_t>> bids;
    std::vector<std::pair<int64_t, int64_t>> asks;
};

// ----------------------------------------------------------------------
// order_id -> 订单槽下标 的开放寻址哈希表（向后移位删除，无墓碑）
// ----------------------------------------------------------------------
class IdMap {
public:
    IdMap() { slots_.resize(1024, INT64_MIN_T); vals_.resize(1024, NIL); }

    // 找到 id 对应槽；不存在返回 NIL
    int32_t find(int64_t id) const {
        size_t mask = slots_.size() - 1;
        size_t i = hash_(id) & mask;
        while (true) {
            if (slots_[i] == INT64_MIN_T) return NIL;  // 空槽 -> 不存在
            if (slots_[i] == id) return vals_[i];
            i = (i + 1) & mask;
        }
    }

    // 插入（调用方保证 id 不存在）
    void insert(int64_t id, int32_t val) {
        if ((live_ + 1) * 10 >= (int64_t)slots_.size() * 7) grow_();
        size_t mask = slots_.size() - 1;
        size_t i = hash_(id) & mask;
        while (slots_[i] != INT64_MIN_T) i = (i + 1) & mask;
        slots_[i] = id;
        vals_[i] = val;
        ++live_;
    }

    // 删除 id；向后移位保持探测序列完整
    void erase(int64_t id) {
        size_t mask = slots_.size() - 1;
        size_t i = hash_(id) & mask;
        while (slots_[i] != id) i = (i + 1) & mask;
        --live_;
        size_t j = i;
        while (true) {
            j = (j + 1) & mask;
            if (slots_[j] == INT64_MIN_T) break;
            size_t k = hash_(slots_[j]) & mask;
            // 若 j 的本家位置不在 (i, j] 循环区间内，则需要前移
            if (!in_cycle_(k, i, j, mask + 1)) {
                slots_[i] = slots_[j];
                vals_[i] = vals_[j];
                i = j;
            }
        }
        slots_[i] = INT64_MIN_T;
        vals_[i] = NIL;
    }

    void clear() {
        std::fill(slots_.begin(), slots_.end(), INT64_MIN_T);
        std::fill(vals_.begin(), vals_.end(), NIL);
        live_ = 0;
    }

private:
    static uint64_t hash_(int64_t x) {
        uint64_t z = (uint64_t)x + 0x9e3779b97f4a7c15ULL;
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        return (uint64_t)(z ^ (z >> 31));
    }

    // 判断自然槽 k 是否落在循环序列 (i, j] 内（cap 为 2 的幂）
    static bool in_cycle_(size_t k, size_t i, size_t j, size_t cap) {
        if (i < j) return i < k && k <= j;
        return k > i || k <= j;
    }

    void grow_() {
        std::vector<int64_t> old_keys = std::move(slots_);
        std::vector<int32_t> old_vals = std::move(vals_);
        size_t n = old_keys.size() * 2;
        slots_.assign(n, INT64_MIN_T);
        vals_.assign(n, NIL);
        size_t mask = n - 1;
        for (size_t t = 0; t < old_keys.size(); ++t) {
            if (old_keys[t] == INT64_MIN_T) continue;
            size_t i = hash_(old_keys[t]) & mask;
            while (slots_[i] != INT64_MIN_T) i = (i + 1) & mask;
            slots_[i] = old_keys[t];
            vals_[i] = old_vals[t];
        }
    }

    std::vector<int64_t> slots_;
    std::vector<int32_t> vals_;
    int64_t live_ = 0;
};

// ----------------------------------------------------------------------
// 订单与价位（侵入式队列 + 内存池）
// ----------------------------------------------------------------------
struct Order {
    int64_t id;
    int64_t side;       // SIDE_BUY / SIDE_SELL
    int64_t price;
    int64_t qty;        // 剩余数量
    int64_t seq;        // 首次入簿序号（成交记录用 taker 事件序号）
    int32_t level;      // 所属价位槽
    int32_t prev;       // 同价位 FIFO 前驱 / 后继
    int32_t next;
};

struct Level {
    int64_t price;
    int64_t total_qty;
    int32_t head;
    int32_t tail;
};

// ----------------------------------------------------------------------
// 撮合引擎核心
// ----------------------------------------------------------------------
class Engine {
public:
    explicit Engine(bool record_snapshots = false)
        : record_snapshots_(record_snapshots) {}

    void reset() {
        orders_.clear();
        order_free_.clear();
        levels_.clear();
        level_free_.clear();
        bid_map_.clear();
        ask_map_.clear();
        idmap_.clear();
        trades_.clear();
        rejects_.clear();
        snapshots_.clear();
        seq_ = 0;
    }

    // 处理一条已由 binding 层完成整型化的事件。
    // 任意字段取 INT64_MIN_T 表示该字段无法转整型（BAD_EVENT）。
    void process(int64_t et, int64_t id, int64_t side, int64_t otype,
                 int64_t price, int64_t qty, bool structurally_bad) {
        ++seq_;
        // 结构非法、任何字段无法整型化（binding 层传 INT64_MIN_T）-> BAD_EVENT。
        // order_id == INT64_MIN_T 也按 BAD_EVENT：参考引擎把该下界归为 0。
        // 注意：其他越界大整数由 binding 层取模/截断后仍以原值体现在 reject 上，
        // 与参考引擎 _reject_bad 对整型 event[1] 的兜底口径一致。
        if (structurally_bad || id == INT64_MIN_T ||
            !valid_field_(side) || !valid_field_(otype) ||
            !valid_field_(price) || !valid_field_(qty)) {
            reject_(id == INT64_MIN_T ? 0 : id, REJ_BAD_EVENT);
            snapshot_();
            return;
        }

        if (et == EV_NEW) {
            process_new_(id, side, otype, price, qty);
        } else if (et == EV_CANCEL) {
            process_cancel_(id);
        } else if (et == EV_MODIFY) {
            process_modify_(id, price, qty);
        } else {
            reject_(id, REJ_BAD_EVENT);
        }
        snapshot_();
    }

    // 列式批量入口：6 个并行 int64 数组 + 1 个结构坏标记字节数组。
    // 数据已由 binding 层完成整型化与截断，核心只做线性读取，
    // 完全没有逐事件对象解包，是参数扫描场景的最高吞吐路径。
    void run_arrays(const int64_t* et, const int64_t* id,
                    const int64_t* side, const int64_t* otype,
                    const int64_t* price, const int64_t* qty,
                    const uint8_t* bad, size_t n) {
        for (size_t i = 0; i < n; ++i) {
            process(et[i], id[i], side[i], otype[i], price[i], qty[i],
                    bad != nullptr && bad[i] != 0);
        }
    }

    const std::vector<Trade>& trades() const { return trades_; }
    const std::vector<Reject>& rejects() const { return rejects_; }
    const std::vector<Snapshot>& snapshots() const { return snapshots_; }

    // 当前活跃订单：id -> (side, type=LIMIT, price, qty, rest_seq)
    struct OrderView {
        int64_t id, side, price, qty, seq;
    };
    std::vector<OrderView> active_orders() const {
        std::vector<OrderView> out;
        out.reserve(orders_.size() - order_free_.size());
        for (const Order& o : orders_) {
            if (o.id != INT64_MIN_T)
                out.push_back({o.id, o.side, o.price, o.qty, o.seq});
        }
        return out;
    }

    // 当前盘口：bids 降序、asks 升序
    void book(std::vector<std::pair<int64_t, int64_t>>& bids,
              std::vector<std::pair<int64_t, int64_t>>& asks) const {
        bids.clear();
        asks.clear();
        for (auto it = bid_map_.rbegin(); it != bid_map_.rend(); ++it)
            bids.emplace_back(it->first, levels_[it->second].total_qty);
        for (const auto& kv : ask_map_)
            asks.emplace_back(kv.first, levels_[kv.second].total_qty);
    }

private:
    // ---------------- 内存池 ----------------
    int32_t alloc_order_() {
        if (!order_free_.empty()) {
            int32_t s = order_free_.back();
            order_free_.pop_back();
            return s;
        }
        int32_t s = (int32_t)orders_.size();
        orders_.push_back(Order{});
        return s;
    }
    void free_order_(int32_t s) {
        orders_[s].id = INT64_MIN_T;
        order_free_.push_back(s);
    }
    int32_t alloc_level_() {
        if (!level_free_.empty()) {
            int32_t s = level_free_.back();
            level_free_.pop_back();
            return s;
        }
        int32_t s = (int32_t)levels_.size();
        levels_.push_back(Level{});
        return s;
    }
    void free_level_(int32_t s) { level_free_.push_back(s); }

    std::map<int64_t, int32_t>& map_of_(int64_t side) {
        return side == SIDE_BUY ? bid_map_ : ask_map_;
    }

    // 取/建价位，并把订单挂到队尾（时间优先）
    int32_t ensure_level_(int64_t side, int64_t price) {
        auto& m = map_of_(side);
        auto it = m.find(price);
        if (it != m.end()) return it->second;
        int32_t ls = alloc_level_();
        levels_[ls] = Level{price, 0, NIL, NIL};
        m.emplace(price, ls);
        return ls;
    }

    void enqueue_(int32_t os, int32_t ls) {
        Level& lv = levels_[ls];
        Order& o = orders_[os];
        o.level = ls;
        o.prev = lv.tail;
        o.next = NIL;
        if (lv.tail != NIL) orders_[lv.tail].next = os;
        else lv.head = os;
        lv.tail = os;
        lv.total_qty += o.qty;
    }

    // O(1) 摘除订单；价位空了就从红黑树删掉
    void unlink_(int32_t os) {
        Order& o = orders_[os];
        int32_t ls = o.level;
        Level& lv = levels_[ls];
        if (o.prev != NIL) orders_[o.prev].next = o.next;
        else lv.head = o.next;
        if (o.next != NIL) orders_[o.next].prev = o.prev;
        else lv.tail = o.prev;
        lv.total_qty -= o.qty;
        if (lv.head == NIL) {
            map_of_(o.side).erase(lv.price);
            free_level_(ls);
        }
    }

    void reject_(int64_t id, int64_t reason) {
        rejects_.push_back(Reject{seq_, id, reason});
    }

    static bool valid_field_(int64_t x) { return x != INT64_MIN_T; }

    // ---------------- 新委托 ----------------
    void process_new_(int64_t id, int64_t side, int64_t otype,
                      int64_t price, int64_t qty) {
        if (side != SIDE_BUY && side != SIDE_SELL) {
            reject_(id, REJ_BAD_SIDE);
            return;
        }
        if (otype != TYPE_LIMIT && otype != TYPE_IOC && otype != TYPE_FOK) {
            reject_(id, REJ_BAD_TYPE);
            return;
        }
        if (price <= 0) {
            reject_(id, REJ_BAD_PRICE);
            return;
        }
        if (qty <= 0) {
            reject_(id, REJ_BAD_QTY);
            return;
        }
        if (idmap_.find(id) != NIL) {
            reject_(id, REJ_DUPLICATE_ID);
            return;
        }
        spawn_(id, side, otype, price, qty);
    }

    void process_cancel_(int64_t id) {
        int32_t os = idmap_.find(id);
        if (os == NIL) {
            reject_(id, REJ_UNKNOWN_ID);
            return;
        }
        idmap_.erase(id);
        unlink_(os);
        free_order_(os);
    }

    void process_modify_(int64_t id, int64_t price, int64_t qty) {
        int32_t os = idmap_.find(id);
        if (os == NIL) {
            reject_(id, REJ_UNKNOWN_ID);
            return;
        }
        if (price <= 0) {
            reject_(id, REJ_BAD_PRICE);
            return;
        }
        if (qty <= 0) {
            reject_(id, REJ_BAD_QTY);
            return;
        }
        int64_t side = orders_[os].side;
        idmap_.erase(id);
        unlink_(os);
        free_order_(os);
        // 同编号限价单重新排队，允许立即穿越撮合
        spawn_(id, side, TYPE_LIMIT, price, qty);
    }

    // ---------------- 撮合主流程 ----------------
    void spawn_(int64_t id, int64_t side, int64_t otype,
                int64_t price, int64_t qty) {
        if (otype == TYPE_FOK && !fok_feasible_(side, price, qty)) {
            reject_(id, REJ_FOK_CANNOT_FILL);
            return;
        }

        int64_t remaining = qty;
        auto& opp = (side == SIDE_BUY) ? ask_map_ : bid_map_;

        while (remaining > 0) {
            if (opp.empty()) break;
            // 买单吃最低卖价（ask 升序首项）；卖单吃最高买价（bid 降序首项）
            auto it = (side == SIDE_BUY) ? opp.begin()
                                         : std::prev(opp.end());
            int64_t best = it->first;
            if (side == SIDE_BUY ? best > price : best < price) break;

            int32_t ls = it->second;
            Level& lv = levels_[ls];
            int32_t ms = lv.head;            // 队头 = 时间最优先
            Order& mo = orders_[ms];
            int64_t take = remaining < mo.qty ? remaining : mo.qty;
            trades_.push_back(
                Trade{seq_, id, mo.id, side, best, take});  // 价取 maker
            mo.qty -= take;
            lv.total_qty -= take;
            remaining -= take;

            if (mo.qty == 0) {
                int64_t maker_id = mo.id;
                lv.head = mo.next;
                if (mo.next != NIL) orders_[mo.next].prev = NIL;
                else lv.tail = NIL;
                idmap_.erase(maker_id);
                free_order_(ms);
            }
            if (lv.head == NIL) {
                opp.erase(it);
                free_level_(ls);
            }
        }

        if (remaining > 0 && otype == TYPE_LIMIT) {
            int32_t os = alloc_order_();
            orders_[os] = Order{id, side, price, remaining, seq_,
                                NIL, NIL, NIL};
            int32_t ls = ensure_level_(side, price);
            enqueue_(os, ls);
            idmap_.insert(id, os);
        }
        // IOC 残量 / 完全成交 FOK：不挂单
    }

    // FOK 预检：限制价内对手盘累计量是否够（严格按价格 + 时间顺序）
    bool fok_feasible_(int64_t side, int64_t limit, int64_t need) const {
        if (side == SIDE_BUY) {
            for (const auto& kv : ask_map_) {
                if (kv.first > limit) break;
                need -= levels_[kv.second].total_qty;
                if (need <= 0) return true;
            }
        } else {
            for (auto it = bid_map_.rbegin(); it != bid_map_.rend(); ++it) {
                if (it->first < limit) break;
                need -= levels_[it->second].total_qty;
                if (need <= 0) return true;
            }
        }
        return need <= 0;
    }

    void snapshot_() {
        if (!record_snapshots_) return;
        Snapshot s;
        s.seq = seq_;
        s.bids.reserve(bid_map_.size());
        s.asks.reserve(ask_map_.size());
        for (auto it = bid_map_.rbegin(); it != bid_map_.rend(); ++it)
            s.bids.emplace_back(it->first, levels_[it->second].total_qty);
        for (const auto& kv : ask_map_)
            s.asks.emplace_back(kv.first, levels_[kv.second].total_qty);
        snapshots_.push_back(std::move(s));
    }

    // ---------------- 状态 ----------------
    bool record_snapshots_;
    int64_t seq_ = 0;
    std::vector<Order> orders_;
    std::vector<int32_t> order_free_;
    std::vector<Level> levels_;
    std::vector<int32_t> level_free_;
    std::map<int64_t, int32_t> bid_map_;
    std::map<int64_t, int32_t> ask_map_;
    IdMap idmap_;
    std::vector<Trade> trades_;
    std::vector<Reject> rejects_;
    std::vector<Snapshot> snapshots_;
};

}  // namespace me
