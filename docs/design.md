# 设计与崩溃恢复语义

本文说明 `checklist` 包如何满足题目五条要求，以及关键正确性论证。代码以
标准库实现，无第三方依赖。

## 1. 领域键与顺序

图像的自然键是 `FrameKey{Station, Date, Frame}`。内部统一使用保序规范键：

```
<station>\x1f<YYYY-MM-DD>\x1f<20 位零填充帧号>
```

- `\x1f` 是用户字段不允许出现的控制字符，三段无歧义切分；
- 日期固定 `YYYY-MM-DD`，字典序即时间序；帧号零填充到 20 位，覆盖全部非负
  `int64`，字典序即数值序；
- 因此“某台站某日的一段帧号”就是一个前缀区间 `[prefix, prefix+\xff)`，
  任意帧号锚点 `Start` 与键集游标都建立在同一顺序上。

每个键的状态是一条多版本链，每个版本是一个自包含 `Cell`：

```
Key, Seq(产生该版本的数据提交序号), BornSeq(首次 Add), Op(add/void/correct),
Flags, Focus(Score/State/Note), VoidReason,
StatusRef{Seq,Group,RequestID}, FocusRef{Seq,Group,RequestID}
```

作废只改状态字段并复制焦点字段与其来源；焦点修正只改焦点字段并复制状态与
其来源。于是两组人对同一键的重叠操作按**全局提交序号**确定性地逐字段胜出，
签收回执可以同时指出“状态是哪一组撤的、焦点是哪一组改的”。

## 2. 磁盘布局

```
<dir>/
  LOCK                 单进程排他咨询锁（flock），防止两个库同时打开同一目录
  MANIFEST             一帧 CRC 保护的清单：段文件列表、checkpoint 数据序号
  data.wal             数据事务帧（add/void/correct），检查点后截断
  ledger.wal           台账帧：请求回执、版本事件、签收记录、阅读位置
  seg-000001.dat ...  不可变有序 MVCC 段（块 + 块索引 + 统计页脚）
  tmp/                 暂存目录，打开时清空
  MANIFEST.tmp / seg-*.tmp   原子发布前的临时文件，打开时作为孤儿清理
```

### 分帧

WAL 与 MANIFEST 共用同一帧格式：

```
"ASTC" | ver u8 | kind u8 | seq u64 | payloadLen u32 | payload | CRC32-IEEE u32
```

- 一个写请求（无论包含多少帧、一个范围展开成多少个 Cell）编码为**恰好一帧**，
  CRC 覆盖帧头与载荷；
- 追加写 + `fsync`（`--fsync` / 默认 Options）后才向调用方返回成功；
- 崩溃造成的尾部半帧、长度不足或 CRC 不符，在恢复时于第一个坏帧处停止，
  截断到最后一个完整帧末尾，并把偏移/丢失字节/原因写入 `RecoveryReport`。
  因为事务是单帧，恢复只会整体接受或整体丢弃一个操作，不存在“作废了一半”。

### 段文件

段内是定长外层包裹的 Cell 序列，按 `(Key, Seq)` 排序，切成约 32KiB 的块：

```
块: [payloadLen u32][crc32 u32][ 若干 [cellLen u32][Cell] ]
文件尾: 块索引 blob | minSeq u64 | maxSeq u64 | records u64 | indexLen u32 | "ASTSEG01"
```

- 内存中只保留每个段的块索引（每块一条：首键、块头偏移、长度、条数），
  200 万帧约数千块，索引为 MB 级；
- 块数据经有界 LRU 缓存（默认 48MiB，可配），缓存字节数即常驻内存主上界；
  缓存块按 `(segmentID, offset)` 键控，未命中用 `ReadAt` 预读并校验块 CRC；
- 段文件不可变，发布靠“写临时文件 → fsync → rename → fsync 目录”，
  MANIFEST 同样原子替换；任何崩溃窗口都只会留下不会被引用的 `.tmp`/旧段，
  恢复时清理，已发布的 MANIFEST 始终指向完整集合。

## 3. 写路径与并发

- `Store.mu` 串行化所有数据提交、台账追加、版本变更与压缩屏障；三个写入方
  的提交顺序就是 `DataSeq` 顺序，也是重叠冲突的唯一裁决顺序。
- 提交协议：校验/展开请求 → 幂等检查（`RequestID`）→ 分配 `Seq` →
  写 data.wal 帧（先写后 sync，中间有可注入的崩溃里程碑）→ 发布到 memtable
  → 写 ledger 回执 → 更新幂等索引与水位 → 必要时 flush。
- **所有当前状态读取（范围展开、显式修正的存在性检查）都在 `mu` 内的 build
  闭包中完成**，基于提交前水位的一致读视图；这避免了“先在锁外读旧状态、
  再在锁内写全量 Cell”导致的并发丢失更新（该问题曾被并发预言测试捕获并修复）。
