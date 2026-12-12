# batchdb — 镀膜机试片批次库

`batchdb` 是一个嵌入式、断电安全的 Go 库，用来保存镀膜机下线后一组试片的批次。
一个批次可以新增、更正（补称）和作废多片试片；读报表的人拿到的是**不可变版本**，
翻页过程中别人继续交批次、做空间整理，都不会让旧报表忽然改值或少片。

```go
db, _ := batchdb.Open("data", batchdb.Options{})
defer db.Close()

// 一个 WriteBatch 内的操作同生共死：要么全部可见，要么全部不可见。
w := db.NewWriteBatch()
w.CreateBatch(71120)
w.PutOriginal(71120, 1, 10.5) // 原始称重
w.PutOriginal(71120, 2, 11.5)
r := w.Commit()
if err := r.Wait(); err != nil { // Wait 返回即“已签收”（fsync 完成）
    log.Fatal(err)
}

// 另一个工位同时补称 2 号片；按签收先后定结果。
w = db.NewWriteBatch()
w.Correct(71120, 2, 11.42)
w.Commit().Wait()

// 读报表：打开版本后按试片号分段翻看，或单片查。
sn, _ := db.Snapshot()
defer sn.Close()
s, ok, _ := sn.GetSample(71120, 2) // 11.42
cur := sn.Samples(71120)           // 1 号、2 号……按试片号升序
for {
    s, ok := cur.Next()
    if !ok { break }
    fmt.Println(s.No, s.Weight)
}
```

## 设计要点

### 1. 原子可见 + 签收顺序

- 每次提交是一个 WAL 帧，帧内含一个完整 `WriteBatch`。所有操作共享一个 base
  sequence（`seq = base<<16 | opIndex`），因此对读者而言整批原子可见。
- 提交顺序由 WAL 追加顺序决定，也就是 fsync 即签收顺序。两个工位同时更正同一
  片时，签收靠后的 sequence 更大，读到的是它——与墙上时钟无关。
- 可见性由 `published` 水位把守：一批虽然已经写入内存表，但在 fsync 完成前
  不会被新快照看到。

### 2. 不可变快照与分段翻看

- `Snapshot()` 记录打开时的已签收 sequence，之后所有读取都用它过滤。
- 快照读的是**当前磁盘版本 + 该 sequence**，不长期占用整份旧文件；这让空间整理
  可以回收旧版本，同时不改变已打开报表看到的内容。
- `Samples(batch)` / `AllSamples()` 是游标；`ScanSamples(from, limit)` 是分页
  接口。游标从头翻到尾，结果与打开版本当天完全一致，其他人可继续交新批次。

### 3. 断电恢复：整帧保留或整帧丢弃

- 每帧 `magic|长度|CRC32C|payload`。恢复时从头逐帧校验，遇到第一条不完整或
  校验失败的帧就原地截断——该批可能完整保留，也可能完全没有，**不会只保留一部分**。
- 恢复只做确定性的读与重放：把 WAL 全量放进一张内存表，随后刷盘。重放是幂等的
  （被表覆盖的条目 sequence 不变，可见层只取每键最新版），所以连续两次在恢复中
  退出，得到的仍是同一份结果。
- 旧 WAL 段在该内存表刷成表、manifest 落盘之后才删除。崩溃在任意一步，重开都从
  同一组合法文件状态继续。

### 4. 旧报表开着也能整理空间

- 快照不长期钉住表文件，而是登记自己的 sequence。整理时对每个试片号保留：
  每个打开快照能看到的那个版本（floor）+ 最新版本；更老的版本立即丢弃。
- 因此旧报表开着时，绝大部分历史更正可以被回收。
- 新旧报表可同时打开。整理是先写新表、fsync、rename，再原子切换 manifest 和
  当前版本；任何读取中/中止的整理只删除它自己的临时文件。临时中止（`ctx` 取消
  返回 `ErrAborted`）不会让旧报表少片。
- 表文件用引用计数：离开当前版本但仍有读取在用的文件保持打开（`obsolete`），
  最后一个读者放手时才 unlink。

### 5. 吞吐与内存

- 写路径是 group commit：N 个并发写者共用一个 fsync，512 个并发签收在约 80ms
  内完成（单次 fsync 的量级）。
- 顺序写 WAL + 每 8 MiB 内存表刷盘 + 分层整理；读走 16 MiB 有界 LRU 块缓存，
  内存常驻可控。
- 基准 `TestThroughputBenchmark` 跑两百万片、半数更正、八个读者，测签收速率与
  峰值堆。它由 `BATCHDB_BENCH=1` 开启，普通测试保持快速。

本机实测（Darwin/arm64，16 并发写者 + 8 读者）：

```
# 全量：两百万片、1,000,000 条更正、8 读者
signed 1000000 corrections in 2m16.6s = 7321/s over 2000 batches with 8 readers
peak heap 85.8 MiB, final heap 66.5 MiB

# 磁盘受其它进程挤占时，隔离的 group-commit 基准仍稳定高于目标
BenchmarkSignCorrections-10    96798 ops    110709 ns/op   (~9035/s)
```

运行：

```bash
go test ./batchdb -count=1
BATCHDB_BENCH=1 go test ./batchdb -run TestThroughputBenchmark -v -timeout 30m
go run ./cmd/batchbench load -dir /tmp/bdb -batches 2000 -samples 1000
go run ./cmd/batchbench correct -dir /tmp/bdb -total 1000000 -workers 32
go run ./cmd/batchbench read -dir /tmp/bdb -batch 2 -paged
```

## 文件格式

| 文件 | 内容 |
| --- | --- |
| `wal-<base>.log` | 追加式日志，每帧一批；恢复时截断撕裂尾 |
| `NNNNNN.sst` | 不可变有序表，前缀压缩、每块 CRC32C、索引 + footer |
| `MANIFEST.json` | 原子替换的版本清单：表清单、层级、sequence 范围、最大 sequence |
| `LOCK` | 进程级独占锁 |

## 已知边界

- 单进程独占一个目录（`flock`）。
- 表块当前不做压缩，只有前缀压缩；块缓存按块大小上限淘汰。
- `Compact(ctx)` 是显式维护入口；后台也会在 L0 触发数达到阈值时自动整理。
