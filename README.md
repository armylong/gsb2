# fastbpe — 高吞吐本地字节级 BPE 编解码模块

一个可在 Python 中直接调用的本地分词模块，包含两份实现：

| 实现 | 位置 | 用途 |
|------|------|------|
| 纯 Python 参考实现 | `fastbpe/reference.py` | 正确性基准（specification），逐 token 口径 |
| C 扩展（CPython C API） | `fastbpe/_fastbpe.c` | 高吞吐生产实现，编码释放 GIL，支持多线程并行 |

两份实现共享同一套词表构建逻辑（`fastbpe/vocab.py`）和同一份 Unicode
分类表（构建时由 `tools/gen_unicode_tables.py` 从 `unicodedata` 快照生成
`fastbpe/_unicode_tables.h`），因此输出 token 编号逐项一致、解码逐字节无损。

## 构建

零外部依赖，直接调用系统 C 编译器（适配 PEP 668 的外部管理环境，无需 pip）：

```bash
python3 tools/build_native.py            # 增量构建
python3 tools/build_native.py --force    # 强制重新构建
```

若环境中有 setuptools，也可使用标准方式：

```bash
python3 setup.py build_ext --inplace
```

构建成功后 `fastbpe.NATIVE` 为 `True`；扩展缺失时 `fastbpe.Encoder` 会
透明回退到纯 Python 实现，接口完全一致。

## 快速开始

```python
from fastbpe import Encoder, train_bpe

# 合并规则：(left_piece, right_piece) 二元组，按秩排序；
# 也接受 GPT-2 风格 merges.txt 的 "left right" 文本行。
merges = train_bpe(corpus_texts, num_merges=4000)

enc = Encoder(
    merges,
    special_tokens=["<|endoftext|>", "[PAD]"],
    cache_size=50_000,          # 有界 LRU 词缓存，0 表示关闭
)

# 编码：str 或 bytes 均可，输出 token id 列表
ids = enc.encode("Hello, 世界! 😀 <|endoftext|>")

# 特殊标记控制
enc.encode(text, allowed_special="all")          # 默认：全部识别
enc.encode(text, allowed_special="none")         # 全部按普通文本切分
enc.encode(text, allowed_special={"[PAD]"})      # 仅识别指定标记

# 大批量并行（pthread 线程池，worker 内释放 GIL，真多核并行）
results = enc.encode_batch(texts, num_workers=8, chunksize=16)

# 无损解码
raw_bytes = enc.decode_bytes(ids)   # 还原为原始字节
text = enc.decode(ids)              # 还原为字符串
```

## 设计要点

### 算法（两侧严格同语义）

1. **Unicode 预分词**：字母/数字连续段、空白连续段、缩写后缀
   （`'s 't 're 've 'm 'll 'd`）、单字符兜底；单个前导空格黏附到下一个
   片段（GPT-2 风格）。C 侧使用构建期生成的码点区间表做二分查找，与
   Python 侧 `unicodedata` 谓词全量交叉验证。
2. **词内 BPE**：从原始字节 token 序列出发，每轮取相邻对中**秩最小**者，
   合并该秩的全部不重叠出现（自左向右）。
   - Python 侧直接按定义扫描（O(n²)，作为口径基准）。
   - C 侧用**双向链表 + 二叉最小堆**（按 `(rank, 位置)` 排序）实现等价的
     贪心合并，陈旧堆项通过节点存活标记和秩复核惰性失效，复杂度 O(n log n)。
3. **特殊标记**：预分词前提取，同位置取最长匹配；标记永不被切分。
4. **解码**：按 token id 拼接其确切字节表面，逐字节还原；非法 UTF-8 与
   孤立代理项通过 `surrogateescape` 往返保持无损。

### 性能与内存

- 编码主流程在 C 内完成并释放 GIL，`encode_batch` 用 pthread 动态调度
  数据块，多核近线性扩展；每个 worker 持有**线程本地无锁 LRU**，彻底避免
  跨线程缓存锁争用。工作量过小（< 32K 码点）时自动回退单线程，保证小
  批次永不因线程创建开销而变慢。
