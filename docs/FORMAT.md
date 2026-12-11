# DMR 离线批次档线格式规范 (v1)

DMR (Distance Meter Record Batch) 是桌面测距仪批次存取组件使用的
二进制离线档。设计目标是让同一批次内几十种采样精度、倍数、坐标原点的
记录**逐项自描述、精确往返**，并对合并、拆分、截断、坏字节流保持
可诊断、可恢复、可透传。

参考实现：`src/dmr_codec.c`（C）与 `tests/dmr_ref.py`（独立 Python）。

## 1. 通用约定

- 所有多字节整数小端（little-endian）。
- 字符串为 UTF-8 字节，编码为 `u16 长度 + 字节`（长度不含结尾 NUL）。
- 精确十进制量 `decimal` 固定 9 字节：`i64 mantissa` + `i8 exp`，
  物理值（以米为单位）= `mantissa × 10^exp`。不使用浮点。
- 每帧带 CRC32/ISO-HDLC（与 zlib `crc32` 相同：反射多项式
  `0xEDB88320`，初值/异或值 `0xFFFFFFFF`）。

## 2. 帧布局

档案是一串帧。每帧：

| 偏移 | 长度 | 字段 | 说明 |
|---:|---:|---|---|
| 0 | 4 | magic | 固定 `44 4D 52 42`（ASCII `"DMRB"`），**每帧都有**，用于同步与字节范围定位 |
| 4 | 2 | type | 帧类型（u16） |
| 6 | 2 | flags | 标志位（u16，v1 保留为 0） |
| 8 | 4 | payload_len | 负载字节数 L（u32） |
| 12 | L | payload | 帧负载 |
| 12+L | 4 | crc32 | 对 `type/flags/payload_len` 这 8 字节帧头 + payload 计算的 CRC |

整帧长度 = `16 + L`。CRC 覆盖范围**不含** magic 与 CRC 自身。

解析器硬上限 `L ≤ 16 MiB`；超过即诊断 `bad_frame` 并从当前位置扫描
下一个 `DMRB` 重新同步。

### 帧类型

| type | 名称 | 负载 |
|---:|---|---|
| `0x0001` | ARCHIVE_HEADER | 档案头（见 3.1） |
| `0x0002` | ARCHIVE_END | 结束标记（见 3.2） |
| `0x0010` | MEASUREMENT | 测量记录（见 3.3） |
| `0x0020` | INSTRUMENT | 仪器说明（见 3.4） |
| 其它任意值 | 不透明帧 | 按长度跳过；转存时按原 type/flags/payload 重新封帧保留 |

一份档以 ARCHIVE_HEADER 开始、ARCHIVE_END 结束。**两份档可以直接
字节拼接**：流中出现第二个 ARCHIVE_HEADER 即开启同来源内的第 2 个
档案段（segment 递增），段内批次号取自各自头部。

## 3. 负载定义

### 3.1 ARCHIVE_HEADER

```
u16 schema (=1)
u16 flags (=0)
str16 batch_id        批次号, ≤64 字节
str16 batch_name      批次名, ≤128 字节
str16 instrument_id   仪器编号, ≤64 字节
i64  created_ms       创建时间 (Unix 毫秒)
```

档案头只描述批次身份，**不包含任何全局精度/倍数/原点默认值**。

### 3.2 ARCHIVE_END

```
u16 schema (=1)
u64 record_count      本段 MEASUREMENT 帧数
```

### 3.3 MEASUREMENT（核心）

```
u16 schema (=1)
u16 flags (=0)
u64 seq                批次内记录序号
i64 timestamp_ms       Unix 毫秒
u16 precision_code      精度表编号 (0 = 表外自定义)
decimal precision_quantum   本条记录的权威采样精度 (米)
u8  precision_digits  建议以米显示的小数位数
i32 multiplier_num     倍数分子
i32 multiplier_den     倍数分母 (必须 > 0; 倍数 = num/den)
u8  origin_kind        0=仪器原点 1=自定义原点 2=批次原点
decimal origin_offset  原点偏移 (米); 仪器原点时为 0
str16 origin_label     原点名称, ≤64 字节
decimal reading        读数 (米, 精确十进制)
str16 tag              记录备注, ≤96 字节
```

要点：

1. **精度随记录走**。`precision_quantum` 是每条记录自己的最小分辨量，
   解码结果不依赖帧顺序、不依赖上一条记录、不依赖档案头。这正是防止
   “合并档里后写入的高精度记录被按前一批低精度重新解释”的根本机制。
   即使 `precision_code` 与量子不一致（畸形/跨版本文件），解析器也以
   显式量子为准并原样保留 code。
2. 读数与精度都用整数十进制表示，写→读逐位一致，不经过 `double`。
3. 单条负载编码后 ≤ 223 字节，解析器对 MEASUREMENT 负载要求
   `L ≤ 512` 且 `schema == 1`；否则产出 `bad_record` 诊断。

### 3.4 INSTRUMENT

```
u16 schema             仪器说明 schema (当前写 1; 陌生值如 99 也允许)
u16 kind              说明类别码
str16 instrument_id   ≤64
str16 model            ≤128
u32 description_len
bytes description      不透明说明内容 (UTF-8 文本或厂商二进制块)
```

若读取方不认识该 schema/kind，该帧按原始帧交付；`convert` 一律原样
复制整帧，说明不丢失。未知 `type` 的帧同理。

## 4. 精度表（48 档，code 1–48）

`precision_code` 只是便于报告的标签；真正生效的是 `precision_quantum`。
表由 `src/dmr_codec.c` 的 `dmr_precision_table` 定义，Python 参考实现
`tests/dmr_ref.py::PRECISIONS` 同步维护：

