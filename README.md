# astrocheck — 天文站自动对焦图像清单本地库（Go）

面向“自动对焦图像清单 → 白班复核 → 夜间结露批量撤标 → 断电恢复”场景的本地
嵌入式清单库。用台站、观测日期、帧号定位图像，支持成组增加、范围作废、
焦点结果修正、多组重叠提交的按序生效与签收举证；提供持久化的只读快照版本、
键集游标分页、跨进程暂停续读、锚点感知的空间回收，以及断电/半写/重复恢复下
的一致语义。纯 Go 标准库实现，无外部依赖。

## 目录

```
checklist/             库包（存储引擎、MVCC 版本、游标、签收、恢复、压缩、测试）
cmd/astrocheck/        行式 JSON 控制台（脚本化端到端对照 / 质检复现）
cmd/astrobench/        200 万帧 / 3 写方 / 12 翻页方性能与内存基准
scripts/verify_scenario.py   端到端故事 + 崩溃恢复场景（stdlib，python3 -I）
scripts/run_checks.sh        一键：gofmt + vet + 全量测试 + race + E2E
docs/design.md         设计与崩溃恢复语义
docs/verify.md         复现步骤与判定口径
docs/results/          已跑出的测试、race、规模、基准与场景结果
```

模块名 `astrocheck`，Go 1.23+。

## 快速开始（库 API）

```go
import "astrocheck/checklist"

s, err := checklist.Open("/var/lib/astrocheck", checklist.Options{
    MaxVersions: 32,      // 保留的只读版本数，超出时最老的已关闭版本被明确标记失效
    CacheBytes:  48 << 20, // 有界块缓存，是常驻内存的主要上界
    // DisableFsync: false, // 默认每次提交落盘
})
defer s.Close()
ctx := context.Background()

// 1) 成组增加（显式帧或连续帧范围），RequestID 是幂等键
s.AddFrames(ctx, checklist.AddRequest{
    Group: "ingest", RequestID: "batch-20261211-01",
    Range: &checklist.FrameRange{Station: "GAO", Date: "2026-12-11", From: 1, To: 2000},
    RangeFocus: &checklist.Focus{Score: 0.97, State: checklist.FocusSharp},
})

// 2) 复核者打开一个固定版本（持久化，重开进程后仍可恢复/用旧游标续读）
v, _ := s.CreateVersion()

// 3) 夜间结露：一个事务原子作废中间几十帧
s.VoidRange(ctx, checklist.VoidRangeRequest{
    Group: "night", RequestID: "condensation-41-80",
    Range: checklist.FrameRange{Station: "GAO", Date: "2026-12-11", From: 41, To: 80},
    Reason: "lens condensation",
})

// 4) 两组人重叠范围提交；全局提交序号决定每个字段的生效者并留证
s.VoidRange(ctx, checklist.VoidRangeRequest{Group: "day-A", ... Range: 100..110})
s.CorrectFocus(ctx, checklist.CorrectFocusRequest{Group: "day-B", ... Range: 105..120})

// 5) 固定版本键集分页：可从任意帧号开始，也可用不透明游标续页
page, _ := v.Page(checklist.PageQuery{Limit: 1000})
for page.HasMore {
    page, _ = v.Page(checklist.PageQuery{Cursor: page.NextCursor, Limit: 1000})
}
// 从任意帧号接着翻：
v.Page(checklist.PageQuery{Start: &checklist.FrameKey{Station: "GAO", Date: "2026-12-11", Frame: 733}})

// 6) 签收当前页：回执含每键的状态/焦点生效组、序号、请求与完整触链、内容哈希
rec, _ := s.SignOff(ctx, checklist.SignOffRequest{
    Reviewer: "bai", VersionID: v.ID(), Limit: 1000, IncludeVoid: true,
})
ok, _ := s.VerifySignOff(ctx, rec.ID) // 用同一快照重算哈希，证明回执仍可复核

// 7) 暂停位置可持久化；退出后已签收批次始终可查
s.SaveReadingPosition("bai", v.ID(), page.NextCursor)
s.ListSignOffs("bai", 0)
```

