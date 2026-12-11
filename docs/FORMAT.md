# RUGA 退样档二进制格式 v1

RUGA（RUG Archive）是织毯退样场景的离线归档格式：一个文件可装多个互相独立的
**花样（Pattern）**、同一花样在不同分辨率下的多个**原样（Base）**、以及带矩形范围、
自有调色表和精确来源的一串**局部补版（Patch）**，外加任意**补充说明（Note/TLV）**。

设计目标对应题目五条要求：

- 任意一版都能按显式来源链还原完整稿，并能追溯每块来自哪次变更；
- 矩形边界相接/交叠按链序覆盖，补版外保持底样；每版携带自己的 256 色调色表；
- 未知 TLV 与任意字节说明原样保留，读写往返可复核；
- 帧自描述 + 双 CRC + 物理扫描，截断/缺源/坏索引只影响对应版本，独立完整版本仍可取；
- 索引分块随机访问、像素流式读写，>1GB 档读取 4MB 级局部稿时内存有界。

所有多字节整数均为**小端显式编解码**，不依赖结构体对齐或主机字节序。

## 1. 文件总体布局

```
偏移 0                      64 字节文件头（File Header）
偏移 64                     顺序排列的若干记录帧（Record Frame）
                            ...
文件尾部附近                INDEX 记录（目录），其帧偏移登记在文件头
```

记录顺序通常是：INFO → PATTERN/BASE/CHANGE/PATCH/NOTE（按依赖顺序书写）→ INDEX。
读取工具不要求记录按 id 排序；`list`/定向读取走索引，`verify`/`pack` 做物理顺序扫描。

## 2. 文件头（固定 64 字节）

| 偏移 | 长度 | 字段 | 说明 |
|---:|---:|---|---|
| 0 | 8 | magic | 固定 ASCII `RUGAARC1` |
| 8 | 2 | major | 格式主版本，当前 `1` |
| 10 | 2 | minor | 次版本，当前 `0` |
| 12 | 4 | header_size | 固定 `64` |
| 16 | 4 | flags | 保留，`0` |
| 20 | 4 | reserved0 | `0` |
| 24 | 8 | index_offset | INDEX 记录帧的绝对偏移；`0` 表示无索引 |
| 32 | 8 | index_frame_bytes | INDEX 记录整帧字节数（帧头+头体+载荷） |
| 40 | 8 | archive_id | 档 id（生成器固定值或清单指定） |
| 48 | 8 | created_unix | 创建时间（Unix 秒，可为 0） |
| 56 | 4 | header_crc32 | 对字节 `[0,56)` 的标准 CRC-32/ISO-HDLC |
| 60 | 4 | reserved1 | `0` |

档头魔数/版本/CRC 错误属于致命档错误，工具给出 `[0,64)` 范围诊断。

## 3. 记录帧（固定 32 字节帧头 + 头体 + 载荷）

| 偏移 | 长度 | 字段 | 说明 |
|---:|---:|---|---|
| 0 | 4 | frame_magic | 固定 ASCII `RGR1` |
| 4 | 1 | rec_type | 见第 5 节类型表 |
| 5 | 1 | flags | 保留 `0` |
| 6 | 2 | hdr_len | 头体字节数（≤65535） |
| 8 | 4 | payload_len | 载荷字节数（u32） |
| 12 | 4 | meta_crc32 | 元数据 CRC，见下 |
| 16 | 4 | payload_crc32 | 载荷的标准 CRC-32（空载荷为 0） |
| 20 | 4 | frame_reserved | `0` |
| 24 | 8 | rec_id | 记录唯一 id；同时是各引用使用的语义 id |

记录的字节范围是 `[frame_offset, frame_offset + 32 + hdr_len + payload_len)`。

**meta_crc32 计算**：取 32 字节帧头，把偏移 12..15 的 meta_crc 字段清零，
与头体 `hdr[0..hdr_len)` 拼接，计算标准 CRC-32。因此帧字段（含 payload_crc、rec_id）
和全部头体（含调色表、TLV）都受保护；载荷另由 payload_crc 保护。

CRC 均为 CRC-32/ISO-HDLC（多项式反射 `0xEDB88320`，初值/异或 `0xFFFFFFFF`，
与 zlib/PNG 一致）。校验向量：`CRC32("123456789") = 0xCBF43926`。

## 4. TLV 扩展流

除 INDEX 外，各类型头体 = **类型固定前缀 + 若干 TLV**。TLV 编码：

| 偏移 | 长度 | 字段 |
|---:|---:|---|
| 0 | 2 | tag（u16 LE） |
| 2 | 2 | flags（u16 LE，保留） |
| 4 | 4 | len（u32 LE） |
| 8 | len | data（任意字节） |

