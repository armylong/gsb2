# lsmcf — 多列族原子批写 + 快照备份的本地 LSM 存储引擎

纯 Go 标准库实现（`go 1.23`，无第三方依赖）。面向「订单主表 + 流水表拆到不同列族、
各自独立刷盘/分层压缩，但跨列族的一批改动必须同生共死」这类业务场景，提供：

1. 多个独立列族（CF）的创建/删除，跨 CF 原子批写（Put/Delete），全局序列版本与
   跨所有 CF 的同一逻辑时刻一致性快照；
2. 每个 CF 独立的 memtable 刷盘与分层 compaction 并发推进；删 CF 时等待在途合并、
   用文件引用计数保护持有旧视图的快照读；
3. WAL 与 MANIFEST 均为 CRC 分帧追加日志，可处理半写截断、坏帧/坏记录、
   rename 后目录未 fsync 导致的元数据滞后；崩溃恢复以「单帧即整批」为原子边界，
   并通过 WAL 重放 + 检查点刷盘保证跨 CF 批不会部分可见；
4. 在线导出一致的本地目录快照（基于 pinned 快照做逻辑克隆到暂存目录，
   原子 rename 发布），导出期间前台写入与后台合并不中断；导出目录可直接用本引擎
   拉起，数据与快照时刻逐键一致；
5. `cmd/chaos` 全自动并发故障注入程序：跨 CF 并发写、边删 CF 边合并、
   随机 SIGKILL 崩溃重启、在线快照导出核验，并用「sys 列族中的批标记流」作为
   独立 oracle 逐 CF 全量对照，任何差异都以非零退出码失败。

## 目录结构

```
go.mod
types.go        # Options / Batch / Op / 内部键编码(用户键 + seq/kind trailer)
frame.go        # CRC 分帧编解码、顺序扫描、目录 fsync
wal.go          # WAL：一个原子批 = 一帧（含全局 seq 与全部 CF 操作）
memtable.go     # 内存表(map[userKey][]版本) 与有序迭代器
sst.go          # SSTable：分块 + 块 CRC + 索引 + footer，引用计数文件句柄
merge.go        # k 路归并堆迭代器（相同内部键去重）
version.go      # 不可变多层 Version 与 pin/unpin
manifest.go     # 列族清单：CRC 分帧的元数据操作日志
cf.go           # 单个 CF：active/imm memtable、刷盘循环、分层 compaction 循环
snapshot.go     # 全局 Snapshot 与可见性过滤迭代器
db.go           # Open/恢复、Write 提交、Create/DropCF、Snapshot、Close
export.go       # 在线一致导出
lsm_test.go     # 引擎单元/恢复/截断/损坏/删CF/压缩/导出/并发测试
cmd/chaos/      # 故障注入与核验程序（all / worker / verify / export-check）
```

## 快速开始

```go
import "lsmcf"

db, err := lsm.Open("./data", lsm.DefaultOptions())
// 也可用小阈值压测：
// opts := lsm.DefaultOptions()
// opts.MemTableBytes = 32 << 10; opts.L0Trigger = 3
// opts.LevelBaseBytes = 64 << 10; opts.MaxLevels = 4
// db, err := lsm.Open("./data", opts)

db.CreateCF("orders")   // 订单主表
db.CreateCF("ledger")   // 流水表

// 跨列族原子批：订单更新与流水追加在同一帧、同一全局 seq
b := lsm.NewBatch()
b.Put("orders", []byte("ord-0001"), []byte(`{"status":"paid"}`))
b.Put("ledger", []byte("led-1001"), []byte(`{"amount":9900}`))
b.Delete("orders", []byte("ord-0002"))
seq, err := db.Write(b) // 先 fsync WAL 帧，再依次应用到各 CF memtable

v, ok, _ := db.Get("orders", []byte("ord-0001"))

// 全局一致快照：所有 CF 都看到 seq 同一时刻的视图
snap, _ := db.NewSnapshot()
defer snap.Close()
v, ok, _ = snap.Get("orders", []byte("ord-0001"))
it, _ := snap.NewIterator("ledger", lsm.WithLowerBound([]byte("led/")))
for it.Valid() { /* it.Key()/it.Value()/it.Seq()/it.Deleted() */ it.Next() }

// 在线导出一致目录（不阻塞写入/合并），dst 不存在
seq, err = db.ExportSnapshot("./backup/snap-1")
// 用导出目录拉起新实例：
clone, _ := lsm.Open("./backup/snap-1", nil)
_ = clone
db.Close()
```

## 持久性与崩溃恢复

磁盘布局：

```
<root>/
  MANIFEST                 # CRC 帧日志：createCF/dropCF/version(add/remove files)
  WAL.log                  # CRC 帧日志：每帧一个完整跨 CF 批
  cf/<cfID>/<fileID>.sst   # 各 CF 独立的 L0..L(n-1) SSTable（+ 写入中的 .tmp）
  exports/                  # 混沌程序的导出核验产物
```

提交协议（每批）：

1. 提交串行锁分配全局单调 seq；把整个 Batch（所有 CF 操作）编码为**一个** CRC 帧
   追加到 WAL 并 `fsync` —— 这是提交点；
2. 把该批的全部操作应用到对应 CF 的 memtable；
3. 全部 CF 应用完成后才推进 `appliedSeq`；快照读以该 seq 做版本过滤，因此
   不可能读到「A CF 已生效、B CF 未生效」的中间态。

打开恢复：

1. 重放 MANIFEST 全部完整帧，得到各 CF 的最终文件集合；遇到半写/坏帧则截断到
   最后完整帧（清单的原子性由分帧 CRC + 截断保证；SST rename 后 fsync 目录、
   MANIFEST 追加后 fsync 文件，消除目录元数据滞后）；
