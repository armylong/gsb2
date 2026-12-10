# 设计说明: 本地称量批次记录工具 (weighbatch)

面向实验室本地场景的 Go(仅标准库) 工具: 保存普通读数与复测记录, 按封存版号导出批次清单,
支持「封存 → 返工 → 复测 → 再封存」, 并在断电、半下载、并发写入、百万级数据下保持
版本一致性、崩溃可恢复与预览性能稳定。

对应任务的五条要求, 本文给出机制与验证位置:

| 要求 | 机制 | 自动化证据 |
| --- | --- | --- |
| 1. 普通/复测记录、按版号导出、每条称量归属 | 只追加 `Reading`; `Manifest` 含 Header/Details(每样品一行+归属链)/Summary/Weighings 台账; JSON/CSV/bundle 三种导出 | `internal/store/store_test.go::TestLifecycleReworkAndVersionSemantics`、`internal/exportx/export_test.go`、`cmd/wb/integration_test.go::TestCLIEndToEnd`、`records/demo-transcript.txt` |
| 2. 返工期间旧版完整可读; 最终版每样品恰好一次; 重试不递增版号 | 封存产物不可变; 再封存生成新版; 选样规则=样品按序号最新称量; 封存幂等三层(同 key / 崩溃遗留意图 / 当前轮已封存) | 同上 + `TestRecoveryPendingBeginReuse`、`TestCLICrashPoints` |
| 3. 下载旧清单同时持续写入, 头部/明细/汇总同版号 | 导出只序列化已落盘、已校验的不可变 `Manifest`; 写入只改新事件与内存索引, 绝不修改已发布清单; 导出物可重算摘要交叉核对 | `TestConcurrentExportWhileWrites`(8 写协程×40 + 8 导出协程×25, `-race`)、demo 第 5 步(200 写 + 100 导出) |
| 4. 整理旧数据与封存并发时意外退出, 已确认封存可读、未确认可继续 | WAL 帧 CRC + 撕裂尾截断; 封存四步协议与提交点; 恢复时 committed 清单校验发布、孤儿清单隔离、临时文件清理、pending 意图可复用; 导入为单帧原子记录; 真实 SIGKILL 浸泡 | `internal/wal/wal_test.go`、`internal/store/recovery_internal_test.go`、`TestCLICrashPoints`(5 个屏障子进程)、`TestCLISIGKILLSoak`(两轮 SIGKILL)、`TestConcurrentImportAndSeal` |
| 5. 百万读数下固定 200 行预览不随无关批次数量线性增长, 保留用时与正确性记录 | 批次→有序读数的内存索引(map 定位 O(1) + 窗口 O(limit)); 对照无索引全局堆扫描; 规模实验 K=10..10000、总数 100 万, 每档正确性全核对并重开复核 | `records/preview-performance.md` / `.json`(由 `wb bench-preview` 生成)、`TestPreviewIndexWindowCorrectness`、`internal/benchlab/bench_test.go` |

## 1. 领域模型与状态机

```
                 CreateBatch
   (不存在) ───────────────────────► collecting(初始收集, G0)
                                        │ SealBatch(key)
                                        ▼
                                     sealed @ Vn  (当前轮次已封存, 清单不可变)
                                        │ StartRework(--from Vn)
                                        ▼
                                     rework (G+1, 周期 RW-m; 可写复测/补录)
                                        │ SealBatch(key)
                                        ▼
                                     sealed @ V(n+1)
                                        │ StartRework … (可重复)
```

- 版号 `V1,V2,…` 按批次内成功封存顺序单调分配, 与「收集轮次」一一对应;
  返工不改变旧版, 再封存才产生下一版。