已知标签：

| tag | 名称 | 内容 |
|---:|---|---|
| `0x0001` | NAME | UTF-8 名称（花样名/原样名/变更名） |
| `0x0002` | DESC | UTF-8 描述（变更说明等） |
| `0x0003` | NOTE | UTF-8 说明（如原样说明） |
| `0x0004` | AUTHOR | UTF-8 工艺员/作者 |
| `0x0005` | TOOL | 产生工具标识 |

**任何未知 tag（如 `0x9A01`、`0x9001`）的 TLV 都作为不透明字节保存，
`pack` 往返时随头体原样复制**；工具只在清单里提示“未知 TLV，已保留”，不解释、不丢弃。
大段无法解释的补充说明建议用 `NOTE` 记录（见 5.6）承载任意字节。

## 5. 各记录类型头体

像素格式目前只有 `PIXEL_INDEX8 = 1`：载荷每像素 1 字节，值为调色板索引；
调色表固定/可变项数 `palette_entries ∈ [1,256]`，每项 3 字节 RGB，
实际写入时本工具一律写满 256 项（768 字节），保证每版颜色定义自足。

### 5.1 INFO（type=1）
固定前缀 8 字节：`u32 info_flags=0`、`u32 schema_version=1`，后接 TLV（档名/档级说明）。
其 rec_id 固定为 `0x5255474100000001`（ASCII `"RUGA"` + 类型 1）。

### 5.2 PATTERN 花样（type=2）
固定前缀 8 字节：`u32 pattern_flags=0`、`u32 reserved=0`，后接 TLV（NAME/NOTE/未知扩展）。
`rec_id` 即花样 id。

### 5.3 BASE 原样（type=3）

| 头内偏移 | 长度 | 字段 |
|---:|---:|---|
| 0 | 8 | pattern_ref（所属花样 rec_id） |
| 8 | 4 | width |
| 12 | 4 | height |
| 16 | 1 | pixel_format（=1） |
| 17 | 3 | reserved |
| 20 | 4 | palette_entries |
| 24 | 3×N | 调色表 RGB（N=entries，通常 256） |
| 24+3N | … | TLV 流（NAME/NOTE 原样说明/未知扩展） |

载荷长度必须等于 `width*height`。同一花样可以有多个不同 width/height 的 BASE。

### 5.4 CHANGE 变更事件（type=4）

| 偏移 | 长度 | 字段 |
|---:|---:|---|
| 0 | 8 | pattern_ref |
| 8 | 4 | seq（花样内顺序） |
| 12 | 4 | reserved |
| 16 | 8 | created_unix |
| 24 | … | TLV（NAME=变更名、AUTHOR、DESC） |

每块补版用 `change_ref` 指向它所属的那次变更；`provenance` 命令据此打印
“每块来自哪次变更”。

### 5.5 PATCH 局部补版（type=5）

| 头内偏移 | 长度 | 字段 |
|---:|---:|---|
| 0 | 8 | pattern_ref |
| 8 | 8 | change_ref（所属变更） |
| 16 | 8 | underlay_ref（精确来源版本 id：BASE 或 PATCH） |
| 24 | 1 | underlay_kind（1=BASE，2=PATCH 链） |
| 25 | 1 | pixel_format（=1） |
| 26 | 2 | header_flags（0） |
| 28 | 4 | rect_x |
| 32 | 4 | rect_y |
| 36 | 4 | rect_w |
| 40 | 4 | rect_h |
| 44 | 4 | underlay_payload_crc（建版时锁定的来源载荷 CRC 指纹） |
| 48 | 4 | palette_entries |
| 52 | 3×N | 本版自有调色表 |
| 52+3N | … | TLV（NOTE/未知扩展） |

载荷长度必须等于 `rect_w*rect_h`。矩形坐标位于**根原样画布坐标系**，
并要求 `x+w ≤ root.width`、`y+h ≤ root.height`。

防“反查补版时悄悄拿另一版底样”的两道硬约束：

1. 来源只认 `underlay_ref` 显式 id，不存在“按花样/分辨率挑一个底样”的隐式查找；
2. `underlay_payload_crc` 必须等于紧邻下层节点帧的 `payload_crc`，
   否则判 `SOURCE_FINGERPRINT`（疑似拿错底样/内容被换），该补版不可交付。

### 5.6 NOTE 补充说明（type=6）

固定头 16 字节：`u64 scope_ref`（0=档级；否则为花样/版本 id）、
`u8 note_kind`（1=UTF-8 文本，2=不透明字节）、7 字节保留。
载荷即说明字节，可含 NUL/任意非 UTF-8 数据，工具原样保存与展示（文本直接显示，
二进制给十六进制与可见 ASCII 预览）。

