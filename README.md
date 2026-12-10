# 称量批次记录工具 `wb`

给实验室用的**本地称量批次记录工具**, 用 Go 编写、**仅依赖标准库**, 不需要数据库、网络或任何外部服务。
它解决的核心问题是: 批次可以封存、返工、再封存, 同一样品在返工期间会重新称重;
而封存清单可能在下载一半时断电——重开后旧清单不能和新数据串在一起。

- 事实源是本地 **WAL(分帧 + CRC + fsync)**; 封存是「begin → 原子写清单 → rename → commit」的崩溃安全事务。
- 每个封存版号是**不可变快照**: 头部、明细、汇总、归属台账来自同一份清单、同一个版号; 导出只是序列化它, 与持续写入隔离。
- 崩溃恢复后: **已确认的封存可重读**, 未确认的封存意图可原样重试且**版号不额外递增**, 未确认批次可继续收集。
- 百万读数下, 固定 200 行的批次预览走批次索引, 耗时不随无关批次数量线性增长(实测见 [`records/preview-performance.md`](records/preview-performance.md))。

## 五分钟上手

```bash
# 需要 Go 1.25+(本机 go1.25.0 验证); 无第三方依赖, 离线可构建
go build -o bin/wb ./cmd/wb

# 一条命令跑完整业务故事 + 并发导出断言(会生成逐行 ✅ 记录)
./bin/wb demo --data tmp/demo

# 跑全部测试(含真实子进程崩溃 / SIGKILL / 竞态)
go test ./... -count=1
go test -race ./... -count=1

# 一键完整验收(格式/vet/测试/竞态/演示/HTTP 冒烟/百万基准)
bash scripts/acceptance.sh
```

也可以 `make build / test / race / demo / bench / acceptance / serve`。

## 典型业务流程

```bash
D=./weighdata

# 1) 建批次(同编号重复创建幂等)
./bin/wb batch create B-20261211-01 --name 合金样品批次 --unit g --data $D

# 2) 保存普通读数
./bin/wb reading add --batch B-20261211-01 --sample S-A --value 10.002 --operator 张工 --data $D
./bin/wb reading add --batch B-20261211-01 --sample S-B --value 20.015 --operator 张工 --data $D

# 3) 预览固定 200 行(带每条称量归属: 类型/轮次/被哪个版号采用)
./bin/wb preview B-20261211-01 --limit 200 --data $D

# 4) 封存 V0001(带幂等键; 超时/断电后用同一 key 或直接重跑都不会多出版号)
./bin/wb seal B-20261211-01 --key seal-20261211-01-1 --data $D

# 5) 按版号导出(头部+明细+汇总+归属台账, 单文件 JSON / CSV / 分文件 bundle)
./bin/wb export B-20261211-01 --version 1 --format json   --out exports/B1-v1.json --data $D
./bin/wb export B-20261211-01 --version 1 --format csv    --out exports/B1-v1-details.csv --data $D
./bin/wb export B-20261211-01 --version 1 --format ledger --out exports/B1-v1-ledger.csv --data $D
./bin/wb export B-20261211-01 --version 1 --format bundle --out exports/B1-v1-bundle --data $D
./bin/wb export-verify --file exports/B1-v1.json        # 独立校验三段同版号 + 摘要

# 6) 返工: 旧版 V0001 原样可读、可导出
./bin/wb rework B-20261211-01 --from 1 --reason "S-B 偏差超限" --data $D

# 7) 返工期间对同一样品重新称重(可多次, 最后一条生效)
./bin/wb retest --batch B-20261211-01 --sample S-B --value 20.480 --operator 李工 --data $D
./bin/wb retest --batch B-20261211-01 --sample S-B --value 20.512 --operator 李工 --data $D

# 8) 再封存得到 V0002: 每个样品恰好一行, S-B 取最新复测并带完整称量链归属
./bin/wb seal B-20261211-01 --key seal-20261211-01-2 --data $D
./bin/wb versions B-20261211-01 --data $D
./bin/wb export  B-20261211-01 --version 2 --format bundle --out exports/B1-v2-bundle --data $D

# 9) 任何时候检查 WAL/清单/版号一致性与恢复状态
./bin/wb verify --data $D
```

