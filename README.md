# 工厂对时匹配器 factory_time_matcher

多测线时钟不一致场景下的确定性时间配对器：C++ 内核、Python 直接调用。
针对"一群时间很近的点分开跑和批量跑结果不一致"的问题，匹配口径被完全固定，
同一逻辑输入无论怎么分批、什么顺序、重复多少次，结果都可以逐条比对。

## 固定匹配口径（C++ 与纯 Python 参照逐位一致）

1. 候选对 `(i, j)` 当且仅当 `fabs(L[i] - R[j]) <= tol`（IEEE-754 双精度）。
   NaN 时间戳永不产生候选。
2. 所有候选对按 **(误差, 左编号, 右编号)** 升序排列，按此顺序贪心分配；
   每条左记录、每条右记录最多使用一次。
3. 每条左记录的状态：
   - `0 MATCHED` — 已配对（返回右编号与误差）
   - `1 NO_CANDIDATE` — 允许偏差内没有任何右侧记录
   - `2 TAKEN` — 曾有候选，但都被更高优先级的配对占用

口径是全序确定的：候选集合、排序键、贪心顺序都没有任何随机或依赖
机器状态的因素，因此重复运行、不同分批、不同到达顺序下结果可复现、
可逐条比对（排列不变性按"配对时间戳多重集合"这一固定口径校验，见
`tests/test_matcher.py` 的 `canonical_form`）。

## 构建

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt setuptools
.venv/bin/python setup.py build_ext --inplace
```

## 使用

```python
import factory_time_matcher as fm

m = fm.TimeMatcher(tol=0.05)          # 允许偏差，秒
m.add_left([...])                     # 可多次、左右交替分批送入；编号跨批累计
m.add_right([...])                    # 接受 list 或 numpy 数组
res = m.finalize()                    # 分批边缘不影响结果；计算时释放 GIL

res["status"]          # 每条左记录: 0=matched 1=no_candidate 2=taken
res["right_index"]     # 配对的右编号，未配对为 -1
res["err"]             # 配对误差 |L-R|，未配对为 NaN
res["unmatched_right"] # 未被使用的右记录编号
res["match_count"]
```

也有一次性调用 `factory_time_matcher.match(left, right, tol)`。
单侧记录数上限 2^31-1。同一实例的 `add_*` 非线程安全；不同实例完全独立，
`finalize` 重计算阶段释放 GIL，可在线程池中并行使用。

## 对照测试（小规模独立对照）

```bash
.venv/bin/python -m unittest discover -s tests -v
```

16 项用例覆盖：空输入、重复时间、等距候选、偏差临界（含 2^-k 精确边界）、
NaN/Inf、占用原因（TAKEN）、排列顺序、分批等价、并行独立、三线钟差真实
调用。所有用例以纯 Python 参照 `python/time_matcher_ref.py` 逐条比对
（状态、右编号、误差逐位相等）。

## 性能基准

```bash
.venv/bin/python bench/benchmark.py
```

两百万点（左/右各 1M，含近点簇压力）、8 组混合批次送入，端到端对比
纯 Python 参照，并校验两边结果完全一致。本机实测：C++ 约 0.22 s，
纯 Python 约 3.0 s，加速约 14 倍（要求 ≥10 倍）；新增常驻内存约
118 MiB（预算 224 MiB）。

## 目录

```
cpp/time_matcher.cpp     C++ 内核（pybind11）
python/time_matcher_ref.py  纯 Python 参照实现（正确性 oracle / 性能基线）
tests/test_matcher.py    边缘输入 + 真实调用 + 确定性/分批/并行对照
bench/benchmark.py       两百万点混合批次端到端基准
setup.py                 扩展构建
```
