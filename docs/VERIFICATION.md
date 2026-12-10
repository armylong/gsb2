# 验证报告（task 50129 / psq）

时间：2026-12-11；环境：macOS（Darwin 27.2.0, arm64），Go `go1.25.0 darwin/arm64`，
纯标准库、无第三方依赖。所有命令均在仓库根目录执行。

## 1. 静态检查与单元测试

```bash
gofmt -l cmd internal          # 无输出
go vet ./...                    # 通过
go test ./... -count=1         # 全部 ok
go test -race ./... -count=1   # 全部 ok
```

`internal/psq` 测试覆盖：

| 测试 | 验证点 |
|---|---|
| `TestWriterScannerRoundTrip` | 2.8MiB（3 个 Data 块）往返、序号排序、SHA-256、未知注解保留、导出字节一致 |
| `TestStagedReceivingStableNumberingAndExport` | 同一归档先收 1-3 再补齐 4-6；重发去重（photo_id/content）、同身份异字节冲突；早期记录偏移与字节不变；两次 `ExportDir` 文件树哈希完全一致 |
| `TestScanTruncatedHalfRecord` | 半张记录不可见；诊断含 shoot/seq=3/PhotoID/精确 `[start,end)` |
| `TestScanBadMagic` | 坏魔数定位 `[0,8)` |
| `TestScanCRCDamageKeepsNeighbors` | 记录 #2 一个 payload 字节翻转 → CRC/record_corrupt，#1/#3 仍在且可导出 |
| `TestScanUnknownBlockAndAnnotations` | 未知块 `0x7777` 跳过、2 个未知注解原样保留并出诊断 |
| `TestScanDirectoryAndCollectionContinue` | 目录 4 份健康/2 份损坏；扫描到排序最后的健康文件；`Collection` 同进程服务健康拍摄及半张文件内的完好记录 |
| `TestPreviewMiddle` | 26 张取中间 3 张 → seq 12..14；输出 3 个照片 + manifest |
| `TestRandomMalformedNoPanic` | 2000 组随机/前缀畸形字节扫描无 panic（曾抓出并重修重同步越界） |
| `FuzzScan` | 模糊测试目标；一次 20s 运行 **1,364,121 次执行无崩溃** |
| `TestParseSeqFilter` / `TestDiagnosticRangeJSON` | 序号区间解析与诊断文本 |
| `TestLongShootPreviewMemoryBudget` | 见下节 |
| `TestSparseArchiveActuallyScans` | 稀疏长档构造器自身可被正确扫描 |
| `internal/genlong.TestGenerateDeterministic` | 同参数两次生成的照片与 `manifest.json` 逐字节相同；尺寸解析 |

测试驱动修复的两个真实缺陷：重同步在剩余字节 <3 时切 `data[len-3:]` 越界 panic
（由随机畸形测试捕获，已修并回归）；目录扫描中逐文件诊断未回填 `file` 字段（已修）。

## 2. 96 MiB 内存预算（自动化回归）

`TestLongShootPreviewMemoryBudget` 用内部编码器构造一个**逻辑 3.13 GiB 的稀疏 PSQ**
（200 条记录 × 16 MiB；每个 1 MiB Data 块的 payload 是文件空洞、读回为零，块 CRC 与
记录 SHA-256 按零字节正确计算，物理占用仅几十 KB），然后 `go build` 出真实
`cmd/psq`，以子进程执行 `preview --middle 3`，解析 CLI 自报的 `peak_rss_bytes`
（`getrusage(RUSAGE_SELF)` 高水位）。实测输出：

```
sparse archive logical size = 3.13 GiB (physical blocks are holes)
middle preview: start=98 seqs=99..101 files=3 total=50331648; peak RSS = 13.1 MiB / budget 96 MiB
--- PASS: TestLongShootPreviewMemoryBudget (4.84s)
```

断言：峰值 RSS ≤ 96 MiB；恰好选出中间三张（seq 99/100/101）；每个导出文件
16 MiB；JSON 报告可解析。`go test -race` 下该包同样通过（race 只作用于测试二进制，
被测 CLI 子进程是普通构建）。

## 3. 对抗样例目录的真实 CLI 输出

`go run ./cmd/genfixtures --out testdata/cases` 生成 7 份确定性样例后，
`psq scan --dir testdata/cases`（退出码 2，但处理完全部文件）关键结果：

