# 验收记录（Task 50215 — 车床测量批次库）

- 平台：macOS Darwin 27.2.0 arm64（Apple Silicon，10 CPU，16 GB RAM，SSD）
- 工具链：Apple clang 21.0.0（C++20）、CMake 4.5.1、GNU Make 3.81
- 构建：`cmake -S . -B build -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release && cmake --build build -j`
- 一键复现：`./scripts/run_all_checks.sh`（产出 `results/checks-summary.md`）

本文件记录五条需求的验证方式与实测结果；机器可读证据在 `results/`。

## 总览

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Release 14 项测试 | `./build/lathe_tests` / `ctest --test-dir build` | **14 passed / 0 failed**（连跑 3 轮稳定；ctest 8.6–9.6s；最终源码零编译警告） |
| ASan+UBSan 14 项 | `build-san/lathe_tests`（`ASAN_OPTIONS=detect_leaks=0`） | **14 passed / 0 failed**，无 sanitizer 报告 |
| ThreadSanitizer 14 项 | `build-tsan/lathe_tests`（`-fsanitize=thread`） | **14 passed / 0 failed，0 条 data race 报告**（`results/tests_tsan.txt`） |
| 需求 1 叙事自检 | `./build/lathe_cli demo --dir build/demo-db` | `DEMO PASS`，7/7 不变量 OK |
| 500 万读数基准 | `./build/lathe_bench --out results/bench_5m.json` | **RESULT: PASS**，重开→首个正确报告 **296–330 ms ≤ 10000 ms**（`run_all_checks.sh` 最近一次 330.04 ms） |
| 5M 库独立核对 | `./build/lathe_cli verify --dir build/bench-data-5m` | `ok:true`，202,200 版本 / 202,200 签收 / 1 窗口，errors=[]，2.1s |

测试用例清单（`tests/`）：

1. `tolerance_boundary_semantics` — 公差边界（含边界合格、越界不合格）。
2. `codec_and_lzss_roundtrip` — 全部记录类型编解码、double 位精确、LZSS/块压缩往返。
3. `req1_report_fields_belong_to_signoff_version` — 需求 1 主链路 + 重开核对。
4. `signoff_business_number_is_idempotent_key` — 同号幂等、异绑定 Conflict、版本号冲突、NotFound。
5. `signoff_batch_is_one_atomic_txn` — 50 条批量共享序号、重放幂等。
6. `persisted_report_is_immutable_and_idempotent` — 报告/窗口重复生成不新增记录。
7. `two_groups_concurrent_corrections_reports_always_consistent` — 需求 2 主测试。
8. `concurrent_batch_signoffs_from_two_groups_no_lost_records` — 8 线程批量。
9. `compaction_pins_old_files_and_freezes_window_report` — 需求 3 主测试。
10. `compaction_runs_concurrently_with_writes` — 压缩与写入交错 + 重开。
11. `torn_wal_tail_discarded_commits_survive` — 需求 4 残尾 WAL。
12. `crash_at_segment_rename_and_manifest_hook_recover` — 两个确定性崩溃点（真实子进程 `_exit(137)`）。
13. `random_sigkill_during_save_and_compact_keeps_both_groups` — 随机 SIGKILL + ack 核对 + 崩溃后幂等重提。
14. `multiprocess_two_groups_concurrent_cli_signoffs` — 40 个真实 CLI 进程并发 + CLI verify。

## 需求 1：多版本传入、批次签收、按签收输出尺寸/结论/来源

`lathe_cli demo` 构造零件 `SHAFT-2026-001` 的三个测量版本：

| 版本 | 来源工位/组 | outer_diameter 实测 | 含义 | 签收号 | 结论 |
| --- | --- | --- | --- | --- | --- |
| MV-SHAFT-01-V1 | STATION-TEMP-03 / G1 | 24.995（公差 [24.990, 25.020]） | 合格 | SO-SHAFT-001 | PASS |
| MV-SHAFT-01-V2 | STATION-TEMP-07 / G2 | 25.050（超上差 0.03） | 不合格修正包 | SO-SHAFT-002 | FAIL |
| MV-SHAFT-01-V3 | STATION-TEMP-03 / G1 | 25.008 | 再次修正合格 | SO-SHAFT-003 | PASS |

