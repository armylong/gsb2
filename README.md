# gsb2 · 热加工台多工位工序概率批量计算

工坊热加工台对每一小段作品持续给出工序判断。每段的工序后验概率是一条
**一阶马尔可夫滤波(HMM 前向)** 链: 给定上一段后验, 经转移矩阵预测、再用
本段发射概率加权归一化。历史段不可丢, 但又怕单台设备顺序等待设备回传太慢,
因此需要用 Python 把多个工位一起算, 并正确处理乱序上传、局部重叠、填充、
真停机、槽位复用与缺历史。

本仓库提供**同一概率模型下的两条计算路径**, 并保证结果一致:

| 路径 | 实现 | 用途 |
| --- | --- | --- |
| 参考路径 | `thermal/reference.py` `ReferenceEngine` | 逐工位、严格按原始作品编号顺序计算, 正确性基准 |
| 批量路径 | `thermal/columnar.py` `ColumnarBatchEngine` | 多工位并行、列式紧凑存储, 支持乱序/重叠/暂停/槽位复用/缺历史回填 |

另有一个字典版批量引擎 `thermal/batch.py` `BatchEngine`, 语义与列式版相同,
用于交叉校验, 但内存随待处理 Python 对象数增长, 生产应使用列式版。

## 模型

`thermal/model.py` 的 `ProcessModel` 封装:

* 发射概率 `emission(x) = softmax(x @ W + b)`;
* 转移矩阵 `A`(行随机) 与初始先验 `pi`;
* 滤波原语 `filter_step`(单工位) 与 `filter_batch`(跨工位批量)。

两条路径都调用这组原语, 因此在同一输入序列上浮点运算一致。`filter_batch`
走矩阵乘, 与逐行 `filter_step` 的 BLAS 内核差异在 1e-12 量级, 远低于业务
阈值 **1e-7**。

可用 `ProcessModel.random(seed, K, F)` 生成可复现模型, 或用 `to_npz /
from_npz` 持久化。

## 核心语义

* **原始作品编号归位**: 一切以 `seq_no` 为准。上传记录可任意乱序、局部重叠;
  同一 `(工位, 代次, seq_no)` 重复上报被静默去重, **不会让后续确认移位**。
* **填充 vs 真停机** (`records.Kind`):
  * `FILL` 填充位置: 不产出概率、不触碰信念, 仅占位推进编号;
  * `STOP` 真停机: 历史链断开, 不产出概率; 下一个真实段从先验重启并显式
    打上 `Flag.MISSING_HISTORY`。
* **工序确认点**: `confirm` 给定硬标签, 本段后验钉为独热, 作为后续段历史。
* **缺历史与回填**: 乱序缺口期间, 对缺口之后已到段先产出带
  `MISSING_HISTORY` 的临时结果(tentative); 缺口补齐后从缺口处重算, **只
  替换尚未最终化的临时结果**(revised), 已最终化且被下游消费的结果不变。
* **槽位复用**: 工位以 `(station, generation)` 标识一个生命周期。调用
  `release(station, generation)` 或直接以更大代次上报, 新工位占用同一槽位
  时拿到干净状态, 概率不受前一个工位影响。

## 用法

### 对象接口(单条记录, 适合测试与低频场景)

```python
from thermal import ProcessModel, ColumnarBatchEngine, SegmentRecord, Kind

model = ProcessModel.random(seed=0)
eng = ColumnarBatchEngine(model, sink=lambda kind, r: print(kind, r.seq_no, r.probs))
records = [
    SegmentRecord(station="W1", seq_no=i, generation=0,
                  kind=Kind.NORMAL, features=x_i)
    for i, x_i in enumerate(features)
]
eng.ingest_vectorized(records)          # 可乱序、可分批、可重复
```

### 高速流式数组接口(生产推荐)

直接喂 numpy 数组块, 不构造逐段 Python 对象; 连续段处理完立即 compact 回收,
常驻内存只与"在途工位数 × 未消化窗口"相关, 不随累计段数增长:

```python
eng.ingest_arrays(
    station="W1", generation=0,
    seq_no=np.arange(start, end),       # (L,) 可乱序
    features=X[start:end],              # (L, F)
    kind=None,                          # (L,) 缺省全 NORMAL
    confirm=confirm_array,              # (L,) -1 表示无确认
)
```

## 性能(百万段 / 上千在途工位)

`bench/benchmark.py` 以分块流式方式对照参考路径与列式引擎, 用
`tracemalloc` 度量引擎峰值额外内存:

```bash
python3 -I bench/benchmark.py
python3 -I bench/benchmark.py --segments 1000000 --stations 1000 --chunk 20000
```

典型结果(Apple Silicon, Python 3.12, numpy 2.x):

```
列式引擎吞吐 / 参考吞吐 ≈ 1.7x – 2.0x   (要求 >= 1.5x)
列式引擎峰值额外内存      ≈ 64 MB        (要求 <= 80 MB)
```

即使在最坏的"上千工位各积压数百缺口临时段"场景下, 因临时结果也采用列式
numpy 存储, 峰值内存仍约 62 MB。

## 测试

```bash
PYTHONPATH=. python3 -m unittest discover -s tests
```

* `test_equivalence.py` — 两条路径在乱序/重叠/填充/停机/确认/缺历史/槽位
  复用下与参考路径逐段对比, 概率绝对误差 <= 1e-7;
* `test_stress.py` — 30 种长短组合 + 暂停重开 + 输入重排的随机压力测试;
* `test_columnar.py` — 列式引擎与参考路径、字典引擎交叉校验;
* `test_streaming.py` — 流式数组入口一致性、去重、compact 回收、列式临时区。

## 目录

```
thermal/
  model.py       共享概率模型与滤波原语
  records.py     记录/结果/标记/工位状态数据定义
  reference.py   参考路径(逐工位顺序基准)
  batch.py       字典版批量引擎(交叉校验用)
  columnar.py    列式批量引擎(生产实现, 含 ingest_arrays)
tests/           31 个 unittest 用例
bench/           内存与吞吐基准
```
