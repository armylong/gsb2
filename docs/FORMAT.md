# lathebatch 磁盘格式与并发/崩溃协议

本文档描述 `lathebatch` 的本地存储布局、编码与恢复/压缩协议。
所有多字节整数小端；`double` 按 IEEE-754 原样 8 字节存储。

## 1. 目录布局

```
<db_dir>/
  LOCK                       # flock 咨询锁（FileLock，带 30s 排队重试）
  MANIFEST                   # 当前清单（原子替换），二进制 + CRC32
  MANIFEST.tmp               # 写清单时的临时文件（崩溃残留，开库清理）
  wal.log                    # 活动 WAL：事务帧顺序追加
  segments/
    seg-000001.sst          # 不可变段（数据块 + 索引块 + 尾页）
    seg-000001.sst.tmp       # 段写完 rename 前的临时文件（崩溃残留，开库清理）
```

库目录与 `segments/` 在 `Store::open` 时创建。

## 2. 逻辑记录与键空间

统一记录信封 `Record`：

```
u8    kind          1=Version 2=Signoff 3=Report 4=Window
u64   seq           提交序号（同一事务内多条记录共享）
u32   key_len + key UTF-8
u32   payload_len + payload（各类型的领域编码）
```

键前缀：

| 类型 | key | payload |
| --- | --- | --- |
| MeasurementVersion | `v:<version_id>` | version 字段 + 尺寸数组（含 name/value/nominal/tol_up/tol_low） |
| Signoff | `s:<signoff_no>` | 签收元数据 + commit_seq + conclusion + version 指纹（**不含尺寸**） |
| Report | `r:<signoff_no>` | 自包含报告（含逐尺寸拷贝） |
| WindowReport | `w:<window_id>` | 窗口元数据 + 每条目（含尺寸）+ 内容哈希 |

版本指纹 = `hex16(FNV-1a-64(version payload 字节))`，16 个小写 hex。
签收时由绑定版本重算公差结论（任一尺寸越界即 `Fail`，边界算合格），
并把指纹与结论固化进签收记录；报告生成/校验时重新计算比对，
任何不一致抛 `Corruption`（即“尺寸与签收不同批”的结构性防护）。

## 3. WAL 帧

```
帧头 16 字节：
  u32 magic = 0x4C57414C（内存字节序 "LWAL"）
  u16 version = 1
  u8  flags = 0
  u8  kind  = 1（事务）
  u32 payload_len
  u32 crc32(payload)
payload（事务）：
  u64 seq
  u64 timestamp_ms
  u32 op_count
  每个 op：u32 record_len + Record 信封
```

- 一个公共写 API（含批量）对应**一个事务帧**；一次 `write` 循环写完整帧，随后按配置 `fsync`
  （macOS 优先 `fcntl(F_FULLFSYNC)`）。
- 恢复扫描顺序读帧：魔数/版本/长度/CRC/解码任一失败即停止，把 WAL 截断到最后一个完整帧末尾
  （`good_end`）。崩溃只可能撕裂文件尾；中段损坏同样在首个坏帧处截断。
- 检查点（落段/压缩发布清单后）`ftruncate(wal, 0)` + fsync。因为检查点在 `commit_mu`
  临界区内完成，期间没有并发追加；O_APPEND fd 截断后继续在 EOF(=0) 追加。

## 4. 段文件（.sst）

段由若干**数据块**、一个**索引块**和固定 **36 字节尾页**组成。

数据块/索引块统一块帧：

```
u32 uncompressed_len
u32 stored_len
u32 crc32(uncompressed bytes)
u8  codec            0=raw 1=LZSS
<stored bytes>
```

- 数据块的未压缩载荷是拼接的 `[u32 envelope_len][Record envelope]`，
  目标未压缩大小默认 48 KiB（`Options.block_target_bytes`）。
- 块压缩：自研 LZSS（哈希 4 字节匹配 + 贪婪最长匹配，offset ≤ 65535，匹配长 ≥ 3，
  支持重叠拷贝）；压缩后不小于原文则回退 raw。压缩器/解压器有 2000 例随机/结构化 fuzz 测试。
