# RUGA 织毯退样档工具（C11 离线读写与核对）

织毯厂的退样档里同时存着整幅花样、不同分辨率的原样和一串带矩形范围的局部补版。
旧设备“顺着整档遍历”能看到对的花样，但**反着从某块补版找来源时，可能悄悄拿成另一版底样**；
此外还会遇到补版尾部截断、底样记录丢失、索引损坏、单档超过 1GB 等情况。

本项目用纯 C（仅依赖 POSIX libc，无第三方库）实现了一套自定义二进制归档格式
**RUGA v1** 以及命令行工具 `ruga`，能：

- 把多个独立花样、多分辨率原样、矩形补版、变更事件、调色表、任意补充说明写进一个档；
- 读任意一版时按**显式来源链**流式还原完整稿（真彩 PPM / RGB 哈希 / 来源区块图）；
- 逐版给出「可信 / 不可信」结论、原因和**记录字节范围诊断**，明确告诉工艺员哪几版还能信；
- 对截断补版、丢失底样、CRC 损坏、索引损坏、来源指纹错配做隔离处理，
  已独立完整的版本照常取出；
- 支持 `pack` 流式往返/抢救重建索引，像素、来源关系、未知说明逐字节/逐语义复核；
- >1GB 档读取 4MB 级局部稿时不全档解码，进程峰值内存约 2MB（自测闸门 40MB）。

格式的完整字节布局见 [`docs/FORMAT.md`](docs/FORMAT.md)。

## 构建与自测

```bash
make            # 生成 build/ruga（主工具）、build/ruga-mk（夹具生成器）、
                # build/rugatest（C 断言）、build/memrun（内存闸门）、build/imgcheck（PPM 检查）
make check      # 编译并运行 tests/e2e.sh：97 项端到端断言，含 >1GB/40MB 场景
make unit       # 只跑 96 项 C 单元/对抗断言
make asan       # AddressSanitizer+UBSan 全量构建并跑测试（跳过 1GB 段）
./scripts/demo.sh   # 面向工艺员的五步演示（产物在 /tmp/ruga-demo.*）
```

要求：macOS（clang/gcc）或 Linux（gcc/clang），C11，`make`；e2e 的 JSON 断言优先用 `jq`
（没有时脚本会跳过 JSON 结构断言，不影响其余检查）。1GB 场景需要约 1.2GB 空闲磁盘，
脚本结束自动清理临时大档。

本机（Apple clang，macOS）最近一次 `make check` 结果：**e2e: 97 通过, 0 失败**；
`rugatest: 96 checks, 0 failures`；ASan/UBSan 下同样全部通过。1.09GB 演示档实测：

| 操作 | 峰值 RSS（memrun rusage） | 触发读取 |
|---|---:|---:|
| `ruga list`（索引分块） | 1728 KiB | 仅档头+索引 |
| `ruga render --version 9001 --region 1000,1000,1024,1024`（1MiB 局部稿） | 1824 KiB | 2,105,264 字节 |
| `ruga verify`（全量 CRC 扫描 1.09GB） | 1920 KiB | 流式 CRC，块缓冲 64KiB |

## 快速上手

```bash
# 1) 生成一个内容丰富的确定性演示档（2 花样 / 3 原样 / 3 变更 / 5 补版 / 2 说明）
./build/ruga-mk demo /tmp/demo.ruga

# 2) 列档：每版的类型、id、矩形、变更、精确来源、指纹、未知 TLV
./build/ruga list /tmp/demo.ruga

# 3) 核对，直接看结论
./build/ruga verify /tmp/demo.ruga            # 中文报告；--json 输出机器可读结果
./build/ruga trust  /tmp/demo.ruga           # 只打印可信版本 id（每行一个）

# 4) 还原某一版完整稿（P6 PPM，RGB）；--hash 只算光栅哈希便于往返比对
./build/ruga render /tmp/demo.ruga --version 4003 -o /tmp/p4003.ppm
./build/ruga render /tmp/demo.ruga --version 4003 --hash
./build/ruga render /tmp/demo.ruga --version 4003 --map -o /tmp/provenance.ppm
./build/ruga provenance /tmp/demo.ruga --version 4003 --map /tmp/prov.ppm

# 5) 只取某个矩形局部（不还原整幅），或直接抽记录载荷
./build/ruga render /tmp/demo.ruga --version 2001 --region 10,5,40,30 -o /tmp/region.ppm
./build/ruga extract /tmp/demo.ruga --record 7002 -o /tmp/note.bin

# 6) 读写往返 / 损坏档抢救：逐记录流式复制合格帧并重建索引
./build/ruga pack /tmp/demo.ruga /tmp/demo-rt.ruga

# 7) 用文本清单构建自己的档（像素/调色表是外部原始文件）
./build/ruga-mk manifest /tmp/mf            # 生成 manifest.txt + 调色表 + 像素 + 厂商 blob
./build/ruga build /tmp/mf/manifest.txt -o /tmp/my.ruga
```

`ruga-mk fault <out.ruga> --fault <name>` 可生成六类对抗档用于复现诊断：
`trunc-patch`（补版载荷 EOF 截断）、`missing-base`（来源底样不存在）、`bad-crc`
（翻转载荷字节）、`bad-index`（翻转索引载荷）、`swap-source`（引用另一版底样却锁旧指纹）、
`trunc-index`（索引尾部截断）。`tests/e2e.sh` 对每种都断言了诊断码、范围和版本隔离。

## 命令与退出码