### 5.7 INDEX 索引（type=7）

头体固定 16 字节：`u32 index_version=1`、`u32 entry_count`、8 字节保留。
**载荷**是 `entry_count` 个 40 字节条目：

| 偏移 | 长度 | 字段 |
|---:|---:|---|
| 0 | 8 | rec_id |
| 8 | 8 | offset（帧起始绝对偏移） |
| 16 | 8 | frame_bytes（32+hdr_len+payload_len） |
| 24 | 4 | rec_type |
| 28 | 4 | payload_len |
| 32 | 4 | payload_crc |
| 36 | 4 | meta_crc |

索引帧自身的 rec_id 固定为 `0x5255474100000007`，且索引**不把自己列为条目**。
读取索引时分块（每块 128 条）`pread`，不一次性载入整个索引。

## 6. 还原语义

对目标版本 V（BASE 或 PATCH）：

1. 用索引（坏则物理扫描）按 id 定位，沿 `underlay_ref` 走到根 BASE，
   得到 `[根 BASE, …, 直接下层 PATCH, V]` 链；检测缺失、成环、类型/花样不一致、
   矩形越界、像素长度不符、调色表非法、指纹不符；
2. 输出按行流式合成：对每个输出行，从根 BASE 只 `pread` 本行（或区域片段）索引，
   经根调色表转 RGB；再按链序对与该行/区域相交的补版，只读其对应行片段，
   经**该补版自己的调色表**转 RGB 覆盖对应矩形段；
3. 矩形相接（如 `x=10,w=40` 覆盖 `[10,50)`，下一块 `x=50`）互不重叠、边界清晰；
   交叠时链上后层覆盖前层；矩形外像素始终来自根底样；
4. `--region x,y,w,h` 只读取/合成子矩形；`--map` 输出来源区块图
   （根灰底、每层按层序固定配色），用于目视核对每块归属。

内存复杂度 `O(region_width + max_patch_width)` 个行缓冲；本工具限制渲染宽度 ≤200000。
CRC 校验与打包复制均使用 64KiB 块流式进行。

## 7. 损坏诊断与可信判定

`ruga verify` 总是做一次物理扫描（即使索引完好），逐条校验帧与 CRC，
并把索引条目与物理记录交叉核对。诊断码是稳定机器码（JSON 的 `code` 字段），
文案为中文并带 `[offset,end)` 字节范围与关键参数。主要诊断码：

`FILE_HEADER_SHORT/MAGIC/CRC`、`FRAME_HEADER_SHORT`、`FRAME_BAD_MAGIC`
（含重同步点）、`FRAME_LENGTH_SANITY`、`FRAME_TRUNCATED`
（声明范围超 EOF；参数含声明终点/声明载荷/实到载荷）、`FRAME_META_CRC`、
`FRAME_PAYLOAD_CRC`、`HDR_PARSE`、`INDEX_MISSING/BAD_FRAME/BAD_CRC/COUNT/
ENTRY_MISMATCH`、`PATTERN_MISSING`、`SOURCE_MISSING/KIND/FINGERPRINT`、
`RECT_OUT_OF_BOUNDS`、`PIXEL_LENGTH`、`PALETTE_INVALID`、`CHAIN_CYCLE/BROKEN`、
`PATTERN_MISMATCH`、`RECORD_DUPLICATE_ID`、`IO_ERROR`。

一个 BASE/PATCH 版本被判为**可信（可交付）**当且仅当：其帧完整、meta/payload CRC
通过（verify 全量校验时）、头可解析、像素长度与宽高/矩形一致、调色表合法、
引用的花样与整条来源链存在且类型正确、矩形不越界、每边指纹一致且无环。
截断补版、缺源补版、指纹错配补版一律进入 `untrusted_ids`，
但同档中其它独立完整版本照常列出、还原、抽出。

退出码约定：`0` 核对完成且全部版本可信、索引与帧诊断为空；
`2` 核对完成但发现损坏/不可信/索引问题（报告已给出诊断）；
`1` 用法错误或档头/IO 致命错误；`4` 目标版本不可信或数据不完整（render/extract）。

## 8. 本实现的文件

- `include/ruga.h`：公共 C API（打开、审计、定向检查、流式还原、打包、写档、清单）；
- `src/`：`crc32 / io / wire / reader / writer / chain / render / audit / pack /
  manifest / report / cli`；
- `tools/ruga_mk.c`：确定性演示档与六类故障档、清单素材生成器；
- `tests/test_ruga.c`：96 项库级断言；`tests/e2e.sh`：97 项端到端断言
  （含 >1GB 与 40MiB 内存闸门）；`tests/memrun.c`、`tests/imgcheck.c` 为测试辅助。