所有命令都支持 `--json` 机器可读输出; `--data` 可放在位置参数前后(参数解析允许交错)。
默认数据目录是 `./weighdata`, 也可用环境变量 `WB_DATA` 指定。

## 本地 HTTP 看板

```bash
./bin/wb serve --addr 127.0.0.1:8080 --data ./weighdata
# 浏览器打开 http://127.0.0.1:8080
```

内嵌一个无外部依赖的中文单页: 批次列表与总数、新建批次、200 行预览(含归属标签)、
开启返工、保存普通/复测、封存(可填幂等键)、按版号下载 JSON 明细 CSV 与归属台账、
一键完整性校验。HTTP API 见 `internal/httpsrv/server.go`(如 `GET /api/batches/{id}/export?version=1&format=json`)。

## 导出物长什么样

单文件 JSON(`--format json`)与 bundle 里的 `bundle.json` 都是同一个结构:

```json
{
  "format": "weighbatch-export/1",
  "header":  { "batch_id": "B1", "version": 2, "label": "V0002", "item_count": 3,
               "reading_count": 5, "detail_sha256": "...", "summary_sha256": "..." },
  "details": [ { "sample_id": "S-B", "value": 20.512,
                 "effective": { "reading_id": "R-000005", "kind": "retest",
                                "generation": 1, "cycle_id": "RW-1",
                                "description": "复测 R-000005（返工轮次 RW-1）…V0002 采用为本版有效结果；该样品此前称量 R-000004(复测)" },
                 "chain": [ …该样品全部称量… ] } ],
  "summary":  { "batch_id": "B1", "version": 2, "sample_count": 3,
               "normal_count": 3, "retest_count": 2, "rework_reading_count": 2, "units": [ …按单位统计… ] },
  "weighings": [ …每条原始称量一行, 带 adopted_in_version / role / attribution… ],
  "integrity": { "detail_sha256": "…", "summary_sha256": "…" }
}
```

- `details` 即「封存清单明细」: **每个样品恰好一行**, 行内 `effective` 指向真正采用的那条称量,
  `chain` 保留该样品的完整称重链;
- `weighings`(以及 `--format ledger` 的 CSV)是**每条称量的归属台账**: 批次、序号、类型、
  轮次/周期、称量人、时间、被哪个版号采用、角色(`effective/carried/superseded`)与中文归属说明;
- `header` 与 `summary` 都带 `batch_id + version`, 且摘要可重算; `wb export-verify` 会
  交叉核对三者版号、行数、样品唯一性与 SHA-256——被篡改或串版的导出会被判定失败。

## 断电与恢复行为(对应需求 2、4)

数据目录与协议详见 [`docs/design.md`](docs/design.md)。要点:

1. 所有写入先进 WAL 帧(长度 + CRC32 + 载荷), 确认性写入逐帧 fsync;
   半帧尾部在重开时被识别并截断, 完整帧 CRC 不符则报错而不是静默吞数据。
2. 封存是四步事务: `seal.begin`(分配版号) → 清单临时文件 fsync → 原子 rename + 目录 fsync
   → `seal.committed`(带清单字节 SHA-256)。`committed` 是提交点。
3. 重开自动恢复: 有提交且摘要校验通过的清单发布为可读版; 只有 begin/孤儿清单的封存视为
   **未确认**(孤儿清单移入 `quarantine/`, 临时文件删除), 批次回到可收集状态;
   重试同一封存会复用原版本号。
4. 版号不额外递增有三重幂等: 同 `seal_key` 已提交 → 返回旧版; 崩溃遗留 begin → 复用其版号;
   当前轮已 sealed 后再次 seal(响应丢失重试) → 返回最新版。只有 `rework` 后的封存才产生下一版。
5. 整理旧数据的批量导入是**单个 WAL 帧**(一次 `readings.imported`), 断电写一半时整帧丢弃,
   不会出现半批旧数据与新数据拼接。

这些路径都有自动化测试: `internal/wal`(撕裂/CRC/并发)、`internal/store`(生命周期、
并发导出、导入×封存交错、孤儿/遗留意图/撕裂恢复)、`cmd/wb/integration_test.go`
(编译真实二进制, 在 5 个屏障点 `os.Exit(2)` 模拟断电 + 两轮真实 `SIGKILL` 持续写入进程)。

## 百万读数性能记录(对应需求 5)

