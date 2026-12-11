# filterreg

望远镜换滤光片夜晚的**本地登记与复核库**（Go，纯标准库，无外部依赖，`go 1.25`）。

一个扫描批要在同一个事务里登记：多台相机的原片序列、与原片一同生效的标定片/标定结果，以及被本批连带作废的上一套读数。库本身是一个带 WAL、不可变有序段、MVCC 签收版本和引用计数回收的嵌入式存储，专门处理「采集机只给出写了一半的盘面」「记录物理乱序落盘」「恢复途中再次断电」「旧标定回收与在读版本冲突」这些情况。

```bash
go test ./...          # 全部测试（约 8~15s，含故障注入与真实多进程）
go test -race ./...   # 竞态检测
go run ./cmd/demo     # 端到端叙事演示（临时目录）
make scale            # 300 万帧关联的性能/内存闸门（约 1 分钟）
```

## 五条要求如何落地

### 1. 多相机序列原子生效；跨进程并发换标定可证明最终版本

- `DB.RegisterBatch(BatchRegistration)` 是**一个事务**：每台相机的原片（`f`/`c` 索引）、标定片（`FrameKindCal`）、标定结果（`l`）、批记录（`b`）、上一套读数的登记（`r`）与作废标记（`i`），连同回执（`p`）在同一个 commit sequence 上可见。提交前做引用与唯一性校验，任何一条不合法整体拒绝，不产生版本。
- 同一 `批号+相机` 的标定是一条**只增版本链**：`ReplaceCalibration` 每次生成新 `Calibration`（新 CalID、`Parent` 指向上一版）。进程内 `sync.Mutex` + 跨进程 `flock(2)` 双重串行化；序号从持久化 `head` 文件在锁内分配，CalID 由 `seq<<16|相机序号` 派生，跨进程无需 ID 协调。长驻句柄在事务临界区会 `Refresh` 磁盘上新段，保证链不分叉。
- 每个提交返回带 SHA256 指纹的 `Receipt` 并持久化；`DB.VerifyCalChain(batch, camera)` 从当前 head 沿 Parent 走完全链，校验严格有序、每个版本都有回执；`DB.VerifyReceipt` 可在重开后核对。
- 可选乐观锁 `CalSwap.ExpectParent`：基线不是当前 head 时返回 `ErrConflict`。
- 证据：`TestSixProcessCommittersSameBatch` 用测试二进制 re-exec 拉起 **6 个真实 OS 进程**、每个进程 5 次并发换标定，重开后验证链长 31、无断链/分叉、六个提交者各 5 版齐全、head 回执可验；`TestConcurrentCalSwapsSameBatch` 是 6 goroutine × 5 的进程内版本；`TestCalSwapCompareAndSwap` 覆盖 CAS。

### 2. 按相机/时段读取已签收读版本；两版本交替开合翻页一致

- `SignReadVersion` 在当前 head 生成持久化的**签收读版本** `ReadVersion`（ID 即签名事务序号，记录 `AsOfSeq` 与该快照引用的全部 CalID）。`DB.OpenView(rvID)` 得到固定快照的 `View`；`Query(Query{Camera, StartMS, EndMS, Kind, PageSize, Cursor})` 按 `(采集时间, FrameID)` 升序分页，游标是不透明 base64，内部固化 RV 与最后一个键。
- 所有索引条目带提交序号，读路径只可见 `seq <= AsOfSeq`；原片到标定的关联是**版本化记录** `a:<frameID>\x00<seq>→calID`，查询时取该快照下最晚一条。因此换标定、重绑原片之后，旧签收版本仍看到旧关联，新签收版本看到新关联，互不串版。
- 游标跨 `Close` 视图、甚至**关闭并重开整个 DB 后**继续有效（RV 与段都持久化）；把 A 版本的游标用于 B 版本视图返回 `ErrValidation`。
- 证据：`TestAlternatingReadVersionsPagination`（两个版本各以 7/11 页大小交替完整翻 53 帧、三轮 + 重开两轮 + 跨重启游标续页 + 跨版本游标拒绝）、`TestCameraAndTimeRangeFilter`（相机隔离、时间闭区间、Raw/Cal 过滤）、`TestSmokeNarrative`。

