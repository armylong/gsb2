# 验证报告（任务 50229：印色检测离线批处理）

- 环境：macOS（Darwin 27.2，arm64），Python 3.12.14（homebrew），SQLite 3.54.1，
  多进程启动方式 spawn，10 核；仅使用 Python 标准库。
- 复现命令（仓库根目录）：
  - `python3 -I run_tests.py` —— 30 个 unittest，全部通过（约 7 秒）。
  - `python3 -I run_verify.py` —— 44 项端到端验收，退出码 0（约 1 分钟），
    机器可读明细写入 `work/verify_result.json`，各场景台账/产物在
    `work/acceptance/`。
  - QC 惯用方式同样通过：`PYTHONPATH="$PWD" python3 -m unittest discover -s tests`。
- 以下数字来自 2026-12-12 的最终一次完整运行
  （`work/run_verify_final2.log`、`work/verify_result.json`）。浮点偏差为
  引擎结果与**独立逐条参考** `colorbatch/reference.py`（朴素循环 + 原始五和
  OLS，不复用内核矩合并）之间的最大绝对偏差。

## 1. 需求 5：一百轮随机工作量（批次划分 + 返回顺序变化）

固定 420 个规范样本（含长短四类长度、6 条整段全缺测；回执流另含 36 条
完全重复），每轮独立随机种子：打乱回执顺序、批大小从
`{1,2,3,4,5,8,11,13,17,23,32,47,64}` 与 1~80 随机整数中抽取、打乱块执行
顺序；第 0/20/40/60/80/99 轮使用真实 spawn 进程池（2~3 进程）+
`imap_unordered`。参考值用同一初始参数 `(0.9875, 0.18)` 由独立参考计算一次。

| 指标（100 轮中的最大绝对偏差） | 实测 | 验收线 |
|---|---:|---:|
| 更新参数 gain | `9.90e-14` | `< 1e-5` |
| 更新参数 offset | `6.95e-12` | `< 1e-5` |
| 逐段 bias / mae | `1.33e-15` | `< 1e-5` |
| 逐段 rmse | `6.66e-16` | `< 1e-5` |
| 逐段 max_abs | `0`（逐位相等） | `< 1e-5` |
| 校准后序列逐值 | `0`（420 段 × 全部位置逐位相等） | — |
| 批汇总 bias/mae/rmse/max_abs | `≤ 3.33e-15` | `< 1e-5` |
| 有效点数 n | 完全一致 | 0 |

更强的逐项对齐证据：每一轮把引擎按编号结果与规范顺序一次运行
（`batch_size=10^9`）的 `SampleResult` 做 dataclass 相等比较，
**42000/42000 项次全部完全相等**（含全部多进程轮；pickle 往返不改变
double）。100 轮纯计算耗时 3.3 秒。

批量矩阵另扫 13 种批大小（1/2/3/5/7/8/13/16/32/64/128/240/极大），
参数最大偏差 gain `2.17e-13`、offset `1.56e-11`，校准序列差 `0`，
每种批大小下逐项结果与规范运行精确相等。

## 2. 需求 4：指定边界场景

- **多种批量大小**：见上，13 档全部 PASS。
- **最后一批不足**：240 条、B=7 → 35 块，末块长度 2，PASS；验收脚本显式断言。
- **某些记录完全缺测**：矩阵数据集含 6 条全缺测样本（状态
  `no_valid_measurements`、误差为 null、校准序列全 null、保留编号）；
  另构造 5 条全缺测批次，更新保持 θ0、原因 `no_valid_points`，PASS。
  6000 样本内存测试数据含 30 条全缺测，台账计数与对账正确。
- **停后继续**（真实 CLI 子进程）：
  - 48 样本、24 条额外重复、4 条全缺测；`run --batch-size 7 --stop-after-batches 3`
    干净暂停（21/48 已提交）；`resume --batch-size 11 --workers 2` 完成，
    `reconcile.ok=true`（逐样本校准/指标重算差为 0，参数差 `4.3e-14`）；
    产物对参考最大偏差 offset `2.68e-12`。
  - 重复 `resume` 幂等：报告参数不变，重复计数不膨胀（仍为 12）。
  - 故障注入 `run --crash-after-batch 2`：进程退出码 70，前 2 批（10 条）
    已落盘；`resume --batch-size 4 --workers 2` 恢复，产物对参考
    offset 偏差 `2.68e-12`，且最终参数与“干净停续”路径的 `report.json`
    **逐位相同**（导出按编号确定序规范重折）。
  - 真实 `SIGKILL`：1500 样本、`--batch-size 1`，轮询到第 69 批提交后
    `proc.kill()`（返回码 -9）；`resume --batch-size 13 --workers 2`
    完成，2 个 worker 经 spawn 池归并，reconcile 通过，1500 条产物对
    参考最大偏差 offset `3.36e-11`。
  - **晚到回执**：20 样本先跑 2 批暂停（12/20）；`ingest` 追加含 5 个新
    编号 + 1 条旧样本完全重复的晚到文件（台账变 25 样本、26 回执、
    重复额外 1、待办 13）；`resume` 完成，25 条并集产物对参考最大偏差
    offset `6.39e-13`，先确认的 12 条结果不变。

