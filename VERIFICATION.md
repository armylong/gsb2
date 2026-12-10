# 核验记录（20 万变更 + 多长读者 + 崩溃恢复 + 磁盘红线）

本文件记录在交付仓库上实际执行的核验与结果。所有命令均可按 README「构建与测试」
复现；压测数据目录位于被 `.gitignore` 忽略的 `build/` 下。

- 机器：macOS（Darwin 27.2.0，arm64，Apple Silicon，10 核，16 GiB 内存，APFS 4KiB 分配块）
- 工具链：Apple clang 21.0.0（`-std=c++17 -Wall -Wextra -Wpedantic`，零警告通过）、CMake 4.5.1
- 日期：2026-12-11
- 说明：核验期间该机同时运行着流水线的其他做题任务，CPU/磁盘存在共享争用，
  因此压测墙钟时间偏长；所有正确性/比值结论不受影响。

## 1. 单元 + 集成测试

命令：`cmake --build build -j && ./build/av_tests`（或 `ctest --test-dir build --output-on-failure`）

结果：**148 checks, 0 failures，退出码 0**。覆盖：

- SHA-256 标准向量（含 1MB `a`）、CRC32（`123456789 → 0xCBF43926`）、hex 编解码
- 批次应用：Put/Rename/Delete 顺序语义、重命名保字节、覆盖目标、非法批次（源不存在/
  目标不存在/空名）在任何状态变更前拒绝
- 前缀分页游标（`ui/`、全量、limit 切页、游标续页、无重复有序）
- Manifest 编解码往返、CRC 篡改检测、未知类型/越界拒绝
- WAL：多帧提交与恢复、撕裂/垃圾尾截断、CHECKPOINT 压缩后继续追加恢复
- **快照隔离**：release 1 读者在 release 2 重命名、release 3 同名重加后仍只看到
  release 1 的旧名与旧字节
- 50 素材前缀分页全量遍历无重无漏
- **GC 钉扎**：20 版 churn 后，钉住 release 1 + `keepRecent=2` 的 GC 保留 pin 版与
  其 blob（精确断言删除 17 个 manifest）；释放 pin 后 `keepRecent=0` 只留 head，
  旧 blob 确实删除
- 崩溃恢复模拟：WAL 撕裂尾 + 人工孤儿 manifest（id > head）重开后 head 不变、
  孤儿被清、复用 id 成功发布
- 并发：4 写线程各 60 批 × 8 op、4 读线程持续 `headSnapshot()` 交叉校验
  （点查/分页/内容哈希）、1 个 GC 线程持续回收；`readerErrors=0`，
  `checkIntegrity` 干净

ASan + UBSan 构建（`-DAV_SANITIZE=ON`，macOS 上 `ASAN_OPTIONS=detect_leaks=0`）：
`./build/asan/av_tests` → **148 checks, 0 failures**，无 AddressSanitizer /
UndefinedBehaviorSanitizer 报告；ASan 下另跑 `av_verify stress --changes 4000
--readers 2`，全部正确性与比值检查通过（仅自设的「>10 万条目校验」量级门槛因
样本量小/插桩减速未达，属预期）。

## 2. 崩溃恢复核验（fork + 四个提交点 SIGKILL）

命令：`./build/av_verify crash --workdir build/verify-crash`

结果：**CRASH RESULT: PASS（27 项检查全部 PASS，退出码 0）**。每个场景在独立根目录
先种入 release 1（3 个素材），fork 子进程执行一次发布并在指定持久化点自杀，父进程
`waitpid` 确认收到 SIGKILL 后重新 `Store::open`（回放 WAL、截断撕裂尾、清孤儿）：

| 注入点 | 子进程结局 | 重开后断言 |
| --- | --- | --- |
| `after_blob`（blob 落盘后、manifest 前） | signal 9 | head 仍为 1；release 1 三素材字节完整；无 `*.tmp/.staging` 残留；孤儿 manifest 被清；重试发布得 id=2；完整性干净 |
| `after_manifest`（manifest 原子改名后、WAL 前） | signal 9 | 同上（孤儿 manifest id=2 被恢复清理，id 复用） |
| `torn_wal`（只写 5 字节帧前缀后自杀） | signal 9 | 撕裂尾被截断，head=1，checkIntegrity 通过，重试 id=2 |
| `after_wal`（WAL 提交帧 fsync 后，即“已确认”） | signal 9 | **head=2 且新发布的 `new/after.bin`（8192B）与种子素材全部可读、哈希一致**，完整性干净 |
| 额外：WAL 尾追加 64 字节垃圾 | — | CRC 失败尾被截断，head=1，完整性干净 |

CLI 层故障脚本 `bash scripts/crash_cli.sh`：**RESULT: PASS（17 项）**。包含
`AV_CRASH_STAGE` 四阶段各一次真实 `av publish` 子进程被 SIGKILL（rc=137）+
每次 `av check`；20 轮在发布启动后 10–50ms 随机 `kill -9` 的真实竞争，每轮重开
`av check` 全部通过；另含非法批次原子拒绝、重命名字节一致、旧名消失、前缀分页
游标（首页 5 条 + 游标，续页 8 条）、GC 后 check。

## 3. 多进程并发

