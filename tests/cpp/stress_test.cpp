// tests/cpp/stress_test.cpp
//
// C++ 引擎独立压力 / 内存安全测试：
//   1. 百万级事件（极端穿仓、同价高频撤改、重复/异常委托混合）全程
//      在 ASan + UBSan 下运行，检测越界、泄漏、未定义行为；
//   2. 每批事件后校验引擎内部不变量（队列链、档位总量、哈希表一致性）；
//   3. reset 后内存池槽位复用路径重复压测。
//
// 构建：python3 build_ext.py --stress 会同时产出本测试二进制 tests/cpp/stress

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <random>
#include <set>
#include <vector>

#include "engine.h"

using namespace me;

namespace {

// 通过引擎公开视图反推全部不变量
void check_invariants(Engine& eng) {
    auto orders = eng.active_orders();
    std::vector<std::pair<int64_t, int64_t>> bids, asks;
    eng.book(bids, asks);

    int64_t bid_total = 0, ask_total = 0;
    for (auto& kv : bids) {
        assert(kv.first > 0 && kv.second > 0);
        bid_total += kv.second;
    }
    for (auto& kv : asks) {
        assert(kv.first > 0 && kv.second > 0);
        ask_total += kv.second;
    }
    // 价格严格有序
    for (size_t i = 1; i < bids.size(); ++i)
        assert(bids[i - 1].first > bids[i].first);
    for (size_t i = 1; i < asks.size(); ++i)
        assert(asks[i - 1].first < asks[i].first);

    int64_t buy_sum = 0, sell_sum = 0;
    std::set<int64_t> ids;
    for (const auto& o : orders) {
        assert(o.price > 0 && o.qty > 0);
        assert(ids.insert(o.id).second && "order id 必须唯一");
        if (o.side == SIDE_BUY) buy_sum += o.qty;
        else sell_sum += o.qty;
    }
    assert(buy_sum == bid_total && "bid 档位总量与订单总量不一致");
    assert(sell_sum == ask_total && "ask 档位总量与订单总量不一致");
}

std::vector<std::vector<int64_t>> make_stress(size_t n, uint32_t seed) {
    std::mt19937 rng(seed);
    std::uniform_int_distribution<int> side_d(0, 1);
    std::uniform_int_distribution<int> type_d(0, 9);
    std::uniform_int_distribution<int64_t> price_d(1, 500);
    std::uniform_int_distribution<int64_t> qty_d(1, 100);
    std::uniform_int_distribution<int> act_d(0, 9);

    std::vector<std::vector<int64_t>> out;
    std::vector<int64_t> active;
    int64_t next_id = 1;

    for (size_t i = 0; i < n; ++i) {
        int act = act_d(rng);
        if (!active.empty() && act < 3) {
        size_t idx = rng() % active.size();
        int64_t id = active[idx];
        if (act == 0) {
            out.push_back({EV_CANCEL, id, 0, 0, 0, 0});
            active.erase(active.begin() + (long)idx);
        } else {
            out.push_back({EV_MODIFY, id, 0, 0,
                           price_d(rng), qty_d(rng)});
        }
        continue;
        }
        int64_t id = next_id++;
        int64_t side = side_d(rng) ? SIDE_BUY : SIDE_SELL;
        int tpick = type_d(rng);
        int64_t otype = tpick < 6 ? TYPE_LIMIT : (tpick < 9 ? TYPE_IOC
                                                             : TYPE_FOK);
        // 约 5% 注入异常值（零/负价、零量、坏方向、坏类型、重复号）
        int anomaly = rng() % 20;
        int64_t price = price_d(rng), qty = qty_d(rng);
        if (anomaly == 0) price = 0;
        if (anomaly == 1) qty = 0;
        if (anomaly == 2) side = 42;
        if (anomaly == 3) otype = 7;
        if (anomaly == 4 && !active.empty())
            id = active[rng() % active.size()];  // 重复活跃编号
        out.push_back({EV_NEW, id, side, otype, price, qty});
        // 只有完全正常的新委托才可能入簿；异常值 / 重复号会被引擎拒绝
        if (anomaly >= 5) active.push_back(id);
    }
    return out;
}

void giant_sweep(Engine& eng) {
    int64_t oid = 1'000'000;
    // 卖盘墙
    for (int p = 101; p <= 300; ++p)
        for (int k = 0; k < 50; ++k)
            eng.process(EV_NEW, oid++, SIDE_SELL, TYPE_LIMIT, p, 10,
                        false);
    check_invariants(eng);
    int64_t wall = 200 * 50 * 10;
    // FOK 超量 -> 整单拒绝零成交
    size_t trades_before = eng.trades().size();
    eng.process(EV_NEW, oid++, SIDE_BUY, TYPE_FOK, 10'000, wall + 1,
                false);
    assert(eng.trades().size() == trades_before);
    // IOC 扫光整墙
    eng.process(EV_NEW, oid++, SIDE_BUY, TYPE_IOC, 10'000, wall * 3,
                false);
    check_invariants(eng);
    auto orders = eng.active_orders();
    for (const auto& o : orders) assert(o.side != SIDE_SELL);
}

}  // namespace