### 3. 突然退出后签收批次可定位；半写/乱序/恢复中再断电不留半成品引用

提交协议（持 flock + 进程内提交锁）：

1. 锁内从 `head` 分配单调 seq；
2. 私有 WAL 追加每操作一帧（魔数 `FRLG`、seq、TxID、帧内 OpIndex、长度、CRC32）与带操作数和 **SHA256 摘要**的 Commit 帧，`Flush+fsync`——提交点；
3. 事务的全部 KV 排序写成不可变段 `data/t-<seq>.sst`（临时文件 + fsync + 原子 rename + 目录 fsync），打开稀疏索引并发布；
4. 更新内存元数据，原子改写 `head`；WAL 超阈值才截断。

打开恢复（同样持 flock，可重入、幂等）：

- 扫描所有 `wal/w-*.log`：尾部半截帧按截断点截除；完整帧按 TxID 分组，**校验操作数与摘要**，缺操作/摘要不符的事务整体丢弃；物理乱序时按 OpIndex 重组操作、按 seq 排序事务——乱序落盘不影响逻辑顺序。
- 对有 Commit 但缺段的事务，从 WAL 重建段（先写 `.tmp` 再 rename）；清理 `*.sst-tmp-*`；加载全部段的页脚与稀疏索引（不全量读数据）；从元数据前缀族重建批次/标定/签收版本映射；修复 `head`；最后新建本句柄私有 WAL。
- 恢复各阶段都可被 SIGKILL 打断：重建是「临时文件→确定性文件名 rename」，WAL 截尾与日志清理幂等，第二次打开收敛到同一状态。

证据（`crash_test.go`，均为白盒故障注入 + 真实子进程 SIGKILL）：

- `TestTornTailLeavesNoHalfReference`：砍断 WAL 末尾 13 字节并删掉最后事务的段 → 两个已回执批次完好可查，未完成的签收事务不存在，`Verify` 零问题；
- `TestOutOfOrderLandingRecoveredBySequence`：把全部帧块**整体逆序**写回并删除所有段，强制纯 WAL 重建 → 两批次、两 RV、换标定链与两个快照的绑定全部正确；
- `TestRecoveryInterruptedByPowerLossTwice`：恢复在 `after-wal-scan`、`after-wal-reconcile` 两个阶段分别被子进程 SIGKILL，第三次正常打开后数据与 `Verify` 全绿；
- `TestCrashDuringSegmentRebuildRedo`：在段重建写盘前 SIGKILL，重开重做成功。

### 4. 旧标定可回收；被保留读版本引用的一份必须找得回；并行回收不排空领批进程

- 标定载荷按 SHA-256 内容寻址存于 `cal/blobs/<sha>.blob`（相同标定去重），`Calibration` 记录只存哈希与参数/标定片清单；元数据（版本链）永不删除，回收的只是不可达 blob。
- GC 根集合 = 所有**未释放签收 RV 的 `CalRefs`** ∪ 各链 head ∪ **仍打开的 View 的 RV 钉住**（即使 RV 已 `ReleaseReadVersion`）∪ 当前每帧最新绑定。删除前再做一次新鲜根集合复核，并检查在途提交的 blob 租约；4 个 worker 并行 unlink，写 `gc/journal.log`，全程不持有提交锁。
- 新批次总是先 `calBlobs.Put`（内容寻址原子写）再提交；注册路径对每个哈希持有 `blobLeases`，GC 遇到租约跳过；若 GC 先删而提交后写，内容寻址 Put 会重建同一 blob——竞争双向安全。
- 专门的回归测试 `TestOpenViewPaginationAcrossGC` 复现了同类系统的致命场景：**视图一直开着、RV 已释放、GC 多轮运行、逐页翻完 40 帧**，绑定始终是旧标定，翻页无重复无错页；视图关闭后旧标定才被回收。`TestGCReclaimsOnlyUnreferencedCalibrations` 验证「RV 钉住 v1 → 释放中间 RV 后只回收 v2 → 重开后 v1 仍可校验取回 → 释放最后钉后回收 v1、head v3 永存」。`TestGCDoesNotDrainNewBatchClaims` 用钩子把 GC worker 停在删除候选 blob 上，同时新批次注册实测毫秒级完成（预算 3s），证明回收不阻塞领批。

