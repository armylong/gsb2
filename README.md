# touledger — 充电会话分时计价与设备分类核算

把充电记录按「会话内匀速用电」拆到每段计价时间和每类设备，输出每类设备各价段的
用量、计费金额和相关会话。核心用 C++17 写成，经纯 C ABI + `ctypes` 直接给
Python 调用，不依赖任何第三方库；`touledger/reference.py` 是一个刻意写得很直白
的纯 Python 对照实现，用来把口径固定在一处。

所有算术都是整数，所以结果不受浮点误差影响，也不受「一批算还是分几批算」影响：

| 量 | 单位 | 分辨率 |
| --- | --- | --- |
| 电量 `energy_eu` | 1e-4 kWh | 0.1 Wh |
| 电价 `price_pu` | 1e-4 元/kWh | 0.0001 元 |
| 金额 `amount_au` | 1e-8 元 | 精确值 |
| 分 `amount_cents` | 1e-2 元 | 按 (天, 设备类, 价段) 单元四舍五入 |

## 快速上手

```bash
./build.sh                                   # 编译 touledger/libtouledger.dylib
python3 -m unittest discover -s tests -v     # 45 项单测（口径 + 快慢对照）
python3 benchmarks/bench.py                  # 200 万会话 + 20 万查询
```

```python
from touledger import Ledger, Tariff, SessionRecord, Amendment

tariff = Tariff(
    [(0, 0.30), (8 * 3600, 0.70), (22 * 3600, 0.45)],
    labels=["谷", "峰", "平"],      # 只影响显示，改名字不会动任何电量
    tz_offset=8 * 3600,             # 本地自然日
)
ledger = Ledger(tariff, device_classes={101: 0, 102: 1}, default_class=2)

ledger.ingest([
    SessionRecord(id=1, device=101, start=1799990000, end=1800003600,
                  energy_kwh=36.0),
])
ledger.amend([
    Amendment(id=1, at=1799995000, seq=0, fields=("energy",), energy_kwh=38.5),
])

report = ledger.report()                 # 按 (设备类, 价段) 汇总
for row in report:
    print(row.cls, row.seg, row.kwh, row.amount, row.session_count)

ledger.report_daily()                    # 再按天拆开
ledger.related(0, 1)                     # 落进 (类 0, 价段 1) 的会话 id
ledger.alloc(1)                          # 单条会话的分段结果
ledger.cell_query([(0, 1, 20859, 20890)] * 200_000)  # 批量单格查询
```

## 口径

- **半开区间**：会话是 `[start, end)`。结束恰好落在分界上时，后面那一段不再
  计入；开始恰好落在分界上则整段计入新价段。
- **匀速用电**：区间按本地自然日和价段切分后，按经过秒数比例分配电量：
  `第 i 段 = floor(E*cum_i/T) - floor(E*cum_{i-1}/T)`。余数落在最后一段，
  因此各段电量**精确加总等于会话电量**，且只取决于这条会话本身。
- **跨午夜 / 跨多日**：按本地日（`ts + tz_offset`）切分，一天一行，绝不会把
  跨日会话的时长算进错误的一天。
- **同刻更正**：最多条更正按 `(at, seq, payload)` 全序重放。`at` 是更正产生的
  时刻，`seq` 打破同刻并列，再相同则按字段值。因此结果与到达顺序、分批方式
  无关；完全相同的更正是幂等的。
- **更正基线**：每条会话第一次被更正时，会把当时的原始值记为基线；之后所有
  更正都重放到这个基线上。补报既是「重放日志」而不是「就地改数」，所以重复
  投递、乱序投递、分批投递都收敛到同一状态。
- **只重算受影响的格子**：一次更正只重算该会话新旧分配**不同**的 (天, 类, 价段)
  格子，其余格子的累计值一个字节都不动；`changes()` 只列出真正变化的格子。
- **计价表改名字**：`Tariff.labels` 不参与任何计算，`segment_key()` 也只包含
  起点和价格。改名字后 `report()` 的电量与金额逐位不变。

## 金额与舍入

`amount_au = energy_eu * price_pu` 精确无误差。每天每个 (类, 价段) 单元按
round-half-up 折成一个整数分，报表行则是这些分的和：

- 分是**可加的**：把一个月任意切成若干天区间，各段的分相加等于整月的分；
- 总额与拆分方式无关，永远一致；
- 每一行都给出精确金额 `amount_au` 与舍入差 `rounding_au`，所以残差有明确归属，
  不会凭空消失；
- 2M 会话、31 天、6 段、6 类的完整月账，全部残差合计约 **0.07 元**，即每个格子
  不到一分钱。

## 分批核算

一份原始会话可以任意分片、乱序 ingest：

- 同一批里重复出现的 id 以最后一条为准；
- 已存在的 id 再次 ingest 会替换它的原始基线，但**保留**已收到的更正，并把更正
  重放到新基线上；
- 因此 `ingest(全部)` 与 `ingest(前半); ingest(后半)` 结果逐位相同。

更正同理：`amend(全部)`、`amend(前半)+amend(后半)`、乱序投递都收敛到同一状态。

## 性能

固定负载：2,000,000 条会话（跨 31 天，含 1 小时到 3 天的时长，400 台设备 / 6 类），
200,000 条混合单格查询（随机类、价段、1~27 天窗口）。在本机 Apple Silicon 实测：

| 实现 | 端到端耗时 | 相对纯 Python |
| --- | --- | --- |
| 纯 Python 对照（`ReferenceLedger`） | ~370 s（按采样外推） | 1.0× |
| **C++ 核心** | **~0.56 s** | **~640–700×** |

- 加速比要求 ≥ 12×，实测约 **640–700×**（多次运行）；
- 峰值额外内存要求 ≤ 192 MB，实测约 **105 MB**（多次运行 101–108 MB）；
- 各阶段拆分：ingest ~380 ms，报表 ~2 ms，20 万格查询 ~165 ms。

纯 Python 对照按每会话 / 每查询成本在 2000 条样本上采样后线性外推，因为整月
全量跑一遍要 6 分钟。复现：`python3 benchmarks/bench.py`。

## 内存

核心常驻部分主要是每会话约 36 字节（id、起点、时长、电量、类）加一个 4 字节/槽
的 id 索引，以及 (天, 类, 价段) 单元表。2M 会话实测常驻约 105 MB，远低于 192 MB
上限。

## 目录

```
include/touledger.h      C ABI（同时也是 ABI 文档）
src/touledger.cpp        C++ 核心：切分、增量更新、报表、批量查询
touledger/core.py        公开对象（Tariff / Ledger / Report）与 ctypes 绑定
touledger/reference.py   纯 Python 对照实现（定义口径）
touledger/units.py       单位换算与整数化
touledger/_library.py    定位并加载共享库
tests/                  口径、边界、更正、分批、快慢对照
benchmarks/             端到端基准与 RSS 采样
```