int main() {
    // 1. 百万级混合压力，分批校验不变量
    Engine eng(false);
    auto stream = make_stress(1'000'000, 20261210);
    size_t checkpoint = stream.size() / 10;
    for (size_t i = 0; i < stream.size(); ++i) {
        auto& e = stream[i];
        eng.process(e[0], e[1], e[2], e[3], e[4], e[5], false);
        if ((i + 1) % checkpoint == 0) check_invariants(eng);
    }
    check_invariants(eng);
    std::printf("[1] 1e6 mixed events: trades=%zu rejects=%zu ok\n",
                eng.trades().size(), eng.rejects().size());

    // 2. 极端穿仓
    Engine sweep_eng(false);
    giant_sweep(sweep_eng);
    std::printf("[2] giant sweep: trades=%zu rejects=%zu ok\n",
                sweep_eng.trades().size(), sweep_eng.rejects().size());

    // 3. 高频撤改：同一小批编号反复操作 10 万轮
    Engine churn(false);
    for (int64_t id = 1; id <= 16; ++id)
        churn.process(EV_NEW, id, SIDE_BUY, TYPE_LIMIT, 100, id * 2,
                      false);
    int64_t oid = 100;
    for (int r = 0; r < 100'000; ++r) {
        int64_t id = 1 + (r % 16);
        int act = r % 4;
        if (act == 0)
            churn.process(EV_MODIFY, id, 0, 0, 100, 1 + (r % 40), false);
        else if (act == 1)
            churn.process(EV_MODIFY, id, 0, 0, 100 + (r % 7), 5, false);
        else if (act == 2) {
            churn.process(EV_CANCEL, id, 0, 0, 0, 0, false);
            churn.process(EV_NEW, id, SIDE_BUY, TYPE_LIMIT, 100, 7,
                          false);
        } else {
            churn.process(EV_NEW, oid++, SIDE_SELL, TYPE_IOC, 100,
                          1 + (r % 5), false);
        }
    }
    check_invariants(churn);
    std::printf("[3] 100k churn rounds: trades=%zu ok\n",
                churn.trades().size());

    // 4. reset 复用：连续 20 轮，每轮十万事件，验证池槽位循环安全
    for (int round = 0; round < 20; ++round) {
        eng.reset();
        auto s = make_stress(100'000, 777 + round);
        for (auto& e : s)
            eng.process(e[0], e[1], e[2], e[3], e[4], e[5], false);
        check_invariants(eng);
    }
    std::printf("[4] 20x reset/reuse rounds ok\n");

    // 5. 畸形 / 哨兵输入不得崩溃
    Engine weird(false);
    weird.process(EV_NEW, INT64_MIN_T, SIDE_BUY, TYPE_LIMIT, 100, 10,
                  true);
    weird.process(999, 1, SIDE_BUY, TYPE_LIMIT, 100, 10, false);
    weird.process(EV_NEW, 5, INT64_MIN_T, TYPE_LIMIT, 100, 10, false);
    weird.process(EV_CANCEL, 12345, 0, 0, 0, 0, false);
    check_invariants(weird);
    std::printf("[5] malformed inputs handled ok\n");

    std::printf("ALL STRESS TESTS PASSED\n");
    return 0;
}
