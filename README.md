# lathebatch —— 本地车床测量批次库（C++20）

车床现场的测量包先来自临时工位；两组检验员可能同时修正同一零件。
本库是一个嵌入式、单目录、零第三方依赖的批次存储，核心不变量只有一条：

> **一次批次签收绑定且只绑定一个不可变测量版本；报告里的尺寸、检验结论、来源
> 全部取自该绑定，绝不与同零件的其他版本拼接。**

存储内核按 WAL + 不可变压缩段 + 原子清单 + MVCC 快照钉住实现，
专门覆盖多事务并发快照、压缩与写入交错、半写 WAL/崩溃恢复、
业务签收号幂等，以及五百万读数下的重开速度。

- 语言/依赖：C++20（Apple clang / g++ 均可），仅用 POSIX + 标准库；无第三方库。
- 构建：CMake ≥ 3.20 + `make`（或任意生成器）。
- 一键验收：`./scripts/run_all_checks.sh`（Release 测试 + ASan/UBSan + 500 万基准，产出 `results/checks-summary.md`）。

## 五条要求如何落实

| 要求 | 实现 | 验证 |
| --- | --- | --- |
| 1. 同一零件多个测量版本 + 批次签收，按签收号输出尺寸/结论/来源 | `ingest_version(s)` 保存不可变版本（含逐尺寸公差带）；`signoff()` 用签收号绑定 `version_id`，库内按公差重算结论并记录版本指纹；`create_report()` 产出自包含报告（尺寸逐字拷贝、来源取自版本） | `tests/test_basic.cpp::req1_report_fields_belong_to_signoff_version`；`lathe_cli demo`；证据 `results/sample_report_pass.json` / `sample_report_fail.json` |
| 2. 两组并发修正时签收与报告一一对应，无部分字段来自后续签收 | 提交在 `commit_mu` 上串行（WAL 帧 + 序号 + 目录应用同一临界序）；签收记录内嵌其提交序号与版本指纹；报告/窗口生成时逐条复核指纹与结论；读路径使用一致快照 | `two_groups_concurrent_corrections_reports_always_consistent`（2×60 并发 + 重试 + 读线程 + 压缩交错 + 重开）、`concurrent_batch_signoffs_from_two_groups_no_lost_records`（8 线程批量）、`tests/test_cli_mp.cpp`（40 个真实 CLI 进程） |
| 3. 持续运行可压缩旧数据；在读的历史样品与窗口报告不变 | 段为不可变压缩块；压缩生成新段并原子切换 `MANIFEST`；`Snapshot` 持有 `shared_ptr<Version>` 钉住旧段集，GC 只删除“不在清单且不被任何存活 Version 引用”的段；窗口报告生成后作为不可变记录落盘，内容哈希固定 | `compaction_pins_old_files_and_freezes_window_report`（快照跨 4 轮压缩读旧值不变、W1 JSON/哈希重开前后一致、旧段在钉住时保留、释放后回收）；`compaction_runs_concurrently_with_writes` |
| 4. 保存与压缩同时进行后意外关闭；重提业务签收号不建新版本、不吞另一组记录 | 每事务一帧 WAL（头+CRC32+载荷，`write` 后 `fsync`，macOS 用 `F_FULLFSYNC`）；恢复扫描丢弃半写/CRC 残尾并截断；段 rename、MANIFEST 临时文件+原子 rename+目录 fsync 两阶段；签收号唯一约束 + 绑定冲突拒绝；恢复幂等重放 | `torn_wal_tail_discarded_commits_survive`、`crash_at_segment_rename_and_manifest_hook_recover`（子进程在两个崩溃点 `_exit(137)`）、`random_sigkill_during_save_and_compact_keeps_both_groups`（worker 写+压缩中被 `SIGKILL`，按 ack 日志逐条核对）；全部为真实子进程 |
| 5. 500 万基础读数下重开至首个正确报告 ≤ 10s，核对后可马上签收 | 开库只读尾页+索引块建键目录（不解压数据块）；点查按索引定位单块解压；压缩块自研 LZSS + raw 回退；批量 API 单事务 | `bench/bench_5m.cpp`：实测 **重开→首个正确报告 ≈ 0.30s**（预算 10s），全库核对 1.74s，随后 200 条逐条签收 p99 ≈ 5.8ms、2000 条批量 0.26s；`results/bench_5m.json` |

