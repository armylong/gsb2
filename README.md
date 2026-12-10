# calibdb — 采集机校准记录库 (C++20)

双时间轴校准记录库：保存校准区间、递补（supersede）、撤销（revoke），
支持按**采集时间**点查/区间导出，并可按**指定报表时点**查询固定视图。

> 场景核心：补录会改历史报表，但前一班持着的旧报表不能跟着变；机器重启后
> 两种视图必须还能按原报表标识区分。

## 构建与测试

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure   # 22 个测试，14.6 万次断言
./build/calibdb_bench                         # 百万条 / 50 报表验收
```

依赖：仅 C++20 编译器（Apple clang 或 g++）。无第三方库。

内存/未定义行为检查（可选）：

```sh
cmake -S . -B build-san -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer -g"
cmake --build build-san -j && ./build-san/calibdb_tests
```

## 快速上手

```cpp
#include "calibdb/calibdb.h"
using namespace calibdb;

auto st = Store::open("/var/lib/calibdb");

// 一个补录批次，可含多台设备；整批要么全可见、要么全不可见。
Batch b;
b.id = 42;                                      // 幂等键：重复提交只生效一次
b.records.push_back({/*id*/201, /*dev*/7, 100, 200, /*txn*/700,
                     Op::Supersede, /*target*/101});
b.records.push_back({/*id*/301, /*dev*/8, 100, 200, /*txn*/700});
st->apply_batch(b);

st->pin_report(12);                              // 班次报表 12 固定在此刻
Snapshot duty12 = st->report_snapshot(12);