- 读路径只取 `viewMu.RLock`（覆盖整个归并扫描），与提交时的 memtable 发布、
  压缩时的段切换互斥；`gate.RLock` 保证 `Close` 不会在翻页途中关闭文件。
  12 个翻页方之间完全并行，读不阻塞 WAL fsync。
- 幂等：同一 `RequestID` 的重试返回首次结果（`Replayed=true`），不重复应用；
  幂等索引在运行期由 ledger 回执重建，并在 data.wal 重放时从数据帧补建，
  覆盖“数据帧已落盘、回执尚未追加”的崩溃窗口。

## 4. 固定版本与键集分页

- `CreateVersion` 在 `mu` 下取当前 `lastDataSeq` 作为锚点，向 ledger 追加
  `version-open` 事件后返回句柄。版本注册表是持久化的：进程退出/断电后
  重开，重放 ledger 即可恢复全部版本；崩溃时仍处于 active 的版本在新进程中
  归一为 `closed + recovered`（旧进程句柄已不存在），仍可直接用其 ID/游标读，
  或 `RestoreVersion` 重新取句柄。
- 页查询把版本解析为锚点 `A`，把所有源（memtable 跳表链 + 各段迭代器）做
  最小堆归并；对每个键收集其全部版本，选择 `Seq ≤ A` 的最新 Cell 作为该
  快照视图。默认过滤 `StatusVoid`，`IncludeVoid` 可查看撤销结果。
- 游标是绑定 `{versionID, 上一页末键 after, 锚点, 范围前缀}` 的不透明
  base64 JSON（`ac1.` 前缀）。续页时 seek 到 `after` 并跳过该边界键，因此
  严格“大于上一页末键”，配合固定快照保证**不漏帧、不重复、不串版本**；
  `Start` 提供从任意帧号开始的包含式锚点。游标与查询的版本/范围不一致会返回
  `ErrBadCursor`。
- 游标与查询的版本/范围不一致会返回 `ErrBadCursor`；无范围令牌也不能收窄到
  某个 scope（令牌边界可能落在 scope 之外），跨进程续读时若调用方不传 scope，
  则采用令牌内嵌的 scope。令牌中的锚点序号还会与版本当前锚点校验。
- 为确定是否还有下一页，扫描内部多取 1 条匹配行并把精确的 EOF 信号透传到
  `Page.HasMore`：恰好等于页大小的最后一页不再产生死游标或额外空页。
- 另有持久化阅读位置 `SaveReadingPosition/GetReadingPosition`（ledger 事件），
  对应“暂停后重开接着读”。

## 5. 签收举证

`SignOff` 在版本锚点上跑与分页完全相同的归并（`WithEvidence`），对每页每个
键生成 `KeyEvidence`：解析后的状态/焦点值、逐字段胜出 `Ref`、以及锚点以内
的完整 `TouchChain`（add/void/correct 的序号、组、请求、状态、焦点）。
`ContentHash` 是对可复现的快照页视图（键、生效状态/撤销原因、焦点值、逐字段
胜出 Ref）的规范 SHA-256；`TouchChain` 作为回执内的时点审计证据原样持久化在
ledger 中，但不纳入可复现哈希——压缩可能回收无注册锚点需要的中间链单元，而
锚点可见的胜出单元始终保留，因此 `VerifySignOff` 在压缩/重开后仍稳定匹配。
签收记录作为一帧写入
ledger 并在内存索引中保留帧偏移；`ListSignOffs` 列元数据，`GetSignOff`
按偏移回读完整回执，`VerifySignOff` 用同一版本与查询重算稳定摘要比对。
两组重叠提交时，回执能逐键证明准确生效的是哪一组、依据的是哪一个提交序号。

## 6. 空间回收与版本保留

两层回收：

1. **Flush**：memtable 版本 Cell 数达到阈值（默认 120k）时，把整条键链写成
   一个有序段，原子发布 MANIFEST，然后把 data.wal 截断为 0。
2. **Compact**（显式 `Store.Compact`，可与读并发、写在屏障内串行）：归并
   memtable 与全部段，按锚点集合做 MVCC GC，写成新段（约 64MiB 滚动），
   原子发布 MANIFEST，切换读视图、关闭并删除旧段、清空 memtable、截断
   data.wal。`CompactStats` 报告段数、保留/丢弃 Cell 数与回收字节。

GC 的精确保留规则。设某键的版本链按序号为 `c1<...<cn`，相邻版本序号为
`s_i`，下一版本序号 `s_{i+1}`（最后一个取 ∞）。版本 `c_i` 恰好在某个锚点
`a` 的快照中可见，当且仅当

```
s_i ≤ a < s_{i+1}
```

