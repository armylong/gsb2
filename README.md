# DMR — 桌面测距仪批次存取组件 (C11)

离线测距批次档的读写/对抗编解码组件：一个零依赖 C11 静态库 `libdmr.a`
加命令行 `dmrctl`。档内可同时夹几十种采样精度、倍数和坐标原点；
每条记录的精度与读数逐项自描述、精确往返；对未知仪器说明、两档拼接、
任意拆分、尾部截断和畸形字节流都有确定行为；2 GB 固定采集档流式读取，
首结果毫秒级返回，全过程峰值内存约 1.8 MiB（预算 48 MiB）。

线格式的完整字节定义见 [`docs/FORMAT.md`](docs/FORMAT.md)，
Python 独立参考实现见 `tests/dmr_ref.py`。

## 这个组件针对的故障

有人把两个历史批次合进一个档：前一批是毫米级低精度，后一批是微米级
高精度，后面的高精度记录物理上还在，但重新读出来被按低精度解释，
报告值只差一点点，很难发现。

根因是“精度”被放在档头或读者的当前状态里，成为跨记录共享的默认值。
本组件从格式上消除这个类别问题：

- **精度是每条 MEASUREMENT 帧的内嵌字段**（精度编号 + 权威精确量子 +
  显示位数），用整数十进制 `mantissa×10^exp` 承载，不经过浮点；
  解析器不保存任何“当前精度”，每个 `dmr_reader_t` 实例状态自包含。
- 帧是带 `DMRB` 魔数和 CRC32 的长度前缀自同步帧，每条记录都能定位到
  确切字节区间；两份档直接拼接时，第二个档案头开启新 segment，
  记录带来源标签、segment、批次号和 `[offset, offset+length)` 范围。
- 不认识的帧类型/仪器 schema 按长度跳过，转存时逐帧原样重封，
  说明块不丢、字节内容不变（测试中规范转存与原档逐字节一致）。
- 截断/坏帧返回诊断事件并保留此前所有可读记录；坏帧后按魔数重新同步；
  交错使用两个 reader 互不继承状态（C 测试有专门的交错用例）。

## 目录

```
include/dmr/dmr.h      公共 API（类型、reader/writer/convert、无状态编解码）
src/dmr_util.c         小端、CRC32、精确十进制、缓冲字节源/槽
src/dmr_codec.c        48 档精度表 + 档案头/仪器/记录线格式编解码
src/dmr_reader.c       流式帧状态机、重同步、诊断、来源与字节范围
src/dmr_writer.c       帧/记录/仪器/原始帧写入（文件或任意 sink）
src/dmr_convert.c      完整转存：记录重编码，其余帧原样复制
src/dmr_cli.c          dmrctl 命令行
tests/test_dmr.c       C 单元/对抗测试（4772 项断言）
tests/dmr_ref.py       线格式的独立 Python 参考实现
tests/test_e2e.py      黑盒端到端对抗测试（8529 项断言，stdlib）
tests/test_big.py      2 GiB 固定档：首结果/FIFO 流式/48 MiB 内存实测
docs/FORMAT.md         线格式规范
Makefile
```

## 构建

```sh
make            # 生成 build/libdmr.a 和 build/dmrctl（CC/CFLAGS 可覆盖）
```

需要 macOS/Linux 上的 clang 或 gcc（C11），无第三方依赖。

## 快速试用

```sh
make
./build/dmrctl demo ./dmr-demo
# 生成:
#   dmr-demo/batch_history.dmr       历史低精度批次 (1 mm 为主)
#   dmr-demo/batch_new_high.dmr      后来的高精度批次 (10um~0.1um, 含未知说明帧)
#   dmr-demo/merged_two_batches.dmr  两份档连续拼接（故障复现/回归样例）
#   dmr-demo/unknown_notes.dmr       插入不认识的仪器说明

./build/dmrctl inspect dmr-demo/merged_two_batches.dmr
./build/dmrctl read    dmr-demo/merged_two_batches.dmr | head
./build/dmrctl scan    dmr-demo/merged_two_batches.dmr
./build/dmrctl convert dmr-demo/unknown_notes.dmr dmr-demo/unknown_out.dmr
```

`read` 把每条记录输出为一行 JSON（stdout），诊断为 stderr 上的 JSON
行；存在诊断时退出码为 3。JSON 中每条记录带：

```json
{"event":"record","source":".../merged_two_batches.dmr","segment":1,
 "batch_id":"BATCH-NEW-HIGH","offset":983,"length":79,
 "payload_offset":995,"payload_length":63,
 "record":{"seq":1,"precision":{"code":24,"name":"0.01 mm (10 um)",
   "quantum":{"mantissa":1,"exp":-5,"text":"0.00001"},"digits":5},
   "multiplier":{"num":10,"den":1},
   "origin":{"kind":0,"offset":{"mantissa":0,"exp":0,"text":"0"},"label":""},
   "reading":{"mantissa":12000000,"exp":-6,"text":"12.000000"}, "tag":""}}
```