auto now  = st->point(st->head(), 7, 150);       // 当前报表：新记录 201
auto then = st->point(duty12,     7, 150);       // 旧班报表：仍是记录 101
auto segs = st->range(duty12, 7, 0, 400);        // 区间导出，含空档
```

命令行工具 `calibdb_cli` 提供 `point / range / pin / reports / apply / checkpoint / stats`。

## 五条要求如何落实

### 1) 区间、递补、撤销；按采集时间与报表时点查一条/一段

* `point(snapshot, device, t)` — 半开区间 `[vt_start, vt_end)` 的归属。
* `range(snapshot, device, from, to, include_gaps)` / `range_each` — 分段导出，
  支持流式遍历，百万级导出不materialise 大 vector。
* `record_at(snapshot, id)` — 按原记录 id 查其是否存活。
* 时间轴与实现细节见 [FORMAT.md](FORMAT.md)。

**报表时点是物理快照**（提交序号），不是 `txn_time` 标签。
所以补录即使标着更早的“录入时间”，也不会改写已 pin 的报表——这正是
“前一班持着旧报表不能跟着变”的语义。

### 2) 一批多设备，所有读者看到同一批次前或同一批次后

`Batch` 先整体校验 → 整批 WAL `fsync` → 整批应用到内存，快照序号在整批完成后才推进。
`multi_device_batch_atomic` 与 `multi_device_batch_atomic_under_concurrency`
（后台线程持续读旧快照、主线程连发 198 个多设备批次）验证零混合视图。

### 3) 边界相接 / 整段撤回 / 同秒两次补录：点查与区间导出一致

存储层强制同一设备在任意快照下区间两两不相交；导出按边界扫描，
结束事件排在同位置开始事件之前。测试 `cross_check_range` 对每段起点、
段内中点逐一用 `point()` 回验：

* `adjacent_boundaries_agree`：`[0,100)[100,200)[200,300)[300,400)` 导出 4 段；
* `whole_range_withdrawn`：三段全撤销后导出 1 个空档，旧报表仍看到原记录；
* `same_second_double_backfill`：两次 `txn_time=500` 的补录按提交顺序解出唯一归属。

随机化属性测试 `randomized_report_stability_property` 在 4 台设备上跑 120 步
随机 assert/supersede/revoke，每步 pin 一个报表并记录全设备×全时间点的归属，
最后（含重开后）逐点比对全部旧报表——零漂移。

### 4) 后台整理/补录期间异常退出；重开后旧/新报表按原标识可查；重复提交只一次

真实进程崩溃测试（不是仅删文件）：

* `real_process_kill_mid_backfill`：子进程在 WAL **写完未 fsync** 的边界
  调用 `_Exit(9)`；父进程重开后校验：三台设备要么全旧要么全新、
  旧报表按原 id 稳定、重发批次只产生一次变化。
* `real_process_kill_at_checkpoint_rename`：子进程在检查点 `rename` 完成、
  WAL 清空之前 `_Exit(8)`；重开后验证“检查点 + 重复 WAL 前缀”重放正确。
* `crash_torn_wal_tail` / `crash_torn_wal_mid_backfill_still_idempotent`：
  WAL 尾部被截断（CRC 失败）时丢弃残尾，完整批次全部保留。
* `crash_during_checkpoint_keeps_old_checkpoint`：残留 `.tmp` 不影响旧检查点。
* 幂等：同一 `batch.id` 同内容 → `AlreadyApplied`；不同内容 → 抛错拒绝。

恢复顺序：载入检查点 → 重放 `seq > 检查点seq` 的 WAL 条目；
检查点原子 `rename` 成功后才清 WAL。任何中断点都落在一致状态。

### 5) 百万记录 / 50 报表 / 常驻内存 ≤ 256 MB，报告含重开后端到端结果

`bench/bench.cpp`（1,000,000 条记录、1000 台设备、50 个保留报表、
ingest 后 20,000 次回溯 supersede、逐报表全设备点查、重开再查一遍）实测：

```
rows=1000000 devices=1000 reports=50 backfills=20000
ingest_s=1.95 backfill_s=18.08 query_s=0.01 reopen_s=0.57 query_after_reopen_s=0.59
head_seq=20500 batches=20500 records=1020000
rss_start_kb=1664 peak_kb=167248 limit_kb=262144 within_limit=yes
report_query_hits=25400/50000 pinned_report_probe_unstable=0
RESULT: PASS
```

* 峰值常驻 **167 MB < 256 MB**（`getrusage` 的 `ru_maxrss`；多次运行在 149–168 MB 区间）；
* **重开后**（`reopen_s`、`query_after_reopen_s`）报表查询正常，50 个报表探针漂移为 0；
* 重开耗时 ~0.6 s（百万条记录顺序回放检查点）。

内存构成（约 90 B/条 × 1M）：`Version` 48 B、存活块索引 4 B、
历史排序索引 12 B（首次非 head 查询后构建）、id→位置哈希 ~24 B。
存活索引按块（≤256 条/块）组织，避免每记录一个树节点。

## 文件结构

```
include/calibdb/calibdb.h   公开 API（PIMPL，无线程/存储细节泄漏）
src/model.*                 Version、存活块索引、排序历史索引、紧凑哈希表
src/validate.cpp            批次校验（临时副本，批内顺序可见）
src/apply.cpp               校验通过后应用（实时与重放共用）
src/wal.cpp                 WAL 格式、追加、fsync
src/store_lifecycle.cpp     打开/检查点/重放/恢复
src/store_query.cpp         点查、区间导出、报表快照
src/store_api.cpp           公开 API 包装、报表固定
src/atomic_writer.*         流式原子写（.tmp→fsync→rename）
src/fileio.*                追加文件、目录 fsync、进程锁
tools/calibdb_cli.cpp       运维命令行
tests/tests.cpp             22 个测试（含真实进程崩溃）
bench/bench.cpp             百万条验收
FORMAT.md                   设计/格式说明
```

## 设计取舍

* **快照 = 物理提交序号**：比“按 txn_time 过滤”更简单且严格；补录语义不会
  因为标签回拨而反转。
* **单写锁**：采集机上写入是批次级、低频；读路径在同一锁下取快照后即可安全
  使用，避免读写锁的复杂度。若需要更高并发可换成 `shared_mutex`。
* **记录 id 永不复用**：撤销操作的 id 也作为墓碑持久化，旧报表按原 id 永远可解释。
* **不删数据**：只保留 50 个报表 pin（`Options::max_reports`，可按最老淘汰），
  底层版本永久保留以支持任意旧报表时点。
