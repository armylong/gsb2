# TxnLog — 高并发低延迟本地持久化事务日志与状态存储组件

纯 C++17 + POSIX 实现的嵌入式 WAL（Write-Ahead Log）/ 事件溯源状态存储，
**不依赖任何外部存储中间件**（无 RocksDB / SQLite / 网络服务）。
面向多线程工作节点并发提交变长业务事件、要求“接口返回成功即永久可恢复”、
并支持在线归档裁剪与历史快速回放的场景。

## 能力对照（对应任务要求）

| 要求 | 实现与验证 |
|---|---|
| 多线程并发提交全局单调序号，返回成功后强退不丢 | 单写线程 + 组提交（group commit）：并发请求合并为一次 `writev`/`write` + 一次 `fsync`，批量 fsync 完成且监听器执行后才逐个唤醒调用方；序号在入队临界区内分配，顺序即落盘顺序。`tests/test_txnlog.cpp` 8×2000 并发载荷映射校验；`tests/crash_test.py` 6 类 `kill -9` 场景（单轮 1 万–22 万条）全部恢复通过 |
| 在线归档/裁剪，切换期间写入与顺序回放不中断，无跳洞/重复生效 | 段按大小滚动；`archive_sealed()` 用**同文件系统原子 `rename`** 把密封段移入 `archive/`，目录 fsync + 原子重写 `manifest.bin`；回放持 `shared_mutex` 获得稳定文件集，按序号区间排序并去重。归档与前台写入分属不同锁/线程，写路径不等待归档 |
| 尾部半写、跨段损坏、重复序号、新旧归档交接残局的自动恢复 | 每帧独立 CRC32 + 魔数 + 头 CRC + 长度校验；恢复时 mmap 全量扫描：截断尾部坏帧、坏帧处停止、零帧文件隔离、首洞之后的文件移入 `quarantine/`、跨文件区间合并计算连续前缀、重复副本按序号去重、清理 `*.tmp`、重写 manifest；快照锚点（snapshot seq）感知的连续性计算。单元测试覆盖全部故障类型，ASan/UBSan 32.5 万断言零报告 |
| 8 线程数万条吞吐显著高于串行逐条落盘，尾延迟受控，长期无泄漏 | 组提交把 N 个并发事务摊到一次 fsync；同步 8 线程稳态约为串行逐条 fsync 的 2–8×（取决于磁盘 fsync 延迟分布）；异步流水线模式（每线程 32 个在途）形成均批 ~190–210 条、20 万条仅 ~1000 次 fsync，本机健康 IO 窗口测得 **11 万–72 万 rec/s**；15s / 70.5 万条压力测试 RSS 平稳、fd 恒为 5 |
| 纯标准 C++ 本地构建 | `Makefile`（或任意 C++17 编译器 + pthread），无第三方库；macOS / Linux 均可构建 |

## 构建

```bash
make            # 构建 build/test_txnlog、build/bench_txnlog、build/crash_driver
make test       # 运行 13 组单元/集成测试（约 32 万条断言）
make bench      # 串行基线 vs 8 线程组提交 vs 异步流水线 三组基准
make crash-test # kill -9 + 故障注入端到端矩阵（需要 python3）
make asan       # AddressSanitizer + UndefinedBehaviorSanitizer 构建并运行测试
```

也可以直接：

```bash
clang++ -std=c++17 -O2 -pthread -I. -Iinclude -Isrc \
    tests/test_txnlog.cpp tests/test_engine.cpp src/txnlog.cpp src/state_store.cpp \
    -o /tmp/test_txnlog
```

## 目录与文件格式

数据目录布局（`Config.root`，默认 `./txnlog-data`）：

```
<root>/
  txnlog.lock                 # 进程间排他 flock（进程死亡自动释放）
  manifest.bin                # 归档索引（文本+CRC，tmp+rename 原子更新；仅作缓存，恢复以扫描为准）
  segments/
    seg-00000000000000000001.log   # 热段，文件名数字 = 段内首个序号
    seg-0000000000000001001.log
  archive/
    arc-00000000000000000001-0000000000000001000.log  # 已归档密封段
    arc-...-dup<N>.log        # 交接冲突时的兜底命名
  snapshots/
    snap-00000000000000000500.snap   # KV 状态快照（magic+seq+条目+CRC，原子写）
  quarantine/                  # 首洞之后不可顺序确定的文件，保留取证、不参与回放
```

