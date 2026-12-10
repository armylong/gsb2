# PSQ 照片序列格式规范（v1）

PSQ（Photo Sequence）是一个**只追加、自校验、可随机访问**的本地照片序列容器。
本文与 `internal/psq/wire.go`、`scan.go`、`writer.go` 的实现一一对应。

## 1. 顶层布局

```
文件 = Preamble | Block(ShootHeader) | Record*
Record = Block(RecordBegin) [Block(Annotations)] Block(Data)* Block(RecordEnd)
```

- 所有整数小端（little-endian）。
- 一个文件对应一次拍摄（shoot）；拍摄 ID 存放在 ShootHeader。跨拍摄的目录由
  `psq.Collection` 聚合，不要求合并成一个文件。
- 文件只追加。任何记录在 `RecordEnd` 块通过校验前都不算提交，读者看不到它的编号。

## 2. Preamble（固定 12 字节）

| 偏移 | 长度 | 字段 | 值 |
|---:|---:|---|---|
| 0 | 8 | Magic | ASCII `PSQSEQ01`（`50 53 51 53 45 51 30 31`） |
| 8 | 2 | Version | `1`（`FormatVersion`） |
| 10 | 2 | Reserved | `0` |

Magic 不符 → `bad_magic [0,8)`，扫描终止该文件；版本不符 →
`unsupported_version [8,10)`。

## 3. 块帧（Block framing）

每个块：

| 偏移 | 长度 | 字段 |
|---:|---:|---|
| 0 | 4 | Block Magic：ASCII `PSB1`（`50 53 42 31`），用于失步后重同步 |
| 4 | 2 | Type（见下表） |
| 6 | 2 | Flags（保留，写 0） |
| 8 | 4 | Payload 长度 N（uint32） |
| 12 | N | Payload |
| 12+N | 4 | CRC-32/IEEE，覆盖 `Type..Payload`（即块头 12 字节 + Payload） |

块头固定 12 字节，CRC 尾 4 字节。扫描器对每个块先校验 CRC；CRC 失败产生
`checksum_mismatch [blockStart,blockEnd)` 并把所在记录标记为损坏，后续块继续解析。

长度上限（防止伪造长度触发巨量分配）：

- `BlockData`：N ≤ `1 MiB`（`MaxDataChunk = 1<<20`）。照片字节被切成 1 MiB 块，
  因此所有读写缓冲都有固定上界。
- 其他块：N ≤ `16 MiB`（`MaxMetaPayload = 1<<24`）；超限 → `block_too_large`。

### 块类型

| Type | 名称 | Payload |
|---:|---|---|
| `0x0001` | ShootHeader | Header TLV |
| `0x0002` | Annotations | KV 序列 |
| `0x0010` | RecordBegin | RecordBegin TLV |
| `0x0020` | Data | 原始照片字节的一个分片（纯字节，无前缀） |
| `0x0011` | RecordEnd | RecordEnd TLV（提交标记） |
| 其他 | 未知块 | CRC 有效则跳过并报 `unknown_block_type`（前向兼容） |

## 4. TLV 编码

TLV 字段：`Tag u16 | Length u32 | Value[Length]`。

### ShootHeader（`BlockShootHeader`）

| Tag | 含义 |
|---:|---|
| 1 | Shoot ID（UTF-8 字符串，必填） |
| 2 | 创建时间，Unix 纳秒 int64（UTC；确定性生成时使用固定值） |
| 3 | 拍摄说明 Note（UTF-8） |
| 4 | Options（uint32） |

### RecordBegin（`BlockRecordBegin`）

| Tag | 含义 |
|---:|---|
| 1 | **Seq**：拍摄内序号，uint64，从 1 开始，显式且不可变 |
| 2 | PhotoID：稳定照片身份（设备文件名主干/清单 ID/内容 ID） |
| 3 | ContentType：MIME（如 `image/jpeg`；未知用 `application/octet-stream`） |
| 4 | RecordFlags（uint32，保留） |

### RecordEnd（`BlockRecordEnd`）

| Tag | 含义 |
|---:|---|
| 1 | PayloadSize：全部 Data 字节之和（uint64） |
| 2 | PayloadSHA256：全部 Data 拼接后的 SHA-256（32 字节） |
| 3 | ChunkCount：Data 块数量（uint32） |

扫描/导出时会重新计数、重新计算 SHA-256 并与 RecordEnd 比对；不一致分别报
`record_size_mismatch` / `record_hash_mismatch`，该记录不进入索引。

## 5. 注解 KV（`BlockAnnotations`）

Payload 是重复的条目序列，每条：

```
KeyLen u16 | Key UTF-8 | ValueLen u32 | Value UTF-8
```