- 索引块载荷：`u32 entry_count`，每条：

```
u8 kind
string key            (u32 len + bytes)
u64 seq
u64 block_offset      该记录所在数据块头的文件偏移
u32 rec_offset        记录信封在“解压后块载荷”中的偏移
u32 rec_len
u32 meta_len + meta   类型相关轻量元数据（VersionMeta/SignoffMeta/ReportMeta/WindowMeta）
```

  打开库时只需读尾页 + 索引块即可建立键目录与签收序列，**不必解压任何数据块**
  （5M 负载下 open ≈ 0.3s）。

尾页（36 字节）：

```
char[4] magic = "LSFT"
u64 index_block_offset
u32 index_block_total   索引块帧总长（13 + stored_len）
u64 record_count
u64 max_seq
u32 crc32(前 32 字节)
```

数据块 CRC 在每次按索引回读时校验；尾页/索引块 CRC 在打开时校验。

### 读取路径

- 点查：内存表 `mem[key]`（最新已提交、未落段记录）→ 目标 `Version` 索引 →
  按 `block_offset` 读块、解压、校验 CRC、切片出信封。
- 整段扫描（压缩合并 / `verify_integrity`）：索引项按 `block_offset` 分组，
  每个数据块只解压一次，顺序产出全部 Record。

## 5. MANIFEST

```
u32 magic = 0x464D424C（"LBMF"）
u16 version = 1
u64 next_segment_id
u64 last_durable_seq          清单内段已覆盖到的提交序号
u32 segment_count
  每个 SegmentInfo：
    u64 id
    string file               相对库目录，如 segments/seg-000001.sst
    u64 min_seq, max_seq, record_count, bytes
u32 crc32(前述全部字节)
```

写入用 `MANIFEST.tmp` → 写全 + fsync → `rename(MANIFEST.tmp, MANIFEST)` → fsync 目录，
因此崩溃后 MANIFEST 要么旧要么新。加载时 CRC/解码失败直接报 `Corruption`，不静默重建。

开库 GC（`gc_orphan_files`）：删除库目录与 `segments/` 下所有 `*.tmp`；
删除 `seg-*.sst` 中 id 不在 MANIFEST 的孤儿段（崩溃在段 rename 后、清单切换前的产物）。

## 6. 提交、落段与压缩协议

所有变更入口（含报告/窗口持久化）先取 `Store::Impl::commit_mu`，保证
序号分配、WAL 追加、检查点/压缩互斥；目录表另用 `std::shared_mutex` 保护，
读路径只取共享锁。锁序固定为 `commit_mu → catalog_mu`，读路径不反向获取 commit 锁。

### 提交

1. 业务校验与幂等检查（在 commit 锁内、catalog 短临界区拷贝元数据后释放）。
2. `seq = ++last_seq`（签收载荷内嵌该 seq；批量新记录共享同一 seq）。
3. 编码事务帧 → `WalWriter::append_txn`（整帧 write + fsync）。
4. catalog 唯一锁内：`mem[key] = envelope` 并把记录应用到各类型目录
   （signoff 顺序表、零件索引、版本/报告/窗口元数据）。
5. 若 `mem.size() >= memtable_max_records`（默认 4096；0 表示关闭自动落段），执行 flush。

### Flush（内存表 → 追加新段）

1. catalog 唯一锁内把 `mem` 中全部信封**复制解码**为 Record 列表并记录 keys；
   **不清空 mem**（消除“mem 已空、新段未发布”的读空窗）。
2. 按 key 排序，写 `segments/seg-<id>.sst.tmp`（压缩块 + 索引 + 尾页），fsync 文件，
   rename 为正式名并 fsync `segments/` 目录。测试钩子可在
   `AfterSegmentRename` 点终止进程。
3. 复制当前 MANIFEST 追加 SegmentInfo，`last_durable_seq = last_seq`，
   原子保存 MANIFEST；钩子可在 `AfterManifestCommit` 点终止进程。