帧格式（小端，`src/frame_codec.h`）：

```
偏移  长度  字段
0     4     magic = 0x474F4C54（内存字节 'T','L','O','G'）
4     2     version = 1
6     2     flags（保留 0）
8     8     全局单调序号 seq（uint64）
16    4     payload 长度（uint32，上限 64MiB）
20    4     头 CRC32（覆盖 [0,20)）
24    N     变长业务载荷
24+N  4     帧 CRC32（覆盖 24 字节头 + payload）
```

每个帧自校验：半写/截断表现为长度越界或 CRC 失败，扫描器在**最后一个合法帧边界**停止，
因此未确认批次的残帧永远不会被当作已提交数据。

## 并发与持久化协议

```
worker 线程                TxnLog（单写线程）                     磁盘
   | append(payload)         |                                     |
   |-- 临界区: 分配 seq、拷贝载荷、入队 --> qCv notify -->          |
   |  在节点 CV 上等待        | 唤醒，排空队列（可再等 coalesce_us  |
   |                         |  合并突发），帧编码进同一 buffer      |
   |                         |------ 一次 writeAll（整批） -------->|
   |                         |------ fsync（每批一次）------------->|  持久点
   |                         | 依次执行 CommitListener（如 KV apply）|
   |                         | 推进 durableSeq，逐个完成节点         |
   |<-- 返回 seq（成功）-----|                                     |
```

- **序号全局单调且无洞**：序号在 `qMtx_` 临界区内随入队顺序分配；写线程严格 FIFO
  落盘；段滚动时新段 base = 上一段最后序号 + 1。
- **成功即持久**：同步 `append()` 只在批次 `fsync` 成功且所有监听器执行完后返回；
  此后 `kill -9`、断电（fsync 语义内）都不丢已确认事务。
- **组提交**：默认 `coalesce_us=64` 的短合并窗口把同一时刻 8 个线程的请求
  （以及窗口内到达的请求）合并为一个 write + 一次 fsync；`batch_max_bytes/records`
  限制单批上限。尾延迟上界 ≈ 合并窗口 + 一次 fsync + 调度，可控。
- **异步流水线 API**：`append_async()` + `wait_durable(seq)` 允许每线程多个在途请求，
  形成数百条的大批次，进一步摊薄 fsync；同步 `append()` 的强持久语义不变。
- **进程互斥**：启动即 `flock(LOCK_EX|LOCK_NB)`，防止两个进程同时写同一目录。

## 恢复算法（重启即自动执行）

1. 创建目录、获取 `txnlog.lock`；删除所有 `*.tmp`（崩溃的原子写残留）。
2. 扫描 `snapshots/snap-*.snap` 得到最新快照锚点 `A`（无快照则 A=0）。
3. mmap 扫描 `segments/` 与 `archive/` 下全部 `*.log`，逐帧校验：
   - 魔数/版本/头 CRC/长度/帧 CRC 任一失败即停在该文件最后合法边界；
   - 文件内序号必须严格连续递增（捕获文件内重复/错序）；
   - 尾部坏帧：`ftruncate` 到合法边界并 fsync 目录；首帧即坏的文件移入 `quarantine/`。
4. 区间合并统计重复副本数（同一 seq 在多个文件出现，如复制式归档的交接残局）。
5. 从 `A+1` 起做区间覆盖行走，得到**最后合法一致点** `C`；第一个序号洞之后的
   所有文件移入 `quarantine/`（保留现场但不参与活日志）。
6. 选择活动段：若 `segments/` 中最大尾序号文件的尾序号恰为 `C`，就地追加复用
   （截断后的尾文件自然延续）；否则新建 `seg-<C+1>.log`。`nextSeq = C+1`。
