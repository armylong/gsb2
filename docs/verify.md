# 复现与判定

所有验证都在仓库根目录执行；仅需 Go 1.23+（本机使用 Go 1.25）与 Python 3
标准库，无外部依赖、无网络。

## 一键检查

```sh
scripts/run_checks.sh
```

依次执行：`gofmt` 检查、`go vet`、`go build ./...`、`go test ./... -count=1`
（含 200 万帧规模断言）、`go test -race`（跳过规模夹具，覆盖全部并发/崩溃/
模型测试）、`python3 -I scripts/verify_scenario.py`（32 项端到端断言）。

也可以分步：

```sh
go test ./checklist -count=1                     # 全部单元/模型/崩溃/生命周期/规模测试
ASTROCHECK_SKIP_LARGE=1 go test ./... -race      # 竞态检测（不含 2M 规模夹具）
python3 -I scripts/verify_scenario.py             # CLI 端到端 + 崩溃场景
go run ./cmd/astrobench -out docs/results/bench-2m.txt
```

## 结果存档（本机 Apple Silicon / Go 1.25，2026-12-12）

| 文件 | 内容 |
| --- | --- |
| `docs/results/go-test.txt` | `go test ./... -count=1` 全绿（含规模测试） |
| `docs/results/go-test-race.txt` | `-race` 全绿（规模夹具按设计跳过） |
| `docs/results/scale-2m.txt` | 规模测试完整日志：2M 帧导入、压缩、p95、堆内存、全量遍历 |
| `docs/results/bench-2m.txt` | `cmd/astrobench` 正式基准报告（VERDICT: PASS） |
| `docs/results/bench-rss.txt` | `/usr/bin/time -l` 峰值 RSS 原始输出 |
| `docs/results/verify-scenario.txt` | Python 场景 32/32 PASS 完整记录 |

关键数字（不同机器会有波动，断言阈值留了数量级余量）：

- 1000 条固定版本页：p50 ≈ 1.1–1.8ms，**p95 ≈ 3.4–5.7ms（阈值 80ms）**，
  p99 < 9ms；720 个采样来自 12 个翻页方各 60 个随机锚点页，与 3 个交错
  写入方同时运行（机器负载高时端到端导入会变慢，但页延迟断言余量充足）。
- 稳态 `HeapAlloc`（两次 GC 后）≈ 51.6MiB（规模测试，40MiB 缓存）/
  61.5MiB（基准命令，48MiB 缓存），**低于 128MiB**；缓存字节数有硬上限。
- 固定版本全量键集遍历 2,000,000 帧 ≈ 0.84–0.91s，帧号严格 1..2,000,000、
  无重复、快照内撤销结果不变。

## 测试如何对应五条要求

| 要求 | 主要测试 |
| --- | --- |
| 1 键定位/成组增加/范围作废/焦点修正/重叠举证 | `overlap_test.go`（两种提交先后的字段级胜出、幂等、缺失原子拒绝）、`basic_test.go`、`signoff.go` |
| 2 固定版本任意帧续页、暂停重开、不漏不重、快照撤销一致 | `basic_test.go::TestSmokeStory`（含关库重开+旧游标）、`read.go` 游标、`concurrency_test.go::TestConcurrentPagersAndWriters`（12 翻页×3 写） |
| 3 多版本创建/关闭/恢复、失效标记、空间回收、不完整判断定位 | `lifecycle_test.go`（驱逐、重开恢复、压缩 GC 计数 1800 丢弃/400 保留、跨压缩重开旧快照）、`crash_test.go::TestCorruptMiddleReportsExactBoundary` |
| 4 退出后签收可查、半写无部分作废、二次恢复一致 | `crash_test.go`（撕裂尾、中间坏块偏移、恢复中断两次、四阶段硬退出、fsync 重开）、`model_test.go`（随机模型+重开+压缩差分）、`signoff_test` 路径见 `basic_test.go` |
| 5 2M/3 写/12 翻/p95/内存 | `scale_test.go::TestScaleTwoMillionParallelPaging`、`cmd/astrobench` |

