# relib — 图书修复室本地修订库

一个用 Go 实现、可长期持续核对的多版本修订存取引擎。面向"文字校订 + 纸边缺损标记"
的本地修订库，支持多人在重叠页区并发校改、命名读版本（带跨书册跳转书签）、
停电后的可信恢复、旧版本垃圾回收，以及在严格内存/延迟预算下承载百万级多版本位置。

## 需求与实现对照

| # | 需求 | 实现机制 |
|---|------|----------|
| 1 | 一次确认更新多个位置、改区间说明、撤销失效旧标记；重叠改动有可解释次序与取消归属 | 序列化事务（`Begin/Put/Commit/Abort`），每事务任意多键、同一提交序号发布；first-committer-wins 冲突检测，失败事务写 `Abort` 帧并在错误里注明抢占它的序号；`Delete` 落 tombstone |
| 2 | 带已有确认版本跨书册跳转，途中不见待确认内容；多个带定位读版本并存 | 命名快照 `SaveSnapshot` 固定提交序号并保存跳转书签；`OpenReader` 返回固定视图，未提交数据在 MVCC 下天然不可见；可同时保存任意多个命名读版本 |
| 3 | 停电恢复：半次修改/空白尾页有可信确认边界；重复冻结重开不重放作废修改 | WAL 每帧带 CRC32，恢复只重放有 `Commit` 的权威（带序号）帧；零序号暂存帧与悬空事务被丢弃；破损/零填充尾部被识别并报告 `TailError`，可显式截断留证；清单原子落盘，已落表帧按高水位跳过 |
| 4 | 长开读版本期间仍可整理无引用旧版本并继续接受更正；恢复后可查旧版本失效点 | 快照与在读读者 pin 住 GC 水位；`CollectGarbage` 压缩并回收水位以下无引用版本，保留老读者仍可见的最新版本（含 tombstone）；GC 台账 `GCHistory` 与 `InvalidateSnapshot` 记录失效水位，重开后仍可查 |
| 5 | 百万多版本位置、6 人持续写、8 人并发查询，常驻内存 ≤144MB、区间读 p95 <80ms | LSM 架构：跳表内存表 + 带 bloom/稀疏索引/前缀压缩/块缓存的 SSTable，堆内只留索引。实测 200 万版本常驻堆 ~43MiB，区间读 p95 ~58µs |

## 架构

```
                 提交路径                         读取路径
Begin/Put ──► WAL(CRC 帧, fsync) ──► 跳表内存表 ──► 多源合并
                  │  flush/checkpoint               │
                  ▼                                  ▼
              SSTable ◄── 稀疏索引 + bloom + LRU 块缓存
                  │
              manifest.json（表清单 / 快照 / GC 台账，原子 rename）
```

- **键编码** (`internal/codes`)：`书|册|页|槽|类型` 定长用户键 + 反转提交序号，
  使同一逻辑条目的新版本在字节序上排最前，天然支持多版本与快照可见性。
- **WAL** (`internal/wal`)：帧 = 魔数 + 类型 + 事务号 + 序号 + 载荷 + CRC32。
  恢复遇到 CRC 不符、截断或零填充尾部即停在"最后一个完整帧"边界。
- **内存表** (`internal/memtable`)：读写锁保护的跳表，按内部键有序，支持下界迭代。
- **SSTable** (`internal/sstable`)：仅页脚、索引、bloom 常驻内存；数据块经共享
  LRU 块缓存按需读盘，块内前缀压缩 + 重启点二分查找。
- **清单** (`internal/manifest`)：临时文件 + rename + 目录 fsync，崩溃不会出现半写清单。

### 恢复的正确性要点

1. `Put` 立即写**零序号暂存帧**，`Commit` 才写带权威序号的帧 + Commit 标记。
   崩溃后没有 Commit 的暂存帧一律不重放——半路取消的缺损标记不会"翻回来"。
2. 恢复以 `Put(带序号) + Commit` 为权威，不依赖 `Begin` 帧；检查点可安全丢弃
   仅信息性的 Begin/Abort 帧。
3. flush 检查点按**累计高水位**（而非拍快照时的帧集合）过滤，且重写 WAL 后
   重新打开 writer，避免在表写入期间提交的帧被丢进已 unlink 的旧 inode。
4. Commit 标记始终保留，用于恢复 `NextSeq`；已落表的 Put 帧按水位跳过，
   因此重复冻结/重开幂等，不会二次应用作废修改。

## 目录结构

```
internal/codes/      键/值编码（多版本内部键、tombstone 标志）
internal/wal/        CRC 帧式预写日志、破损尾部识别、检查点重写
internal/memtable/   并发跳表内存表
internal/sstable/    磁盘表：bloom、稀疏索引、块缓存、CRC
internal/manifest/   原子清单：表/快照/GC 台账
. (包根)             Store 引擎：事务、MVCC 读、快照、GC、恢复
cmd/relib/           命令行演示与检查工具
```

## 快速开始

```bash
# 端到端演示：多键确认 → 重叠冲突 → 命名读版本 → GC → 持久化
go run ./cmd/relib demo -dir /tmp/relib-demo/db

# 重开库，查看可信恢复边界与资源统计
go run ./cmd/relib info -dir /tmp/relib-demo/db
```

## 测试

```bash
# 单元 + 并发 + 恢复 + GC（含 -race）
go test -race ./...

# 百万级规模/性能基准（约 3 分钟，默认 -short 跳过）
go test . -run TestScaleMillionLocations -v -timeout 15m
```

规模测试实测（本机）：

- 载入 1,000,000 位置 × 2 版本（6 写者并发），常驻堆 **~43 MiB**（预算 144MB）
- 8 读者并发区间读，5 秒约 204 万次查询，**p95 ≈ 58µs**（预算 80ms）

## 最小代码示例

```go
s, report, err := relib.Open("./data", relib.Options{SyncCommit: true})
// report.TrustedSeq 即恢复后的可信确认边界

tx, _ := s.Begin(authorID)
s.Put(tx, relib.Revision{Loc: relib.Location{BookID: 1, VolumeID: 1, Page: 10, Kind: codes.KindText},
    Text: "校订后文字", Note: "区间说明"})
s.Put(tx, relib.Revision{Loc: oldMark, Delete: true}) // 撤销失效旧标记
seq, err := s.Commit(tx) // 重叠时返回 ErrConflict，错误注明抢占序号

s.SaveSnapshot("读者甲", jumpLocation)            // 带书签的读版本
r, _ := s.OpenReader("读者甲")                     // 固定视图，不见后到内容
entries, _ := r.Range(startLoc, endLoc)
r.Close()                                          // 释放 GC pin

s.Flush()
res, _ := s.CollectGarbage()                       // 回收无引用旧版本
```