`wb bench-preview` 固定总数 1,000,000 条读数、目标批次 500 行、预览窗口 200 行,
把其余读数分摊到 K 个无关批次, K 取 10 / 100 / 1000 / 10000(无关批次数量跨 1000 倍)。
每档独立建库、5 次预热后计时 51 次取中位数, 并做完整正确性核对(前 200 条 ID/序号/顺序、
归属、总数、各批计数和、关闭重开一致、`verify`)。下表是 `bash scripts/acceptance.sh`
最近一次在本机(go1.25.0 darwin/arm64, 10 核)跑出并随仓库保留的记录:

| 无关批次 K | 索引预览中位 | P95 | max | 无索引全表扫描中位 | 扫描行数 | 正确性 |
|---:|---:|---:|---:|---:|---:|:---:|
| 10 | 4.42 µs | 4.88 µs | 5.92 µs | 3.76 ms | 999,700 | ✅ |
| 100 | 4.38 µs | 5.50 µs | 7.50 µs | 3.73 ms | 999,700 | ✅ |
| 1000 | 4.25 µs | 4.96 µs | 7.38 µs | 3.89 ms | 999,700 | ✅ |
| 10000 | 6.62 µs | 7.21 µs | 8.17 µs | 4.26 ms | 999,700 | ✅ |

四档线性回归斜率约 **0.23 ns/无关批次**, 最大/最小中位比 1.56(中位耗时都在个位数微秒,
波动来自调度/GC), 判定 `flat` —— 预览耗时由固定 200 行决定, 与表内无关批次数量无关;
对照的全表扫描路径稳定在约 3.7–4.3 ms(目标批次最后写入, 必须越过约 99.97 万条无关读数),
索引路径快约 **600–900 倍**。完整 min/mean/P95/max、逐档正确性核对与机器信息见
[`records/preview-performance.md`](records/preview-performance.md) 和
[`records/preview-performance.json`](records/preview-performance.json)
(每次 `make bench` 或 `scripts/acceptance.sh` 都会用当次真实运行覆盖刷新)。

## 代码结构

```
cmd/wb/                  CLI 入口与全部子命令(demo/bench/crash-run/soak/serve)
internal/model/          领域类型 + 清单结构 + 确定性摘要
internal/wal/            分帧 CRC WAL、撕裂尾扫描/截断、目录 fsync
internal/manifest/       版号清单组装: 每样品一行、选样、归属链、汇总统计
internal/store/          存储核心: 重放恢复、索引、批次/称量/返工/封存事务、查询与校验
internal/exportx/        JSON/CSV/bundle 导出与导出物一致性校验
internal/benchlab/       百万级规模实验与用时/正确性记录生成
internal/httpsrv/        本地 HTTP 看板 + 内嵌单页
scripts/acceptance.sh    一键验收
records/                 性能与演示证据(随仓库保留)
docs/design.md           设计与崩溃协议详解、需求-测试对照
```

## 数据与清理

- 所有数据只写在 `--data` 目录(默认 `./weighdata`), 不联网、不写用户目录其他位置;
- 清理本地数据: `rm -rf weighdata tmp`(或 `make clean`);
- 测试各自使用 `t.TempDir()`, 不污染仓库; `tmp/`、`bin/`、`weighdata/` 已在 `.gitignore`。

## 验证复现指引(给质检/验收)

```bash
cd tasks/50122/repo          # 本仓库根目录
bash scripts/acceptance.sh   # 约 3–5 分钟: 全量测试 + -race + 真实崩溃/SIGKILL + HTTP 冒烟 + 百万基准
```

关键人工核对入口:

1. 看 `records/demo-transcript.txt`: 端到端故事每一步的 ✅ 断言(含并发导出 100 份旧版一致)。
2. 看 `records/preview-performance.md`: 百万读数四档 K 的用时表与逐档正确性记录。
3. 自行复现断电: `./bin/wb crash-run --data tmp/c1 --point seal.after-rename`(退出码 2),
   然后 `./bin/wb verify --data tmp/c1` 与 `./bin/wb seal CRASHB --data tmp/c1`(复用 V1)。
4. 起看板: `./bin/wb serve --addr 127.0.0.1:8080`, 浏览器访问 <http://127.0.0.1:8080>。
