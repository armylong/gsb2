# collecthandoff

用 Go 写的离线采集交接库。多个工位可以同时补传，每个工位有自己的领取人（reader）
和"读到哪儿"的进度；交接在断电/重启后仍恰好发生一次，过期读者的迟到确认不会
改变当前领取人的进度。

## 快速开始

```go
s, _ := handoff.Open("/tmp/collect", handoff.Config{})     // 一个目录 = 一个实例
defer s.Close()
s.CreateStation("采集-01")

r, _ := s.Handoff("采集-01", "alice", "班次-1")            // 幂等键
s.Append("采集-01", []byte("item"))
recs, _ := r.ReadRange(0, 10)
r.Ack(1)                                                   // 确认读到 seq<1
```

单个工位的运行 `go run ./cmd/handoffdemo` 可复现"交接碰到断电后两个人都以为领走
同一批数据"的争议，并展示本库如何消除它。

## 要求的对应实现

### 1. 带顺序的采集项、读取范围、确认与交接

- `Store.Append(station, data)` / `AppendBatch(station, datas)`：向工位追加采集项，
  返回序号。序号在每个工位内从 0 单调递增。
- `Reader.ReadRange(from, limit)`：读取 `seq >= from` 的最多 `limit` 条；
  `Reader.Next(limit)` 从该读者当前确认位置起读。
- `Reader.Ack(upto)`：确认 `seq < upto` 已处理。
- `Store.Handoff(station, owner, key)`：把工位交给新的领取人，返回新的 `Reader`。
  `key` 是幂等键。

### 2. 新旧读者同时在线，过期读者的确认不改变进度

交接后旧 `Reader` 仍可 `ReadRange`/`Next`。它的 `Ack` 返回 `ErrStaleReader`，
**不会**推进工位进度。进度只由"当前代"（epoch 相等）的读者推进，且只前进不后退。
见 `TestStaleReaderCannotAdvanceProgress`。

### 3. 清理不删仍可消费的项；确认过的数据不复活

- `Cleanup(station)` 只清理"所有未释放读者都已确认"的前缀
  （`cleanupWatermark`）。只要还有未释放读者没确认某项，该项就不会被删；
  未释放的旧读者同样参与水位计算。
- 清理水位（`trim`）随 WAL 落盘，恢复时只前进不后退。快照只序列化
  `seq >= trim` 的项，因此已确认并清理的数据不会在重开后复活。
- 通过 `CleanupEvery` 在持续确认时自动触发清理，`stationState.compact` 回收
  arena/索引前缀，常驻内存只与存活数据量成正比。

见 `TestCleanupKeepsConsumableItems`、`TestReopenRestoresState`。

### 4. 意外退出后的恢复与交接幂等

- 写调用（Append/Ack/Handoff/Release/Cleanup）在 **WAL fsync 完成后**才返回
  成功（组提交窗口内合并，后台批量 fsync）。成功返回的写入在断电后必定恢复。
- WAL 是带 CRC 的 append-only 记录段；恢复时顺序重放，遇到第一条不完整/CRC
  不符的记录即截断其后字节。断电只损坏文件尾部，因此这是安全的。
- 一次事务可拆成多条 WAL 记录（大批量 AppendBatch）。恢复只应用见到
  `groupFinalBit` 的完整事务组，尾组残缺则连同其后字节一起丢弃，保证事务原子性。
- 快照双槽 + 提交标记 + 原子 rename；恢复取合法且事务号最大的快照，再重放其后
  WAL。快照文件存在但校验失败时返回 `ErrCorrupt`，不静默回退丢数据。
- 交接的 `key` 随记录落盘：重启后按同一 key 再 `Handoff` 命中内存中的
  `key -> readerID`，返回**同一 Reader、同一 epoch**，不追加第二条交接记录；
  重放路线上按 `epoch >= newEpoch` 跳过重复记录。

见 `TestHandoffIdempotent`、`TestReopenRestoresState`、
`TestReopenTruncatesTailFragment`、`TestSnapshotWALOverlapDoesNotDoubleApply`、
`TestBatchAtomicityOnTailTruncation`、`TestCorruptSnapshotFailsOpen`、
`TestCorruptWALFailsOpen`。

### 5. 四工位百万条，常驻内存上限 192 MB

`TestMillionRecordsMemoryBound`（`go test ./handoff -run TestMillionRecordsMemoryBound`）
用 4 个工位各 25 万条（合计 100 万条）持续写入与确认并行，以
`runtime.ReadMemStats` 采样峰值堆：

- 峰值堆约 95 MB（实测）；
- 库自身估算内存（`Stats().MemoryBytes`）全程 ≤ 192 MB；
- 全部确认并清理后，库估算回落到约 0。

内存上限由 `Config.MemoryLimit` 强制：追加前检查估算值，超限返回
`ErrMemoryLimit`（提示先 `Cleanup` 或释放旧读者）。

## 复现争议的输入与结果

`cmd/handoffdemo` 与 `docs/dispute.md` 给出了争议输入与两种做法下的结果。

输入（见 `docs/dispute.md`）：

| 字段 | 值 |
|---|---|
| 工位 | `采集-01` |
| 断电前领取人 | `alice`，已确认到 `seq=3` |
| 待处理记录 | `seq 3,4,5`（内容 `m3,m4,m5`） |
| 断电时机 | 交接给 `bob` 的写入尚未落盘 |
| 重试 | 重启后用同一幂等键 `班次-2` 再次交接 |

结果对比（演示程序实际输出）：

- 无事务保证的"两本账本"做法：`alice` 与 `bob` 都从 `seq=3` 继续读取，
  `seq 3..5` 被领取两次（争议成立）。
- 本库：重复交接返回同一 Reader（`reader=2 epoch=2`）；`alice` 仍可读，
  但其 `Ack` 返回 `ErrStaleReader`，`bob` 进度保持 `3`；只有 `bob` 读走
  `seq 3..5`，无重复领取。

## 设计边界

- 每个存储目录由一个进程独占（flock），多工位并发在单进程内。
- 采集项单条上限 1 MiB；工位名非空且 ≤ 512 字节。
- 未确认的项、以及未释放旧读者尚未确认的项，无法被清理，必须常驻内存。
  达到 `MemoryLimit` 时写入失败而不是静默丢弃。

## 测试

```bash
go test ./...            # 单元 + 恢复 + 并发 + 百万条（约 15s）
go test ./handoff -race  # 竞态检测
go run ./cmd/handoffdemo # 争议复现与修复演示
```