自检断言（`results/sample_demo.txt`）全部通过，关键证据
`results/sample_report_pass.json`（SO-001：PASS、24.995、source=STATION-TEMP-03、
指纹 `66a7188bd750d821`）与 `results/sample_report_fail.json`（SO-002：FAIL、
25.05、source=STATION-TEMP-07、`within_tolerance:false`）。
重开后 `load_or_build_report("SO-SHAFT-001/002")` 逐字段一致；
`latest_signoff` 为 SO-SHAFT-003 且尺寸 25.008 与其签收同批。
这直接证明“看到的尺寸与最近一次签收属于同一批”：旧签收报告不会被后续 V2/V3 改写。

## 需求 2：两组并发修正下签收与报告一一对应

`two_groups_concurrent_corrections_reports_always_consistent`：

- G1/G2 两个线程各 60 次“上传新版本 → 用独立业务号签收 → 立即 `create_report` 并逐字段核对”；
- 两个重试线程各 40 次重提固定签收号 `SO-DUP-G1/G2`；
- 一个读线程在整个写入风暴中循环构建窗口报告并逐条复核指纹/尺寸/来源；
- 主线程在加入后对全部 122 个业务号逐条 `assert_report_matches`，
  再做 3 轮 `compact()` 后复核，最后关闭重开抽查。

结果：`errors=0`，签收总数恰为 `2*60+2=122`，`verify_integrity().ok=true`；
连续 3 轮运行全部通过。另有 8 线程 × 25 条批量事务测试与 40 进程 CLI 测试
（两组各 15 个唯一号 + 10 个进程重发同一 `MP-DUP`），最终签收数恰为
seed 16 + 15 + 15 + 1 = 47，所有子进程退出码 0，独立 `lathe_cli verify` 返回 ok。

一致性机制：提交串行化赋予全局序号；签收记录内嵌 `commit_seq` 与绑定版本指纹；
报告/窗口在生成时重算指纹与公差结论并逐尺寸比对；窗口按快照序号过滤且条目顺序规范化后哈希。

## 需求 3：压缩旧数据时在读历史样品与窗口报告不变

`compaction_pins_old_files_and_freezes_window_report`：

- 载入 30 零件 × 10 版本 × 12 尺寸（300 版本/300 签收/3600 读数），`flush` 后生成并落盘
  窗口 `W-W1`（300 条，记录 `content_hash` 与完整 JSON），随后 `Snapshot snap` 钉住当前 Version。
- 执行首次 `compact()`：断言 `seg-000001.sst` 与新段 `seg-000002.sst` **同时存在**
  （快照钉住旧段，GC 不删）。
- 连续 4 轮“每轮新增 10 条两组修正 + compact”，每轮通过旧快照读取 5 个历史版本
  （MV-000000/1/97/123/299），尺寸逐值不变；`W-W1` 的哈希与 JSON 字符串逐轮相等；
  用旧快照构建的窗口仍恰好 300 条。
- 释放快照后再 compact：旧段 `seg-000001.sst` 被回收；重开后 `W-W1` JSON/哈希与最初一致，
  5 个历史样品值不变，签收总数 340（300+40）。

窗口报告是**自包含不可变记录**（条目内嵌尺寸与哈希），即使不依赖快照也不会随压缩变化；
快照钉住的是“历史样品读取路径”的段文件集。`compaction_runs_concurrently_with_writes`
以 128 条小内存阈值制造高频落段，3 写线程 + 1 压缩线程交错，360 签收零错误，
压缩后与重开后 `verify` 均 ok（该用例连跑 3 次稳定）。

## 需求 4：保存/压缩交错 + 意外关闭 + 幂等重提

真实进程级测试（不是仅删文件）：

- `torn_wal_tail_discarded_commits_survive`：20 条签收正常关闭后向 `wal.log` 追加
  11 字节残帧；重开后 20 条全在、verify ok，残尾被截断。
- `crash_at_segment_rename_and_manifest_hook_recover`：worker 以
  `--hook segment`（新段 rename 后、MANIFEST 前）与 `--hook manifest`
  （MANIFEST 原子切换后、WAL 截断前）各运行一次，钩子内 `_exit(137)`；
  父测试等待退出码 137 后重开：两种崩溃点下 7 版本/7 签收（含 `SO-DUP` 与 A/B 各 3 条）
  全部可查且自洽；按 ack 中的序号核对 `SO-DUP`；父进程重提同一 `SO-DUP`
  返回**同一 commit_seq**且签收数仍为 7；再由“父进程”写入 A/B 各一条新确认并压缩，
  重开后 9 条齐全。