```
01-healthy-shootA.psq   shoot=SHOOT-A-001   records=3   （含 1.5MiB 分块照片；未知注解“实验说明”保留）
02-half-photo.psq       shoot=SHOOT-HALF    records=2
  [4675,17032) truncated_payload  declared 200000 got 12345
  shoot SHOOT-HALF photo #3 [4602,17032) truncated_record（HALF-0003）
03-bad-crc.psq          shoot=SHOOT-CRC     records=2   （#2 丢弃，#1/#3 保留）
  checksum_mismatch [595,5611) + record_corrupt [523,5689)
04-unknown-fields.psq   shoot=SHOOT-UNKNOWN records=1
  unknown_annotation "x-future-tag" / "实验条件" preserved
  unknown_block_type 0x7777 skipped
05-bad-magic.psq        [0,8) bad_magic
06-next-healthy.psq     shoot=SHOOT-NEXT-OK records=2   （坏文件之后仍正常打开）
07-resend.psq           shoot=SHOOT-RESEND  records=2   duplicate_record 带两条范围
summary: healthy=4 damaged=3 records=12
```

导出完整性抽查：`psq export` 产出的每个文件重新计算 SHA-256 与
`export-manifest.json` 全部一致；`psq get --seq 4 --stdout` 的原始字节哈希与导出
文件、清单三者一致。

## 4. 可重现长拍摄输入与端到端剧情

生成器默认档（也是本次实跑档）：

```
cmd/genlong --seed 20261211 --count 25 --photo-size 128MiB \
  --shoot LONG-SHOOT-20261211-3GB --created-at 2026-12-11T00:00:00Z
```

- 总字节 **3,355,443,200 = 3.125 GiB**（> 3 GiB），25 张照片，清单与每张哈希
  已留存于 `testdata/longshot/longshot-manifest.json`（同参数重跑应得到相同哈希；
  确定性有 `TestGenerateDeterministic` 守护）。
- 端到端脚本 `scripts/longshot.sh` 在同一归档上模拟真实节奏：
  1. 先摄入 `--seqs 1-6`（工程师先看的几张）→ 编号 `1,2,3,4,5,6`；
  2. 全量摄入同一归档：首次 `added=19 duplicate=6 failed=0`；再跑一次
     `added=0 duplicate=25 failed=0`（重发全部幂等）；
  3. 整包打开编号 `1..25`；早期 1-6 的文件名/大小/SHA-256 与补齐后导出逐一相同；
     中间三张两次预览目录 `diff -r` 一致；
  4. 真实 3.125 GiB 输入下中间三张（seq 12..14，合计 402,653,184 字节）预览的
     子进程峰值 RSS = **13,910,016 字节 ≈ 13.3 MiB**（预算 96 MiB，余量约 8.2 倍；
     证据 `docs/evidence/longshot-preview-a.json` 与
     `docs/evidence/longshot-CHECK-REPORT.txt`）；预览导出的 seq12/13 哈希与
     `testdata/longshot/longshot-manifest.json` 中第 12/13 张一致；
  5. 畸形样例目录扫描断言全部诊断码与续扫行为通过（实测码分布：
     `bad_magic=1, checksum_mismatch=1, duplicate_record=1, record_corrupt=1,
     truncated_payload=1, truncated_record=1, unknown_annotation=3,
     unknown_block_type=1`）。

`scripts/longshot.sh` 实跑退出码 0，完整日志结论 `ALL LONG-SHOT CHECKS PASSED`。
本次完整长拍运行因工作站内置盘被其他并发任务占满（一度 ENOSPC），工作目录放到了
外接盘 `PSQ_WORK=/Volumes/TOSHIBA EXT/psq-longshot`（278 GiB 空闲，ExFAT，
路径含空格也已验证脚本引号/argv 处理正确）；该目录保留了 3.1G 归档
`longshot.psq` 与全部 JSON 证据，可直接用 `tmp/bin/psq` 或 `go run ./cmd/psq`
复看。脚本在默认 `tmp/longshot` 下的峰值磁盘占用约 4.6 GB（阶段导出与源输入比对后
即删）。仓库内另存了本次运行的关键 JSON 证据于 `docs/evidence/`。

## 5. 复现步骤

```bash
cd tasks/50129/repo
go test ./... -count=1                 # 约 5 秒，含稀疏 3GiB 内存回归
go run ./cmd/genfixtures --out testdata/cases
go run ./cmd/psq -- scan --dir testdata/cases     # 或先 go build -o tmp/bin/psq ./cmd/psq
bash scripts/verify.sh                 # 快速一键：gofmt/vet/test/重建样例（不写 3GB）
bash scripts/longshot.sh               # 真实 3.125GiB 全剧情 + 96MiB 校验
# 内置盘空间紧张时把长拍工作目录指到外接盘（本次实证用法）:
PSQ_WORK='/Volumes/TOSHIBA EXT/psq-longshot' bash scripts/longshot.sh
RUN_LONG=1 bash scripts/verify.sh       # 快速检查 + 长拍
```

清理运行期大文件：`rm -rf tmp/longshot` 或 `rm -rf '/Volumes/TOSHIBA EXT/psq-longshot'`。
仓库内 `tmp/` 已在 `.gitignore` 中；`testdata/cases` 与
`testdata/longshot/longshot-manifest.json` 是小型确定性交付物。
