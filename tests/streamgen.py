"""
确定性订单流生成器：供一致性测试与基准共用。

所有生成器只依赖 random.Random(seed)，同 seed 输出完全可复现，
且全部产出规整的 6 元组整型事件（畸形事件由测试用例单独构造）。
"""

from matching_engine import events as E

_SIDES = (E.SIDE_BUY, E.SIDE_SELL)
_TYPES = (E.TYPE_LIMIT, E.TYPE_LIMIT, E.TYPE_LIMIT,
          E.TYPE_IOC, E.TYPE_FOK)  # 权重偏向限价单


def mixed_stream(n, seed=42, price_span=200, max_qty=50):
    """随机混合订单流：新委托 / 撤单 / 改单交织，编号可被复用。

    主动撤改只针对当前活跃订单，因此 UNKNOWN_ID / DUPLICATE_ID 等
    拒绝路径由 adversarial_stream 专门覆盖。
    """
    rng = __import__("random").Random(seed)
    events = []
    active = []          # 当前活跃 order_id
    next_id = 1

    for _ in range(n):
        roll = rng.random()
        if active and roll < 0.25:
            # 撤单
            idx = rng.randrange(len(active))
            events.append(E.cancel(active.pop(idx)))
        elif active and roll < 0.45:
            # 改单（同价高频改量 / 改价穿越都覆盖）
            idx = rng.randrange(len(active))
            events.append(E.modify(
                active[idx],
                rng.randint(1, price_span),
                rng.randint(1, max_qty)))
        else:
            # 新委托；偶发复用历史编号
            if next_id > 10 and rng.random() < 0.1:
                oid = rng.randint(1, next_id - 1)
            else:
                oid = next_id
                next_id += 1
            events.append(E.new_order(
                oid, rng.choice(_SIDES), rng.choice(_TYPES),
                rng.randint(1, price_span), rng.randint(1, max_qty)))
            if oid not in active:
                active.append(oid)
    return events


def sweep_stream(levels=50, per_level=20, qty=10):
    """极端穿仓扫单：一边堆大量深度，另一边用巨型 IOC/FOK 整墙扫光。"""
    events = []
    oid = 1
    # 卖盘墙：50 个价位 × 20 笔
    for p in range(101, 101 + levels):
        for _ in range(per_level):
            events.append(E.new_order(oid, E.SIDE_SELL,
                                      E.TYPE_LIMIT, p, qty))
            oid += 1
    # 巨型 FOK（超过整墙深度 -> 必须整单拒绝、零成交）
    total = levels * per_level * qty
    events.append(E.new_order(oid, E.SIDE_BUY, E.TYPE_FOK,
                              10_000, total + 1)); oid += 1
    # 巨型 IOC 扫光整墙（残量撤销）
    events.append(E.new_order(oid, E.SIDE_BUY, E.TYPE_IOC,
                              10_000, total * 2)); oid += 1
    # 反向再来一轮买盘墙 + 卖单扫
    for p in range(500, 500 - levels, -1):
        for _ in range(per_level):
            events.append(E.new_order(oid, E.SIDE_BUY,
                                      E.TYPE_LIMIT, p, qty))
            oid += 1
    events.append(E.new_order(oid, E.SIDE_SELL, E.TYPE_FOK,
                              1, levels * per_level * qty)); oid += 1
    events.append(E.new_order(oid, E.SIDE_SELL, E.TYPE_IOC,
                              1, levels * per_level * qty * 2))
    return events


def churn_stream(rounds=2000, ids=8):
    """同价位高频撤改：固定少量编号在同一价位反复撤、改、重挂。"""
    events = []
    # 初始挂单
    for oid in range(1, ids + 1):
        events.append(E.new_order(oid, E.SIDE_BUY, E.TYPE_LIMIT,
                                  100, oid * 3))
    oid = ids + 1
    for r in range(rounds):
        target = 1 + (r % ids)
        action = r % 4
        if action == 0:
            events.append(E.modify(target, 100, 1 + (r % 30)))      # 改量
        elif action == 1:
            events.append(E.modify(target, 100 + (r % 5), 5))      # 改价
        elif action == 2:
            events.append(E.cancel(target))
            events.append(E.new_order(target, E.SIDE_BUY,
                                      E.TYPE_LIMIT, 100, 7))
        else:
            # 对侧吃单，制造部分成交
            events.append(E.new_order(oid, E.SIDE_SELL, E.TYPE_IOC,
                                      100, 1 + (r % 5)))
            oid += 1
    return events