命令：`bash scripts/mp_test.sh`（默认 8 worker × 5 批 × 6 素材 = 240 次发布操作，
40 个 release 并发打同一仓库，`flock` 串行提交）

结果：**RESULT: PASS**。40 个发布全部提交；并发后 `av check` 干净；每个 worker
最后一轮的 48 个资产经 `av cat | cmp` 与源文件**逐字节一致**；`av gc
--keep-recent 4` 后 `av check` 干净；`av stats` 显示 head=40、保留 4 个 release 文件。

## 4. 20 万变更 + 4 长读者 + 后台 GC + 2 倍磁盘红线（核心验收）

命令（默认参数即题面规模）：

```bash
./build/av_verify stress --changes 200000 --batch 32 --readers 4 \
  --gc-interval-ms 1000 --workdir build/verify-work \
  --report build/verify-report.txt
# 退出码 0；完整日志 build/full-stress.log
```

 workload：初始 96 个素材（`img/ ui/ audio/ cfg/` 四前缀，负载为 4KiB 整数倍、
 每块带唯一计数器头，保证每次替换产生唯一 blob 且块碎片近零）；随后恰好
 **200,000 次变更**，每 32 个 op 一个原子发布（共 6250 个批次 → 连同初始发布
 共 **6251 个 release**）。操作混合为自调节 churn：替换 ~58%、唯一目标重命名
 ~20%（保持数量、不覆盖）、删除 ~12%、新增 ~10%，并按当前命名空间规模在
 100–160 之间负反馈调节，结束时 head 命名空间 110 个素材。

长读者：读者 0 在开局钉住 **release 1**；其余 3 个分别在变更 25%/50%/75% 时
钉住当时 head（**release 1564 / 3126 / 4689**）。每个读者在整个压测期间循环对
**同一个 Snapshot** 做：全前缀+五个前缀的完整键集分页 → 每条目点查 →
`readContent` 取字节并校验 SHA-256 等于 manifest 中的 blob id 与长度。
后台 GC 线程每 1s 一轮（`keepRecent=8`，pin TTL 15s），全程 **177 轮**。

关键结果（原样摘自报告）：

```
[PASS] initial corpus published as release 1 — 96 assets
  spawned long reader #1 pinned at release 1564
  spawned long reader #2 pinned at release 3126
  spawned long reader #3 pinned at release 4689
[PASS] all 200000 changes published in batches of 32 — 296.71 s, 6251 releases
  final pinned GC: removed manifests=76 blobs=1624 temp=0
  retained releases: 1 1564 3126 4689 6250 6251
[PASS] reader 0 kept reading fully after GC — cycles 31960 -> 31971
[PASS] reader 1 kept reading fully after GC — cycles 7323 -> 7330
[PASS] reader 2 kept reading fully after GC — cycles 1468 -> 1475
[PASS] reader 3 kept reading fully after GC — cycles 625 -> 632
[PASS] all long readers completed a post-GC verification pass
[PASS] pinned old release 1 / 1564 / 3126 / 4689 survived GC
  disk allocated      : 9211904 bytes (548 files)
  disk logical        : 9158595 bytes
  retained content   : 8904704 logical / 8904704 allocated
  ratio allocated/content = 1.034499  (gate <= 2.00)
  ratio logical/content   = 1.028512
  peak sampled disk  : 11509760 bytes; GC rounds=177
[PASS] disk after reclamation within 2x retained content — ratio=1.034499
[PASS] GC actually reclaimed churned versions
[PASS] head namespace+bytes match independent publisher shadow — head entries=110 shadow=110
[PASS] multiple long readers verified >100k name/byte checks — readers=4
       entry-checks=8057071 bytes-hashed=100957011968   # 约 101 GB，零错误
  after readers exit GC: disk=2760704 retainedContent=2523136 ratio=1.094156
[PASS] post-reader GC also within 2x — ratio=1.094156
[PASS] full integrity sweep (all existing releases + blob hashes) clean
  total wall time: 296.92 s
STRESS RESULT: PASS (0 failed checks)
```

红线口径说明：分母 `retainedContentAllocated=8,904,704` 是最终那次 GC 的根集合
（head 6251、最近 6250、四个仍存活的长读者 pin：1/1564/3126/4689）所引用 blob
的**并集**分配字节（内容寻址去重后每个 blob 计一次）；分子 `disk allocated` 是
对整个仓库根按 `st_blocks*512` 递归求和（与 `du` 同口径，含 manifest/WAL/pin/
锁文件与块碎片）。比值 **1.0345 ≤ 2.0**，余量来自 4KiB 对齐负载与紧凑二进制元数据。
读者退出、pin 释放后再 GC（只留最近 8 版），比值 1.094。压测过程中采样到的
峰值磁盘仅 11.5 MB，说明后台 GC 在 20 万次变更持续写入期间始终跟上回收。

## 5. 一键复现

```bash
cd tasks/50124/repo
bash scripts/run_all_checks.sh            # 构建 + 单测 + crash + CLI kill 脚本 + 多进程 + 20 万压测
# 快速冒烟（约 1 分钟级）：CHANGES=20000 bash scripts/run_all_checks.sh
```

单独复现核心验收：

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j
./build/av_tests
./build/av_verify crash
bash scripts/crash_cli.sh
bash scripts/mp_test.sh
./build/av_verify stress --changes 200000
```
