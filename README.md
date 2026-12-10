# devicepar — 本地设备交谈记录拆解器

把一整天的串流（多个探头交错、夹着校时通知和备注）拆成一条条记录，输出每条
记录在原始文件里的字节区间和对齐后的墙上时间。纯 Python，无第三方依赖。

## 为什么需要它

以前探头发了一半就被电缆抖断，下一条校时通知正好落在那半条记录的“声明长度”
范围内，解析器按长度一跳，把校时整条吞掉，后面所有测值的时间线就整体偏了。
本工具把“记录长度”与“CRC”一起当成锚点：一条记录只有整帧到齐且 CRC 通过才
会被发布；坏帧只在自己的声明范围内尝试恢复，绝不吃掉后面的合法记录。

## 安装 / 运行

无需安装，仓库根目录直接运行：

```bash
python3 -m devicepar parse capture.bin -o events.jsonl --summary
python3 -m devicepar verify capture.bin          # 分块与整段读取等价性自检
```

`parse` 每行输出一个 JSON 事件（`kind` 为 `record` / `error` /
`calibration_window`）。发现有坏帧时退出码为 2，加 `--allow-errors` 可改为 0。
`verify` 用单字节、奇数块、混合块等切分计划各解析一遍，与整段读逐事件比对。

也可以用 `devicepar.cli.main([...])` 在进程内调用。

## 报文格式

每条记录定长大端字段，外层带魔数、长度和 CRC：

| 偏移 | 长度 | 字段 |
|------|------|------|
| 0 | 1 | 魔数 0xA5 |
| 1 | 1 | 魔数 0x5C |
| 2 | 1 | 设备号 0..127（0 表示整机） |
| 3 | 1 | 记录类型 1..5 |
| 4 | 2 | 负载长度 0..65535 |
| 6 | L | 负载 |
| 6+L | 4 | CRC32（覆盖设备号、类型、长度、负载） |

| 类型 | 名称 | 负载 |
|------|------|------|
| 1 | `probe_open` | ticks u32, channel u16 |
| 2 | `probe_close` | ticks u32, channel u16 |
| 3 | `measurement` | ticks u32, value i32 |
| 4 | `time_sync` | ticks u32, wall_ms i64, tick_us u32 |
| 5 | `note` | ticks u32, 任意文本字节（可含任意二进制） |

`ticks` 是整机共享的 32 位自由计数器；`tick_us` 是一个 tick 的标称微秒数。
`time_sync` 把某个 tick 读数映射到墙上毫秒。设备号 0 的校时作用于整机，具体
设备号的校时只作用于该探头。

编码函数在 `devicepar/format.py`，样例生成器在 `tools/gen_samples.py`。

## 时间对齐与校时影响范围

* 每条记录对齐时，使用的是**流顺序上最新、且作用于该设备**的校时；具体设备的
  校时只有比最近的整机校时更新时才优先。对齐在记录发布时计算，后续校时不会
  改写已经输出的记录。
* 校时的时间范围以半开区间 `[byte_offset, byte_end)` 表示：从该校时帧的起始
  字节，到第一条取代它的校时帧起始字节为止（没有则到文件末尾）。整机校时会
  取代整机窗口和所有更早的设备窗口；设备校时只取代本设备的窗口。
* 每条校时都会输出 `calibration_window` 事件，因此“哪段时间受哪次校时影响”
  是显式可查的。校时之前的记录若没有任何可用校时，`aligned_ms` 明确为
  `null`，不会悄悄借用后面的校时。
* tick 计数 32 位回绕按有符号最短距离处理。

## 任意切分下的一致性

`StreamParser.feed()` 只依赖已经收到的字节：帧不完整就等，绝不猜测提前发布；
CRC 失败时只在该帧声明的范围内寻找下一个魔数重新同步，因此结果与调用方怎样
切块无关。`finish()` 在文件末尾把仍然残缺的帧记为 `error` 并把已就绪的坏帧
一并报告，同时关闭所有校时窗口。残缺帧之后的合法帧会正常解析且不会被重复
输出（回归样例见 `samples/misaligned.cap`）。

## 实测结果（本机 macOS arm64）

`python3 tools/mem_bench.py --records 18000000 --budget-mb 32`，生成
327,978,251 字节（约 313 MiB）的捕获文件后逐块解析：

| 指标 | 数值 | 32 MiB 预算 |
|------|------|-------------|
| 额外常驻内存（峰值 RSS − 基线） | 6,946,816 B（约 6.6 MiB） | 内 |
| Python 堆峰值（tracemalloc） | 2,573,262 B（约 2.5 MiB） | 内 |
| 解析器最大缓冲 | 65,619 B（约 64 KiB） | 内 |
| 记录数 / 校时窗口数 | 18,000,003 / 107,551 | — |

解析器缓冲上限由 16 位长度字段决定（约 64 KiB），与文件大小无关；CLI 每
8192 条 flush 一次，不聚合整个事件列表。换行符数量远大于长度上限的情况也不
会改变这一点。

## 回归样例与自检

```bash
python3 -m unittest discover -s tests -v   # 单元测试
python3 tools/run_samples.py               # 样例：整段/分块/期望输出逐项核对
```

`samples/` 下：

* `interleaved.cap` — 多探头交错、长短备注、整机与设备校时混用。
* `misaligned.cap` — 复现历史错位：半条备注被截断，紧随其后的校时落在它的
  声明范围内；期望输出 `misaligned.expected.jsonl` 中该区间记为 `error`，且
  校时及后续测值被正确恢复。
* 每个 `.cap` 配 `.manifest.json`（期望记录类型、期望错误区间、期望输出文件）。

`tools/make_samples.py` 重新生成样例（仅在格式变更时使用）；生成的预期输出
是逐字节可核验的 JSONL。

## 目录

```
devicepar/format.py      报文格式、编码、CRC、单帧解码
devicepar/stream.py      增量解析状态机、时间对齐、校时窗口
devicepar/align.py       tick 换算与校时窗口工具
devicepar/timeline.py    已解析记录上的随机访问/查询
devicepar/selfcheck.py   整段 vs 分块等价性自检
devicepar/cli.py         命令行入口
tools/                   样例生成、回归运行、内存测量
tests/                   单元测试
samples/                 提交的样例与可核验输出
```