- 批次编号是路径安全的(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`), 不能用 `../` 逃逸数据目录。
- 每条 `Reading` 不可变, 带全局唯一 ID(`R-000001`, 重放时从尾部数字恢复计数器)、
  批次内 `Seq`、样品、值/单位、类型(normal/retest)、所属 `Generation/CycleID`、
  称量人与业务时间。

### 每样品恰好一次的选样规则

组装某版清单时, 按 `Seq` 升序遍历该批次全部称量并按样品分组, 保留样品首次出现顺序;
每个样品的明细行取其**序号最大的一条称量**作为有效结果:

- 返工轮产生了新称量 → 采用最新复测(同一轮多次复测取最后一条), `OriginVersion=0`,
  归属说明标注返工周期与被替代的旧称量;
- 该样品本轮没有新称量 → 沿用既往版号已采用的那条(角色 `carried`, 标注 `OriginVersion`);
- 同一轮被更新复测覆盖的中间记录进入台账, 角色 `superseded`。

因此任意版号的 `Details` 行数 = 去重样品数; `Weighings` 台账仍保留全部原始称量及
「被哪个版号采用 / effective / carried / superseded / pending」角色, 满足「显示每条称量归属」。

## 2. 存储与崩溃协议

数据目录(默认 `./weighdata`, 可用 `--data` 改):

```
<data>/
  wal/000001.log                         # 唯一事实源: 分帧追加 WAL
  batches/<batchID>/versions/v0001.json  # 已确认封存的不可变清单(缩进 JSON)
  batches/<batchID>/versions/v0001.json.tmp
  quarantine/<batch>__v0001__<nanos>.json# 恢复时隔离的孤儿清单
```

### WAL 帧

```
[u32 BE payloadLen][u32 BE crc32-IEEE(payload)][payload = JSON Envelope{type,data}]
```

- 每次确认性写入一帧并 `fsync`(批量导入是**一个**包含全部行的 `readings.imported` 帧);
- 扫描时: 帧头/载荷写一半 → 判定撕裂尾, 返回最后完好帧偏移, 恢复流程截断并 fsync;
  完整帧 CRC 不符 → 视为真正损坏, 拒绝自动恢复(不静默丢数据);
- 并发追加由 WAL 内部互斥锁串行化。

事件类型: `batch.created`、`reading.added`、`readings.imported`、`rework.started`、
`seal.begin`、`seal.committed`。打开存储 = 扫描 WAL → 截断撕裂尾 → 重放建索引 →
对账清单文件 → 清理临时文件, 整个过程幂等。

### 封存事务(四步, 经典 prepare/commit 风格)

1. 追加 `seal.begin{batch,key,version,generation}` 并 fsync —— 持久化「本次要用的版号」;
2. 由内存索引组装 `Manifest`, 写 `vN.json.tmp`, fsync 文件;
3. `rename` 为 `vN.json` 并 fsync 目录 —— 清单耐久可见;
4. 追加 `seal.committed{…,manifest_path,manifest_sha256,detail_sha256,…}` 并 fsync —— 提交点。

提交点之后才在内存发布该版、把批次置为 sealed。各崩溃点恢复行为(均有子进程测试):

| 断电位置 | 磁盘现场 | 恢复后 | 重试 seal |
| --- | --- | --- | --- |
| begin 后 | begin 帧耐久, 无清单 | 批次仍 collecting/rework; 报告 pending Vn | 裸重试或同 key 复用 begin 的 Vn, 完成提交 |
| tmp fsync 后、rename 前 | 残留 `vN.json.tmp` | 删除临时文件; pending Vn | 复用 Vn 重新构建 |
| rename 后、commit 前 | 孤儿 `vN.json` | 校验无 commit → 移入 `quarantine/`; pending Vn | 复用 Vn 重写并提交 |
| commit fsync 后、返回前 | commit + 清单 | 按 commit 中 SHA-256 校验清单字节与三段摘要, 发布 Vn, 批次 sealed | 同 key/裸重试均幂等返回 Vn |
| 任意写入中途(SIGKILL) | WAL 撕裂尾 | 截断到最后完好帧; 已确认事件全部重放 | 批次可继续收集/封存 |

幂等版号保证有三层: ① 相同 `seal_key` 的已提交封存直接返回; ② 崩溃遗留的
`seal.begin` 意图被重试采纳, 沿用其分配版号; ③ 批次当前轮次已是 sealed 时
(封存成功但响应丢失、操作员重跑), 直接返回最新版。只有「先 rework 再封存」才会产生下一版。

### 旧清单下载与持续写入的隔离

已发布的 `Manifest` 是不可变对象: 封存后没有任何代码路径修改它; 导出/HTTP 下载只读取它
(进程重启后从经摘要校验的文件加载)。新读数、新返工、新版号只追加 WAL 并更新新的索引/
新版对象。因此无论导出发生在写入之前、之中还是之后, 一份导出内的 header.version、
summary.version、每行 `batch_id/version` 与重算摘要必然指向同一版号。
`exportx.VerifyBundle` 是独立的导出物校验器(CLI `wb export-verify` 与 HTTP 测试都用它)。

## 3. 索引与预览复杂度

- `Store.readings map[batchID][]*Reading`: 批次内按 `Seq` 追加有序;
  `PreviewReadings(batch, limit, offset)` = map O(1) 定位 + 切片窗口 O(limit),
  外加对 200 行做归属 map 解析; 与表内批次总数、无关批次行数无关。
- `Store.heap []*Reading` 是全局追加堆, `ScanPreviewFlat` 提供无索引全表扫描基线,
  仅用于性能对照。
- 百万规模实验固定总数 1,000,000、目标批次 500 行(预览 200), 其余读数分摊到
  K∈{10,100,1000,10000} 个无关批次; 目标批次最后写入, 使全表扫描基线必须越过约
  999,500 条无关记录。每档独立数据目录、51 次计时取中位数, 并核对:
  返回 200 条与目标批次前 200 条 ID/序号/顺序一致、归属全对、总数与各批计数和一致、
  关闭重开后预览一致、`Verify` 通过。结果见 `records/preview-performance.md`。

## 4. 并发模型

- 一把 `sync.RWMutex` 保护内存 maps/切片与批次状态; 写事务(含 WAL 追加与 fsync、
  封存的清单文件 IO)在写锁内线性化, 保证版号分配与状态迁移无竞态;
- WAL 有独立互斥锁; 锁顺序单一(store 锁 → wal 锁, WAL 回调不进入 store), 无死锁;
- 导出读取不可变 Manifest 指针, 只需短暂 RLock 取指针, 不阻塞写入;
- `go test -race ./...` 全绿, 包含 8 写协程 × 8 导出协程的交错压力。

## 5. 接口

- CLI `wb`(见 `README.md` 命令表), 全部子命令支持 `--data` 且允许位置参数与 flag 交错;
- 本地 HTTP 看板 `wb serve`(默认 127.0.0.1:8080): 内嵌无外部依赖的中文单页
  (`internal/httpsrv/web/index.html`, `//go:embed`), 提供批次列表、200 行预览、
  归属列、封存/返工/录入、按版号 JSON/CSV 下载与完整性校验 API;
- 库 API 即 `internal/store` + `internal/exportx`, 可被其他 Go 程序直接嵌入。

## 6. 明确的取舍

- 只用 Go 标准库, 不引入第三方 DB/框架, 保证离线 `go build`/`go test` 与可审计性;
  百万读数下内存索引约百 MB 量级, 符合「本地实验室工具」定位;
- 单 WAL 文件 + 重放建索引, 未做段轮转/compaction(任务焦点是并发快照与崩溃恢复);
  数据量继续增长时可在不改变帧格式的前提下增加分段与检查点;
- 重量值用 float64 并以最短十进制输出; 若后续需要法定计量的精确小数, 可在 model 层
  替换为 decimal 而不动 WAL/封存协议。
