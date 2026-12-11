# transitstore

旧版公交线路图的**本地、版本化、崩溃安全**存储库，纯 Go 标准库实现，无外部依赖。

两个绘图班交替维护同一份线路档案：站点可改名、可临时移走；绘图人带着上午核准的版本继续画下午发布前的图。本库解决保留旧版与回收旧历史同时进行时，机器重开后站点对不上名字的问题。

## 领域模型

| 对象 | 说明 |
| --- | --- |
| `Stop` | 站点。可改名（ID 不变），可临时移走（逻辑删除）。 |
| `Route` | 线路，持有一份**有序站序**，站序内不允许重复站点。 |
| `Connection` | 两站之间的有向站间连接。 |
| 修订版本 | 一次成功发布产生一个不可变版本，从 1 起单调递增。 |
| `View` | 固定在某修订版本上的只读视图，跨线路查询天然同版。 |
| Pin | 命名版本保留点，跨进程持久化；被固定的版本不被历史清理回收。 |

## 五条要求如何落地

1. **一次发布调整多条线路/站点/连接，引用完整、查询同版。**
   `ChangeSet` 混合多类改动，提交时在写盘前做引用完整性校验——发布后的线路与连接不得引用该版缺失或已移走的站点，违例整体拒绝（`ErrReferentialIntegrity`），不产生新版本。所有读操作都经固定版本的 `View`，跨线路对象必然同属一个版本。

2. **从旧版提出改动，多编辑并发，冲突不覆盖已确认发布。**
   `Edit(baseRev)` 打开编辑副本，读取登记进 OCC 读集。提交在全局串行化临界区内检测：任一改动键的最后修订号晚于基线即整体返回 `ErrConflict`。键集合不相交的编辑可先后成功；有交叠的第二个提交被拒，需重新基于新版本编辑。

3. **旧版分页续读，清理/崩溃后版本归属明确。**
   分页游标是不透明字符串，内部固化修订版本；进程重开后续读仍指向原版本。命名 Pin 持久化保留旧版；清理后未保留版本打开即返回明确的 `ErrRevisionNotRetained`，绝不静默混版。

4. **尾部半落、更新物理乱序时，重开与成功回执一致，且不产生多余修订。**
   - 帧日志每帧带 CRC 与单调 `seq`：尾部半截帧在打开时截断；非尾部损坏报 `ErrCorrupt`。
   - 物理乱序落盘按 `seq` 恢复逻辑顺序（`TestOutOfOrderFrames`）。
   - 修订号只来自已落盘的 Commit 帧，重放是纯函数、不合成新修订，重开幂等。
   - 发布回执带提交帧的 SHA256 指纹，`VerifyReceipt` 可在重开后逐条核对。
   - 表先写临时文件、`rename` + 目录 fsync，再写登记帧；写了一半的表在打开时作为孤儿文件清理。

5. **80 万站序变更可重放工单，连续发布清理不混版，保留版本额外内存 ≤ 128MiB。**
   工单是自描述二进制文件，同种子确定可重放；两个绘图班在独立库重放同一工单，发布序列与最终版本完全一致。重放按滚动锚点（建新 Pin、释放上一个、再清理）推进，可读下界随发布前移。表数据按 32KiB 分块、稀疏索引、有界 LRU 块缓存（默认 32MiB），打开任何保留版本都不全量装载。压测实测保留版本视图堆增量约 **0MiB**（`TestReplay800k`，默认 `-short` 跳过）。

## 存储结构

```
<db-dir>/
  events.log        # 帧日志：AddTable/Commit/Pin/Unpin/DropTable/DropRevision
  tables/
    NNNNNNNNNN.sst  # 不可变 SSTable：分块 + CRC + 稀疏索引 + 有界块缓存
```

- 每次发布写一张只含本版改动的 delta 表；键按 `(key, rev)` 多版本存放。
- 视图读所有存活表，由条目级 `rev <= 视图修订` 收敛出该版状态（多路归并迭代器）。
- 清理时在保留版本上物化新基线表，再淘汰只服务于未保留版本的旧表；仍被打开视图引用的表延迟到视图关闭后删除。
- 重放采用两遍：先吸收全部 Drop 决定，再重放其余帧并跳过被回收的表与修订，因此 Drop 帧晚于早期 Commit 帧也能正确恢复。

## 快速上手

```go
db, _ := transitstore.Open("./data", transitstore.Options{})
defer db.Close()

ed, _ := db.EditHead()
cs := transitstore.NewChangeSet()
cs.UpsertStop(transitstore.Stop{ID: "s1", Name: "鼓楼"})
cs.UpsertRoute(transitstore.Route{ID: "r1", Name: "1路", StopIDs: []string{"s1"}})
receipt, err := ed.Commit(cs)   // 成功才有修订与回执

v, _ := db.View(receipt.Revision)
defer v.Close()
stop, ok, _ := v.Stop("s1")

db.Pin("morning", receipt.Revision) // 固定上午版本
db.Cleanup()                        // 回收未保留历史
```

### 命令行

```bash
go run ./cmd/genworkorder -out ticket.tswo -changes 800000
go run ./cmd/seed         -db ./data -routes 64 -stop-pool 4096
go run ./cmd/replay       -db ./data -ticket ticket.tswo -batch 2048 -pin-every 16
```

## 测试

```bash
go test ./...                 # 功能、并发、崩溃恢复、清理（快速）
go test -race ./...           # 竞态检测
go test -run TestReplay800k   # 80 万工单双班重放 + 128MiB 内存实测（约 20s）
```