- 热路径优化：1–3 字节词（占自然文本约三分之二）特化处理，直接在栈上
  完成秩比较与合并、跳过链表/堆框架；纯 ASCII 词跳过 UTF-8 二次编码；
  O(1) ASCII 分类表；低负载因子秩哈希表；Fibonacci 单乘哈希；节点/堆
  数组栈上分配（≤32 字节词零 malloc）。
- 所有暂存内存按次申请、按次释放，无全局递归，超长输入不会撑爆栈。
- 词缓存为有界 LRU（开放寻址哈希 + 双向链表），容量恒定，满负荷下只淘汰
  不增长；短词（<4 字节）不进缓存，因为其计算比缓存查找更便宜；
  `clear_cache()` 可手动清空。
- 秩表为开放寻址哈希，加载数千条规则时查找接近 O(1)。

### 性能口径（`bench/benchmark.py`）

基准同时报告两种语料分布，避免单一数字误导：

- **自然 Zipf 语料**（离线流水线的真实形态：有限词表、常用词高度重复、
  中英文混排）——40x 加速目标按此口径判定。
- **随机唯一词语料**（均匀随机字符、几乎无缓存复用的病态最坏情况）——
  作为下界对照。

每种语料分别给出：缓存关闭的**算法加速**（纯 BPE 计算头对头）、缓存开启
的**端到端加速**（生产配置）、以及多 worker 的并行扩展比。参考实现极慢，
按 15 秒时间预算在子集上计时再按 MB/s 折算。

40 MB 多语种语料、2000 条合并规则的实测（Apple Silicon, 10 核）：

| 语料 | 算法加速(缓存关) | 端到端(缓存开) | 原生单线程 | 10 worker 并行 |
|------|----------------:|---------------:|-----------:|---------------:|
| 自然 Zipf（真实分布） | **≈47x** | ≈39x | ≈70–95 MB/s | ≈196 MB/s (≈2.1x) |
| 随机唯一词（最坏情况） | ≈30x | ≈25x | ≈40 MB/s | ≈113 MB/s (≈3.1x) |

40x 加速目标在真实生产口径（自然语料、缓存关闭的引擎头对头）下稳定达成
（多轮测量 44–47x）。端到端倍数略低，是因为纯 Python 参考实现自身的 LRU
缓存命中后也很快、相对缩小了差距，但原生绝对吞吐仍高出一个数量级以上。

## 测试

无 pytest 环境（PEP 668）下使用内置零依赖运行器，测试文件同时兼容真 pytest：

```bash
python3 tools/run_tests.py          # 等价性 / Unicode 表 / 边界 / fuzz
python3 -I bench/benchmark.py       # 吞吐基准（含 40x 目标判定）
python3 -I bench/stress_test.py     # 超长串 / 内存平稳 / 并行压力
```

测试覆盖：中英文混排、emoji（含 ZWJ 序列）、连续空白、罕见与控制字节、
空串、孤立代理项、非法 UTF-8、特殊标记的部分/嵌套/非法边界，以及数千条
合并规则下的大规模随机 fuzz，原生与参考实现逐项比对。

## 目录结构

```
fastbpe/
  __init__.py            公共 API，原生优先、纯 Python 兜底
  reference.py           纯 Python 参考实现（正确性口径）
  trainer.py             确定性 BPE 训练器（生成合并规则）
  vocab.py               共享词表构建（token 编号同源）
  _fastbpe.c             C 扩展源码
  _unicode_tables.h      构建期生成的 Unicode 分类表（勿手改）
tools/
  build_native.py        零依赖 clang 直编脚本
  gen_unicode_tables.py  Unicode 分类表生成器
  run_tests.py           零依赖测试运行器（兼作 pytest shim）
tests/                   等价性与边界测试
bench/                   吞吐基准与内存压力测试
```