最近一次完整实测（本机 Apple Silicon / macOS / clang 21 / 10 CPU / SSD）见
[`results/checks-summary.md`](results/checks-summary.md)。

## 构建与测试

```sh
./build.sh                 # Release 构建到 build/ 并运行 ctest（14 个用例）
./build.sh --san           # 额外构建 build-san（ASan+UBSan）并跑测试
./scripts/run_all_checks.sh # 完整验收（含 sanitizer 与 500 万基准，约几分钟）

# 单独运行
cmake -S . -B build -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/lathe_tests                 # 全部用例（支持 --filter 子串）
ctest --test-dir build --output-on-failure
./build/lathe_bench --dir build/bench-data-5m --out results/bench_5m.json
```

无第三方依赖；C++20 标准库 + POSIX（`flock`/`pread`/`fsync`/`fork+exec`）。
ASan 运行时在本机需 `ASAN_OPTIONS=detect_leaks=0`（Apple clang 的 ASan 未提供 LSan），
`run_all_checks.sh` 已自动设置。

## 快速上手（C++ API）

```cpp
#include "lathebatch/lathebatch.h"
using namespace lathebatch;

auto db = Store::open("/var/lib/lathebatch");   // 目录不存在会创建；flock 单写者

// 1) 同一零件的不同测量版本（来自不同临时工位/检验组）
MeasurementVersion v1;
v1.version_id = "MV-SHAFT-01-V1";
v1.part_id    = "SHAFT-2026-001";
v1.source      = "STATION-TEMP-03";            // 来源会原样进入报告
v1.group_id   = "G1";
v1.dims = {
    {"outer_diameter", 24.995, 25.000, +0.020, -0.010},  // name, value, nominal, +偏差, -偏差
    {"length", 120.010, 120.000, 0.050, -0.050},
};
db->ingest_version(v1);                        // 同 version_id 同内容重传幂等

// 2) 业务签收号 = 幂等键；签收把“看到的尺寸版本”与批次结论绑定
Signoff s = db->signoff({"SO-SHAFT-001", "SHAFT-2026-001",
                         "MV-SHAFT-01-V1", "G1", "inspector-zhang", 0});
// s.conclusion 由公差带重算（Pass/Fail）；s.fingerprint 是版本内容指纹；s.dims 是绑定尺寸

// 3) 输出某次签收对应的尺寸、结论、来源（报告持久化为不可变记录）
Report r = db->create_report("SO-SHAFT-001");
// r.dims / r.conclusion / r.source / r.fingerprint 与 SO-SHAFT-001 同批

// 4) 一致性快照与窗口报告（生成即冻结，可落盘）
Snapshot snap = db->snapshot();
WindowReport w = db->build_window_now("W-SHIFT-1");
db->persist_window(w);

db->compact();                                 // 在线压缩旧段（与并发写入安全交错）
VerifyResult vr = db->verify_integrity();      // 全量指纹/绑定/哈希核对
```

错误类型：`StoreError` 带 `ErrorCode::{Io, Corruption, NotFound, Conflict, Locked, InvalidArgument}`。
同一业务签收号绑定不同零件/版本会抛 `Conflict`，绝不会覆盖或新建。

## 命令行