| 命令 | 作用 |
|---|---|
| `ruga init <档> [--id N] [--created T]` | 建空档（档头+空索引） |
| `ruga build <清单> -o <档>` | 按文本清单写档（见下“清单语法”） |
| `ruga list <档> [--json]` | 经索引列出全部记录与关系 |
| `ruga verify <档> [--json]` | 物理扫描+双 CRC+索引交叉+来源链信任判定 |
| `ruga trust <档> [--json]` | 输出可交付版本 id 列表 |
| `ruga provenance <档> --version <id> [--map f.ppm]` | 逐块来源表（变更/矩形/指纹） |
| `ruga render <档> --version <id> (-o f.ppm \| --hash) [--region x,y,w,h] [--map] [--strict-crc] [--io-stats]` | 流式还原 |
| `ruga extract <档> --record <id> -o f` | 抽记录原始载荷 |
| `ruga notes <档> [--json]` | 列全部说明 TLV 与 NOTE（含不透明字节预览） |
| `ruga pack <源> <新档> [--json]` | 流式往返/抢救，重建索引 |

退出码：`0` 成功且全部版本可信；`2` 核对完成但存在损坏/不可信/索引问题；
`1` 用法、IO 或档头致命错误；`4` 目标版本不可信或数据不完整。

## 需求对照

1. **多花样 / 多分辨率原样 / 矩形补版 / 完整还原 / 变更核对**
   格式支持多个 PATTERN，每个 PATTERN 下任意多个不同宽高 BASE；PATCH 带矩形、
   `change_ref`、`underlay_ref`。`render` 还原任意版本；`provenance` 与 `verify`
   打印 `根原样 -> … -> 目标` 链和每块的变更 id/名称/矩形/范围。
2. **相接/交叠保持原样、换色表按版还原**
   合成在 RGB 域按链序逐行覆盖：补版外像素直接来自根调色表；相接矩形互不重叠；
   交叠由后层覆盖。每个 BASE/PATCH 头体内置 256 项 RGB 调色表，
   补版用**自己的**调色表把索引转色（测试用手工构造的 4×4 场景逐像素断言）。
3. **不可解释说明保留 + 往返可复核**
   未知 TLV 标签原样保存；NOTE 记录承载任意字节（含 NUL/非 UTF-8）。
   `pack` 流式复制合格记录并重建索引；e2e 断言往返前后渲染哈希一致、
   记录载荷 `cmp` 一致、未知说明与厂商 blob 仍可读；C 测试断言未知 TLV 五字节逐字保留。
4. **截断/丢底样隔离，截断补版不进可交付**
   帧自描述长度 + EOF 检查给出 `[帧起点, EOF)` 与声明终点/声明/实到载荷；
   `verify` 把截断/缺源/指纹错配版本标为不可信并列入 `untrusted_ids`，
   同档完整版本仍 `trust`/`render`/`extract` 成功；`pack` 跳过坏记录并给诊断。
5. **>1GB 与 40MB 内存、损坏索引/不足数据的范围诊断**
   索引分块 pread；还原与 CRC 均按行/64KiB 块流式；`memrun` 以 wait4 rusage
   硬闸门测峰值 RSS（实测约 2MB），并用 `--io-stats` 证明局部读取 IO 仅约 2MB。
   索引损坏/缺失时自动退回物理扫描+魔数重同步，所有诊断带记录字节范围。

## 清单语法（`ruga build`）

行式 UTF-8 文本，`#` 开头为注释，字符串可用双引号与 `\" \\ \n \t` 转义；
像素文件是宽×高的原始索引字节，调色表文件每行 `R G B`（可带序号），
相对路径相对于清单所在目录；实体按依赖顺序书写并用 `end` 收尾：

```text
archive-id 50225999
created 1765000000
title "清单演示档"
archive-note "档级说明"

pattern 8001
name "清单花样"
note "花样说明"
end

base 8101 8001
width 32
height 24
palette pal_0.txt
pixels base.idx
note "原样说明"
end

change 8201 8001
seq 1
time 1765000100
author "清单工艺员"
name "第一次补版"
end

patch 8301 8201
pattern 8001
underlay 8101
kind base
rect 4 3 16 12
palette pal_1.txt
pixels patch.idx
note "换用新调色表的补版"
end

note-record 8401 scope 8001 kind raw file vendor.bin
note-record 8402 scope 0 kind text text "内联中文说明"
```

`ruga-mk manifest <dir>` 会生成一份可直接 `ruga build` 的完整素材目录。

## 目录结构

```
include/ruga.h        公共 API
docs/FORMAT.md        RUGA v1 二进制格式与诊断码规范
src/                  库与 ruga CLI（crc/io/wire/reader/writer/chain/render/
                      audit/pack/manifest/report/cli）
tools/ruga_mk.c       演示档/故障档/清单素材生成器
tests/test_ruga.c     96 项 C 断言（精确像素、对抗字节流、往返、引用 integrity）
tests/e2e.sh          97 项端到端断言（CLI、故障矩阵、往返、1GB/40MB）
tests/memrun.c        子进程峰值内存闸门
tests/imgcheck.c      PPM 尺寸/像素/哈希检查
scripts/demo.sh       五步人工演示
Makefile              all/check/unit/asan/demo/clean
```

## 设计上的几点取舍

- **不做压缩**：退样像素是索引数据且工具目标是畸形流对抗与随机局部读取，
  原始字节 + 每帧 CRC 让定位、诊断和抢救都最简单可靠；需要压缩可在帧 flags 上扩展。
- **信任结论以 `verify` 的全量 CRC 为准**；`render` 默认做元数据级链校验
  （帧 meta CRC + 指纹 vs 来源帧 CRC），`--strict-crc` 可额外流式校验整条链载荷。
- **没有“按名称/分辨率自动找底样”的路径**：来源只能来自记录内显式 id 与指纹，
  从根上消除题目描述的错底样问题。
- 所有诊断同时提供稳定机器码（JSON `code`）和中文人话（含字节范围与关键数值），
  方便工艺员和上层脚本各自使用。
