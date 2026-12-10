# 50120 · Go 货位调拨记录库（WAL + MVCC 快照 + 崩溃恢复）

一个零第三方依赖、纯 Go 标准库实现的**货位调拨台账库**。一次调拨在一个事务里完成“源货位扣减 + 目标货位增加”，支持冲销、相同业务号幂等重试、指定盘点时点导出；面向“一批调拨进行到一半机器断掉、重开后总数对但个别货位对不上”的场景，提供 WAL 原子提交、快照隔离视图、快照感知的后台整理（compaction/checkpoint）与段回收，以及经过真实 `SIGKILL` 双轮验证的崩溃恢复。

- Go 1.25（`go.mod` 仅声明 module，无外部依赖），macOS / Linux 均可构建。
- 验收规模：**500,000 笔记录 = 250,000 对“调拨 + 冲销”**，固定种子可复现。
- 验收产物：`acceptance/results/REPORT.md`（由 JSON 结果渲染）、`bench-result.json`、`crash-report.json`、各步骤日志。
- 一键复现：`bash acceptance/run.sh`（约数分钟～十几分钟，取决于磁盘 `fsync` 性能）。

## 本次验收实测结果（2026-12-11，本机 10 核 macOS / Go 1.25）

完整 `bash acceptance/run.sh` 一次通过（退出码 0），产物在 `acceptance/results/`：

- **50 万笔基准**（种子 `50120`，1000 货位，250k 调拨 + 250k 冲销，负载 SHA-256 `66f21de2…845651`，32 worker，整理间隔 50k）：
  - 无读者基线：500,000 笔 / 979.05s ≈ **511 rec/s**；两个持有 seq=1 旧视图的读者阶段：500,000 笔 / 789.54s ≈ **633 rec/s**；**比率 1.240 ≥ 0.60 门禁**（脚本判定 `pass=true`）。
  - 读者期间完成 30,486 次全表导出、487,776 次单货位抽样；结束后对两个快照各做 1000 个货位的“全表 vs 点查”全量比对共 2,000 项，**0 不一致**；净零 Oracle 0 货位偏差；256 个业务号幂等抽样 0 失败。
  - 绝对速率受本机单次 `fsync` 约 5–8ms（组提交摊销）以及验收时同机并发运行的其他 gsb2 任务代理（load average ~5）影响；门禁口径是同配置 A/B 相对比率，读者的全部读开销与整理开销均计入计时。空闲机器上的小规模同构测试（32/8 worker、批更大）可达数千 rec/s。
- **连续两次真实 `SIGKILL` 崩溃**（`crashaccept`，每阶段 3000 对=6000 操作、120 货位、32 worker，整理间隔 200）：
  - 阶段 1 在第 3018 次 HTTP 尝试（约 1.24s）时杀进程；kill 前已确认的 **2989/2989** 笔交易重启后按原序号全部可查；全量 6000 个业务操作同号重扫全部 `replayed=true`、序号不变。
  - 阶段 2 在第 2333 次尝试（约 0.70s）时再次杀进程；**2301/2301** 笔 ack 逐笔核验一致；重扫 6000 操作 0 失败。
  - 两个在首次 kill 前打开并持久化的旧快照（id=1/2 @seq=1）历经两次重启与各 16–18 次整理，每阶段 240 项旧视图全表/点查比对全部一致；重启后新快照一致性、新业务办理、净零 Oracle、整理发生证据全部通过（每阶段 12 项断言全 OK）。另用 400 对规模连续复跑 3 次均 `PASS`。
- **测试**：`go test -race -count=1 ./...` 全部 `ok`（`internal/store` 7.9s、`internal/httpapi` 1.5s）。

验收过程中这套 harness 真实抓到并修复了两个会导致“总数对、货位错/已确认丢失”的缺陷，均有回归测试：

1. WAL 帧头长度常量误写为 14（实际 13 字节），恢复扫描会把首个 payload 字节当帧头导致 CRC 失败并误截断——修正为 13，见 `TestWALTornTailTruncationAndAppend`。
2. 全新目录首次段轮转时段号计数器未推进，第一个 `Rotate` 复用 `seg-000000001.log` 文件名，整理回收可能 unlink 仍被活跃段使用的同一 inode；在“整理与 SIGKILL 交错”时 checkpoint 之后的边界记录永久缺失（正式复现日志中表现为 checkpoint seq=223 与唯一存活段 seqRange=248..403 之间 224–247 的缺口）。修复为段号严格唯一 + 回收跳过活跃/共享路径，并由 `TestCompactionRotationDoesNotLoseWALTail` 锁死。

