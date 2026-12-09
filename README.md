# 本地高频订单撮合回放引擎

一个 Python 可直接调用的高性能本地撮合回放引擎。包含两套**逐条输出完全一致**
的实现：

| 实现 | 位置 | 数据结构 | 角色 |
|------|------|----------|------|
| `ReferenceEngine` | `matching_engine/reference.py` | 纯 Python，单 list + 全线性扫描，O(n²) | 规则权威口径 + 性能基线 |
| `FastEngine` | `matching_engine/cpp/`（C++17 扩展） | 红黑树价位 + 开放寻址哈希 + 侵入式 FIFO + 内存池，O(log n)/O(1) | 高性能回放引擎 |

两者的成交明细、拒绝记录、盘口快照、最终簿子、活跃委托逐字段 `==` 相等，
由 `tests/test_parity.py` 的 18 项测试（含 60 组随机 seed 与对抗订单流）守护。

## 快速开始

```bash
python3 build_ext.py          # 零第三方依赖，clang++ 编译 C++ 扩展
python3 -I examples/quickstart.py
python3 -I tests/test_parity.py
python3 -I bench/benchmark.py 50000
```

> 构建无需 setuptools / pip 安装，只用到系统 clang++ 与 Python 头文件。
> 产物为 `matching_engine/_fastengine*.so`，import 时自动加载。

```python
from matching_engine import ReferenceEngine, FastEngine, events as E

events = [
    E.new_order(1, E.SIDE_BUY,  E.TYPE_LIMIT, 100, 10),
    E.new_order(2, E.SIDE_SELL, E.TYPE_IOC,   100, 4),
    E.modify(1, 101, 10),
    E.cancel(99),
]

ref  = ReferenceEngine(record_snapshots=True); ref.run(events)
fast = FastEngine(record_snapshots=True);      fast.run(events)
assert ref.result() == fast.result()           # 逐字段一致
fast.trades        # (seq, 吃单号, 挂单号, 方向, 成交价, 成交量)
fast.rejects       # (seq, 单号, 原因码)
fast.get_book()    # (bids, asks)，(price, total_qty) 的降/升序列表
```

参数扫描热路径可用列式入口（`array('q')` 经 buffer 协议零拷贝，一次拆分、
多次复用）：

```python
from matching_engine.fast import events_to_columns
cols = events_to_columns(events)
FastEngine().run_columns(cols)
```

## 撮合规则（两套实现共同遵守）

1. **价格优先、同价时间优先（FIFO）**，以入簿先后为准。
2. **限价单 GTC**：先吃对手盘，残量挂单等待。
3. **IOC（FAK）**：先吃对手盘，残量直接撤销，绝不挂单。
4. **FOK**：限制价内不能一次性全额成交则整单拒绝（`REJ_FOK_CANNOT_FILL`），
   不产生任何成交；否则一次性全吃。
5. **撤单**：目标不存在 / 已终结 → `REJ_UNKNOWN_ID`，否则立即摘除。
6. **改单**：目标不存在 → `REJ_UNKNOWN_ID`；新价 / 新量非法 →
   `BAD_PRICE` / `BAD_QTY` 且原单保持不变；通过后等价于"撤原单 + 同编号
   限价单重新排队"，时间优先顺位排到新队列末尾，改价穿越则立即撮合。
7. **成交价恒取挂单方（maker）价格**。
8. 每个事件处理完后（含被拒绝事件）产生一条盘口快照（若开启）。

异常订单流口径：重复活跃编号 → `DUPLICATE_ID`（已终结编号可复用）；
零 / 负价格 → `BAD_PRICE`；零 / 负数量 → `BAD_QTY`；坏方向 / 坏类型 /
结构畸形 / 越界整数 → 对应原因码，全部不中断回放。原因码定义见
`matching_engine/events.py`。

## 高性能引擎设计（为什么快）

- **价位红黑树**：买卖各一棵 `std::map<price, level>`，最优价 O(log n)，
  朴素实现是每次全表扫描。
- **侵入式 FIFO 队列**：订单结构内嵌 prev/next 下标，成交、撤单、改单的
  队列摘除 O(1)，朴素实现是 `list.remove` 的 O(n) 元素移动。
- **开放寻址哈希表**：order_id → 订单槽，自定义向后移位删除（无墓碑、
  查找期望 O(1)），朴素实现是按 id 线性查找。
- **内存池 + free-list**：订单 / 价位槽位从 `vector` 分配并循环复用，
  全程无逐笔 new/delete；内存占用与**同时活跃委托数**同阶，而非累计事件数。
- **纯整数运算**：价格、数量全部 int64，无浮点、无对象装箱。
- **列式入口**：`run_columns` 直接读连续 int64 数组，规避逐事件对象解包。

## 性能（Apple Silicon，单核）

`python3 -I bench/benchmark.py 50000` 的代表性结果：

| 场景 | 朴素 Python | C++ 引擎 | 加速比 |
|------|------------:|---------:|-------:|
| A. 浅簿高频撤改（16 固定编号） | 165 万 ev/s | 2039 万 ev/s | ~12x |
| B. 混合订单流（限价/IOC/FOK/撤改） | 7.8 万 ev/s | 992 万 ev/s | ~127x |
| C. 深厚簿撤改穿单（~1.6 万活跃） | 0.46 万 ev/s | 1406 万 ev/s | ~3000x |
| D. 极端穿仓扫单 | 2.1 万 ev/s | 904 万 ev/s | ~435x |

- **代表性回放负载（B/C/D）加速比 127x–3000x，远超 40x 目标**；
- C++ 引擎单核峰值 **~2000 万 events/s**，高出"每秒数十万"目标两个数量级；
- 加速比由"簿子深度 × 线性操作占比"决定：朴素引擎无索引、每操作 O(n)，
  簿子越深、撤改越分散，C++ 的 O(log n)/O(1) 优势越大。浅簿（A）下线性
  扫描本就廉价，加速比最低，这是真实且可解释的边界。

## 内存安全

```bash
python3 build_ext.py --stress     # 产出 ASan + UBSan 二进制
./tests/cpp/stress                # 百万级混合流/穿仓/10万轮撤改/20轮reset
```

压力测试在 AddressSanitizer + UndefinedBehaviorSanitizer 下覆盖：百万级
异常混合流、极端穿仓扫单、同价位十万轮撤改、20 轮 reset 槽位复用、畸形
哨兵输入，全程无越界、无 UB、无崩溃，并在每个检查点校验队列链、价位总量
与哈希表的内部不变量。

## 目录结构

```
matching_engine/
  events.py            # 事件协议、常量、拒绝原因码
  reference.py         # 纯 Python 参考引擎（朴素线性，口径源头 + 基线）
  fast.py              # FastEngine Python 包装 + 列式入口辅助
  cpp/engine.h         # C++17 撮合核心（无 Python 依赖，可独立单测）
  cpp/_binding.cpp     # CPython 绑定
tests/
  streamgen.py         # 确定性订单流生成器（混合/穿仓/撤改/对抗/深厚簿）
  test_parity.py       # 18 项双引擎逐条一致性测试
  cpp/stress_test.cpp  # ASan/UBSan 内存安全压力测试
bench/benchmark.py     # 端到端性能基准
examples/quickstart.py # 上手示例
build_ext.py           # 零依赖构建脚本
```