### 5. 三百万帧关联、6 提交者、10 复核者下的恢复与内存

`make scale`（或 `FILTERREG_SCALE=1 go test -run TestScaleThreeMillion`）在独立子进程里：播种 300 万原片关联（300 批 × 8 相机 × 1250 帧 + 2400 标定版本 + 4800 标定片 + 12 个签收 RV，约 1.7GB），随后**新进程**打开并跑 10 复核者各翻 6 页（每页 100）+ 6 提交者各 3 个新批，最后在第三个子进程跑全量 `Verify`。

本机实测（Darwin 27 / arm64 / Go 1.25 / 16GB）：

| 指标 | 实测 | 预算 |
| --- | --- | --- |
| 重新 `Open` 到可查询 | **24 ms**（CLI 多次 17~166 ms） | 10 s |
| 首条相机时段查询 | 2~3 ms | — |
| 10 复核者 + 6 提交者负载 | 0.4~0.8 s（6000 帧分页 + 18 批） | — |
| 稳态常驻 RSS（负载后 GC，120MiB 内存上限） | **129.4 MiB**（peak 同值；live heap ≈ 30 MiB） | 144 MiB |
| 全量复核 | 10 s 扫描 9,012,732 条 KV / 3,004,818 帧，**0 问题** | — |

内存设计：打开只加载段页脚与稀疏索引（每 8~16KiB 块一条 first-key/offset），不装载 300 万记录；块读走进程内有界 LRU（默认 24MiB，规模闸门用 12MiB）；查询按前缀多路归并 + 版本关联点查的键范围裁剪；元数据 map 只放批次/标定/RV 等小实体，绝不放帧。规模闸门在测量进程内设置 `debug.SetMemoryLimit(120MiB)`（等价部署时设 `GOMEMLIMIT=120MiB`），避免短生命周期扫描垃圾把 Go 堆高水位顶到预算外；库核心 `Open` 不替宿主设置内存限制。

并发正确性另由 `go test -race ./...` 覆盖（含上述 6+10 压测与全部子进程用例）。

## 快速上手

```go
package main

import (
	"fmt"
	"filterreg"
)

func main() {
	db, err := filterreg.Open("./registry-data", filterreg.Options{})
	if err != nil { panic(err) }
	defer db.Close()

	receipt, err := db.RegisterBatch(filterreg.BatchRegistration{
		BatchID:   "2026-12-11-filter-A",
		Committer: "night-operator-1",
		Invalidates: []filterreg.ReadingSetID{"prev-night-set"},
		Sequences: []filterreg.CameraSequence{{
			Camera: "cam-wide",
			Cal: &filterreg.CalInput{
				Payload: []byte("calibration-bundle-bytes"),
				Params:  map[string]string{"gain": "1.0"},
				Frames:  []filterreg.FrameInput{{Seq: 1, Time: 1765400000000, Path: "/disk/cam/bias.fits", SHA256: sha256hex}},
			},
			Raw: []filterreg.FrameInput{{Seq: 1, Time: 1765400001000, Path: "/disk/cam/raw-0001.fits", Size: 4096, SHA256: sha256hex}},
		}},
	})
	if err != nil { panic(err) }
	_ = db.VerifyReceipt(receipt)

	rv, _ := db.SignReadVersion(filterreg.SignInput{Name: "review-signed-1", Signer: "reviewer-lin"})
	view, _ := db.OpenView(rv.ID)
	defer view.Close()

	page, _ := view.Query(filterreg.Query{Camera: "cam-wide", StartMS: 1765400000000, EndMS: 1765401000000, PageSize: 200})
	for _, fr := range page.Items {
		fmt.Println(fr.Frame.ID, fr.CalID, fr.Cal.Params) // 关联在该签收版本下一致
	}
	if page.NextCursor != "" {
		page2, _ := view.Query(filterreg.Query{Camera: "cam-wide", PageSize: 200, Cursor: page.NextCursor})
		_ = page2
	}

	rep, _ := db.GC(ctx) // 只回收无任何保留 RV/视图/head 引用的标定 blob
	_ = rep
}
```