## 需求与实现对应

| 任务要求 | 实现位置与验证 |
| --- | --- |
| 1. 调拨、冲销、同业务号重试、指定盘点时点导出，走本地接口 | 库 API `internal/store`；HTTP 服务 `cmd/transferd`（JSON + CSV）；中文控制台 `internal/httpapi/web/index.html`。单测 `TestTransferCommitAndIdempotentRetry`、`TestReversalCancelsTransfer`。 |
| 2. 多端并发调同货位余额不为负；一笔交易在任意盘点视图全有或全无 | 所有写经单提交循环串行规划；同批事务用 `pending` 叠加校验，任一双扣使余额为负则整笔拒绝；一笔交易 = WAL 中**一条**含全部 delta 的 CRC 帧；提交序号在整批应用后才发布。`TestConcurrentSameLocationNeverNegativeAndConserves` 对每个序号导出并断言非负 + 总量守恒，`go test -race` 通过。 |
| 3. 重开后已确认一笔不少；未确认重试至多生效一次；连续两次中途退出仍满足 | CRC 帧 WAL（半写尾帧截断恢复）+ 含完整交易索引的 checkpoint + 业务号去重表。`cmd/crashaccept` 启动真实二进制，在批次中途 `SIGKILL` 两次、同目录重启、客户端用同一业务号重试，并核验 kill 前 ack 的交易按原序号存在、全量重扫均 `replayed=true`。 |
| 4. 盘点跨后台整理与重开前旧读者；同一视图全表与单货位一致；新读者继续办单 | 快照固定提交序号，租约持久化到 `snapshots.json`（跨重开）；整理按最旧活跃快照保留版本链并做 checkpoint + WAL 段回收；全表与单货位走同一版本链二分。`TestCompactionAndReopenOldSnapshotParity`（两次 Close/Open + 强制整理）与 crash 报告中的旧视图/新读者断言。 |
| 5. 50 万笔含冲销；两个旧视图读者下写入吞吐 ≥ 无读者六成；保留可复现数据与结果 | `cmd/acceptbench` 固定种子生成工作负载（SHA-256 入报告），无读者 / 双旧读者两个全新目录同配置 A/B；门禁比率 0.60，失败即退出码 1。`acceptance/run.sh` 串联全部验收并生成 `REPORT.md`。 |

## 架构概览

```
客户端/办理端 (Go 库 或 HTTP/JSON)
        │  Submit(SubmitRequest{BusinessID, Kind, ...})
        ▼
┌──────────────────────────── Store ────────────────────────────┐
│ commitCh (带缓冲)                                              │
│   └─ 单提交循环 + 组提交(group commit)                         │
│        1. 规划：业务号去重/冲突检测、冲销引用解析、余额校验     │
│           （含同批 pending）、分配单调 Seq、编码 Record         │
│        2. WAL：拼接多帧 → 一次 Write + 一次 Sync（持久化点）   │
│        3. 应用：按 Seq 追加各货位版本链，写入 committed 索引    │
│        4. 发布 appliedSeq，resolve 所有调用方                  │
│   后台 compactor：按提交数触发 compactOnce                     │
│        checkpoint.bin（货位版本链 + 完整交易索引 + CRC）        │
│        → WAL Rotate → ReclaimBefore(C) 回收覆盖段              │
│ 快照租约 snapshots.json（Open/Close 原子改写，跨重启）         │
└────────────────────────────────────────────────────────────────┘
        │                                   │
        ▼                                   ▼
 内存 MVCC 版本链                  wal/seg-000000001.log ...
 loc -> []Version{Seq, Bal}       帧: "TRNW"|ver|len|crc32|Record
 读：ExportAt(seq)/BalanceAt(seq)  checkpoint.bin: magic|seq|horizon|
   版本链二分，RLock 共享           loc versions + txns + CRC32
```

关键设计取舍：

