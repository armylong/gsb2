# assetvault — 本地 C++ 素材版本库

一个零外部依赖、C++17 实现的本地素材版本库：多人/多进程可以同时发布对素材的
新增、替换、重命名、删除；渲染端可以牢牢抓住某一次发布（release）连续读很久，
点查、前缀分页、取内容永远来自同一个不可变快照；后台回收不影响任何在读版本；
进程被 `kill -9` / 机器意外退出后重开，已确认的发布完整可见，未完成的发布不会
遮住最后一个有效版；20 万次变更 + 多个长读者核验后，磁盘占用回到保留版本实际
内容的约 1 倍多（红线为 2 倍）。

- 语言/标准：C++17（Apple Clang / GCC 均可），仅用标准库 + POSIX（macOS/Linux）
- 构建：CMake ≥ 3.16
- 产物：静态库 `av_core`、命令行 `av`、单元/集成测试 `av_tests`、端到端核验器 `av_verify`

---

## 1. 它解决了什么（对应任务五条要求）

| 要求 | 实现机制 | 核验 |
| --- | --- | --- |
| 一次发布改多个素材：重命名/删除/查询某次发布/前缀分页 | 一个发布 = 一个原子批次（`Put/Rename/Delete`）；每个 release 存不可变 manifest（完整有序名称表 + 本批 ops）；`av release <id>` 查某次发布；`list --prefix --cursor --limit` 键集分页 | `av_tests`、`scripts/crash_cli.sh`、`av_verify stress` |
| 同一读者的点查/分页/取内容来自同一版，重命名前后看不到两份 | 读者拿到的 `Snapshot` 持有一个不可变 `Manifest` 的 `shared_ptr` 和一个 pin；三个读路径全部走同一 manifest；名称按字节序排序，分页游标是上一页末名的十六进制 | `testSnapshotRenameIsolation`、压测中每个长读者对同一快照做三类交叉校验 |
| 有人读旧发布时后台可回收其余版本，在读文件始终拿全 | 内容按 SHA-256 内容寻址、blob 只增不改；GC 根 = head + 最近 N 版 + 所有新鲜 pin；pin 是 `pins/*.pin` 文件 + 心跳 mtime，跨进程生效；GC 与发布/钉扎用同一把 `flock` 串行；读 blob 走独立 fd（即使目录项被删，已打开的 inode 仍可读全） | `testGcPinsAndReclaim`、压测中 4 个长读者跨多轮 GC 持续全量校验 |
| 确认后意外退出，重开所有文件同时出现；未完成发布不遮最后有效版 | 提交协议：先写齐 blob（临时文件+fsync+原子改名）→ 写 manifest（临时+fsync+原子改名+目录 fsync）→ 追加带 CRC 的 WAL 提交帧并 fsync（提交点）；重开回放 WAL，CRC/长度失败的撕裂尾截断；`id > head` 的孤儿 manifest 与 `*.tmp/.staging-*` 清理 | `av_verify crash`（fork 子进程在 4 个提交点被 SIGKILL）、`scripts/crash_cli.sh`（30 轮故障注入 + 20 轮随机 kill -9） |
| 20 万次变更 + 多个长读者，回收后磁盘 ≤ 保留内容 2 倍 | 内容寻址去重 + GC 只留根可达 blob；压测负载大小取 4KiB 整数倍消除块碎片；核验器独立遍历磁盘（按 `st_blocks` 计分配字节）并以保留版本可达 blob 的并集为分母断言 ≤ 2.0 | `av_verify stress --changes 200000`，报告见 `VERIFICATION.md` |

---

## 2. 目录布局（一个仓库根 `<root>`）

```
<root>/
├── wal/wal.log                 # 校验帧提交日志；超过 256KiB 压缩为单个 CHECKPOINT 帧
├── releases/
│   └── 00000000000000000001.manifest   # 不可变快照：magic/CRC + release 元数据 + ops + 有序条目表
├── blobs/
│   ├── ab/<64位sha256>.blob    # 内容寻址的不可变字节（按哈希前两位分 256 个 shard）
│   └── ...
├── pins/<pid>-<ts>-<seq>-<rand>.pin    # 读者租约（内容首行=release id；mtime 即心跳）
├── locks/write.lock            # flock：串行化 publish / gc / pin 注册 / 恢复
└── （运行期临时文件）*.tmp-*、blobs/<shard>/.staging-*
```