完整可运行示例见 `cmd/demo/main.go`（`go run ./cmd/demo`）。

## 存储布局

```
<dir>/
  LOCK                       # flock(2) 咨询锁，覆盖恢复与每次提交的临界区
  head                       # 持久化全局提交序号（tmp+rename+目录fsync）
  wal/w-<pid>-<rand>.log     # 每个句柄私有帧日志；超阈值检查点截断；干净关闭删除
  data/t-<20位seq>.sst       # 每个事务一个不可变有序段（分块+逐条目CRC+稀疏索引+CRC页脚）
  cal/blobs/<sha256>.blob    # 标定载荷内容寻址存储
  gc/journal.log             # 回收动作日志（remove/skip/report）
  scale-state.json           # 仅规模工具写入
```

## 代码地图

| 路径 | 职责 |
| --- | --- |
| `types.go` / `codec.go` | 领域类型、键布局、全部二进制编解码、游标 |
| `store.go` | `Open/Close/Refresh`、恢复编排、flock、seq/head、`runTxn` 串行提交点 |
| `frame.go`（`internal/frame`） | CRC 帧编解码、文件扫描、截尾/乱序块工具 |
| `table.go`（`internal/sst`） | 不可变有序段、稀疏索引、SeekGE/SeekForPrev、LRU 块缓存、全量校验 |
| `calstore`（`internal/calstore`） | 内容寻址 blob 的原子写/校验/删除 |
| `batch.go` | 批量登记、校验、CalID 派生、索引操作构造 |
| `calibration.go` | 换标定、CAS、链历史/证明、载荷读取、批次/读数集查询 |
| `readversion.go` / `query.go` | 签收版本、View、多路归并扫描、分页游标、版本关联解析 |
| `gc.go` | 根集合、租约、并行回收、日志、CalRefs 计算 |
| `integrity.go` | `Verify` / `VerifyCalChain` / `VerifyReceipt` |
| `scale.go` + `cmd/scalecheck` | 300 万规模播种/重开/负载/复核与 RSS 计量 |
| `cmd/demo` / `cmd/swap` | 叙事演示 / 手工多进程换标定客户端 |
| `*_test.go` | 需求逐条对应的测试与故障/并发/子进程 harness |

## 复现与自查命令

```bash
# 1) 常规全量测试（含故障注入、6 进程、6+10 并发、竞态用例的非 race 版）
go test -count=1 ./...

# 2) 竞态
go test -race -count=1 ./...

# 3) 叙事演示（自动用临时目录，打印五条链路证据）
go run ./cmd/demo

# 4) 300 万帧闸门（约 1 分钟；断言 Open<10s、RSS<144MiB、Verify 0 问题）
make scale
# 或分步用 CLI（可自行指定目录/规模）：
go run ./cmd/scalecheck -phase seed    -dir /tmp/fr -frames 3000000 -cameras 8 -batches 300
go run ./cmd/scalecheck -phase reopen  -dir /tmp/fr
go run ./cmd/scalecheck -phase verify  -dir /tmp/fr

# 5) 单个关键用例
go test -run TestSixProcessCommittersSameBatch -v .
go test -run 'TestTornTail|TestOutOfOrder|TestRecoveryInterrupted|TestCrashDuringSegmentRebuild' -v .
go test -run TestOpenViewPaginationAcrossGC -v .
```

清理规模数据：`rm -rf /tmp/fr` 或 `make clean`（删除仓库内 `./scale-data`）。