注解键是开放集合。实现维护一个“已知摄影元数据键”集合（`caption, title, note,
description, taken_at, camera, lens, aperture, exposure, iso, focal_length, location,
operator, shoot_id`）；**不在集合内的键（例如 `实验条件`、`x-future-tag`）一律原样
保存**，并在记录的 `unknown_annotations` 中返回，同时产生 `unknown_annotation`
info 诊断。未知注解永远不会使记录失效。

## 6. 可见性、编号与顺序

- 扫描器是单遍状态机：`RecordBegin → (Annotations) → Data* → RecordEnd`。
- 只有收到 CRC 全部正确、尺寸/分块数/SHA-256 全部吻合的 `RecordEnd`，记录才加入
  `ScanResult.Records` 并建立索引。
- 尾部半张（EOF 落在块头/payload/CRC 中，或 Begin 后没有 End）→
  `truncated_record`，范围为 `[RecordBegin 起点, 当前已读偏移)`，诊断携带
  ShootID/Seq/PhotoID。
- 上一条记录未 End 就遇到下一条 Begin：上一条按半张记录诊断，新记录正常解析
  （这保证“后续无效记录”不会拖垮相邻完整照片）。
- 浏览/导出顺序固定为 `(Seq 升序, StartOffset 升序)`；序号允许有空洞（设备尚未补齐
  的编号），但已存在记录的 Seq 永不改变。
- 导出文件名确定性生成：`%06d-<safe(PhotoID)><ext>`，扩展名由 ContentType 映射；
  同一次导出还写 `export-manifest.json`（含 seq/file/size/sha256，无时间戳）。

## 7. 去重语义（摄入层）

`Store.Add` 在追加前依次检查：

1. `PhotoID` 已存在：Seq 与内容哈希一致 → `duplicate(photo_id)`；身份相同但字节不同
   → `ErrConflict`（调用方记为单条失败，批次继续）。
2. `Seq` 已存在：同上，原因 `seq`。
3. Payload SHA-256 已存在（即使 PhotoID/Seq 不同）→ `duplicate(content)`。

重发**不产生新编号、不追加字节、不改变旧记录**。直接扫描一个含重复记录的旧文件时，
扫描器把两条都列出并给第二条加 `duplicate_record` warning（带两条的字节范围）。

## 8. 诊断与多文件处理

诊断结构（JSON 字段同名）：

```json
{
  "code": "truncated_record",
  "severity": "error|warning|info",
  "file": "/path/to/02-half.psq",
  "shoot_id": "SHOOT-HALF",
  "record_seq": 3,
  "photo_id": "HALF-0003",
  "offset_start": 4602,
  "offset_end": 17032,
  "message": "..."
}
```

- `ScanDirectory(dir)` 处理目录下排序后的 `*.psq`；`ScanPaths(paths)` 处理显式列表。
  单文件打不开（`input_unreadable`）或内容损坏都只进入报告，循环继续。
- `psq scan` 对任何 error 级诊断返回退出码 2，但报告包含全部文件结果。
- 帧失步（块魔数错误/长度荒谬）时，扫描器会在后续字节中搜索 `PSB1` 候选并校验
  头边界与 CRC，找到则发 `resynced` info 并继续；找不到则结束该文件。

## 9. 内存与大文件

- 扫描/导出/预览只持有：固定 12 字节块头、一块 ≤1 MiB 的 payload 复用缓冲、
  元数据 TLV 与每条记录的紧凑索引（Seq/ID/偏移/哈希，不含照片字节）。
- 预览中间 N 张：先从索引按 Seq 排序取中央 N 个，再对每个记录用
  `io.NewSectionReader(file, StartOffset, EndOffset-Length)` 定位，以 1 MiB 缓冲
  流式抽取到输出并校验。任意时刻在途照片字节最多一个数据块。
- 3 GiB 以上拍摄的实测 RSS 证据见 `docs/VERIFICATION.md` 与
  `TestLongShootPreviewMemoryBudget`（96 MiB 上限的自动化回归）。

## 10. 可重现长拍摄输入

`cmd/genlong` 生成一个输入目录：

```
<out>/
  manifest.json            # shoot_id/created_at/seed/photo_size/photos[]{seq,file,sha256,annotations}
  photos/00001.photo ...   # 每张恰好 PhotoSize 字节的确定性 payload
```

每张 payload：`"PSPHOTO1"`（8B）+ seed u64 + seq u64 + 由 `(seed,seq)` 播种的
xorshift64* 64 KiB 图案循环填充。相同参数（含固定 `--created-at`）产出逐字节相同的
文件与 manifest；`internal/genlong/gen_test.go` 对此有断言。默认参数
`--count 25 --photo-size 128MiB` → 总 3,355,443,200 字节（3.125 GiB）。