release id 从 1 开始、在全局写锁下按 `head+1` 分配，已提交 release 的 id 稠密；
崩溃中产生的 `id > 已提交 head` 的 final manifest 是未提交孤儿，重开时删除，
下一次发布会复用该 id。

### Manifest 二进制格式（小端，末尾 CRC32-IEEE）

```
"AVMF" | u16 version=1
u64 release_id | u64 parent_id | u64 created_ms
u32 op_count
  每个 op: u8 type(1=Put,2=Rename,3=Delete) | str name
           Rename 额外 str new_name；Put 额外 str blob_hex(64) | u64 size
u32 entry_count
  每个 entry: str name | str blob_hex | u64 size   # name 字节序升序
u32 crc32(前面全部字节)
```

WAL 帧：`u32 payloadLen | u32 crc32(type+payload) | u8 type(1=COMMIT,2=CHECKPOINT) | payload`，
payload 与 manifest 的提交记录一致（id/parent/时间/op 数/manifest 文件名）。

---

## 3. 构建与测试

```bash
# 配置 + 构建（需要 cmake 和 clang++/g++）
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j

# 单元 + 集成测试（148 项：SHA/CRC 向量、批次语义、分页游标、快照隔离、
# GC 钉扎、WAL 撕裂恢复、孤儿 manifest、4 写线程+4 读线程+GC 并发）
./build/av_tests
ctest --test-dir build --output-on-failure

# 崩溃恢复核验（fork 子进程在 after_blob / after_manifest / torn_wal /
# after_wal 四个点被 SIGKILL，父进程重开校验）
./build/av_verify crash --workdir build/verify-crash

# CLI 层：故障注入 + 20 轮随机 kill -9 + 功能冒烟
bash scripts/crash_cli.sh

# 8 进程并发发布 + 逐字节校验 + GC
bash scripts/mp_test.sh

# 一键全量（含 20 万变更压测，约数分钟；CHANGES=20000 可快速冒烟）
bash scripts/run_all_checks.sh
CHANGES=20000 bash scripts/run_all_checks.sh
```

ASan/UBSan 构建（macOS 上 LSan 不可用，需 `detect_leaks=0`）：

```bash
cmake -S . -B build/asan -DCMAKE_BUILD_TYPE=Debug -DAV_SANITIZE=ON
cmake --build build/asan -j
ASAN_OPTIONS=detect_leaks=0 ./build/asan/av_tests
ASAN_OPTIONS=detect_leaks=0 ./build/asan/av_verify stress --changes 4000 \
  --readers 2 --workdir build/asan-verify-work
```

---

## 4. 命令行 `av`

```bash
av init <root>
av publish <root> --spec <spec文件> [--json]
av release <root> <id> [--entries] [--json]
av list    <root> [--release <id>] [--prefix <p>] [--cursor <c>] [--limit <n>] [--json]
av get     <root> <name> [--release <id>] [--json]   # 元数据 name<TAB>size<TAB>blob
av cat     <root> <name> [--release <id>]             # 原始字节写到 stdout
av gc      <root> [--keep-recent <n>] [--pin-ttl-ms <ms>] [--json]
av stats   <root> [--json]
av check   <root>                                  # 全量完整性扫描（manifest CRC + blob 哈希）
```

spec 文件是简单行格式（`#` 开头与空行忽略），一个文件就是一个原子发布批次：

```text
PUT  textures/hero.png   /path/to/hero.png      # 新增或替换（ADD/REPLACE 同义）
RENAME textures/old.png  textures/hero.png       # 同字节换名（目标已存在则覆盖）
DELETE textures/tmp.png
```

分页：`av list --prefix ui/ --limit 50` 输出条目，`hasMore` 时游标走 stderr
（`next_cursor=<hex>`），把它传给 `--cursor` 即可翻页；游标是不透明的末名编码，
且绑定在本次读取的那个 release 快照上。