- `random_sigkill_during_save_and_compact_keeps_both_groups`：worker 预载 2500 种子版本后，
  5 个线程持续做 A/B 两组签收、`SO-DUP` 高频重发、报告读取与循环 compact；
  父进程等 ready 后 350ms 发送 `SIGKILL`（`WTERMSIG=SIGKILL`）。重开后 `verify ok`；
  worker ack 文件中每个已确认业务号（含两组流水号与 `SO-DUP`）都能在库中查到且
  `commit_seq` 与 ack 一致；基础 7 个两组记录全在；重提 `SO-DUP` 幂等；
  崩溃后立即写入 `SO-RECOVER-A/B` 并压缩、重开仍在。

崩溃协议的完整崩溃点矩阵见 [`FORMAT.md`](FORMAT.md) 第 6 节。
ASan+UBSan 全量测试（含上述 fork/exec 与 SIGKILL 场景）无任何诊断。

## 需求 5：500 万读数重开 ≤ 10s 且可立即继续签收

`results/bench_5m.json`（`./build/lathe_bench` 实测）：

- 负载：5,000,000 条读数 = 200,000 个测量版本 × 25 尺寸，分布于 10,000 零件
  （每零件 20 版本），确定性种子 `20261211`，每 97 个版本注入一个超差版本。
- 加载：生成 0.11s；版本批量写入 4.75s；200k 签收批量事务 30.38s
  （逐条版本点读、每 4000 条一事务）；窗口 0.29s；全量压缩 3.03s；
  压缩后单段 89,562,957 字节（自研 LZSS 块压缩）。
- 关闭后重开计时（`steady_clock`，包含 `Store::open` 与中间探针
  `SO-100000` 的报告构建+逐 double 位精确核对）：首次手动运行
  **open 295.64 ms + 报告构建 0.42 ms = 296.06 ms**；`run_all_checks.sh`
  完整流程中的最近一次为 **330.04 ms**（机器同时跑过 sanitizer 构建），
  均远低于 10,000 ms 预算；首个报告尺寸/结论/来源/指纹与确定性期望完全一致
  （`first_report_correct=true`，`budget_pass=true`，`result=PASS`）。
- 重开后全库 `verify_integrity`（顺序扫描 40 万记录）1.743s，`verify_ok=true`；
  独立 CLI `verify` 2.1s 返回 ok。
- 核对后立即继续：200 条逐条签收（每条独立 WAL fsync）首条 1.37ms、
  p50 3.97ms、p99 5.82ms、max 9.02ms，全部成功；2000 条批量签收单事务 0.26s；
  之后再次压缩与重开核对正常。
- 判定字段：`"result": "PASS"`、`budget_pass: true`。

说明：基准进程峰值 RSS 约 1.6 GB，主要来自基准侧保留的 20 万版本确定性数据集
（约数百 MB）与全量核对时的记录集合；需求未设内存上限，16 GB 机器无压力。
库本身的开库目录为紧凑元数据索引，数据块按需解压。

## 复现实验

```sh
# 完整一键验收（Release 测试 + ASan/UBSan + 5M 基准 + 汇总）
./scripts/run_all_checks.sh
cat results/checks-summary.md

# 只跑基准（约 1 分钟）
./build/lathe_bench --dir build/bench-data-5m --out results/bench_5m.json

# 手动崩溃演练
rm -rf /tmp/cb /tmp/cb.acks
./build/lathe_cli crash-worker --dir /tmp/cb --hook manifest --acks /tmp/cb.acks
echo "exit=$?"   # 137
./build/lathe_cli verify --dir /tmp/cb
```

## 已知边界

- 单进程库 + 目录级 flock；支持多进程通过 CLI/短连接并发提交（锁排队），
  但不支持多个长生命周期 `Store` 句柄同时打开同一目录（同进程亦会在 flock 上等待）。
- 压缩为“全量合并为单段”的策略（数据量与本任务规模匹配；段内块压缩、索引稀疏定位）；
  未实现多层 LSM/分层 compaction 与后台压缩线程——压缩由 `compact()`/阈值 flush
  或验收脚本/测试驱动，写入与压缩在提交锁上串行、读路径不阻塞。
- 指纹为非加密 FNV-1a 64，用于绑定一致性与损坏检测，不用于防恶意篡改；
  段/ WAL 均有 CRC32 检错。
