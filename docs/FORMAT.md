# TileStore 本地瓦片文件格式（GTIL v2）

所有整数均为**小端序**。文件由 64 字节文件头和一串自描述 **chunk（块）** 组成。
chunk 之间无填充、顺序排列；每个 chunk 自带类型、长度与 CRC32，读取方可以
跳过任何不认识的 chunk——这是新旧版本互操作的基础。

## 1. 设计目标与事故对策

历史事故：文件尾部（高层目录）损坏一层后，低层图被当成高层结果发出。本格式的对策：

1. 每个瓦片 chunk 的载荷内嵌 `(level, x, y)`，读取时必须与目录项坐标**逐字段比对**，
   不一致即按损坏报告，绝不返回坐标不符的像素。
2. 层级目录 chunk 内嵌 `level`，根目录再校验一次层级归属。
3. 每个 chunk 有独立 CRC32；目录项另有逐项 CRC。某一层损坏只影响该层，
   其余层、其余瓦片照常读取。
4. 根目录在文件尾双写（主副本 + 备份副本），两者皆失时还有全文件扫描 salvage。

## 2. 文件头（64 字节，偏移 0）

| 偏移 | 长度 | 字段 | 说明 |
|---|---|---|---|
| 0 | 4 | magic | `0x4C495447`，字节序即 `G T I L` |
| 4 | 2 | versionMajor | 当前 2 |
| 6 | 2 | versionMinor | 当前 0 |
| 8 | 2 | headerSize | 固定 64 |
| 10 | 2 | flags | 保留，0 |
| 12 | 8 | rootOffset | 主根目录 chunk 在文件中的偏移 |
| 20 | 8 | rootLength | 主根目录 chunk 总长度（含信封） |
| 28 | 4 | rootCrc | 主根目录载荷 CRC32 |
| 32 | 28 | reserved | 保留，必须为 0 |
| 60 | 4 | headerCrc | 前 60 字节的 CRC32 |

主版本号递增表示不兼容变更；次版本号递增只允许**追加式**变更（根目录/已知 chunk
载荷尾部追加字段），旧读取方按已知长度解析前缀并忽略尾部剩余字节。

## 3. chunk 信封（24 字节）

| 偏移 | 长度 | 字段 |
|---|---|---|
| 0 | 4 | sync，`0x54534947`（字节序 `G I S T`） |
| 4 | 4 | type（见下） |
| 8 | 4 | flags，保留 |
| 12 | 8 | length（载荷字节数，不含信封） |
| 20 | 4 | crc，载荷的 CRC32（IEEE 802.3，与 zlib 相同） |

sync 的存在让全文件 salvage 扫描可以快速定位 chunk 起点。

### chunk 类型

| type | 名称 | 载荷内容 |
|---|---|---|
| 1 | TILE | 单个瓦片 |
| 2 | LEVEL_INDEX | 某一层的瓦片目录 |
| 3 | METADATA | 命名说明（键值） |
| 4 | ROOT | 根目录 |
| ≥5 | 保留给未来版本 | 旧版不解析，按信封跳过并原样保留 |

### 3.1 TILE 载荷

固定 28 字节头 + 像素字节：

| 偏移 | 长度 | 字段 |
|---|---|---|
| 0 | 4 | level |
| 4 | 4 | x |
| 8 | 4 | y |
| 12 | 4 | pixelFormat（1=RGBA8, 2=GRAY8, 其余保留） |
| 16 | 4 | width（像素列数） |
| 20 | 4 | height（像素行数） |
| 24 | 4 | reserved，0 |
| 28 | N | 像素原始字节，按 pixelFormat 解释；库按不透明字节处理 |

### 3.2 LEVEL_INDEX 载荷