- **单条 WAL 记录 = 一笔交易**。调拨的借/贷、种子的多货位、冲销的反向 delta 都在同一条记录里，崩溃恢复时要么整条有效（CRC 通过）要么按尾帧丢弃，天然全有或全无，不需要两阶段提交。
- **组提交**把多个办理端的事务合并成一次 `write+fsync`。本机 macOS 上单次 `fsync` 约 5–8ms，批大小由并发办理端数决定；默认 32 worker 时批通常数十条，吞吐主要由 fsync 摊销决定。
- **序号即快照时点**。`OpenSnapshot` 取当前 `appliedSeq` 并持久化租约；读路径对每个货位的升序版本链做二分，取 `Seq <= S` 的最后一个余额。全表导出与单货位查询是同一函数的两种遍历，不存在两条读取路径。
- **快照感知整理**。设最旧活跃快照序号为 H，整理时每个货位保留“`<=H` 的最后一个版本（还原最旧视图的基底）+ 所有 `>H` 版本”；无活跃快照时只留最新余额。checkpoint 同时保存**完整已提交交易索引**，因此 WAL 段被回收后，重开仍能 `GetTxn`、仍能解析冲销引用、幂等表不丢历史。
- **崩溃恢复**：先扫描全部 WAL 段，CRC/长度校验失败的尾帧截断到最后完整帧边界（仅最高编号段可能有半写尾）；加载最新 checkpoint；重放 `Seq > checkpoint.Seq` 的 WAL 记录重建版本链与业务索引。checkpoint 自身带 CRC，损坏会明确报错而非静默。
- **幂等**：`BusinessID` 是客户端生成的幂等键。已提交同号同载荷直接返回原 `Seq` 与 `Replayed=true`；同批并发同号合并到同一结果；同号不同载荷返回 `ErrBizConflict`。客户端在连接失败/超时时用**同一请求体、同一业务号**重试即可，效果至多一次。

## 目录结构

```
cmd/
  transferd/        本地 HTTP 服务（含嵌入式中文控制台）
  acceptbench/      50 万笔 A/B 吞吐与正确性基准，输出 bench-result.json
  crashaccept/      真实杀进程 ×2 + 重试 + 全量校验，输出 crash-report.json
  acceptreport/     由 JSON 渲染 acceptance/results/REPORT.md
internal/
  store/            引擎：types/codec/wal/snapshots/read/compaction/store + 测试
  httpapi/          HTTP 路由、JSON/CSV、web/index.html 控制台
  htclient/         带幂等重试的 HTTP 客户端（验收驱动使用）
  workload/         固定种子工作负载生成、并行执行、净零 Oracle
acceptance/
  run.sh            一键验收（gofmt/vet/race test/build/500k/崩溃/报告）
  results/          结果 JSON、日志、REPORT.md（运行后生成）
  data/             验收数据目录（gitignore，可删可重建）
```

## 快速使用

### 跑测试

```bash
go test -race -count=1 ./...
```

覆盖：调拨/幂等/冲突、冲销、并发同货位非负与逐序号守恒、并发同业务号只生效一次、整理+两次重开旧视图一致、WAL 半写/坏 CRC 截断、段轮转不丢尾部（回归用例）、checkpoint 编解码。

### 起本地接口

```bash
go run ./cmd/transferd -addr 127.0.0.1:18080 -dir ./data/demo -compact-every 20000
# 浏览器打开 http://127.0.0.1:18080/ （中文控制台）
```

curl 示例：

```bash
# 一次性种子 3 个货位（一个多货位事务，业务号 seed 可安全重试）
curl -s -X POST localhost:18080/v1/admin/seed \
  -H 'Content-Type: application/json' \
  -d '{"business_id":"seed","locations":[{"id":"L00000","balance":1000000},{"id":"L00001","balance":1000000}]}'

# 调拨（业务号 T-1；网络失败后用完全相同的 body 重试）
curl -s -X POST localhost:18080/v1/transfers \
  -d '{"business_id":"T-1","from":"L00000","to":"L00001","quantity":10}'

# 冲销 T-1（反向 delta 由服务端从原记录推导）
curl -s -X POST localhost:18080/v1/reversals \
  -d '{"business_id":"R-1","ref_business_id":"T-1"}'

# 打开旧盘点视图（持久化，重启后仍可按 id 查询）
curl -s -X POST localhost:18080/v1/snapshots -d '{"label":"仓管-旧盘点"}'

# 导出指定时点全表（snapshot id 或 seq；format=csv 下载）
curl -s 'localhost:18080/v1/inventory?snapshot=1'
curl -s 'localhost:18080/v1/inventory?seq=1&format=csv'

# 同一视图的单货位查询（与全表严格一致）
curl -s 'localhost:18080/v1/locations/L00000?snapshot=1'

# 交易核验 / 统计 / 强制整理
curl -s localhost:18080/v1/txns/T-1
curl -s localhost:18080/v1/stats
curl -s -X POST localhost:18080/v1/admin/compact
```

