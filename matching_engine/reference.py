"""
纯 Python 参考撮合引擎 —— 全部规则的"口径源头"与性能基线。

实现刻意保持开发初期"能跑通规则即可"的最朴素写法，零数据结构优化，
忠实代表题目中回放一次太慢的那个本地纯 Python 原型：
- 全部委托就是一个普通 list（Order 对象），没有任何 id 哈希索引，
  按 order_id 查找委托靠线性遍历；
- 没有价位索引：每撮合一笔都现场扫描全部委托挑最优对手价与队头；
- 撤单 / 改单靠 list 线性查找 + list.remove 移动元素；
- 盘口、FOK 预检全部实时遍历，不缓存任何聚合量；
- 不做预分配、内存池、堆、树或批处理。

因为每个操作都随活跃委托数线性增长，在深厚簿上它会明显变慢——
这正是需要 C++ 加速引擎（fast.FastEngine）的原因。后者用红黑树
维护价位、开放寻址哈希维护 id、侵入式队列与内存池做到 O(log n)/O(1)，
但每一条成交、拒绝与盘口都与本实现逐字段完全一致。

撮合规则
========
1. 价格优先、同价时间优先（FIFO，以入簿先后为准）。
2. 限价单（TYPE_LIMIT / GTC）：先吃对手盘，残量挂单。
3. IOC（TYPE_IOC）：先吃对手盘，残量直接撤销，绝不挂单。
4. FOK（TYPE_FOK）：若不能按限制价一次性全额成交，整单拒绝
   （REJ_FOK_CANNOT_FILL），不产生任何成交；否则一次性全吃。
5. 撤单：目标不存在或已终结 -> REJ_UNKNOWN_ID，否则从委托列表摘除。
6. 改单：目标不存在 -> REJ_UNKNOWN_ID；新价/新量非法 -> BAD_PRICE/
   BAD_QTY 且原单保持不变；校验通过后等价于"撤原单 + 同编号限价单
   重新排队"，时间优先顺位排到新队列末尾；若新价格穿越对手盘则立即
   撮合。
7. 成交价永远取挂单方（maker）价格。
8. 每个输入事件处理完后（含被拒绝事件）产生一条盘口快照（若开启）。
"""

from . import events as E

_INT64_MIN = -(1 << 63)
_INT64_MAX = (1 << 63) - 1
_UINT64_MOD = 1 << 64


def _wrap_int64(x):
    """把任意 Python 整数按 2^64 位宽有符号截断（与 C++ 绑定同口径）。"""
    x &= _UINT64_MOD - 1
    if x >= 1 << 63:
        x -= _UINT64_MOD
    return x


class Order:
    """一笔挂在簿子上的委托（朴素可变对象）。"""

    def __init__(self, order_id, side, price, qty, seq):
        self.id = order_id
        self.side = side
        self.price = price
        self.qty = qty          # 剩余数量
        self.seq = seq          # 首次入簿序号（FIFO 依据）

    def __repr__(self):
        return (f"Order(id={self.id}, side={self.side}, price={self.price}, "
                f"qty={self.qty}, seq={self.seq})")