| 偏移 | 长度 | 字段 |
|---|---|---|
| 0 | 4 | level（本目录所属层级） |
| 4 | 4 | width（该层 x 方向格网数） |
| 8 | 4 | height（该层 y 方向格网数） |
| 12 | 4 | pixelFormat（层级默认像素格式） |
| 16 | 4 | entryCount |
| 20 | … | entryCount 个目录项，每项 36 字节，按 (x, y) 升序排列 |

目录项（36 字节）：

| 偏移 | 长度 | 字段 |
|---|---|---|
| 0 | 4 | x |
| 4 | 4 | y |
| 8 | 8 | offset（TILE chunk 的文件偏移） |
| 16 | 8 | length（TILE chunk 总长度，含信封） |
| 24 | 4 | dataCrc（TILE 载荷 CRC 的副本） |
| 28 | 4 | entryCrc（前 28 字节的 CRC32） |

格网中没有目录项的格子即“缺块”。逐项 entryCrc 使目录 chunk 局部损坏时，
坏项可按坐标隔离，好项继续可用；整个 chunk 的信封 CRC 作为快速校验路径。

### 3.3 METADATA 载荷

`u32 nameLen` + UTF-8 名称 + `u32 valueLen` + 不透明值字节。名称唯一。
未来版本若引入新的说明块类型（type ≥ 5），旧版不解析其内容，但通过根目录
登记的 `(type, offset, length, crc)` 可在转存时逐字节保留。

### 3.4 ROOT 载荷

按顺序排列（均为小端定宽字段，无结构体内存布局依赖）：

1. `u32 formatVersion`、`u32 flags`
2. `u32 levelCount`，每项 24 字节：`u32 level, u64 offset, u64 length, u32 crc`
   指向各 LEVEL_INDEX chunk
3. `u32 metadataCount`，每项 20 字节：`u64 offset, u64 length, u32 crc`
4. `u32 unknownCount`，每项 24 字节：`u64 offset, u64 length, u32 crc, u32 type`
   登记所有非已知类型 chunk，供原样转存
5. `u64 rootCopyOffset`（备份根目录偏移，0 表示无）
6. `u64 dataRegionEnd`（瓦片数据区结束偏移）

ROOT 在文件尾写两份（备份在前、主副本在最后），文件头指向主副本。
ROOT 载荷未来只能追加字段，旧读取方忽略尾部多余字节。

## 4. 文件布局

```
[ 文件头 64B ]
[ TILE chunk ... ]                数据区，写入顺序即瓦片到达顺序
[ LEVEL_INDEX chunk ... ]         每个层级一个，finalize 时生成
[ METADATA chunk ... ]
[ 未知类型 chunk ... ]
[ ROOT 备份 ][ ROOT 主副本 ]       文件尾
```

## 5. 读取与容错规则

1. 校验文件头 magic 与 headerCrc；再读主 ROOT 并校验。主 ROOT 失效则找备份 ROOT；
   都失效则从偏移 64 起做全文件 salvage 扫描（按 sync 定位、CRC 确认），
   重建层级表并标记 `salvaged`。
2. 层级目录在首次访问该层时才读入内存（惰性），按 (x,y) 二分查找。
3. 读瓦片：目录项不存在 → `NotFound`（缺块，属正常结果）；存在则 pread 对应 chunk，
   依次校验信封 CRC、dataCrc、chunk 类型、内嵌 `(level,x,y)` 与目录项一致。
4. 任何单项失败都返回带 `(level,x,y)` 坐标的错误，且不影响其他瓦片/层级的读取。
5. 整层读取走流式回调，每次只复用一块瓦片缓冲，不累积整层像素。

## 6. 转存（旧版重写新版文件）规则

- 已知 TILE / LEVEL_INDEX / METADATA chunk 按语义重建（瓦片信封可逐字节搬运）。
- 根目录 unknown 列表中的 chunk 与未来类型 METADATA 类块**原样写入**新文件，
  类型号与载荷字节保持不变。
- 因此旧版工具转存新版文件时，它不认识的说明不会丢失。