def adversarial_stream(seed=7):
    """异常 / 对抗订单流：重复号、零量零价、未知撤改、结构畸形、
    越界整数、FOK 边界、编号复用等，覆盖全部拒绝原因码。"""
    rng = __import__("random").Random(seed)
    events = []

    # 1. 结构畸形（binding 与参考引擎都必须归为 BAD_EVENT）
    events.append((1, 2, 3))                       # 长度不足
    events.append((0, 1, 1, 0, 100, 10, 11))       # 长度过长
    events.append(("x", 1, 1, 0, 100, 10))         # 非整型字段
    events.append((0, "y", 1, 0, 100, 10))
    events.append(None)                            # 非序列
    events.append((0, 1, 1, 0, 100, None))
    events.append((99, 1, 1, 0, 100, 10))          # 非法事件类型
    events.append((0, -(1 << 63), 1, 0, 100, 10))  # id 越下界

    # 2. 正常挂单打底
    events.append(E.new_order(1, E.SIDE_BUY, E.TYPE_LIMIT, 100, 10))
    events.append(E.new_order(2, E.SIDE_BUY, E.TYPE_LIMIT, 100, 5))
    events.append(E.new_order(3, E.SIDE_SELL, E.TYPE_LIMIT, 120, 8))

    # 3. 重复单号（1/2/3 均活跃）
    events.append(E.new_order(1, E.SIDE_SELL, E.TYPE_LIMIT, 99, 4))
    events.append(E.new_order(3, E.SIDE_BUY, E.TYPE_IOC, 1, 1))

    # 4. 零 / 负数量与价格
    events.append(E.new_order(10, E.SIDE_BUY, E.TYPE_LIMIT, 100, 0))
    events.append(E.new_order(11, E.SIDE_BUY, E.TYPE_LIMIT, 0, 10))
    events.append(E.new_order(12, E.SIDE_BUY, E.TYPE_LIMIT, -5, 10))
    events.append(E.new_order(13, E.SIDE_BUY, E.TYPE_LIMIT, 10, -3))
    events.append(E.new_order(14, 99, E.TYPE_LIMIT, 10, 3))    # 坏方向
    events.append(E.new_order(15, E.SIDE_BUY, 99, 10, 3))      # 坏类型

    # 5. 未知撤单 / 改单（含从未出现与已终结编号）
    events.append(E.cancel(999))
    events.append(E.modify(999, 100, 5))
    events.append(E.cancel(1))
    events.append(E.cancel(1))            # 二撤：已终结 -> UNKNOWN
    events.append(E.modify(1, 100, 5))    # 改已终结单
    # 编号 1 已终结，允许重新使用
    events.append(E.new_order(1, E.SIDE_SELL, E.TYPE_LIMIT, 130, 6))

    # 6. 改单非法值不得影响原单（对 2 号反复操作后再验证簿子）
    events.append(E.modify(2, 0, 5))      # 坏价 -> 拒绝，原单保留
    events.append(E.modify(2, 100, 0))    # 坏量 -> 拒绝，原单保留
    events.append(E.modify(2, 100, 9))    # 合法改量

    # 7. FOK 边界：恰好可全吃 / 差一股 / 限价够不到
    events.append(E.new_order(20, E.SIDE_BUY, E.TYPE_FOK, 120, 8))   # 全吃 3
    events.append(E.new_order(21, E.SIDE_BUY, E.TYPE_FOK, 120, 100)) # 深度不足
    events.append(E.new_order(22, E.SIDE_BUY, E.TYPE_FOK, 1, 1))     # 价够不到
    events.append(E.new_order(23, E.SIDE_BUY, E.TYPE_IOC, 1, 100))   # 同理 IOC 零成交即撤

    # 8. 随机撒一段混合流，编号在 1000 段避免与前面冲突
    events.extend(mixed_stream(500, seed=seed + 100,
                               price_span=300, max_qty=20))
    # 把混合流编号整体平移到 1000+
    shifted = []
    for ev in events[-500:]:
        shifted.append((ev[0], ev[1] + 1000, ev[2], ev[3],
                        ev[4], ev[5]))
    del events[-500:]
    events.extend(shifted)

    # 9. 越界大整数（PyLong 溢出 -> BAD_EVENT，两套引擎一致）
    events.append((0, 1 << 70, 1, 0, 100, 10))
    events.append((0, 5, 1, 0, -(1 << 70), 10))
    events.append((0, 6, 1, 0, 100, 1 << 70))

    # 10. 布尔值与 list 事件（口径明确接受 bool、接受 list）
    events.append([0, True, True, False, 100, 10])

    rng.shuffle(events[8:8 + 0])  # 占位：保持确定性，不做真打乱
    return events