class ReferenceEngine:
    def __init__(self, record_snapshots=False):
        self.record_snapshots = bool(record_snapshots)
        self.reset()

    def reset(self):
        # 唯一的簿记结构：活跃委托的普通 list，无任何辅助索引
        self.orders = []
        self.trades = []
        self.rejects = []
        self.snapshots = []
        self.seq = 0

    # ------------------------------------------------------------------ #
    # 朴素线性簿记
    # ------------------------------------------------------------------ #
    def _find(self, order_id):
        """按 id 线性查找活跃委托；不存在返回 None。"""
        for order in self.orders:
            if order.id == order_id:
                return order
        return None

    def _best_level_head(self, opp_side, limit_price, taker_side):
        """现场扫描全部对手委托，返回最优价位上入簿最早的委托。

        价格优先：买单取最低卖价、卖单取最高买价；
        时间优先：同价位取 seq 最小（入簿最早）者。
        限制价之外的对手单不可成交，返回 None。
        """
        best_price = None
        for order in self.orders:
            if order.side != opp_side:
                continue
            if taker_side == E.SIDE_BUY:
                if order.price > limit_price:
                    continue
                if best_price is None or order.price < best_price:
                    best_price = order.price
            else:
                if order.price < limit_price:
                    continue
                if best_price is None or order.price > best_price:
                    best_price = order.price
        if best_price is None:
            return None, None
        # 同价位队头：入簿序号最小
        head = None
        for order in self.orders:
            if order.side == opp_side and order.price == best_price:
                if head is None or order.seq < head.seq:
                    head = order
        return best_price, head

    def _fok_feasible(self, side, limit_price, need):
        """FOK 预检：限制价范围内对手盘有效总量是否足够（实时遍历）。"""
        opp_side = E.SIDE_SELL if side == E.SIDE_BUY else E.SIDE_BUY
        for order in self.orders:
            if order.side != opp_side:
                continue
            if side == E.SIDE_BUY and order.price > limit_price:
                continue
            if side == E.SIDE_SELL and order.price < limit_price:
                continue
            need -= order.qty
            if need <= 0:
                return True
        return need <= 0

    # ------------------------------------------------------------------ #
    # 撮合
    # ------------------------------------------------------------------ #
    def _spawn(self, order_id, side, order_type, price, qty):
        """新委托 / 改单重入共用的撮合入口。"""
        if order_type == E.TYPE_FOK and \
                not self._fok_feasible(side, price, qty):
            self.rejects.append((self.seq, order_id, E.REJ_FOK_CANNOT_FILL))
            return

        opp_side = E.SIDE_SELL if side == E.SIDE_BUY else E.SIDE_BUY
        remaining = qty
        while remaining > 0:
            best_price, maker = self._best_level_head(
                opp_side, price, side)
            if maker is None:
                break
            take = remaining if remaining < maker.qty else maker.qty
            # 成交价 = maker 挂单价
            self.trades.append(
                (self.seq, order_id, maker.id, side, best_price, take))
            maker.qty -= take
            remaining -= take
            if maker.qty == 0:
                self.orders.remove(maker)     # list 线性移除

        if remaining > 0 and order_type == E.TYPE_LIMIT:
            self.orders.append(
                Order(order_id, side, price, remaining, self.seq))
        # IOC 残量与完全成交的 FOK：不挂单、不留痕

    # ------------------------------------------------------------------ #
    # 事件入口
    # ------------------------------------------------------------------ #
    def process(self, event):
        self.seq += 1
        seq = self.seq

        # 朴素输入校验：结构必须是 6 元素序列且字段全为整数
        if not isinstance(event, (tuple, list)) or len(event) != 6:
            self._reject_bad(seq, event)
            self._snapshot(seq)
            return
        et, order_id, side, otype, price, qty = event
        if not (isinstance(et, int) and isinstance(order_id, int)
                and isinstance(side, int) and isinstance(otype, int)
                and isinstance(price, int) and isinstance(qty, int)):
            self._reject_bad(seq, event)
            self._snapshot(seq)
            return

        # 越界整数按 64 位有符号截断（与 C++ 绑定同口径），
        # 截断后触及 INT64_MIN 的字段视为不可用
        if order_id <= _INT64_MIN or order_id > _INT64_MAX \
                or min(et, side, otype, price, qty) < _INT64_MIN \
                or max(et, side, otype, price, qty) > _INT64_MAX:
            et = _wrap_int64(et)
            order_id = _wrap_int64(order_id)
            side = _wrap_int64(side)
            otype = _wrap_int64(otype)
            price = _wrap_int64(price)
            qty = _wrap_int64(qty)
        if order_id == _INT64_MIN or _INT64_MIN in (side, otype, price, qty):
            self.rejects.append(
                (seq, 0 if order_id == _INT64_MIN else order_id,
                 E.REJ_BAD_EVENT))
            self._snapshot(seq)
            return

        if et == E.EV_NEW:
            self._process_new(seq, order_id, side, otype, price, qty)
        elif et == E.EV_CANCEL:
            self._process_cancel(seq, order_id)
        elif et == E.EV_MODIFY:
            self._process_modify(seq, order_id, price, qty)
        else:
            self.rejects.append((seq, order_id, E.REJ_BAD_EVENT))

        self._snapshot(seq)

    def _reject_bad(self, seq, event):
        order_id = event[1] if isinstance(event, (tuple, list)) \
            and len(event) > 1 and isinstance(event[1], int) else 0
        if order_id != 0:
            order_id = _wrap_int64(order_id)
            if order_id == _INT64_MIN:
                order_id = 0
        self.rejects.append((seq, order_id, E.REJ_BAD_EVENT))

    def _process_new(self, seq, order_id, side, otype, price, qty):
        if side not in (E.SIDE_BUY, E.SIDE_SELL):
            self.rejects.append((seq, order_id, E.REJ_BAD_SIDE))
            return
        if otype not in (E.TYPE_LIMIT, E.TYPE_IOC, E.TYPE_FOK):
            self.rejects.append((seq, order_id, E.REJ_BAD_TYPE))
            return
        if price <= 0:
            self.rejects.append((seq, order_id, E.REJ_BAD_PRICE))
            return
        if qty <= 0:
            self.rejects.append((seq, order_id, E.REJ_BAD_QTY))
            return
        if self._find(order_id) is not None:
            self.rejects.append((seq, order_id, E.REJ_DUPLICATE_ID))
            return
        self._spawn(order_id, side, otype, price, qty)

    def _process_cancel(self, seq, order_id):
        order = self._find(order_id)
        if order is None:
            self.rejects.append((seq, order_id, E.REJ_UNKNOWN_ID))
            return
        self.orders.remove(order)

    def _process_modify(self, seq, order_id, price, qty):
        order = self._find(order_id)
        if order is None:
            self.rejects.append((seq, order_id, E.REJ_UNKNOWN_ID))
            return
        if price <= 0:
            self.rejects.append((seq, order_id, E.REJ_BAD_PRICE))
            return
        if qty <= 0:
            self.rejects.append((seq, order_id, E.REJ_BAD_QTY))
            return
        side = order.side
        # 校验全部通过后才摘除原单，失败时原单保持不变
        self.orders.remove(order)
        # 等价于同编号限价单重新排队（方向保留），并允许立即穿越撮合
        self._spawn(order_id, side, E.TYPE_LIMIT, price, qty)

    def run(self, events):
        for ev in events:
            self.process(ev)
        return self.result()

    # ------------------------------------------------------------------ #
    # 查询 / 输出
    # ------------------------------------------------------------------ #
    def get_book(self):
        """实时遍历聚合盘口：bids 降序、asks 升序的 (price, total_qty)。"""
        bid_totals = {}
        ask_totals = {}
        for order in self.orders:
            target = bid_totals if order.side == E.SIDE_BUY else ask_totals
            target[order.price] = target.get(order.price, 0) + order.qty
        bids = sorted(bid_totals.items(), reverse=True)
        asks = sorted(ask_totals.items())
        return bids, asks

    def get_orders(self):
        # 与 C++ 口径一致：(side, TYPE_LIMIT, price, qty, seq)
        return {o.id: (o.side, E.TYPE_LIMIT, o.price, o.qty, o.seq)
                for o in self.orders}

    def _snapshot(self, seq):
        if self.record_snapshots:
            bids, asks = self.get_book()
            self.snapshots.append((seq, bids, asks))

    def result(self):
        return {
            "trades": list(self.trades),
            "rejects": list(self.rejects),
            "snapshots": list(self.snapshots),
        }