## 3. 需求 2：长短混杂 / 多进程 / 单独做的逐项对齐

- 手构短样本（4 位置含 1 缺测）与 60/120 位置长样本：短样本单独跑、
  与长样本混批（两种先后）、乱序 rng、`workers=2` 四种路径的
  `SampleResult` 与单独运行**完全相等**。
- 把短样本缺测位替换成 `99999` 脏填充（仍带缺测标记）：段结果、有效
  点数、最终参数全部不变。
- 200 样本切 4 个互不重叠分片（批大小 5/13/7/20）：
  - 进程内逐分片 `run_pipeline` + `merge_outcomes`：对参考 gain 差
    `2.2e-15`、offset `2.9e-13`，200 条逐项精确相等；
  - 真实 spawn 4 进程池，每个进程完整跑一个分片后父进程合并：同样
    PASS（偏差同上量级）。
- 30 个 unittest 中 `tests/test_equivalence.py` 另含 30 轮随机对齐、
  真实 2 进程 `imap_unordered`、分片合并等用例。

## 4. 需求 3：编号、结果与重复诊断

- 完全重复回执：计数 `receipts_total / duplicate_receipts /
  exact_duplicate_receipts` 准确，更新有效点数与去重后规范集一致；
  CLI `diagnostics.jsonl` 逐条给出 `duplicate_diagnostic`（编号、回执
  份数、各指纹）。
- 冲突回执（同编号改一个有效位置）：诊断保留两个 sha256 指纹变体与
  各自份数；默认 `fingerprint` 策略在两种到达顺序下选出同一规范载荷，
  汇总结果与参数一致；`first` 策略如实地以最早到达为准并有测试覆盖。
- 乱序流 + 重复在 100 轮与 CLI 场景中均按稳定编号聚合，
  `results_by_id.json` 始终以编号为键、按编号排序导出。

## 5. 内存预算（额外 128 MB）

全新子进程运行 `cbatch.py run` 处理 `write_stream_jsonl` 生成的
**12000 样本 / 1,534,196 个位置**（长度 1~256 均匀、3% 缺测、40 条
全缺测，输入 JSONL 65.1 MB），`--batch-size 256 --workers 1 --mem-report`
在进程内用 `getrusage(RUSAGE_SELF).ru_maxrss` 以命令启动后的历史峰值为
基线测量：

| 本次最终运行 | 数值 |
|---|---:|
| 额外峰值 RSS | **28.1 MiB**（前几次运行 28.6 / 28.9 MiB，同量级） |
| 进程峰值 RSS | 51.0 MiB（含解释器与导入基线约 23 MiB） |
| CLI 墙钟 | 10.1 秒（含入账、规范化、计算、流式导出） |

另一个 6000 样本 / 606,653 点的内存 unittest 在全套件进程内实测增量
约 18~21 MiB，断言 `< 128 MiB` 通过。处理循环单独用 tracemalloc 观测
Python 分配峰值仅约 3.2 MB（导出改为流式后）。多进程轮的 worker 只
持有当前子块（批大小级）数据，进程池在批/分片结束即关闭或在班次内复用。

## 6. 测试与检查清单

- `python3 -I run_tests.py`：**30/30 通过**（`test_core` 9、
  `test_equivalence` 6、`test_invariants` 8、`test_resume` 4 个真实
  子进程用例、`test_memory` 1；计数以实际运行为准）。
- `python3 -I run_verify.py`：**44/44 PASS，退出码 0**。检查项编号与
  名称可在 `work/verify_result.json` 的 `checks` 中逐条核对；脚本设计
  为任何一项失败即返回 1 并列出失败项。
- 静态检查：`python3 -I -m compileall colorbatch run_verify.py run_tests.py
  cbatch.py tests` 通过；全包仅 import 标准库。

## 7. 复现注意

- 请在仓库根目录执行文档中的命令；根启动器 `cbatch.py` 会自行把仓库根
  加入 `sys.path`，因此 `python3 -I cbatch.py ...` 在隔离模式（隐含
  `-P`，不会把 cwd 加入模块路径）下也能运行；不要改用
  `python3 -I -m colorbatch.cli`（隔离模式下找不到包，属预期）。
- `run_verify.py` 启动时会删除并重建 `work/acceptance/`；`work/` 已在
  `.gitignore`，不进产物提交。
- 若机器较忙导致真实 SIGKILL 轮的轮询窗口异常，故障注入
  `--crash-after-batch` 用例提供了确定性的崩溃恢复证据，二者共用同一套
  SQLite 原子提交/恢复路径。