其它子命令：`inspect <file> [--json]`（帧清单）、`scan <file>`
（只出汇总，适合大批量）、`genbig <path> [2GiB]`（生成固定采集档）、
`help`。

## 库用法

```c
#include "dmr/dmr.h"

dmr_archive_info_t info = {0};
strcpy(info.batch_id, "B-001");
info.created_ms = 1700000000000LL;

dmr_writer_t *w = dmr_writer_open_file("batch.dmr");
dmr_writer_begin(w, &info);

dmr_record_t r = {0};
r.seq = 1;
r.precision.code = 29;                         /* 1 µm 档 */
r.precision.quantum = (dmr_decimal_t){1, -6}; /* 权威量子, 米 */
r.precision.digits = 6;
r.multiplier = (dmr_ratio_t){1, 1};
r.origin.kind = DMR_ORIGIN_DEVICE;
r.reading = (dmr_decimal_t){12000000, -6};    /* 12.000000 m, 精确 */
dmr_writer_write_record(w, &r);
dmr_writer_end(w);
dmr_writer_close(w);

dmr_reader_t *rd = dmr_reader_open_file("batch.dmr", NULL);
dmr_event_t ev;
while (dmr_reader_next(rd, &ev) == DMR_OK) {
    if (ev.kind == DMR_EV_RECORD) {
        /* ev.record 全字段; ev.prov.frame_offset/frame_length 即字节范围 */
    } else if (ev.kind == DMR_EV_DIAGNOSTIC) {
        /* ev.diag.code / offset / message; 此前记录已保留 */
    }
}
dmr_reader_close(rd);
```

转存（未知帧自动保留）一行：

```c
dmr_convert_file("in.dmr", "out.dmr", &stats);
```

解析器也可挂到任意字节源上（管道、内存、按任意小块切分的源）：
`dmr_reader_open_source()` / `dmr_reader_open_memory()`，测试用
`dmr_chunk_source_init(&c, 1)` 验证了逐字节喂入结果完全一致。

## 测试与验证

```sh
make test      # 编译并运行 C 测试 (4772 断言) + Python 端到端 (8529 断言)
make asan      # ASan+UBSan 构建并运行 C 测试, 另出 build/dmrctl_asan
make bigtest   # 生成真实 2 GiB 档并验证首结果/FIFO 流式/48 MiB 内存
```

已在本机（Apple clang 21, macOS arm64）实测：

- C 套件 4772 项检查全部通过；ASan+UBSan 无报告；ASan 版 CLI 对
  84 个正常/截断/翻转/插入垃圾文件无任何 sanitizer 告警。
- Python 端到端 8529 项检查全部通过，覆盖：48 档精度 × 多种倍数/原点
  逐项往返；未知帧（`0x007E`/`0x0100`）与陌生 schema 仪器说明跳过和
  转存逐字节保留；两档拼接的 segment/绝对偏移；约 50 个拆分点 ×
  前后分片与全部帧边界/随机尾截断；CRC 坏帧隔离后恢复 4/5 条；
  80 轮随机畸形流不崩溃；两个交错 reader + 坏档不串状态。
- `make bigtest`（2 GiB = 2,147,483,580 字节，27,183,335 条 79 字节
  定长帧，约 5–10 s 生成）：
  - `read --limit 1` 3 ms 返回，首记录在偏移 89；
  - FIFO 慢写者只写入 139 字节（头+首条）时 2–3 ms 收到首条；
  - 全量 `scan` 约 4.9 s 扫完 27,183,335 条，CRC 全过、0 诊断；
  - `/usr/bin/time -l` 峰值 RSS **1.77 MiB**，远低于 48 MiB 预算。

## 复现问题场景的手工步骤

```sh
make
./build/dmrctl demo /tmp/dmr-demo
# 1) 看合并档里两段不同精度各自的量子和偏移
./build/dmrctl inspect /tmp/dmr-demo/merged_two_batches.dmr
# 2) 只看高精度段 (segment=1) 的精度字段, 确认没有被低精度覆盖
./build/dmrctl read /tmp/dmr-demo/merged_two_batches.dmr 2>/dev/null \
  | python3 -c 'import sys,json;[print(o["segment"],o["record"]["precision"]["code"],o["record"]["precision"]["quantum"]["text"],o["offset"]) for o in map(json.loads,sys.stdin)]'
# 3) 截断最后 100 字节, 观察诊断与前缀记录保留
head -c $(($(stat -f%z /tmp/dmr-demo/merged_two_batches.dmr)-100)) \
  /tmp/dmr-demo/merged_two_batches.dmr > /tmp/trunc.dmr
./build/dmrctl read /tmp/trunc.dmr; echo "exit=$?"
# 4) 未知说明转存后逐字节比对
./build/dmrctl convert /tmp/dmr-demo/unknown_notes.dmr /tmp/notes_out.dmr
cmp /tmp/dmr-demo/unknown_notes.dmr /tmp/notes_out.dmr && echo IDENTICAL
```