2. 清理 `*.tmp` 与清单不再引用的孤儿 SST（崩溃在刷盘/合并中途的产物），
   校验被引用文件存在；
3. 重放 WAL 全部完整帧到各 CF memtable（坏尾/半写帧停止并丢弃）；
4. 把重放结果同步检查点刷成 SST 并写 MANIFEST version 记录，然后清空 WAL。
   检查点中途崩溃也无妨：WAL 尚未清空，下次从头重放、幂等收敛
   （相同 `(cf,key,seq)` 的重复内部键在归并时去重，压缩按 seq 折叠）。

## 列族删除与旧快照

- `DropCF` 先持久化 `dropCF` 清单记录，再关闭该 CF 的 flush/compaction 循环并
  等待在途任务结束，最后释放 CF 当前 Version 的所有权 pin；
- 每个 SST 文件带引用计数：当前 Version 持一个 pin，每个 `Snapshot` 捕获时
  `Version.pin()` 再持一个；快照未 Close 前文件不会被 unlink，旧读请求继续可用；
- 进程内引用归零即删除文件；若删除发生在崩溃前未及清理，下次 Open 依据
  MANIFEST 的 drop 记录 `RemoveAll(cf/<id>)` 并做孤儿回收。

## 在线快照导出

`ExportSnapshot(dst)` / `ExportSnapshotTo(dst, snap)`：

- 取全局快照并 pin 所有 CF 的 memtable/Version；
- 逐 CF 用快照迭代器折叠出快照时刻的逻辑 KV（跳过 tombstone），写成全新 SST；
- 在 `dst.stage` 暂存目录写全新 MANIFEST（createCF + version）与空 WAL，
  fsync 目录后 `rename` 为 `dst` 并 fsync 父目录 —— 导出目录整体原子可见；
- 全程不持有提交锁、不阻塞前台写入与后台合并。导出目录是完整可打开的实例，
  内容与快照时刻零差异（混沌程序每次导出都会重新打开克隆逐键比对）。

## 测试

```bash
go test ./...                 # 全部单元测试（含崩溃截断/损坏帧/删CF/压缩/导出/并发）
go test -race ./...           # 竞态检测
go test ./ -run TestRecoveryTornWALTail -v
```

## 全自动故障注入程序

```bash
go build -o bin/chaos ./cmd/chaos

# 完整战役：12 轮随机窗口 SIGKILL 崩溃/重启核验 + 12s 高并发优雅浸泡
./bin/chaos all --dir ./chaos-data

# 快速战役（CI / 自查）
./bin/chaos all --quick

# make 等价目标：make test / make race / make chaos-quick / make chaos-full
# 每轮 kill 后默认还会向 WAL.log 与 MANIFEST 追加半写垃圾尾
# （--inject-tails=false 可关），端到端验证截断恢复后再做零差异核验。

# 单独跑工作负载节点（默认一直跑到被 SIGKILL；--duration 可优雅退出）
./bin/chaos worker --dir ./chaos-data --seed 42 --workers 6 --duration 30s

# 用标记 oracle 核验一个目录（零差异退出 0，有差异退出 1）
./bin/chaos verify --dir ./chaos-data

# 在线导出并打开克隆逐 CF 比对
./bin/chaos export-check --dir ./chaos-data
```

`all` 的每一轮：启动 worker（6~8 个写 goroutine 跨 `orders`/`ledger` 做原子
订单事务、可复用键 churn、向动态 CF 写；另有 CF 管理 goroutine 并发创建/删除
动态 CF、定时显式 compaction、长持快照的读 goroutine、每 1.5s 一次的导出自检）；
随机 0.7~4s 后 `kill -9`；随后以独立进程运行 `verify` 重开目录做零差异对照，
每 3 轮再跑 `export-check`；最后跑一次带 `--duration` 的优雅浸泡并终验。

**零差异判据**：每个已提交批在保留列族 `sys` 中都有一条同批写入的
`batch/<incarnation>-<bid>` 标记，标记值即该批的全部业务操作；标记记录的内部
seq 就是批的全局提交序。`verify` 按 seq 重放这些规格到独立内存模型，再全量扫描
所有存活 CF 的实际内容逐键比较；模型中出现但已不存在的 CF 必须在清单中记录为
dropped，否则判失败。崩溃只会丢失未形成完整 WAL 帧的批（标记与数据同在一帧，
必然同时缺失或同时存在），因此 oracle 与实际状态严格一致。

最近一次本地完整战役结果（macOS darwin/arm64, Go 1.25）：12 轮 SIGKILL（每轮
额外注入 WAL/MANIFEST 半写垃圾尾）+ 12s 浸泡，累计数千个提交批、40+ 个 CF 的
导出核验，每轮 `verify` 均输出 `zero diff against marker oracle`，战役退出码 0
（`/tmp/campaign-final.log`）；此前无注入的完整战役累计 8662 批同样零差异。
`go test ./...`、`go test -race ./...` 与 race 版 `chaos all --quick` 均通过，
race 下 worker 日志无 DATA RACE。

## 设计取舍

- 采用单 WAL + 全局 seq + 每 CF 独立 memtable/分层 SST，换取跨 CF 原子性与
  恢复简单性；WAL 在每次恢复检查点后清空（重放幂等），避免日志无限增长。
- SST 为自描述分块格式（块 CRC、索引、footer magic），未引入 bloom filter /
  布隆或外部依赖；测试规模下点查走索引 + 块内线性定位，足够演示与压测。
- 压缩采用按键范围重叠选择的 Leveled 策略（L0 数量触发、高层字节/文件数触发），
  压缩输出只保留每键最新版本；被合并的输入文件由 Version/快照引用计数保护，
  旧快照仍可读旧文件。