def deep_book_stream(events_n=400_000, seed=2026, n_levels=400,
                     per_level=80):
    """深厚繁忙簿工作负载（贴近真实高频撮合 / 参数扫描压力）。

    先在 400 个价位上各堆 80 笔挂单（约 3.2 万活跃委托），再注入
    大量撤单 / 改单 / 穿单：撤改随机命中任意价位的委托，使朴素
    Python 的 list.remove 线性扫描与 min/max 全价位扫描充分暴露，
    而 C++ 引擎始终维持 O(log n)/O(1)。
    """
    rng = __import__("random").Random(seed)
    events = []
    next_id = 1

    # ---- 建仓：买卖两侧各 n_levels 个价位、每价位 per_level 笔 ----
    mid = 10_000
    for k in range(n_levels):
        bid_p = mid - (k + 1)
        ask_p = mid + (k + 1)
        for _ in range(per_level):
            events.append(E.new_order(next_id, E.SIDE_BUY,
                                      E.TYPE_LIMIT, bid_p,
                                      rng.randint(1, 100)))
            next_id += 1
            events.append(E.new_order(next_id, E.SIDE_SELL,
                                      E.TYPE_LIMIT, ask_p,
                                      rng.randint(1, 100)))
            next_id += 1

    # ---- 交易期：撤 / 改 / 穿单混合，编号覆盖整个活跃簿 ----
    for _ in range(events_n):
        roll = rng.random()
        if roll < 0.4:
            # 撤单：随机命中历史编号（部分已终结 -> UNKNOWN 路径）
            target = rng.randint(1, next_id - 1)
            events.append(E.cancel(target))
        elif roll < 0.7:
            # 改单：随机改价 / 改量，命中任意价位
            target = rng.randint(1, next_id - 1)
            side_guess = rng.choice((E.SIDE_BUY, E.SIDE_SELL))
            base = mid if side_guess == E.SIDE_BUY else mid
            events.append(E.modify(
                target,
                max(1, base + rng.randint(-(n_levels + 50),
                                          n_levels + 50)),
                rng.randint(1, 100)))
        else:
            # 新委托：限价 / IOC / FOK，价格围绕中价，制造部分穿单
            otype = rng.choice((E.TYPE_LIMIT, E.TYPE_IOC, E.TYPE_FOK))
            side = rng.choice((E.SIDE_BUY, E.SIDE_SELL))
            price = mid + rng.randint(-(n_levels + 20), n_levels + 20)
            events.append(E.new_order(next_id, side, otype,
                                      max(1, price), rng.randint(1, 200)))
            next_id += 1
    return events


def cancel_all_then_verify():
    """全撤后簿子必须为空、内存池槽位全部可复用。"""
    events = []
    for oid in range(1, 201):
        events.append(E.new_order(oid, E.SIDE_BUY, E.TYPE_LIMIT,
                                  50 + (oid % 10), oid))
    for oid in range(1, 201):
        events.append(E.cancel(oid))
    return events
