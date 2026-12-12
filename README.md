# coldstore 冷库称台本地记录库

冷库门口称台称完一车会把重量与库位记成一笔，仓内也会成组换库位。本库用 Go +
[bbolt](https://github.com/etcd-io/bbolt)（单文件、copy-on-write、B+Tree KV）实现，
专门解决「信号断在写完以后、回单之前」导致的重复签收与重量多算，并提供按签收时点
的一致性查询与可断点续跑的留存回收。

## 为什么是 bbolt

- **单写多读、跨进程文件锁**：4 台称台写、10 个读者的模型天然匹配；写句柄持排他锁互斥，
  只读句柄经 `OpenReadOnly` 释放共享锁后可与写句柄并存（见 `openfile_unix.go`）。
- **每次提交 fsync、COW 崩溃安全**：写事务要么完整落盘、要么回到上一个提交，不存在半写。
  「断在写完未回单」重开后，重发只会读到已提交的同一笔。
- **读事务是一致性快照**：一个读事务生命周期内看到的是同一棵 B+Tree 根页，写事务照常提交
  也不影响它——整理期间翻页，箱子列表与总重永远来自同一份数据。

## 数据模型（8 个 bucket）

| bucket | 键 | 值 | 作用 |
|---|---|---|---|
| `meta` | `head`/`water`/`gcphase` | u64 | 最新序列号、留存水位、回收断点 |
| `dedup` | `stationID\0 ‖ stationSeq` | Receipt | 幂等键 → 原回单（回收后打墓碑仍保留） |
| `events` | `seq` | Event | 提交日志，审计与对账 |
| `boxcur` | `boxID` | BoxVersion | 在库箱号当前态（结账即删，箱号可被新批次沿用） |
| `boxhist` | `boxID\0 ‖ seq` | BoxVersion | 箱号全生命周期版本，支撑时点查询 |
| `locweight` | `loc\0 ‖ seq` | u64 | 各库位截至 seq 的累计重量时间线 |
| `totweight` | `seq` | u64 | 全库截至 seq 的总重量时间线 |
| `anchors` | `name` | seq | 要长期保留的时点，回收时受保护 |

序列号 `seq` 为库内单调递增的提交序号，固定 8 字节大端，字典序即时间序。

## 五条要求如何满足

**1. 重发只生效一次、可读回原回单；两称台同编号；成组换库位原子。**
幂等键是 `(StationID, StationSeq)`，`StationNo` 只是可重复的人读编号，两台称台用相同
`StationNo` 也互不干扰。`Apply` 先查 `dedup`：命中则原样返回首次回单、零写入；指纹
（请求内容的 SHA-256）不符返回 `ErrFingerprintMismatch`。换库位/结账在单个事务、同一个
seq 内先整组校验（任一箱号不在库或源库位不符即整笔回滚）再整组生效，移出与移入同时发生。

**2. 按签收时点查库位与总重，旧时点可核对；翻页数据同源。**
`ViewAt(seq)` 返回历史快照，`BoxAt`/`LocationWeightAt`/`TotalWeightAt` 都在该快照上沿
版本链取 `<= seq` 的最后一条。`ListBoxes` 翻页全程在同一个读事务内，读到的箱子与总重
来自同一版本根页，翻页中途有新提交也不会串数据。

**3. 各种中断都能重开，回单丢失重送不多算。**
单事务 fsync 保证「写完未回单」重开后数据已在；批次未写全靠事务原子性整笔回滚；回收拆成
6 个阶段、每阶段多个 ≤2000 变更的小事务，进度写在 `meta.gcphase`，任意点 kill 后重开
`Reclaim` 即从断点续跑。重送命中 `dedup`（即使已被回收也是墓碑回单），绝不二次入库。

**4. 可结束早期签收的留存，保留时点与新批次沿用箱号仍可读，两进程交错亦然。**
`Protect(name, seq)` 登记保留点，`Reclaim(cutoff)` 把可回收边界夹到最小保留点之前；
被回收的只是箱号历史版本与旧重量时间线条目，回单内容与指纹全部保留（`Reclaimed=true`）。
回收采用「先写基线、后删旧键」，在新水位处压入基线值，保留时点的查询结果逐克不变。
重量时间线的基线放在最后一个业务 seq 上，不覆盖业务键，因此可反复回收。写进程靠文件锁
串行、只读进程无锁并发，`TestTwoProcesses`/`TestWriteLockSerializes` 用真实子进程验证。

**5. 规模与性能。**
`cmd/coldbench` 实测并断言：故障后重开 + 首查询 < 10s；重送完成 p95 ≤ 60ms；同一轮用
「逐箱重量和 == 全库总重索引 == 各库位归属和」三向核对归属与总重。大批量导入走
`ApplyBatch`，多笔合并进单个 fsync 事务（逐笔仍各自幂等、各自有序列号）。

本机（darwin/arm64）200 万箱号、4 写 10 读的实测结果（`-boxes 2000000`）：

| 指标 | 实测 | 要求 |
|---|---|---|
| 200 万箱号预填 | 50s（约 4 万/秒，批量 fsync） | — |
| 故障后重开 + 首查询就绪 | 7ms | < 10s |
| 重送完成 p50 / p95 / p99 | 22µs / 181µs / 280µs（max 10ms） | p95 ≤ 60ms |
| 读者快照查询 | 113.5 万次，0 错误 | 10 读者持续可读 |
| 在库规模核对 | 202 万箱、2201 库位、494 页，三向重量一致 | 同轮核对归属与总重 |
| 回收后核对 | 水位推进到 100 万，202 万箱三向重量仍逐克一致 | 留存不破坏不变量 |
| 200 万索引项 Go 堆占用 | HeapAlloc ≈ 151MB（数据在 mmap，不占 Go 堆） | — |

重送之所以是微秒级：幂等命中走只读事务快速路径，不拿写锁、不 fsync（见 `Apply` 的
`lookupReceipt`）；真正的新签收才进入写事务，保证持久化与顺序号正确。

## 使用

```bash
# 单元测试（含竞态检测、真实子进程多进程测试、崩溃续跑测试）
go test ./... -race

# 规模/性能基准（200 万箱号、4 写 10 读）
go run ./cmd/coldbench -dir ./data -boxes 2000000 -writers 4 -readers 10

# 本地 HTTP 服务（仅监听 127.0.0.1）
go run ./cmd/coldhttp -db ./data/cold.db -addr 127.0.0.1:8637
```

### Go API 速览

```go
store, _ := coldstore.Open("cold.db")
defer store.Close()

// 称台签收（断网后用同一个 Request 重试即可，自动幂等）
rc, err := store.Apply(&coldstore.Request{
    StationID: "scale-7", StationNo: "S1", StationSeq: 1001,
    Op: coldstore.OpCheckIn, BoxID: "BOX-9", Location: "A-01", WeightGrams: 12500,
})

// 成组换库位（整笔原子）
store.Apply(&coldstore.Request{
    StationID: "term-1", StationSeq: 2002, Op: coldstore.OpMove,
    Items: []coldstore.MoveItem{
        {BoxID: "BOX-9", FromLocation: "A-01", ToLocation: "B-02"},
    },
})

// 历史时点查询
snap, _ := store.ViewAt(rc.Seq)
defer snap.Close()
total, _ := snap.TotalWeightAt(0)
locW, _ := snap.LocationWeightAt("A-01", 0)

// 留存：先保留月末时点，再回收早期数据
store.Protect("月末盘点", rc.Seq)
store.Reclaim(rc.Seq - 1)
```

## 错误类型

`ErrNotFound`、`ErrInvalidRequest`、`ErrConflict`、`ErrFingerprintMismatch`、
`ErrSnapshotReclaimed`、`ErrAnchorExists`、`ErrLocked`，均可用 `errors.Is` 判断。
