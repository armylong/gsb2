# docstore

本地嵌入式文档存储库（纯 Go 标准库，无外部依赖）。支持主键文档与多个标签二级索引，
针对**高并发改写 + 突发掉电**场景设计，保证主表与二级索引始终一致。

## 需求与实现对应

### 1. 单事务内正文与多标签增删改原子生效，并发查询看到一致快照

- 整个数据库的内存状态是一个不可变的 `dbState`（主索引 treap + 标签二级索引 treap），
  提交时整体重建并通过 `atomic.Pointer` 一次性切换（`state.go` / `db.go: commit`）。
  读者要么看到旧状态、要么看到新状态，**不可能看到主表已更新而索引仍旧的混合态**。
- 索引结构采用持久化（路径复制）treap（`treap.go`），旧快照不被新提交修改，天然支持 MVCC。
- 写事务在内存缓冲所有改动并支持读己之写；`View`/`Update` 拿到的是 begin 时刻固定的快照。
- `TestAtomicMultiTagTransaction` 在 600 次混合改写期间持续校验「正文声明的每个标签都能在
  二级索引反查到该文档」，零偏差。

### 2. 后台回收旧版本 / 整理文件不阻断前台写入与长范围遍历

- 读操作**完全无锁**：仅通过 watermark 固定一个不可变快照，遍历走内存 treap，不持有任何磁盘句柄。
- 压缩（`Compact`）在后台把当前快照 dump 成基线 segment，换 manifest 后，旧文件先变为不可达，
  再调用 `watermark.waitDrained` **等待所有老读者退出后才删除**（`db.go`）。
- 压缩期间不持提交锁，前台写入继续进入新的活动 WAL；`TestCompactionReclaims...` 验证：
  老读者存活时压缩不会结束、前台写入不被阻断、读者退出后磁盘只剩 manifest 引用的文件。

### 3. 任意瞬间异常终止（含恢复流程被再次打断）后收敛到一致状态

- 持久化采用 append-only WAL，帧带 CRC32。一个事务的所有变更帧 + 一个 commit 帧在**一次 fsync**
  内落盘（`codec.go` / `db.go`）。
- 恢复时（`recover.go`）只重放带完整 commit 帧的事务；torn tail（半截帧、CRC 错误）被丢弃并截断。
- `MANIFEST` 用「写临时文件 + fsync + rename + fsync 目录」原子换版，永不存在半写状态。
- 启动时先做**目录对账（reconcileManifest）**：处理「WAL 已 rename 但 manifest 未更新」等中间态，
  识别 checkpoint 基线文件并按正确重放顺序排列（基线 ID 可能大于其后的 WAL ID）。
- 8 个故障注入点（提交 fsync 前后、WAL 关闭/重命名、manifest 切换、压缩各阶段）通过子进程
  `os.Exit(99)` 模拟硬掉电；另有 SIGKILL 在恢复过程中反复打断的测试，全部可收敛且主表/索引零偏差。

### 4. 数万文档高并发 + 反复异常下无句柄泄漏、死锁、孤儿垃圾

- 稳态只持有 1 个活动 WAL 文件句柄；segment 读完即关，压缩临时文件用独立 `.tmp` 名，崩溃后由
  `removeOrphans` 清理。`TestNoHandleLeakUnderChurn` 实测多轮压缩后 fd 数稳定不增长。
- treap 优先级来自进程内随机源（而非 key 哈希），配合 `merge` 的平局偏左，避免反复增删退化成链。
- 提交由单把 `commitMu` 串行化，读路径不竞争该锁；所有 WaitGroup / watermark 等待关系均无环。
- `TestLargeDatasetSmoke` 覆盖 3 万文档；崩溃循环测试校验目录内不积累任何不可达文件。

## 磁盘布局

```
<dir>/
  MANIFEST            原子换版的元信息根（文件重放顺序、活动 seq、下一个文件 id）
  0000000000000001.log  活动 WAL（append-only，帧 = 长度 + CRC + 类型 + payload）
  0000000000000002.log  密封 segment
  0000000000000005.log  压缩基线（首帧为 checkpoint，后接全量 put 快照）
```

帧类型：put / delete / tag-add / tag-remove / commit / checkpoint。

## 主要 API

```go
db, _ := docstore.Open(dir, &docstore.Options{AutoCompact: true})

db.Update(func(tx *docstore.Tx) error {
    tx.PutWithTags("doc-1", body, []string{"red", "urgent"})
    tx.TagAdd("doc-1", "draft")
    tx.Delete("old-doc")
    return nil            // 返回 error 则回滚
})

db.View(func(tx *docstore.Tx) error {
    body, ok, _ := tx.Get("doc-1")
    tags, _, _ := tx.TagsOf("doc-1")
    for key, body := range tx.TagDocs("red") { ... }   // 二级索引检索
    for key, body := range tx.Range("a", "z") { ... }  // 主键范围
    for key, body := range tx.Prefix("user/") { ... }  // 前缀
    return nil
})

db.Compact()                 // 手动压缩；AutoCompact 也会在后台触发
db.Stats()                   // seq / 文档数 / 文件数 / 压缩次数 / 活动读者数
db.Close()
```

## 测试

```bash
go test ./...            # 功能 + 并发 + 压缩 + 掉电恢复
go test -race ./...      # 含数据竞争检测
```

掉电测试通过 `go test` 重新执行自身为子进程并在指定故障点 `os.Exit`，再由父进程重新打开
数据库校验一致性，因此无需外部脚本即可运行。
