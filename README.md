# alignfast

在 Python 里对齐一批带时间戳的地面传感器读数：按任意顺序提交查询时间，
返回读数、来源记录位置（原始上送下标）和缺测标记。C++ 快路径负责重活，
纯 Python 实现作为慢对照，两者逐位一致。

## 30 秒上手

```bash
python build.py --install        # 编译 native/align_core.cpp（可选，不编译就走 Python 慢路径）
python verify.py                 # 构建 + 单测 + 差分模糊 + 基准
python examples/align_cli.py --sample   # 命令行小样例
```

```python
from alignfast import AlignIndex, Gap, Mode

index = AlignIndex(timestamps, values, series,          # 任意顺序上传
                   gaps=[Gap(0, 4.0, 6.0)],             # 声明断档（半开区间）
                   max_gap=30.0)                        # 间隔超过它就视为断档
result = index.query(query_times, query_series, mode=Mode.LINEAR)

result.values           # array('d') 读数，缺测处为 NaN
result.positions        # array('q') 来源记录在原始输入里的下标
result.right_positions  # array('q') 插值右端记录下标（非插值处为 -1）
result.kinds            # array('B') exact / hold / interp / missing
result.reasons          # array('B') 缺测原因
result.missing          # array('B') 1 = 缺测
```

输入端可直接用 `array.array`（零转换），也可以传 NumPy 数组（按字节拷贝）
或普通列表。索引在构建时复制数据，之后改原数组不影响结果。

## 口径（快路径与慢实现完全一致）

- 每条序列按 `(时间戳, 原始位置)` 排序；同一时间点重复上送时，**位置最大
  的那条（最后一次上送）** 是代表记录，只保留一条。
- 查询落在某条记录的精确时间上：返回该记录读数，`kind=exact`。
- 落在两条记录之间：
  - `hold`：取左侧记录读数，`kind=hold`；
  - `linear`：在两侧读数间线性插值，`kind=interp`，并给出右端来源记录。
- 缺测（`missing=1`，读数 NaN，来源位置 -1）：
  - 早于该序列第一条记录 → `before_start`；
  - 晚于该序列最后一条记录 → `after_end`（绝不把最后一条读数外推）；
  - 落在声明断档覆盖的相邻记录区间内 → `gap`；
  - 所需读数本身是 NaN → `no_reading`；
  - 序列不存在或没有记录 → `no_series`；
  - 查询时间 NaN → `bad_time`（±inf 按 before/after 处理）。
- 相邻记录区间 `(t[i], t[i+1])` 与任一声明断档 `[start, end)` 有交叠，或宽度
  超过 `max_gap`，该区间即视为断档区间；区间内任意时间都缺测，两侧一致。

所有比较与插值表达式在 C++ 与 Python 里逐字相同，构建时关闭 FMA 收缩，
因此重复查询、冷启动与复用已有索引的结果逐位一致。

## 并行与复用

索引构建完成后是只读的；`query()` 不加锁、不分配索引内部内存，多个线程可以
同时用同一个索引查询不同批次，也可以反复查询同一批次，结果与冷启动一致。

## 目录

```
alignfast/            Python 包（spec 口径、reference 慢实现、core 公共 API、_native ctypes 桥）
native/align_core.*   C++ 快路径（头文件即 ABI）
tests/                单测：口径、一致性、并行/复用、快慢对照、边界与校验
benchmarks/bench.py   端到端基准（1M 记录 / 500k 查询，含内存采样）
examples/             命令行样例
docs/DESIGN.md        设计与性能取舍说明
```