7. 原子重写 `manifest.bin`。随后应用层加载最新快照并 `replay(A+1, ...)` 重建状态；
   `replay` 本身按段首序号排序、按 `seq > lastDelivered` 去重，保证重复投递只生效一次。

这套“扫描即真相、manifest 仅缓存、所有修复幂等”的设计，使得恢复过程中再次崩溃
也能安全重入。

## 在线归档与快照（不中断前台写入/回放）

`Engine::checkpoint_and_archive(prune)` 的有序步骤：

1. `log.boundary(fn)`：在写线程的队列边界执行回调，**精确捕获**当前已应用序号 `S`
   与 KV 状态序列化字节（边界之前的提交全部 fsync+apply 完成，之后的提交不会插入）。
2. `write_snapshot(S, blob)`：`snap-<S>.snap.tmp` → write+fsync → `rename` → 目录 fsync。
3. `archive_sealed()`：对 `segments/` 中除当前活动段外的每个密封段，扫描确认完整后
   原子 `rename` 为 `archive/arc-<base>-<last>.log`（目标已存在且内容相同则去重删除源，
   否则加 `-dupN` 后缀），每次 rename 后 fsync 两个目录，最后重建 manifest。
4. 可选 `prune=true`：删除 `archive/` 中 `last <= S` 的文件——这些前缀的状态已在
   快照 `S` 中，从而真正释放过期日志空间；重启时“快照 + `S+1` 之后的尾段”完整重建。

崩溃在任意一步：tmp 被清理；rename 原子性保证同一范围不会同时以“两份活文件”存在
（外部注入的重复副本由扫描去重）；快照与删除均为原子/幂等操作。归档期间前台
`append` 继续入队由写线程处理；`replay` 通过共享锁获得稳定文件集，归档 rename/unlink
不影响已打开的 fd（Unix 语义），不存在序号跳洞或重复生效。

## 状态存储（可选的上层组件）

`txnlog::KVState` / `txnlog::Engine`（`include/txnlog/state_store.h`）是一个事件溯源
KV：内置变长 TLV 事件码 `SET / DEL / ADD(i64)`，写线程在 fsync 后按序 apply 到
带互斥的 `unordered_map`；快照为带 CRC 的二进制 blob。`Engine` 打开时自动
“最新快照 + 尾日志回放”重建。业务方可同样实现自己的 `CommitListener` 与快照格式，
直接使用 `TxnLog` 核心。

快速使用：

```cpp
#include "txnlog/state_store.h"
txnlog::Config cfg;
cfg.root = "/var/lib/myapp/txn";
txnlog::Engine eng(cfg);                 // 自动恢复
uint64_t seq = eng.put("user:42", "balance=100"); // 返回即持久+已应用
eng.add("counter", 1);
std::string v = eng.get("user:42");
auto r = eng.checkpoint_and_archive(/*prune=*/true); // 在线归档+快照+释放空间
```

仅用日志核心：

```cpp
auto log = txnlog::TxnLog::open(cfg, [](uint64_t seq, const uint8_t* p, size_t n) {
    /* 批次 fsync 之后、append 返回之前，在写线程上按序回调 */
});
uint64_t seq = log->append(event_bytes, event_len);
log->replay_all([](uint64_t seq, const uint8_t* p, size_t n) {
    /* 有序、去重的历史流 */ return true;
});
```

## 测试与基准

- `tests/test_txnlog.cpp` + `tests/test_engine.cpp`：并发顺序与载荷映射、干净重开、
  尾部半写、垃圾尾、中段损坏+跨段隔离、重复序号、新旧归档残局+tmp、进程锁、
  异步流水线、8 线程 KV 一致性、快照+裁剪重启等价、归档与回放并发、手工 prune。
- `tests/crash_driver.cpp`：`run`（8 线程 KV  workload + 周期归档 + 监听器写
  oracle 应答账）与 `verify`（恢复 + 快照/尾重建 + oracle 逐条核对）。