### HTTP API 一览

| 方法与路径 | 说明 |
| --- | --- |
| `GET /healthz` | 健康检查 |
| `POST /v1/admin/seed` | `{business_id, locations:[{id,balance}]}` 多货位种子（单事务） |
| `POST /v1/transfers` | `{business_id, from, to, quantity}` |
| `POST /v1/reversals` | `{business_id, ref_business_id}` |
| `POST /v1/snapshots` | `{label}` → `{id, seq}`，租约持久化 |
| `DELETE /v1/snapshots/{id}` | 释放快照 |
| `GET /v1/inventory?snapshot=<id>` 或 `?seq=<n>` | 全表 `{seq,snapshot_id,count,total,balances}`；`&format=csv` |
| `GET /v1/locations/{loc}?snapshot=<id>` 或 `?seq=<n>` | 单货位余额 |
| `GET /v1/txns/{biz}` | 按业务号查已提交记录（序号、种类、冲销引用、ops） |
| `GET /v1/stats` | 提交数、序号、货位数、活跃快照、整理次数、checkpoint/WAL 字节、fatal |
| `POST /v1/admin/compact` | 同步触发一次整理（验收/测试用） |

错误码：`400` 请求非法/序号越界；`404` 业务号或快照不存在；`409` 余额不足/业务号载荷冲突；`503` 已关闭；`500` 存储致命错误（需重开目录）。写接口也接受 `Idempotency-Key` 请求头作为业务号兜底。

## 验收与可复现数据

```bash
# 完整验收（默认 500,000 笔基准 + 每阶段 3000 对的双杀崩溃）
bash acceptance/run.sh

# 快速冒烟（几千笔，分钟级）
BENCH_PAIRS=2000 CRASH_PAIRS=200 bash acceptance/run.sh
```

流水线步骤：`gofmt` 检查 → `go vet` → `go test -race ./...` → 构建 `transferd`/`crashaccept` → `acceptbench`（产出 `acceptance/results/bench-result.json`，门禁比率 ≥ 0.60）→ `crashaccept`（产出 `crash-report.json`，两轮 SIGKILL）→ `acceptreport` 渲染 `REPORT.md`。

工作负载是确定性的：`workload.Generate(Config{Seed:50120, Locations:1000, Pairs:250000})` 用 PCG PRNG 生成每对的源/目标/数量（1..100），业务号 `T-0000000…` / `R-0000000…`；报告记录规范负载的 SHA-256。每对“先调拨并等确认、再冲销”，全部 settle 后每个货位回到种子余额——这是无需外部数据库的强 Oracle。崩溃场景使用独立种子与 `P1-`/`P2-` 前缀，每阶段在 12%–55% 操作量处按 HTTP 尝试计数触发 `SIGKILL`，并在重启后做：kill 前 ack 逐笔序号核验、全量同号重扫、最新净零 Oracle、两个跨重启旧快照的全表×全货位比对、新快照一致性、重启后新业务办理、整理发生证据。

> 正式运行的实测数字与逐项检查结论见 **[`acceptance/results/REPORT.md`](acceptance/results/REPORT.md)**（由本次验收运行生成；若该文件尚未生成，先运行 `acceptance/run.sh`）。

## 设计边界与说明

- 这是**单机本地库**（本地接口/嵌入式库），不涉及多机复制； durability 依赖本地 WAL + `fsync`（组提交每批一次）。进程 `SIGKILL`/崩溃不丢已 `Sync` 的记录；掉电级持久性取决于操作系统与磁盘的 fsync 语义（macOS 上 Go `File.Sync` 走 libc `fsync`）。
- 余额为 int64 整数计量单位；数量上限 `1<<62`，种子余额需为正。
- 快照是显式租约：不关闭的旧快照会固定版本历史与整理基底（验收第 5 条正是测量这种负载下的吞吐）；关闭后下一次整理即可回收更多版本。
- 数据目录可直接删除重建；`acceptance/data/` 与 `acceptance/bin/` 已在 `.gitignore`，结果 JSON 与 `REPORT.md` 保留在 `acceptance/results/`。