版本生命周期：`CreateVersion` → `Version.Close`（句柄释放，注册表与快照历史
保留）→ `Store.RestoreVersion` 或直接用其游标继续读；`DeleteVersion` 显式作废。
超过 `MaxVersions` 时，最老的**已关闭**版本被驱逐并标记 `invalid`（原因
`evicted by MaxVersions=...`），仍被持有的活跃版本会让创建返回
`ErrVersionLimit`。恢复时若版本锚点越过可信数据边界，版本被标记
`invalid`（原因含 `recovery gap` 与精确偏移），任何读取返回包装了
`ErrVersionInvalid` 的类型化错误，绝不悄悄返回新状态。

## 命令行控制台

```sh
go build -o /tmp/astrocheck ./cmd/astrocheck
/tmp/astrocheck --fsync
# 每行一个 JSON 请求，每行一个 JSON 回复：
{"op":"open","dir":"/tmp/astro-data","max_versions":20}
{"op":"version_create"}
{"op":"add","group":"g","request_id":"r1","range":{"station":"AST","date":"2026-12-11","from":1,"to":120},"range_focus":{"score":0.9,"state":"sharp"}}
{"op":"void_range","group":"night","request_id":"r2","range":{"station":"AST","date":"2026-12-11","from":41,"to":80},"reason":"dew"}
{"op":"page","version_id":"V-000001","limit":37,"scope":{"station":"AST","date":"2026-12-11"}}
{"op":"signoff","reviewer":"bai","version_id":"V-000002","limit":21,"start":{"station":"AST","date":"2026-12-11","frame":100},"include_void":true}
{"op":"signoff_list"} | {"op":"signoff_verify","id":"SO-000001"}
{"op":"compact"} | {"op":"stats"} | {"op":"recovery"} | {"op":"quit"}
```

崩溃注入：设置 `ASTROCHECK_CRASH_STAGE` 为
`data-frame-written|data-frame-synced|memtable-applied|ledger-appended|manifest-published|recovery-replayed`
后，控制台会在该里程碑硬退出（码 99），供断电/半写复现。

## 验证

```sh
scripts/run_checks.sh                 # 全量测试 + race(除规模夹具) + E2E
go test ./checklist -count=1          # 含 200 万帧规模断言（约 4–40s，视机器负载）
ASTROCHECK_SKIP_LARGE=1 go test ./... # 跳过规模夹具
python3 -I scripts/verify_scenario.py # 32 项端到端/崩溃断言
/tmp/astrobench -out docs/results/bench-2m.txt
```

已保存的实测结果（本机 Apple Silicon，Go 1.25）：

| 验证项 | 结果 |
| --- | --- |
| `go test ./...`（含 200 万帧） | PASS，见 `docs/results/go-test.txt` |
| `go test -race`（全部正确性/并发/崩溃/模型测试） | PASS，见 `docs/results/go-test-race.txt` |
| 200 万帧 / 3 写方 / 12 翻页方，1000 条页 p95 | **≈3.8–5.7ms**（预算 80ms），见 `docs/results/scale-2m.txt`、`bench-2m.txt` |
| 稳态 Go 堆（GC 后，40–48MiB 缓存） | **≈51–61MiB**（预算 128MiB） |
| 200 万帧固定快照全量键集遍历 | 838ms，恰好 2,000,000 帧、有序无重复 |
| 端到端故事 + 撕裂尾 + 二次恢复 + 里程碑硬退出 | 32/32 PASS，见 `docs/results/verify-scenario.txt` |

设计取舍、磁盘格式、崩溃恢复状态机与判定口径见 [`docs/design.md`](docs/design.md)
与 [`docs/verify.md`](docs/verify.md)。