退出码：0 成功；2 用法/批次非法；3 素材或发布不存在（可能已被 GC 回收）；
4 数据损坏/完整性失败；5 锁错误；1 其他 I/O 错误。

故障注入（核验用）：设置环境变量 `AV_CRASH_STAGE` 为
`after_blob | after_manifest | after_wal | after_compact | torn_wal`，
库在对应持久化点调用 `kill(SIGKILL)`。

---

## 5. 库 API 概览（`include/av/store.hpp`）

```cpp
auto store = av::Store::open("/data/assets");          // 打开并崩溃恢复

std::vector<av::Op> ops = {
    av::makePut("img/a.png", bytes),                  // 内部算 SHA-256 并落 blob
    av::makeRename("img/old.png", "img/a.png"),
    av::makeDelete("cfg/old.json"),
};
uint64_t id = store->publish(ops);                     // 整批原子可见

auto snap = store->snapshot(id);                       // 钉住某次发布（长读者）
// auto snap = store->headSnapshot();                  // 或当前 head（锁内解析+钉扎）
snap->lookup("img/a.png");                             // 点查（同一 Manifest）
snap->listPrefix("img/", cursor, 100);                 // 前缀分页（同一 Manifest）
std::string bytes = snap->readContent("img/a.png");    // 取字节（同一 Manifest）
auto reader = snap->openContent("img/a.png");          // 流式 fd 读取（适合超大文件）

av::GcReport r = store->gc({/*keepRecent=*/8, /*pinTtlMs=*/15000});
store->checkIntegrity(&errors);
```

`Snapshot` 存活期间其 pin 文件与心跳线程保证该 release 的 manifest 和全部 blob
不被 GC 删除；析构即释放租约。跨进程的长渲染端直接链接 `av_core` 用同一套机制，
或用 CLI 短命令（每条命令也会为所读 release 建短暂 pin）。

---

## 6. 并发与崩溃一致性要点

- **写串行化**：进程内 `std::mutex` + 跨进程 `flock(locks/write.lock, LOCK_EX)`，
  publish / gc / snapshot 钉扎注册 / 打开恢复都走同一把锁，因此 GC 扫描-删除与
  发布-提交不会交错出“新 blob 被当孤儿删掉”的窗口。
- **读不阻塞写**：读者只读取不可变文件和内存中不可变 Manifest；WAL 是追加+
  校验帧，正常追加不修改已有字节。
- **提交顺序即故障顺序**：blob 数据 fsync → blob 目录屏障 → manifest 原子改名并
  fsync 目录 → WAL 提交帧 write+fsync（提交点）。任何一步崩溃，重开都只承认
  最后一个 CRC 完整的 WAL 帧；提交帧之后的步骤（WAL 压缩等）都是可重建的。
- **WAL 有界**：超过 256KiB 用单帧 CHECKPOINT 原子替换，替换后重新打开 append fd，
  长运行仓库的 WAL 不会随 20 万次变更无限增长。
- **GC 幂等**：重复执行、中途被杀都安全（unlink 不存在的文件按 ENOENT 忽略）。
- **磁盘计量诚实**：核验器用 `stat.st_blocks*512` 统计实际分配字节（与 `du` 同口径），
  分母是保留 release 可达 blob 的并集逻辑大小；压测 payload 均为 4096 的整数倍，
  避免小文件块碎片把比值人为抬高。

## 7. 目录说明

```
include/av/   公共头：types/codec/wal/fsutil/blob_store/pin/store/sha256/crc32
src/           实现（无第三方依赖）
src/cli_main.cpp   `av` 命令行
tests/test_main.cpp  148 项检查的自包含测试
tools/verify_stress.cpp  av_verify：stress（20 万变更+长读者+2x 红线+shadow 预言机）
                         与 crash（fork 崩溃点）两种模式
scripts/       run_all_checks.sh / crash_cli.sh / mp_test.sh
VERIFICATION.md  本机完整核验记录（命令、计数、比值、崩溃结果）
```
