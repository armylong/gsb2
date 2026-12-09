"""
撮合回放引擎 —— 事件协议、常量与参考口径定义。

本模块定义两个引擎（纯 Python 参考引擎 ``reference.ReferenceEngine`` 与
C++ 加速引擎 ``fast.FastEngine``）共同遵守的输入 / 输出协议与全部语义，
保证两套实现逐条事件可比对。

输入事件统一使用 tuple（也接受 list），长度必须为 6，字段如下：

    (event_type, order_id, side, order_type, price, qty)

字段含义
--------
event_type : int
    EV_NEW  = 0  新委托
    EV_CANCEL = 1 撤单（此时 side/type/price/qty 字段忽略，可填 0）
    EV_MODIFY = 2 改单（保留原 side，用新 price/qty 重排；type 固定按
                      限价单 GTC 处理）
order_id : int
    委托编号。活跃委托编号唯一：重复编号的新委托按 DUPLICATE_ID 拒绝；
    已终结（全部成交 / 已撤）的编号可被重新使用。
side : int
    SIDE_BUY = 1 / SIDE_SELL = -1
order_type : int（仅新委托有效）
    TYPE_LIMIT = 0 限价单（GTC，未成交部分挂单等待）
    TYPE_IOC   = 1 立即成交否则撤销（IOC / FAK，不挂单）
    TYPE_FOK   = 2 全额成交或撤销（FOK，不能一次性全吃则整单拒绝）
price : int
    以最小变动价位（tick）为单位的整数价格，必须 > 0。
qty : int
    委托数量，必须 > 0（零数量 / 负数量按 BAD_QTY 拒绝）。

输出
----
trades : list[tuple]
    (seq, taker_id, maker_id, side, price, qty)
    seq 为吃单事件的输入序号；side 为吃单方向；成交价取挂单方价格。
rejects : list[tuple]
    (seq, order_id, reason)，reason 见下文 REJ_* 常量。
snapshots : list[tuple]（开启 record_snapshots 时）
    (seq, bids, asks)，bids/asks 为 (price, total_qty) 的降/升序列表，
    每个事件处理后各产生一条（包括被拒绝的事件）。
"""

# ---- 事件类型 ----
EV_NEW = 0
EV_CANCEL = 1
EV_MODIFY = 2

# ---- 买卖方向 ----
SIDE_BUY = 1
SIDE_SELL = -1

# ---- 委托类型 ----
TYPE_LIMIT = 0
TYPE_IOC = 1
TYPE_FOK = 2

# ---- 拒绝原因（两套引擎必须给出完全相同的原因码）----
REJ_BAD_EVENT = 0      # 事件结构非法（长度/类型错误）
REJ_BAD_SIDE = 1       # 方向非法
REJ_BAD_TYPE = 2       # 委托类型非法
REJ_BAD_PRICE = 3      # 价格非正
REJ_BAD_QTY = 4        # 数量非正
REJ_UNKNOWN_ID = 5     # 撤单/改单目标不存在或已终结
REJ_DUPLICATE_ID = 6   # 新委托编号与活跃委托冲突
REJ_FOK_CANNOT_FILL = 7  # FOK 无法一次性全额成交


def new_order(order_id, side, order_type, price, qty):
    """构造一条新委托事件。"""
    return (EV_NEW, int(order_id), int(side), int(order_type),
            int(price), int(qty))


def cancel(order_id):
    """构造一条撤单事件。"""
    return (EV_CANCEL, int(order_id), 0, 0, 0, 0)


def modify(order_id, new_price, new_qty):
    """构造一条改单事件（保留原方向，按限价单重新排队）。"""
    return (EV_MODIFY, int(order_id), 0, 0,
            int(new_price), int(new_qty))
