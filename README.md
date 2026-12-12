# milllog — 本地持久化停机记录日志库

`milllog` 是一个纯 Go、无外部依赖的本地存储库，面向"多班组共享一条停机/
恢复记录、各自确认阅览进度、月末做数据合并"的场景。它把每条业务规则
映射为一组存储机制：

| 业务要求 | 实现机制 |
| --- | --- |
| 一次录入含多条工位记录，公开序列看到整批；保留现场时间与接收顺序 | 批次帧原子写入，帧内多条 `Record`；同时存 `EventAt`（现场时间）与全局 `RecvOrder`（接收顺序） |
| 班组只确认连续阅览位置；晚到/补写/重发不能跨过未交付记录 | 每班组连续高水位 `watermark` + 非连续缺口集合；确认不得超过 `DurableHigh`；`DedupKey` 幂等去重 |
| 离线班组续读；月末合并不删仍被需要的段；其他班组不停服 | 班组注册持久化；压缩下界 = 所有班组最小水位；两阶段合并 + 读引用计数 + 异步回收 |
| 崩溃后已回执的整批与确认可恢复，半批不计入连续阅览 | CRC 自校验帧 + fsync；重放时撕裂尾部截断；班组事件流 + 快照 |
| 2GB 历史、额外内存 ≤128MB、固定工作量、进程可中断 | 分段滚动 + 稀疏索引 + 有界去重窗口；常驻内存与历史总量解耦 |

## 安装

```go
import "milllog"
```

模块名为 `milllog`，Go 1.25+。

## 快速上手

```go
package main

import (
    "fmt"
    "milllog"
)

func main() {
    // 打开（不存在则创建）。默认每次写入 fsync，崩溃不丢已回执数据。
    log, err := milllog.Open("./data/mill", milllog.Options{})
    if err != nil {
        panic(err)
    }
    defer log.Close()

    // 注册两个班组。
    if err := log.RegisterGroup("甲班"); err != nil {
        panic(err)
    }
    if err := log.RegisterGroup("乙班"); err != nil {
        panic(err)
    }

    // 一次录入：同一批的多条工位记录作为整体可见。
    res, err := log.Append(milllog.Batch{
        DedupKey: "WO-2026-0001", // 同补充重发只生效一次
        EventAt:  1733990000,     // 现场时间
        Records: []milllog.Record{
            {Station: "卷取部 3#", EventAt: 1733990000, Data: []byte(`{"reason":"断纸"}`)},
            {Station: "压光机 1#", EventAt: 1733990010, Data: []byte(`{"action":"降速"}`)},
        },
    })
    if err != nil {
        panic(err)
    }
    fmt.Println("公开序列序号:", res.Seq, "接收顺序:", res.RecvOrder)

    // 班组确认自己连续阅览到的位置。
    if err := log.Confirm("甲班", res.Seq); err != nil {
        panic(err)
    }
    wm, _ := log.Watermark("甲班")
    fmt.Println("甲班连续阅览到:", wm)

    // 离线回来从上次位置续读。
    it, err := log.ReadFrom(wm + 1)
    if err != nil {
        panic(err)
    }
    defer it.Close()
    for {
        b, ok := it.Next()
        if !ok {
            break
        }
        fmt.Printf("批次 %d：%d 条记录\n", b.Seq, len(b.Records))
    }
}
```

## 关键语义

### 1. 批次原子性与双时间

`Append` 把整个 `Batch` 编成一个 CRC 帧，一次 `write + fsync` 落盘。
读路径只能读到完整帧；写到一半进程被杀，重开时撕裂尾部被截断，
半批不会出现在公开序列，也不会被算进任何班组的连续阅览。

- `Batch.EventAt` / `Record.EventAt`：现场时间，由录入方提供，可乱序。
- `BatchResult.RecvOrder`：库分配的全局接收顺序，单调递增。

### 2. 连续确认（高水位）

每个班组维护 `watermark`：已**连续**阅览到的最大序号。

- `Confirm(name, seq)` 要求 `seq <= DurableHigh()`，否则返回
  `ErrNotDelivered`——确认号无法跨过没交付的记录。
- 先确认了更大的号、中间缺号时，缺口进 `Pending`，水位不动；
  缺口补齐后水位自动连续前进。
- 重复确认、回退确认幂等。

### 3. 幂等去重

`Batch.DedupKey` 非空时，在去重窗口（活动段 + 上一密封段）内同 key
重发只生效一次，`BatchResult.DedupHit=true` 且返回首次序号。窗口随
段滚动有界滑动，历史段不占常驻内存。

### 4. 离线班组与月末合并

- 班组注册持久化。即使班组离线，它确认过的位置之前的数据也不会被
  压缩删除。
- `Compact()` 的压缩下界 = 所有注册班组 `watermark` 的最小值。
- 合并段 ID 在写锁内原子预留并推进 `nextID`，与并发段滚动严格隔离，
  绝不会取到同名 ID，因此最终改名不可能覆盖任何活动段。
- 合并在锁外做文件 I/O，新段以预留 ID 临时写出、原子改名、清单发布后
  才切换；旧段等在途迭代器退出后由后台回收。其他班组可持续写入、
  阅览、确认。

### 5. 崩溃恢复

- 数据帧与班组事件帧都带 CRC32，重放遇到任何不完整/校验失败的尾部
  一律截断。
- 班组状态用事件流 + 周期快照（含水位与全部缺口），原子改名发布。
- 段清单（manifest）只是恢复加速的提示，权威状态始终可从段文件扫描
  重建；合并中途崩溃留下的临时/孤儿文件在下次 `Open` 时清理。

## 选项

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `SegmentMaxBytes` | 64 MiB | 单段目标大小，超过滚动新段 |
| `IndexInterval` | 256 KiB | 稀疏索引间隔，越小定位越快、索引越大 |
| `MaxBatchBytes` | 16 MiB | 单批硬上限 |
| `MaxRecordsPerBatch` | 10000 | 单批记录条数上限 |
| `MaxPendingPerGroup` | 100000 | 每班组非连续缺口上限 |
| `AutoCompact` | true | 段滚动后在后台自动合并 |
| `DisableSync` | false | 置 true 跳过每写 fsync 以换吞吐；崩溃仍安全截断，但只保证 OS 已落盘部分 |

## 存储布局

```
<dir>/
  lock                     进程级排他锁
  manifest.json(.tmp)      段清单（原子发布，仅加速恢复）
  <id16>.log / .idx        数据分段与稀疏索引（id 为 16 位十六进制）
  <id16>.log.merge ...     合并临时文件（崩溃后按孤儿清理）
  groups.log               班组注册/确认/删除事件流
  groups.snap(.tmp)        班组状态快照（原子发布）
```

## 测试

```bash
go test -race ./...        # 完整单元/并发/崩溃恢复测试
go test -tags=stress -run TestLargeHistory2GB -v -timeout 2h .  # 2GB 压力
```

崩溃恢复测试通过派生子进程并在写入中途 `os.Exit` 制造撕裂帧，
验证重开后整批可恢复、半批被截断、确认状态一致。
