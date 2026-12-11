# scoretool — 双评审台打分核对工具

本地命令行工具，核对两个评审台对同一批投稿的排序差异。维护每个稿件的
最高修订分数，并在任意时刻给出五个**确切**的稿件对计数：

| 字段 | 含义 |
| --- | --- |
| `concordant` | 两边顺序一致（左、右分数都严格同向）的对数 |
| `discordant` | 两边顺序相反的对数 |
| `left_only_tie` | 仅左边同分的对数 |
| `right_only_tie` | 仅右边同分的对数 |
| `both_tie` | 两边都同分（分数对完全相同）的对数 |
| `incomplete` | 至少一边分数缺失、未计入上述对数的稿件数 |

五类互斥且穷尽：前五项之和恒等于 `C(完整稿件数, 2)`，每对不同稿件只算一次。

## 构建

```sh
make            # 产出 build/scoretool 与 build/loadgen
make test       # 正确性测试（暴力核对 + 乱序重放 + 边界 + 中规模自检）
make bench      # 性能基准（200 万在册 + 2 万笔更正）
```

无第三方依赖，C++17，默认编译标志零警告。

## 命令协议

每行一条命令，`#` 开头或空行为注释：

```
RESERVE n                 预登记 n 篇（可选，消除哈希扩容峰值）
PUT id rev left right     上报/修订；left/right 为 0..4095 或 "."（缺失）
BEGIN / COMMIT / ROLLBACK 修订单批次
REPORT                    输出当前五个对数 + 缺分数
SELFCHECK                 从全量当前分数 O(n^2) 独立重算并与增量结果核对
MARK / METRICS            清空采样 / 输出 PUT、REPORT 延迟分位数与峰值内存
```

`REPORT` 输出格式：

```
REPORT concordant discordant left_only_tie right_only_tie both_tie incomplete
```

### 修订与缺失语义

- 同一 `id` 以**最高修订号**为准；`rev` 更小或相等的单据直接忽略（幂等），
  因此重复上报同一修订不会产生第二条记录。
- 较新修订可以把某一边或两边分数改回缺失（`.`），该稿件随之移出对数统计、
  计入 `incomplete`；之后补回会重新纳入。
- 分数缺失的稿件不参与任何稿件对，只在 `incomplete` 中计数。

### 批次语义

- `BEGIN` 与 `COMMIT` 之间的 `PUT` 只暂存、不改变报表；期间每次 `REPORT`
  都返回上一批已确认状态（“更正未收齐时仍能查到上一批完整结果”）。
- `COMMIT` 按修订号规则整体应用，下一次 `REPORT` 反映这批更正的全部影响。
- `ROLLBACK` 作废本批。
- 因为应用只取决于修订号而与送达顺序无关，同一批单据任意排列，
  `COMMIT` 后的报表逐字节一致（测试用多轮乱序重放校验）。

## 算法

分数域只有 `4096 × 4096`，用稠密二维 Fenwick 树维护分数对 `(left,right)`
的点频，配合行/列频次数组，增量维护四个聚合量：

- 严格同向对数 `C`：插入/删除时点的**严格小于 + 严格大于**搭档数，
  其中严格大于由二维前缀补集恒等式
  `#(x'>x,y'>y) = N − #(x'≤x) − #(y'≤y) + #(x'≤x,y'≤y)` 求出；
- 左同分对 `R`、右同分对 `Col`：行、列频次的累加；
- 两边同分对 `B`：Fenwick 单点计数（四次前缀和）。

报表时：

```
both_tie        = B
left_only_tie   = R − B
right_only_tie  = Col − B
concordant      = C
discordant      = C(n,2) − C − left_only_tie − right_only_tie − B
```

每次 `PUT` 与每次 `REPORT` 都是 O(log² 4096)，与稿件总数无关。

### 内存布局（200 万稿件）

| 结构 | 占用 |
| --- | --- |
| 二维 Fenwick（4096² × 4 字节） | 64 MiB |
| 开放寻址哈希表（负载因子 0.7，8 字节/槽） | 32 MiB |
| 稠密稿件记录（8 字节/篇） | 16 MiB |
| 编号字节 arena | 约 13 MiB（编号原文连续存放） |
| 行/列数组及其余 | < 1 MiB |

实测峰值约 **157 MiB**（限额 180 MiB）。

## 样本

- `tests/small_sample.txt`：6 篇稿件的手工小样本，注释里给出可手工核算的
  期望值，含重复修订、改回缺失、批次与乱序送达。
- `tests/edge_cases.txt`：空表、单篇、全同分、单边全同分、改回缺失、
  ROLLBACK、旧修订等边界。
- 大样本由 `build/loadgen` 确定性生成（默认 seed=50141）：

```sh
build/loadgen --submissions 2000000 --corrections 20000 \
              --seed 50141 --output big.txt
build/scoretool --metrics < big.txt
```

`--batched B` 可生成每 B 条单据一个批次的版本，用于复现集中到达场景。

## 正确性保障

- `tests/check_small.py` 是**独立**的 O(n²) 暴力参考实现（Python，与 C++
  无共享代码），逐条 `REPORT`/`SELFCHECK` 比对，并可对同一单据流做多种
  乱序重放，验证结果与送达顺序无关。
- C++ 内置 `SELFCHECK` 同样基于全量数据独立 O(n²) 重算，与增量聚合量
  逐项核对（不查询被校验的 Fenwick 树）。
- 随机压力测试混合批次、缺失、改回缺失、旧修订噪声，全部通过暴力核对。

## 实测性能（Apple Silicon, 200 万在册 + 2 万笔更正，每笔后取报表）

| 指标 | 实测 | 限额 |
| --- | --- | --- |
| 峰值 RSS | ≈ 157 MiB | ≤ 180 MiB |
| PUT 延迟 p95 | ≈ 1–2 µs | — |
| REPORT 延迟 p95 | < 1 µs | — |
| 更正+报表合并 p95 | ≈ 2 µs | ≤ 25 ms |

`make bench` 会自动核对内存与 p95 限额并给出 PASS/FAIL。