因此 `c_i` 被保留 ⇔ 存在某个未失效版本锚点（外加当前水位）落在区间
`[s_i, s_{i+1})`。实现用排序锚点 + 二分判定。这样：

- 任何注册版本（active/closed 但未 invalid）的快照历史都不被回收；
- 只有所有保留版本都不再可见的中间版本才被丢弃；
- `DeleteVersion` 或保留上限驱逐使版本变 `invalid` 后，其锚点退出集合，
  下一次 Compact 即可释放其独占历史；
- `MaxVersions` 驱逐只针对最老的 **closed** 版本；全部 active 时新建返回
  `ErrVersionLimit`，避免强行摘掉复核者正在用的快照。

已失效版本有明确状态与原因：保留上限驱逐（`evicted by MaxVersions=...`）、
调用方删除、或恢复缺口（`recovery gap: ... exceeds trusted boundary ...`）。
任何对其的 Page/Get/游标/Restore 都返回 `ErrVersionInvalid`（可
`errors.Is`），版本列表中状态为 `invalid`。

## 7. 崩溃恢复与“不完整判断”

`Open` 的恢复顺序是确定性的、可重复执行的：

1. 清理 `tmp/` 与残留 `MANIFEST.tmp`、`seg-*.tmp`；
2. 读 MANIFEST（CRC 帧）。缺失/损坏则改为发现并采纳目录内所有页脚合法的
   `seg-*.dat`，并据段页脚的 `maxSeq` 重建水位、重发 MANIFEST；
3. 顺序重放 `ledger.wal`：重建幂等索引、版本注册表、签收索引（带帧偏移）、
   阅读位置；尾部坏帧截断并记录 `BoundaryReport{File,GoodOffset,GoodSeq,
   BadOffset,LostBytes,Cause,Repaired}`；
4. 打开 MANIFEST 引用的段（校验页脚/块 CRC），删除未被引用的孤儿段；
5. 重放 `data.wal` 中 `Seq > MANIFEST.CheckpointSeq` 的帧到新 memtable
   （≤ 检查点的 Cell 已在段内）；坏尾同样截断；
6. 若没有任何高于检查点的数据帧，把已被清单覆盖的 data.wal 截断为 0；
7. 对账版本：锚点数据序号超过可信数据水位的注册版本标记 `invalid`
   （原因含精确边界），并追加 invalidate 台账事件，使结论跨重启保持；
8. 调用 `RecoveryHook(StageRecovery)`（测试/故障注入用），返回报告。

因为恢复只做“重放 + 截断到已校验边界 + 原子清单切换”，在恢复过程中再次
退出（脚本用 `ASTROCHECK_CRASH_STAGE=recovery-replayed` 硬退出验证）后，
第二次恢复得到完全相同的状态。`RecoveryReport` 明确指出可信记录止于哪个
文件的哪个偏移/序号、丢失多少字节、哪些版本因此失效——这正是“恢复出一份
不完整的判断要能指出哪里失去可信记录”。

进程被 `SIGKILL`/断电时，已 `fsync` 的提交不丢；未 fsync 的最后一个完整
帧在同机进程崩溃后通常仍在页缓存中可被重放（进程崩溃不等于断电），而真正
的撕裂追加由 CRC/长度检测丢弃；两种情况都满足“已确认的批次可查、未确认的
操作不留半份”。

## 8. 性能与内存

- 读路径是顺序块归并 + 有界缓存 + 内存稀疏块索引，页延迟主要是少量块读取
  与堆归并；200 万帧、12 翻页方、3 写方并行下，1000 条随机锚点页的
  p95 实测约 3.9–4.2ms（预算 80ms，见 `docs/results/`）。
- 常驻内存上界由块缓存预算（默认 48MiB）+ 段索引（MB 级）+ memtable
  （flush 阈值封顶）+ Go 运行时构成；200 万帧稳态 GC 后 `HeapAlloc`
  约 51–61MiB（40/48MiB 缓存），低于 128MiB 预算。基准进程峰值 RSS
  约 169–177MiB，包含 Go 运行时保留与建库/压缩阶段的一次性高水位；
  任务口径的“额外内存”以稳态 `HeapAlloc`/缓存增量为准（与同题家族质检
  采用的 memstats 增量口径一致）。
- 写吞吐不是本题硬性指标；提交为单帧 + 单 fsync（可用 group 之外的串行
  提交模型，3 个写入方足够），200 万帧成组导入约 2s（`DisableFsync`）。

## 9. 适用边界

- 单本机、单进程打开同一目录（flock 互斥）；多进程应通过同一控制台/服务
  串行访问，或在其上再加网络服务。
- 库不做网络复制；持久性依赖本地文件系统的 `fsync` 语义（macOS APFS /
  Linux ext4 等常规本地盘）。
- 时间戳、审阅者等元数据由调用方提供；库保证顺序、原子性与可举证性，不
  做业务鉴权。
