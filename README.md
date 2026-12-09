# fastsearch — 本地高性能布尔 / 短语 / BM25 检索引擎

一个可直接从 Python 调用的本地检索引擎，用来替代在十万级文档上跑数千条复杂查询时
慢到不可用、内存占用过高的纯 Python 原型。核心检索逻辑全部在 C++17 原生扩展中完成，
零第三方运行时依赖（仅需 CPython 头文件和一个 C++ 编译器）。

## 能力

- **十万级文档建库**：紧凑的定宽整数数组倒排索引，无逐 posting 的 C++ 对象开销。
- **布尔组合**：与 / 或 / 非任意嵌套；`not` 是相对整个语料的补集，因此支持纯排除查询。
- **短语临近匹配**：有序相邻 token 匹配，支持重复词、超长短语。
- **BM25 top-k**：标准 rank-1 变体（`k1=1.2, b=0.75`，Lucene 风格 IDF），
  同分按文档编号升序稳定排序。
- **逐条精确对齐**：原生引擎与纯 Python 参考实现返回的文档编号、顺序 100% 一致，
  得分在浮点容差（`1e-9`）内一致。
- **数量级加速 + 内存压缩**：在 10 万文档 / 650 万 token / 3000 条混合复杂查询的
  端到端基准上，相对纯 Python 参考实现约 **140x 加速**，索引内存约 **8.6x 压缩**。

## 查询语言

查询是普通的嵌套 tuple（也可用 `fastsearch.query` 的构造器）：

```python
("term", "word")
("and", q1, q2, ...)
("or",  q1, q2, ...)
("not", q)
("phrase", "word1", "word2", ...)
```

`search(query, k)` 返回 `[(docid, score), ...]`，按分数降序、同分 docid 升序排列。

## 快速开始

```bash
# 零依赖构建：clang++ + python3-config，产物为 fastsearch/_native*.so
./build_native.sh
```

```python
import fastsearch

eng = fastsearch.Engine()
eng.add_doc(0, ["alpha", "beta", "gamma", "alpha"])
eng.add_doc(1, ["beta", "gamma", "delta"])
eng.add_doc(2, ["alpha", "alpha", "beta"])
eng.freeze()                       # 构建紧凑索引（幂等）

eng.search(("term", "alpha"), k=10)
eng.search(("and", ("term", "alpha"), ("not", ("term", "delta"))), k=5)
eng.search(("phrase", "alpha", "beta"), k=10)
eng.reset()                        # 清空，可在同一对象上重新建库
```

也可用构造器让查询更易读：

```python
from fastsearch.query import term, and_q, or_q, not_q, phrase
q = and_q(or_q(term("a"), term("b")), not_q(phrase("c", "d")))
```

有 setuptools 的环境也可以用标准方式构建：`python3 setup.py build_ext --inplace`。

## 架构

| 组件 | 作用 |
| --- | --- |
| `fastsearch/reference.py` | 纯 Python 参考实现，定义全部检索语义，作为正确性 oracle |
| `fastsearch/fastsearch_engine.hpp` | 与 CPython 解耦的 C++17 算法核心（紧凑索引、bitset 布尔、短语、BM25、top-k） |
| `fastsearch/_native.cpp` | CPython C API 绑定层，负责查询树解析和结果对象构造 |
| `fastsearch/query.py` | 查询 tuple 构造辅助 |

关键设计：

- **紧凑索引**：所有 posting、词频、位置都存放在引擎级扁平 `uint32` 数组中，
  每个 term 用偏移区间切片，避免海量小对象的内存和缓存开销。
- **bitset 布尔求值**：每个文档一位，与/或为按字 AND/OR，非为按字 NOT，
  纯排除和宽 OR 查询不再物化上万元素的 id 向量；最后按升序枚举置位 bit。
  极性传播与参考实现严格同构（NOT 翻转极性，AND/OR 操作符不翻转）。
- **线性 BM25 累加**：IDF 在 freeze 时预计算；评分按 term 的有序 posting 线性归并，
  候选集用位图标记，消除逐候选二分查找。
- **top-k 堆**：一次 `make_heap` 线性建堆后只在更优时替换，纯排除（零正分）查询
  直接取有序候选的前 k 篇。
- **短语匹配**：先对各词文档集合从最稀有词起求交，再用单调游标线性取位置 span，
  仅在含全部词的少量文档上做相邻检查。

## 测试

```bash
python3 -I tests/test_correctness.py   # 原生 vs 参考，逐条/逐分对齐
python3 -I tests/test_stability.py     # 反复建库、空库、超长查询、输入校验
python3 -I tests/test_fuzz.py          # 多规模随机语料 + 随机查询模糊测试
clang++ -O2 -std=c++17 -I fastsearch tests/native_core_test.cpp -o /tmp/nct && /tmp/nct
```

## 性能基准

```bash
BENCH_DOCS=100000 BENCH_QUERIES=3000 python3 -I bench/benchmark.py
```

代表性结果（Apple Silicon，10 万文档 / 650 万 token / 3000 条混合复杂查询）：

| 指标 | 纯 Python 参考 | 原生引擎 |
| --- | --- | --- |
| 建库耗时 | ~1.8 s | ~0.22 s（~8x） |
| 索引占用 | ~457 MB（Python 对象） | ~53 MB（紧凑数组，~8.6x） |
| 3000 查询端到端 | ~84 s | ~0.58 s（**~144x**） |
| 命中数 | 63758 | 63758（完全一致） |

> 基准中的进程峰值 RSS 因两个引擎在同一进程内、参考引擎内存仍驻留而偏高；
> `index_bytes` 给出的 457 MB → 53 MB 才是索引结构本身的真实占用对比。
