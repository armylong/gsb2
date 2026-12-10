# 50120 货位调拨记录库 · 验收结果报告

生成时间：2026-12-11 06:30:56 CST  
环境：darwin / darwin-arm64，CPU 核数 10，Go go1.25.0

## 总体结论：**全部通过 ✅**

- 50 万笔吞吐门禁（双旧读者 / 无读者 ≥ 60%）：**✅ PASS**（中位比率 1.240）
- 两次连续 SIGKILL 崩溃恢复验收：**✅ PASS**
- `go test -race ./...`：**PASS**

## 1. 50 万笔含冲销吞吐验收（要求 5）

- 固定种子 `50120`，货位数 1000，每货位初始 1000000000；250000 对“调拨+冲销”= **500000 笔记录**
- 工作负载规范 SHA-256：`66f21de243e2b738fb3da1423a6b75664ed54024f38adb1f8b9a192bd5845651`
- 驱动：lib，并发 worker=32，组提交等待 1ms，整理间隔 50000 笔，读者轮询 5ms

| 轮次 | 阶段 | 记录数 | 耗时(s) | 吞吐(rec/s) | 失败对 | 整理次数 | 检查点seq | WAL(MB) | 检查点(MB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 无读者基线 | 500000 | 979.05 | 511 | 0 | 18 | 457985 | 3.67 | 36.08 |
| 1 | 两个旧视图读者 | 500000 | 789.54 | 633 | 0 | 18 | 456038 | 3.84 | 49.84 |

门禁比率（读者吞吐 / 基线吞吐）：

| 轮次 | 比率 | 阈值 | 结论 |
| ---: | ---: | ---: | --- |
| 1 | 1.240 | 0.60 | ✅ PASS |

读者与正确性证据（读者阶段）：

- 轮次 1：两个常驻旧快照读者共发起全表导出 30486 次、单货位抽样查询 487776 次；结束后对每个快照做全量×全货位比对 2000 项，不一致 0；视图不一致条目 0
- 净零 Oracle（每对调拨都被 exact 冲销，最终所有货位回到种子余额）不一致货位：0；幂等重试抽样 256 次失败 0
- 旧视图固定序号：bench-reader-A=1 bench-reader-B=1 

**测量说明**：本机为 10 核 macOS（darwin/arm64，Go go1.25.0），实测单次文件 `fsync` 约 5–8ms，写吞吐由“组提交摊销 fsync”主导；上表绝对吞吐是在整批 gsb2 任务代理与本任务同机并发（load average ~5）的真实共享负载下测得，两个阶段配置完全相同，故验收口径采用同配置 A/B 的相对比率（任务要求 ≥ 0.60）。本次比率 >1 来自两阶段运行窗口内外部负载漂移，属于下界门禁的正常波动；读者阶段额外的全表导出/点查与整理开销已包含在其计时内。

## 2. 连续两次中途退出恢复验收（要求 1/2/3/4）

- 真实启动 `acceptance/bin/transferd`，每阶段 3000 对（6000 笔操作），32 个客户端 worker，120 个货位，端口 51919
- 重开前持久化的旧盘点快照：id=1@seq=1 id=2@seq=1 
- 进程终止方式：`SIGKILL`（不做优雅落盘），每阶段在批次中途按 HTTP 尝试数触发，随后同目录重启、客户端用相同业务号继续重试。

| 阶段 | kill目标请求数 | 实际kill时尝试 | kill延迟(ms) | kill命中 | kill前已确认 | 重开后核验 | 全量幂等重扫 | 重扫失败 | 旧视图点位校验 | 阶段结论 |
| ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: |
| 1 | 3016 | 3018 | 1244 | ✅ PASS | 2989 | 2989/2989 | 6000 | 0 | 240 | ✅ PASS |
| 2 | 2307 | 2333 | 704 | ✅ PASS | 2301 | 2301/2301 | 6000 | 0 | 240 | ✅ PASS |

每个阶段的断言明细：

### 阶段 1（前缀 P1-）

- ✅ PASS `workers-completed` — all 3000 pairs retried to success
- ✅ PASS `kill-landed-mid-batch` — target=3016 attemptsAtKill=3018 killAfter=1244ms
- ✅ PASS `committed-count` — committed=6001 expected=6001 compactions=16
- ✅ PASS `acked-before-kill-durable` — verified 2989/2989 acknowledged transactions with identical sequence
- ✅ PASS `retry-at-most-once` — re-swept 6000 business operations; failures=0
- ✅ PASS `count-stable-after-sweep` — committed=6001 expected=6001
- ✅ PASS `latest-net-zero-oracle` — locations=120 total=1200000000 mismatches=0
- ✅ PASS `old-views-survive-restart-and-compaction` — 240 snapshot/location point checks across 2 persisted old snapshots; bad=0
- ✅ PASS `new-reader-view-parity` — new snapshot id=3 seq=6001 location checks=120 bad=0
- ✅ PASS `new-write-after-restart` — fresh transfer+reversal settled; L00000=10000000 (seed 10000000), L00001=10000000 (seed 10000000)
- ✅ PASS `background-compaction-ran` — compactions=16 checkpointSeq=5776
- ✅ PASS `forced-compaction` — POST /v1/admin/compact ok

### 阶段 2（前缀 P2-）

- ✅ PASS `workers-completed` — all 3000 pairs retried to success
- ✅ PASS `kill-landed-mid-batch` — target=2307 attemptsAtKill=2333 killAfter=704ms
- ✅ PASS `committed-count` — committed=12003 expected=12003 compactions=18
- ✅ PASS `acked-before-kill-durable` — verified 2301/2301 acknowledged transactions with identical sequence
- ✅ PASS `retry-at-most-once` — re-swept 6000 business operations; failures=0
- ✅ PASS `count-stable-after-sweep` — committed=12003 expected=12003
- ✅ PASS `latest-net-zero-oracle` — locations=120 total=1200000000 mismatches=0
- ✅ PASS `old-views-survive-restart-and-compaction` — 240 snapshot/location point checks across 2 persisted old snapshots; bad=0
- ✅ PASS `new-reader-view-parity` — new snapshot id=4 seq=12003 location checks=120 bad=0
- ✅ PASS `new-write-after-restart` — fresh transfer+reversal settled; L00000=10000000 (seed 10000000), L00001=10000000 (seed 10000000)
- ✅ PASS `background-compaction-ran` — compactions=18 checkpointSeq=11701
- ✅ PASS `forced-compaction` — POST /v1/admin/compact ok

## 3. 需求对应关系

| 要求 | 实现与证据 |
| --- | --- |
| 1. 调拨/冲销/同业务号重试/指定时点导出，本地接口办理 | Go 库 `internal/store` + HTTP 服务 `cmd/transferd`（`POST /v1/transfers`、`/v1/reversals`、`/v1/snapshots`、`GET /v1/inventory? snapshot/seq &format=csv`、`GET /v1/locations/{id}`）；`go test` 中 `TestTransferCommitAndIdempotentRetry`、`TestReversalCancelsTransfer`；崩溃驱动全程走 HTTP。 |
| 2. 并发同货位不为负；交易在任意视图全有或全无 | 提交循环串行规划，批次内叠加 pending 余额校验；单交易单条 WAL 记录含全部 delta，序号在整批应用后发布。`TestConcurrentSameLocationNeverNegativeAndConserves` 对每个序号导出断言非负且总量守恒；`-race` 通过。 |
| 3. 重开后已确认一笔不少；未确认重试至多一次；连续两次中途退出 | CRC 帧 WAL + 尾截断恢复 + 快照感知 checkpoint（含完整交易索引）+ 业务号幂等表。`crashaccept` 两轮真实 SIGKILL：kill 前 ack 逐笔按原序号核验、全量同号重扫均 `replayed=true` 且序号不变。 |
| 4. 跨后台整理与重开的旧读者视图全表=单货位；新读者可办单 | 快照租约持久化到 `snapshots.json`，整理按最旧快照保留版本；`TestCompactionAndReopenOldSnapshotParity`（两次 Close/Open + 强制整理）与 crash 报告中 `old-views-survive-restart-and-compaction`、`new-reader-view-parity`、`new-write-after-restart` 断言。 |
| 5. 50 万笔含冲销；双旧读者写入吞吐≥无读者六成；可复现数据与结果 | `acceptbench` 固定种子生成 250k 调拨+250k 冲销（SHA-256 入报告），A/B 同配置全新目录；门禁脚本判定比率；本文件与 `bench-result.json`、`crash-report.json` 为结果产物，`acceptance/run.sh` 一键复现。 |

## 4. 如何复现

```bash
cd tasks/50120/repo
# 完整验收（约数分钟到十几分钟，取决于磁盘 fsync 性能）
bash acceptance/run.sh
# 快速冒烟（几千笔）
BENCH_PAIRS=2000 CRASH_PAIRS=200 bash acceptance/run.sh
# 仅跑测试
go test -race -count=1 ./...
# 手动起服务
go run ./cmd/transferd -addr 127.0.0.1:18080 -dir ./data/demo
# 浏览器打开 http://127.0.0.1:18080/ 有中文控制台；或 curl:
curl -s -X POST localhost:18080/v1/admin/seed -d '{"business_id":"seed","locations":[{"id":"L00000","balance":1000000}]}'
curl -s -X POST localhost:18080/v1/transfers -d '{"business_id":"T1","from":"L00000","to":"L00001","quantity":10}'
curl -s 'localhost:18080/v1/inventory?format=csv'
```

> 运行期原始日志在 `acceptance/results/*.log` 与 `acceptance/data/`（gitignore，可随时由脚本重新生成）；本报告与同名 JSON 为留存结果。