4. `wal.truncate_all()`。
5. 由新 MANIFEST 构建 `Version`（打开全部段索引）。
6. 在**同一把 catalog 唯一锁**内发布 `version = newVersion` 并 `mem.erase(keys)`；
   随后把旧 Version 弱引用登记到 `legacy_versions` 并执行回收。

### Compact（全量合并压缩）

先 `flush_locked()` 让内存记录入段；然后顺序扫描当前 Version 的所有段，
按 key 去重（崩溃恢复可能使同一键在多段出现，保留 seq 更大者；不可变记录内容一致），
按 key 排序写**一个**新段，MANIFEST 替换为仅含该段，后续步骤同 flush 的 3–6。

### 旧段回收与快照钉住

- `Snapshot` 固定 `seq` 并强引用当时的 `Version`（含其全部 `SegmentHandle` 与索引）；
  公共 `Snapshot` 以 `shared_ptr<void>` 持有内部 `SnapshotPin`，拷贝快照共享同一钉对象。
- `reclaim_legacy()`：汇总当前 Version 与所有仍存活的 legacy weak Version 引用的段 id
  为 `pinned_ids`；扫描 `segments/`，仅删除“不在当前 MANIFEST 且不在 pinned_ids”的
  `seg-*.sst`。因此快照持有期间旧段文件一定可读；在途读者持有的旧 Version 同样受保护。
- 进程崩溃后不存在内存钉，开库孤儿 GC 按 MANIFEST 清理。

### 崩溃点与恢复结果矩阵

| 崩溃时刻 | 磁盘状态 | 重开行为 | 数据结果 |
| --- | --- | --- | --- |
| WAL 写一半 | 尾帧残字节 | 扫描截断残尾 | 已 fsync 的完整事务全部保留 |
| 段 tmp 写一半 | `*.tmp` | 开库删除 tmp | 无影响，WAL 重放 |
| 段 rename 后、MANIFEST 前 | 新 sst 孤儿 + 旧 MANIFEST + 完整 WAL | GC 删孤儿段；WAL 重放 | 全部已确认提交保留 |
| MANIFEST 替换后、WAL 截断前 | 新清单含新段 + 完整 WAL | 段索引建目录；WAL 幂等重放（同键覆盖为相同记录） | 全部保留，无重复业务号 |
| 回收 unlink 旧段时崩溃 | 清单已切换 | MANIFEST 为权威；未引用文件由 GC 清理 | 无影响 |

测试 `tests/test_crash.cpp` 用真实 `fork/exec` 的 `lathe_cli crash-worker`
覆盖钩子点 `_exit(137)` 与运行中 `SIGKILL`，并按 worker 落盘的 ack 行逐条核对。

## 7. 跨进程

- `LOCK` 为 `flock(LOCK_EX)` 非阻塞尝试 + 20ms 重试（上限 30s）；
  持锁进程退出（含 SIGKILL）时内核释放锁。
- 多个 CLI 进程并发提交时在锁上排队；每个进程独立完成
  恢复 → 提交 → 退出，业务签收号唯一性由 WAL 重放目录 + 提交时幂等检查保证。
- 同一进程内不应同时对同一目录打开两个 Store（会在 flock 上等待至超时）；
  测试中“重开”前均先 `reset()` 旧句柄。

## 8. 性能特性（500 万读数实测，详见 results/bench_5m.json）

- 200,000 版本 × 25 尺寸 = 5,000,000 读数；全量压缩后单段约 86–90 MiB。
- 开库（读尾页+索引、建 40 万条键目录）≈ 0.30s；目标报告点查+构建 ≈ 0.4ms。
- 重开至首个正确报告端到端 ≈ 0.30s（预算 10s）。
- 全库 `verify` 顺序扫描 ≈ 1.7s。
- 逐条签收（每次一帧 fsync + 版本点读）p99 ≈ 5.8ms；2000 条批量单事务 ≈ 0.26s。