```sh
./build/lathe_cli demo   --dir build/demo            # 需求1叙事 + 7 项自检
./build/lathe_cli seed  --dir build/seed --parts 200 --versions-per-part 20 --dims 25 --compact
./build/lathe_cli ingest-version --dir D --version-id MV1 --part P1 --source ST-1 \
        --dims 'outer_diameter=24.995:25.0:0.02:-0.01,length=120.01:120.0:0.05:-0.05'
./build/lathe_cli signoff --dir D --no SO-1 --part P1 --version MV1 --group G1 --signer zhang
./build/lathe_cli report --dir D --no SO-1 [--persist]
./build/lathe_cli window --dir D --id W1 [--from-ms T] [--to-ms T] [--persist]
./build/lathe_cli get-window --dir D --id W1
./build/lathe_cli compact | flush | stats | verify
# 崩溃测试 worker（由 tests/test_crash.cpp 自动拉起，也可手动）：
./build/lathe_cli crash-worker --dir D --acks acks.txt --ready-file ready \
        --duration-ms 30000 [--hook none|segment|manifest] [--seed-versions 2500]
```

## 目录结构

```
include/lathebatch/lathebatch.h   公共 API（类型/Store/Snapshot/错误/JSON/数据集生成）
src/                              引擎实现
  common.*        字节编解码、CRC32、FNV1a、原子写、fsync 目录、flock、PRNG
  codec.*         领域记录二进制格式与指纹/结论判定
  compress.*      自研 LZSS 块压缩（不可压缩回退 raw）+ 2000 例 fuzz
  wal.*           WAL 帧/CRC/扫描/残尾截断
  segment.*       压缩数据块 + 逐记录索引 + 尾页；单条直读与整段顺序扫描
  manifest.*      MANIFEST 原子编码/加载/孤儿 GC
  engine*.cpp      生命周期、恢复、提交、读路径、快照、校验、公共 API 转发
  compaction.cpp  落段/全量合并压缩/版本发布/快照安全的旧文件回收/崩溃钩子
  report.cpp      公差判定、确定性数据集、JSON
tools/lathe_cli.cpp               CLI + 崩溃/并发 worker
bench/bench_5m.cpp                500 万读数验收基准（产出 results/bench_5m.json）
tests/                            14 个自研测试用例（无外部测试框架）
scripts/run_all_checks.sh         一键验收
scripts/summarize.py              汇总 results/checks-summary.md
docs/FORMAT.md                    磁盘格式与 WAL/压缩/崩溃协议
docs/ACCEPTANCE.md                逐条需求的验收记录与实测数据
results/                          验收证据（JSON/TXT/MD，随仓库保留）
```

## 持久化与并发模型（摘要）

- 目录：`LOCK`（flock，跨进程互斥+排队）、`MANIFEST`（段清单与序号水位，原子替换）、
  `wal.log`（事务帧）、`segments/seg-XXXXXX.sst`（不可变段）。
- 提交：校验 → 分配单调序号 → 单帧写 WAL 并 `fsync` → 应用内存目录；
  批量 API 把多条记录放进**一个事务帧**。
- 落段/压缩：内存表复制排序后写压缩段（tmp→fsync→rename→目录 fsync）→
  原子换 MANIFEST → 截断 WAL → 发布新 `Version`；新 Version 可见与内存键删除在同一把目录锁内。
- 快照：`Snapshot` 固定序号并强引用当时的 `Version`（段索引+句柄）；
  旧段只在“清单不再引用且无任何存活 Version（含快照/在途读者）引用”后才删除；
  进程崩溃残留的孤儿段/tmp 由下次开库 GC。
- 恢复：加载 MANIFEST 与段索引元数据 → 顺序重放 WAL（检查点后的重复前缀幂等）→
  截断残尾 → 重建目录与序号。任何崩溃点都落在一致状态。
- 业务幂等：`signoff_no` 为唯一键；同号同绑定返回原记录（同 `commit_seq`），
  同号不同绑定抛 `Conflict`；`version_id`、报告号、窗口号同理幂等。

详细字节格式与崩溃点分析见 [`docs/FORMAT.md`](docs/FORMAT.md)，
逐条验收记录见 [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md)。
