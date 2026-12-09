# kv — 并发一致、崩溃安全的本地键值存储引擎

纯 Go 标准库实现的本地嵌入式键值存储，面向高并发混合读写场景，提供
**快照隔离事务**、**崩溃安全持久化**与**后台空间整理**，不依赖任何外部服务。

## 特性与设计

### 1. 快照隔离与写写冲突

- 事务开始时获取一个全局只读快照序号 `snapSeq`，读操作只观察 `seq <= snapSeq`
  的已提交版本，因此天然杜绝**脏读**与**不可重复读**。
- 内存索引为 256 分片的 MVCC 版本链（`mvcc.go`），读走分片读锁、写走分片写锁，
  读多写少场景下锁竞争被充分打散。
- 提交由单一协调 goroutine 串行化（`commit.go`），对事务写过的每个键比较
  「开始快照下的可见版本号」与「当前头版本号」，不一致即判定写写冲突，
  返回 `ErrConflict`，实现**首提交者胜（first-committer-wins）**，至多一方成功。
- 提交序号在「WAL 落盘 + 索引应用」全部完成后才发布（`commitSeq`），
  保证新事务绝不会拿到一个包含尚未可见版本的快照号。

### 2. 组提交（group commit）

- 多个并发事务的提交帧在协调 goroutine 内合并为一次 `write` + 一次 `fsync`，
  高并发下大幅摊薄磁盘同步成本；攒批有最大等待与最大批量两个边界。
- 只有 `fsync` 成功后才向事务返回收据，满足「已确认写入不丢」。

### 3. 崩溃安全的 WAL 与恢复

磁盘帧格式（`frame.go` / `scanner.go`）：

```
+----------+----------+--------+-------------+---------+
| magic 4B | length 4B| type 1B|   payload   | CRC32 4B|
+----------+----------+--------+-------------+---------+
```

- 每条帧带 magic 与覆盖 length/type/payload 的 CRC32。
- **尾部半写 / 强杀残页**：恢复时活动段扫描到不完整帧，截断到最后一个完好帧偏移。
- **位翻转损坏**：CRC 失败后退回坏帧起点，按 magic 滑动搜索重同步，跳过损坏区域，
  后续完好帧仍可读；长度字段同时受协议上限与文件实际大小双重约束，杜绝无界分配。
  所有重同步点强制「必须前进」，避免伪 magic 导致死循环。
- **未提交内容**：缺少 `commit` 帧的事务变更在重放时整体丢弃。
- 损坏的封存段会立即触发一次压缩，用内存权威状态重写，自动清除损坏文件。

### 4. 快照水位驱动的空间回收

- `snapTracker` 维护所有活跃事务快照序号的最小值作为**水位（watermark）**。
- 内存 GC（`mvcc.gc`）只回收「水位版本之前」的历史版本，并保留水位时刻的
  可见版本；只要还有旧快照事务存活，它需要的历史版本就一定不会被回收。
- 磁盘压缩（`compact.go`）把内存中全部存活版本写入新快照文件，采用
  「临时文件 → fsync → 原子 rename → 目录 fsync → 删旧段」的崩溃安全协议，
  任何阶段被杀都可在重启后安全重入；遗留 `*.tmp` 在打开时清理。

## 目录结构

```
kv/
  errors.go     对外错误定义
  options.go    配置项与默认值
  frame.go      磁盘帧编解码、CRC
  scanner.go    帧扫描、损坏重同步与截断
  wal.go        分段 WAL 的追加、滚动、fsync
  mvcc.go       分片 MVCC 版本链、内存 GC、快照导出
  snapshot.go   活跃快照水位跟踪（最小堆）
  txn.go        事务 API：Get/Put/Delete/ForEach/Commit/Rollback
  commit.go     提交协调 goroutine、组提交、冲突检测
  compact.go    后台压缩与崩溃安全的快照落盘协议
  recovery.go   启动恢复：快照+WAL 重放、损坏处理
  db.go         DB 生命周期、后台循环、统计
cmd/kvbench     并发压测与冒烟工具
```

## 使用示例

```go
db, err := kv.Open("./data", kv.DefaultOptions())
if err != nil { log.Fatal(err) }
defer db.Close()

// 读写事务
err = db.Update(func(txn *kv.Txn) error {
    return txn.Put([]byte("user:1"), []byte("alice"))
})

// 只读事务（快照隔离）
err = db.View(func(txn *kv.Txn) error {
    val, ok, err := txn.Get([]byte("user:1"))
    if err != nil { return err }
    if !ok { return nil }
    fmt.Println(string(val))
    return nil
})

// 显式事务与冲突处理
txn, _ := db.Begin(false)
defer txn.Rollback()
_ = txn.Put([]byte("k"), []byte("v"))
if err := txn.Commit(); errors.Is(err, kv.ErrConflict) {
    // 重试或放弃
}
```

## 压测

```
go run ./cmd/kvbench -dir ./benchdata -goroutines 100000 -ops 1000000 \
    -keyspace 500000 -write 0.1 -sync=true
```

输出吞吐、平均/最大延迟、冲突率、键与版本数、GC 回收量、磁盘与堆内存占用，
并在结束后重开数据库做持久化抽查。

## 测试

```
go test ./...            # 功能与崩溃恢复
go test -race ./...      # 竞态检测
go test -bench . ./kv    # 微基准
```

测试覆盖：基础读写、只读约束、脏写不可见、可重复读、首提交者胜冲突、
无冲突并行提交、读己所写、WAL 重放持久化、未提交丢弃、半写截断、
封存段位翻转、临时文件清理、快照水位保护、压缩保数据、内存稳态回收、
序号跨重启单调、强杀尾部损坏与高并发不丢写。

## 关键保证小结

| 需求 | 实现机制 |
| --- | --- |
| 无脏读/不可重复读 | 事务固定 `snapSeq`，只读历史已提交版本 |
| 写写冲突至多一方成功 | 提交串行化 + 首提交者胜版本号比对 |
| 已确认写入不丢 | fsync 后才应答；组提交批量落盘 |
| 旧快照历史可读 | 活跃快照最小序号水位，GC/压缩不越界 |
| 半写/残页/位翻转可恢复 | magic 重同步 + CRC 校验 + 尾部截断 |
| 强退后未提交剔除 | 重放只应用带 commit 帧的事务 |
| 长期内存平稳 | 水位驱动的版本链周期回收 |