| code | quantum (m) | 名称 | code | quantum (m) | 名称 |
|---:|---|---|---:|---|---|
| 1 | 1×10¹ | 10 m | 25 | 2×10⁻⁵ | 20 µm |
| 2 | 2×10¹ | 20 m | 26 | 5×10⁻⁵ | 50 µm |
| 3 | 5×10¹ | 50 m | 27 | 4×10⁻⁵ | 40 µm |
| 4 | 1 | 1 m | 28 | 25×10⁻⁵ | 0.25 mm |
| 5 | 2 | 2 m | 29 | 1×10⁻⁶ | 1 µm |
| 6 | 5 | 5 m | 30 | 2×10⁻⁶ | 2 µm |
| 7 | 1×10⁻¹ | 0.1 m (1 dm) | 31 | 5×10⁻⁶ | 5 µm |
| 8 | 2×10⁻¹ | 0.2 m | 32 | 4×10⁻⁶ | 4 µm |
| 9 | 5×10⁻¹ | 0.5 m | 33 | 25×10⁻⁶ | 25 µm |
| 10 | 1×10⁻² | 0.01 m (1 cm) | 34 | 1×10⁻⁷ | 0.1 µm |
| 11 | 2×10⁻² | 2 cm | 35 | 2×10⁻⁷ | 0.2 µm |
| 12 | 5×10⁻² | 5 cm | 36 | 5×10⁻⁷ | 0.5 µm |
| 13 | 4×10⁻² | 4 cm | 37 | 4×10⁻⁷ | 0.4 µm |
| 14 | 1×10⁻³ | 1 mm | 38 | 25×10⁻⁷ | 2.5 µm |
| 15 | 2×10⁻³ | 2 mm | 39 | 1×10⁻⁸ | 10 nm |
| 16 | 5×10⁻³ | 5 mm | 40 | 2×10⁻⁸ | 20 nm |
| 17 | 4×10⁻³ | 4 mm | 41 | 5×10⁻⁸ | 50 nm |
| 18 | 25×10⁻³ | 2.5 cm | 42 | 1×10⁻⁹ | 0.1 nm |
| 19 | 1×10⁻⁴ | 0.1 mm | 43 | 2×10⁻⁹ | 0.2 nm |
| 20 | 2×10⁻⁴ | 0.2 mm | 44 | 5×10⁻⁹ | 0.5 nm |
| 21 | 5×10⁻⁴ | 0.5 mm | 45 | 1×10² | 100 m |
| 22 | 4×10⁻⁴ | 0.4 mm | 46 | 2×10² | 200 m |
| 23 | 25×10⁻⁴ | 2.5 mm | 47 | 5×10² | 500 m |
| 24 | 1×10⁻⁵ | 0.01 mm (10 µm) | 48 | 25×10⁻⁹ | 2.5 nm |

表外任意量子用 `code=0` 承载，例如 `3×10⁻⁷ m`。

## 5. 来源与字节范围

每条 RECORD 事件附带 `dmr_provenance_t`（CLI JSON 中同名小写字段）：

- `source`：来源标签（文件路径或调用方给定名）；
- `source_id`：调用方分配的来源编号；
- `segment`：该来源内的档案段号（拼接第二份档后递增）；
- `frame_offset`：帧 magic 在来源字节流中的起始偏移；
- `frame_length`：整帧字节数（=16+L），范围是半开区间
  `[frame_offset, frame_offset+frame_length)`；
- `payload_offset` / `payload_length`：负载区间。

对独立拆分出的分片文件，偏移相对于该分片；对字节拼接的两份档，
偏移相对于拼接流，并用 `segment` + `batch_id` 区分原始批次。

## 6. 畸形流行为与诊断码

读取器是逐帧拉取的状态机，诊断以 `DMR_EV_DIAGNOSTIC` 事件返回
（CLI 输出到 stderr 的 JSON 行），不丢弃此前已交付的记录：

| code | 含义 | 后续行为 |
|---:|---|---|
| 3 `truncated` | magic/帧头/负载/CRC 在 EOF 前读不全（尾部截断、拆在帧中） | 发出诊断后结束该来源 |
| 4 `bad_magic` | 帧边界不是 `DMRB`（分片中段、垃圾前缀） | 扫描下一个 magic，带 `resume_offset` 继续 |
| 5 `bad_frame` | 长度越界等帧头非法 | 扫描下一 magic 重新同步 |
| 6 `crc_mismatch` | CRC 不符（字节翻转/损坏） | 跳到声明的帧尾继续下一帧；坏记录不产出 |
| 7 `bad_record` | CRC 正确但负载 schema/字段非法 | 跳过该帧继续 |

CLI `read`/`inspect`/`convert` 在存在诊断时退出码为 3；致命 I/O/内存
错误返回非 0。空文件是干净 EOF（无记录、无诊断）；只有 `DMRB` 四个
字节会得到一条 `truncated` 诊断。

## 7. 流式与内存

- 解析器通过 `dmr_byte_source_t.read` 拉字节：文件用 `read(2)`
  （管道上有多少返回多少，不凑满缓冲），另提供内存源与任意小块源。
- 内部读缓冲固定 64 KiB；帧负载缓冲按**当前单帧长度**复用增长，
  不缓存整个文件、不缓存记录数组。
- 2 GiB / 27,183,335 帧的固定档实测：首条结果 3 ms（首帧偏移 89），
  FIFO 慢写者只写 139 字节即收到首条；全量扫描 4.9 s、CRC 全过、
  峰值 RSS 1.75 MiB（预算 48 MiB）。