- `tests/crash_test.py`：6 个场景（`clean-kill / torn-tail / garbage-tail /
  bitrot-cross-segment / duplicate-handoff / prune-handoff`），每个场景
  SIGKILL → 注入故障 → verify → 重启续跑 → 再 verify；`TXN_CRASH_KEEP=1`
  可保留现场目录，也可只跑单个场景：`python3 tests/crash_test.py torn-tail`。
- `tests/bench_txnlog.cpp`：朴素串行 `write+fsync` 基线、8 线程同步组提交
  （含 p50/p90/p99/p999/max 延迟直方图、批大小、fsync 次数、队列深度）、
  异步流水线大批次、`--stress N` 长期压力（每秒输出吞吐/RSS/fd 数）。

### 本机（macOS / APFS，共享盘且磁盘曾 98% 满、load ~8）观测到的数量级

> fsync 尾延迟在该共享盘上呈强双峰（p50 ~20–50µs，周期性数 ms–上百 ms 停顿），
> 单次基准波动很大；以下为实测片段，用于说明机制而非固定 SLA。

```
串行逐条 write+fsync (40k×256B, 健康窗口):   ~11.8k rec/s,  p50 20us
8 线程同步组提交 (40k×256B, linger=32):       ~59k–97k rec/s, p99 ~0.36ms（健康窗口）
15s 8 线程同步压力 (705,596 条):              均值 ~47k rec/s, RSS 平稳, fd=5
8 线程异步流水线 P=32 (200k×256B):            110k–718k rec/s, 均批 193–210, fsync 仅 1038 次
crash 矩阵: 6/6 PASS；单场景恢复校验记录数最高 227,274；注入 26,509 条重复副本正确去重
```

在 fsync 延迟稳定的 Linux/云盘环境，同步 8 线程路径的理论加速比接近“每批记录数
（≈线程数/突发宽度）”，异步流水线可把每批放大到数百至数千条。

## 设计取舍与注意事项

- 持久性以进程 `kill -9` / 崩溃为主要故障模型（任务要求）；`fsync` 保证
  已写数据落盘语义。macOS 上可设 `Config::full_fsync=true` 改用 `F_FULLFSYNC`
  获得更强的刷盘保证（更慢）。
- 组提交的 `coalesce_us` 是吞吐/尾延迟旋钮：调大更易攒满并发波次、批更大，
  但每条提交增加至多该窗口的等待；默认 64µs。需要极限吞吐时用异步流水线 API。
- 恢复策略对“已确认帧物理损坏且存在序号洞”的极端盘损采取“恢复到最后合法一致点 +
  隔离后续文件”的保守语义，隔离文件保留在 `quarantine/` 供人工取证；正常崩溃的
  半写只影响未确认批次，不产生洞。
- 快照文件按序号保留（每个检查点一个）；业务方可在确认新快照与归档状态后自行
  清理旧 `snap-*.snap`（组件只自动 prune 归档日志，不删快照）。
- 所有运行期数据默认写 `/tmp` 下的测试目录或 `Config.root`；仓库内不产生数据文件
  （`.gitignore` 已忽略 `build/`、`*.log`、`tmp/` 等）。

## 主要源文件

```
include/txnlog/txnlog.h        核心日志公共 API（Config / TxnLog / 统计 / 回调）
include/txnlog/state_store.h   KVState 事件码、快照、Engine 门面
src/frame_codec.h              CRC32、LE 编解码、帧编码与校验、文件名序号
src/fs_util.h                  目录/原子写/fsync 目录/mmap 扫描/修复/改名工具
src/txnlog.cpp                 组提交写线程、恢复、归档、manifest、回放、锁
src/state_store.cpp            KV 编解码/快照/Engine 恢复与检查点编排
tests/test_util.h              测试断言与文件故障注入辅助
tests/test_txnlog.cpp          核心日志测试 + main
tests/test_engine.cpp          状态存储/在线归档测试
tests/bench_txnlog.cpp         基准与压力
tests/crash_driver.cpp         崩溃 workload / oracle / verify
tests/crash_test.py            kill -9 故障矩阵编排
```
