# 大清单基准与核验结果

本页记录一次可复现的 50 万灯位清单压测。所有数字都可用仓库内脚本重跑。

## 复现步骤

```bash
# 一键复现：生成→确定性校验→分块等价→完整性与内存验收
node bench/verify.js
# 退出码 0 表示所有验收项通过，并打印紧凑 JSON 结论

# 分步执行：
node bench/generate.js --fixtures 500000 --scenarios 1000 \
  --out tmp/large-manifest.txt
node --expose-gc --max-semi-space-size=2 bench/bench.js tmp/large-manifest.txt
SLM_VERIFY_SPLITS=1 node --expose-gc bench/bench.js tmp/large-manifest.txt
```

`npm run verify` 与 `node bench/verify.js` 等价；`npm test` 跑单元测试，
`npm run test:memory` 跑 50 万灯位内存验收（默认在普通测试中跳过）。

`bench.js` 末尾的 `withinBudget` 为 `true` 表示「峰值 RSS − 基线 RSS」不超过
`SLM_BUDGET_MIB`（默认 128 MiB），并在超预算时以退出码 1 结束。

## 清单构成

| 项 | 值 |
| --- | --- |
| 文件大小 | 33,870,512 字节（32.3 MiB） |
| 行数 | 743,006 |
| 灯位记录 | 500,001 |
| 别名记录 | 200,002 |
| 场景块 | 1,001 |
| 多行说明块 | 5,000+（每条若干行，含中英文混排） |
| 结尾故意布置的失败场景 | 7（缺引用、成环、重名、未收尾） |
| 清单 SHA-256 | `96cb560c1b31c9ef9cc1ff6be51ddd23514cdf9891a72469ac3ee0ba2c60510f` |

引用密度：约 200,000 条 `ref`，其中约 35% 为同段内的前向引用，其余为别名→别名
的链式引用，链深数级且大量交叉。

## 实测（Node v22.23.5，macOS，16 GiB）

分块大小 64 KiB，517 块：

| 指标 | 默认 V8 | `--max-semi-space-size=2` |
| --- | --- | --- |
| 吞吐量 | 38.2 MB/s | 37.7 MB/s |
| 解析 32 MiB 用时 | ~845 ms | ~857 ms |
| 基线 RSS | 17.3 MiB | 16.6 MiB |
| 峰值 RSS | 122.5 MiB | 86.3 MiB |
| **峰值额外内存（相对基线）** | **105.1 MiB** | **69.7 MiB** |
| 解析结束后常驻额外内存 | 105.3 MiB | 69.9 MiB |

`node bench/verify.js` 在全新子进程中测得（同一清单）：基线 17.0 MiB、
峰值 89.6 MiB、**额外 72.5 MiB**、保留 72.6 MiB，`accepted.withinBudget=true`。
| 预算 | 128 MiB | 128 MiB |
| 是否达标 | ✅ | ✅ |

CLI（`bin/slm.js`，会自动以 `--max-semi-space-size=2` 重执行）实测整进程峰值
RSS 约 125 MiB；两种配置均满足「额外内存不超过 128 MB」。

按结构核算（`memoryReport()` 报告的容量字节）：

| 结构 | MiB |
| --- | --- |
| 名称字节 arena（灯位 ID/别名/目标，各存一份） | 14.0 |
| 记录表（灯位 + 别名 + 位置）TypedArray | 27.4 |
| 名称哈希表槽位 | 12.0 |
| **合计保留** | **53.4** |

默认 V8 与常驻之间的差额主要来自 V8 新生代预留与分配器水位；这些空间未被解析器
实际写入，可通过较小的 semi-space 收回（见上表第二列）。

## 结果核验

对同一清单：

- **可执行场景**：1,001 个场景中 994 个 `complete`，各自携带冻结的 SHA-256 指纹；
- **未完整场景**：7 个，均给出原因与位置（见下）；
- **诊断计数**：7 条，分布如下。

| 码 | 数量 |
| --- | --- |
| `E_MISSING_REF` | 2 |
| `E_CYCLE` | 2 |
| `E_DUP_FIXTURE` | 2 |
| `E_UNCLOSED_SCENARIO` | 1 |

未完整场景与原因（摘自 `bench.js` 输出，可逐条复现）：

```
北台993   unresolved references
前台994   unresolved references
后台995   unresolved references
左台996   unresolved references
右台997   contains errors
中台998   contains errors
未收尾台  contains errors
```

其中「缺引用」「成环」「重名」均带 `场景:行:列`；成环场景额外给出规范化环路
路径（如 `a -> b -> c -> a`）。

## 分块一致性核验

对整份 32 MiB 清单，分别以 **1 字节、3 字节、17 字节、64 字节、1 KiB、64 KiB+1**
的块宽切分导入，并与整份导入比对场景状态、指纹、计数与全部诊断：

| 块宽 | 结果 |
| --- | --- |
| 1 B | 完全一致 |
| 3 B | 完全一致 |
| 17 B | 完全一致 |
| 64 B | 完全一致 |
| 1 KiB | 完全一致 |
| 64 KiB + 1 | 完全一致 |

1 字节切分意味着每一个多字节中文字符都被切开过，结果仍与整份导入完全相同。
等价性摘要（场景状态+指纹+计数+全部诊断）的 SHA-256：
`da089405973247543aea662194bdf87a61fa52637d81c6f8754cf0923b4e99c5`
（`bench/verify.js` 的 `splitEquivalence.wholeSnapshot` 同值）。

## 说明

- 生成器与解析均无随机性依赖：`generate.js` 用固定种子的线性同余序列，解析不
  引入时间或哈希表遍历顺序依赖。
- 报告中的「额外内存」= 峰值 RSS − 基线 RSS；基线在加载模块并 GC 后测量，因此
  不把 Node 运行时本身计入。
- 失败场景排在清单末尾，确保成功部分先完成；这同时验证了「完成后不回改、后续只
  补旧引用」的行为。
- `bench/verify.js` 的 `accepted` 字段逐项断言：生成确定性、六种块宽等价、
  灯位行数、可执行场景占比、未完整场景存在、内存达标，以及缺引用/成环/重名三类
  诊断均出现。任何一项为假，进程以退出码 1 结束。
