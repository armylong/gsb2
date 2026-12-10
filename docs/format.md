# rpack 包格式 v1 规范

rpack 把“逻辑目录”和“物理内容”分成两层：

- **逻辑层（Catalog / 索引）**：报告（稳定 id + 可改名称）→ 版本（id）→ 附件记录
  （附件名、可选说明原始字节与编码标签、不透明扩展块、Blob 引用）。
- **物理层（Blob 区）**：每个不同内容按 SHA-256 内容寻址只存一个帧，帧自带
  SHA-256 与 CRC32。多条逻辑记录可以引用同一个 Blob。

关键不变量：**逻辑身份（报告/版本/附件名/说明）不参与内容去重键**。因此同内容、
同名、空内容都不会让不同版本的导出串字节；重写包只重排/重算索引与偏移，
逻辑记录到 Blob 的引用关系保持。

所有整数小端；字符串/字节串统一为 `u32 长度 + 原始字节`（长度不含自身），
说明字段允许任意字节（包括非法 UTF-8）。

## 文件整体布局

```
偏移 0
┌──────────────────────────────────────────────┐
│ 文件头 FileHeader，固定 64 字节               │
├──────────────────────────────────────────────┤
│ Blob 区：若干 BlobFrame，顺序紧邻             │
├──────────────────────────────────────────────┤
│ 索引区 Catalog（长度 = header.indexLength）    │
└──────────────────────────────────────────────┘
```

索引位于包尾，其绝对偏移、长度、CRC32 写在文件头。写入时先写占位文件头，
写完索引后回到偏移 0 补写最终文件头；全程写同目录临时文件，成功后
`rename(2)` 原子替换目标，读者永远看不到半成品包。

## 文件头（64 字节）

| 偏移 | 长度 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | 8 | magic | 固定 ASCII `RPAKPAC1` |
| 8 | 4 | version | `u32`，当前 `1` |
| 12 | 4 | headerSize | `u32`，固定 `64` |
| 16 | 8 | indexOffset | 索引区起始绝对偏移 |
| 24 | 8 | indexLength | 索引区字节数（上限 256 MiB） |
| 32 | 4 | indexCrc32 | 索引区全部字节的 CRC32（IEEE 802.3） |
| 36 | 4 | flags | 保留，当前 0 |
| 40 | 24 | reserved | 零填充 |

读取顺序的失败码：不足 64 字节 → `header_truncated`；魔数错 → `bad_magic`；
版本/头长不支持 → `unsupported_version`；`indexOffset+indexLength` 越出文件 →
`index_truncated`；索引 CRC 不符 → `index_crc`；索引结构越界/标记错 →
`index_corrupt`（或 `unsupported_version`）。

## Blob 帧

```
偏移（相对帧首）
0   char[4]  magic = "BLB1"
4   u32      headerSize = 56
8   uint8[32] sha256        内容的 SHA-256（也是去重身份）
40  u64      contentLength
48  u32      contentCrc32   内容的 CRC32
52  u32      flags = 0
56  uint8[contentLength]  content（原始附件字节，空附件长度为 0）
56+contentLength  u32      frameHeaderCrc32 = CRC32(前 56 字节帧头)
```

帧总长度 = `56 + contentLength + 4`。索引的 Blob 表记录每帧的
`frameOffset` 与上述哈希/长度/CRC，读取时以索引为准定位并逐项复核：

- 帧魔数/头长/帧头与索引不一致、帧头 CRC 错 → `blob_frame`；
- 帧范围越界或内容读取提前结束 → `blob_truncated`；
- 内容 SHA-256 不符 → `blob_hash`；内容 CRC32 不符 → `blob_crc`。

校验是**逐 Blob 独立**的：`verify` 对每个 Blob 捕获错误并继续，
一个 Blob 损坏不会中断其余 Blob 的校验，也不会影响不引用它的报告。

## 索引（Catalog）编码

```
char[4]  catalogMagic = "CAT1"
u32      catalogVersion = 1
u32      blobCount
BlobEntry[blobCount]:
    uint8[32] sha256
    u64       contentLength
    u64       frameOffset        # 该 Blob 帧在文件中的起始偏移
    u32       contentCrc32
u32      reportCount
Report[reportCount]:
    lstr reportId                 # 稳定 id
    lstr reportName               # 可改名的展示名
    u32  reportFlags = 0
    u32  versionCount
    Version[versionCount]:
        lstr versionId
        u32  versionFlags = 0
        u32  attachmentCount
        Attachment[attachmentCount]:
            lstr name             # 附件名（UTF-8 或任意显示字节）
            u8   descriptionEncoding   # 0=UTF-8; 1=旧版编码(如 GBK, 原样保留); 255=不透明
            lstr description      # 可选说明原始字节；空串表示无说明
            u32  blobRef         # Blob 表下标
            u32  attachmentFlags = 0
            lstr extra            # 无法识别的扩展 TLV/旧字段原始块，重写时原样写回
char[4]  catalogEnd = "END1"
```

`lstr` = `u32 LE 字节长度 + 原始字节`。解析器要求：所有读取都在索引载荷边界内
（否则 `index_corrupt`）、`blobRef < blobCount`、结尾恰好是 `END1` 且载荷
无多余字节。

## 改名与多轮读写的字节一致性

`rpack rename`（以及库的 `rewriteInPlace`）走 `rewritePackage`：

1. 打开旧包并完整解析索引（索引坏则明确失败，不动旧包）；
2. 在 Catalog 副本上修改报告名（或任意目录字段）；
3. 新建临时包，文件头占位后，按 Blob 表顺序把每个**完整帧逐字节拷贝**过去，
   记录新偏移（帧顺序不变时偏移是确定性的）；
4. 用新偏移重新序列化索引，写 CRC，补文件头，fsync，原子替换。

因此说明字节、编码标签、`extra` 扩展块、Blob 内容帧都不经过重新解释或转码；
恒等重写产出与原包逐字节相同的文件。配合“逻辑记录→blobRef”的稳定映射，
任意次读写/改名后每条逻辑附件导出的字节仍等于其原始内容。

## 内存与 IO 边界

- 索引一次性读入并解析为紧凑结构（2 GiB / 3.2 万条记录规模下约数 MiB）；
- Blob 内容以 1 MiB 块流式读取、哈希、写出，调用方的 sink 不累积整个附件；
- 导出先写 `*.part`，校验通过后原子 rename 为目标文件；损坏附件的半成品会被
  删除并在 `_version.json` / `--json` 结果中标记失败；
- 实测门禁见 `records/acceptance-report.md`（2 GiB 参考数据、峰值 RSS ≤ 96 MiB、
  包体积 ≤ 逻辑总量 40%）。

## 对抗性输入

`tests/test_main.cpp` 覆盖：已知 SHA-256/CRC32 向量；空内容与空目录；
0/32/63/64/… 等十余种截断长度；魔数/版本/索引区翻转；200 次确定性随机
变异（翻转 1–3 字节或随机截断）下 `open`/`verify` 不得崩溃或抛出非
`RpackError` 异常；同一套用例在 ASan+UBSan 下通过。