另有 `model_test.go` 用独立参考模型跑 4 个确定性随机种子、每种子 220 步，
随机混合增/撤/改/建版本/分页比对/压缩/关库重开/签收校验；`key_codec_test.go`
覆盖键序、游标令牌、帧 CRC 与段索引编解码；`review_fixes_test.go` 固化对抗
审查发现的边界：游标 scope 绑定与精确页尾 `has_more`、压缩+重开后
`signoff_verify` 仍匹配、restore 后崩溃的版本归一化、Close 并发读 race。

## 手工复现质检故事（CLI 协议）

控制台每行一个 JSON 请求、每行一个 JSON 回复；`--fsync` 打开持久化屏障。
下面的顺序与 `scripts/verify_scenario.py` 的 Scenario A 等价，可用任意语言
按行驱动：

```sh
go build -o /tmp/astrocheck ./cmd/astrocheck
qc=$(mktemp -d)
/tmp/astrocheck --fsync <<'EOF'
{"op":"open","dir":"'$qc'","max_versions":20}
{"op":"add","group":"ingest","request_id":"seed","range":{"station":"AST","date":"2026-12-11","from":1,"to":120},"range_focus":{"score":1,"state":"sharp"}}
{"op":"version_create"}
{"op":"void_range","group":"night","request_id":"void","range":{"station":"AST","date":"2026-12-11","from":41,"to":80},"reason":"condensation"}
{"op":"void_range","group":"day-A","request_id":"a","range":{"station":"AST","date":"2026-12-11","from":100,"to":110}}
{"op":"correct_focus","group":"day-B","request_id":"b","range":{"station":"AST","date":"2026-12-11","from":105,"to":120},"range_focus":{"score":2,"state":"corrected"}}
{"op":"version_create"}
{"op":"page","version_id":"V-000001","limit":37,"scope":{"station":"AST","date":"2026-12-11"}}
{"op":"signoff","reviewer":"bai","request_id":"so1","version_id":"V-000002","limit":21,"start":{"station":"AST","date":"2026-12-11","frame":100},"include_void":true}
{"op":"signoff_verify","id":"SO-000001"}
{"op":"close"}
EOF
# 用第一页返回的 next_cursor 在新进程里重开续读；version_list 应仍有 V-000001/V-000002，
# signoff_list 应能查到 SO-000001，旧游标第二页从 frame 38 开始且 V-000001 仍含全部 120 个 active。
```

崩溃复现（脚本 Scenario B 已自动化）：

- 追加半帧/垃圾到 `$qc/data.wal` 后重开：`recovery.data_boundaries`
  给出 `good_offset/bad_offset/lost_bytes`，可信前缀完整；
- 以 `ASTROCHECK_CRASH_STAGE=recovery-replayed` 启动控制台并只发 `open`，
  进程以 99 退出（恢复修复已完成）；再次正常打开得到同一状态；
- 以 `ASTROCHECK_CRASH_STAGE=data-frame-written` 运行一个作废提交，进程
  硬退出；重开后该范围要么整体作废、要么整体保留，不出现半段。

## 判定口径说明

- “不漏帧、不重复”以全量键集遍历的帧号序列严格相等（测试与脚本均断言），
  而非只看页数；
- “同一快照里的撤销结果”以固定 `version_id`（或绑定它的游标）在写入/压缩/
  重开前后的全量比对为准；
- “哪一组生效”以签收回执 `items[].status_winner/focus_winner` 与
  `touch_chain` 为准，并可用 `signoff_verify` 重算 SHA-256；
- 内存口径采用 GC 后 `runtime.MemStats.HeapAlloc` 与缓存驻留字节，
  并在 `docs/results/bench-rss.txt` 保留 `/usr/bin/time -l` 的进程峰值
  RSS 原始值供参考。
