# 镶嵌画图案包格式规范（MOSAICPK / MOSAIC-TEXT）

本仓库实现的离线工具 `mosaic` 使用两套互相转换的表示：

- **二进制包 `.mpk`（MOSAICPK，当前版本 2）**：生产/归档用，分帧、分段校验、可流式解析、可在损坏后重新同步。
- **文本方言 `.txt`（MOSAIC-TEXT/1）**：对应题述“生产端一行行彩砖编号”的旧格式，以及后来的局部换色行；也是人工核对与 `export` 的规范输出。

工具只用 Go 标准库；所有多字节整数均为**小端（Little-Endian）**；校验和一律 **CRC-32 IEEE**。

## 1. 设计要点（对应题目五条要求）

1. 一个包 = 包头 + 若干**独立图像帧**；每帧有自己的宽高、底图行、换色记录和 CRC。格编号 `0` 表示透明格，非 0 为彩砖编号（uint32）。
2. 换色是按记录顺序施加的覆盖序列；同一坐标多次覆盖时，**最后一条结构有效且坐标合法的记录**决定终值。换色状态只存在于所属帧内，帧与帧之间不共享任何解析状态。
3. 每个结构段都有独立长度与 CRC：包头、图像头、每一行、每条换色记录、整帧尾。损坏会报出“**第几幅的哪段**”（含错误码与字节偏移）；解析器在坏帧后扫描下一帧魔数并校验其表头 CRC 重新同步，因此其余合法帧照常读取。
4. 尺寸有硬性上限 `1,000,000 × 1,000,000`，单行编码最多 `5×宽+16` 字节。超限声明在分配任何按声明缩放的缓冲区**之前**被拒绝；完整的接近上限数据（百万格长行、百万行高窄图）有测试覆盖。
5. 读写全程按行流式处理，不物化整幅/整包栅格；单行缓冲上限约 5 MiB，换色只保留稀疏的“行→记录”覆盖表。81,000,000 格的包在反复局部取图与完整重写校对中，CLI 子进程实测峰值 RSS ≤ 约 11 MiB（预算 80 MiB）。局部 `extract` 的 raw 输出严格等于 `宽×高×4` 字节，只含请求图面。

## 2. 二进制包布局

### 2.1 包头（固定 32 字节，偏移 0）

| 偏移 | 长度 | 字段 | 说明 |
|---:|---:|---|---|
| 0 | 8 | magic | ASCII `MOSAICPK` |
| 8 | 2 | version | `1`=旧二进制（帧无换色段）；`2`=当前（帧可带换色段）。读取器接受 1 和 2，写出恒为 2 |
| 10 | 2 | flags | 保留，写 0 |
| 12 | 4 | header_size | 固定 `32` |
| 16 | 4 | writer_version | 表头布局版本，当前 `1` |
| 20 | 4 | reserved | 0 |
| 24 | 4 | header_crc32 | 对字节 `[0,24)` 的 CRC-32 IEEE |
| 28 | 4 | reserved | 0 |

包头之后是 0..N 个图像帧，首尾相接直到 EOF。

### 2.2 图像帧头（固定 56 字节）

| 偏移 | 长度 | 字段 | 说明 |
|---:|---:|---|---|
| 0 | 4 | sync | ASCII `MSIG`，帧同步魔数，也是坏帧后重同步的扫描标记 |
| 4 | 4 | header_size | 固定 `56` |
| 8 | 2 | header_version | `1` |
| 10 | 2 | frame_flags | 保留，0 |
| 12 | 4 | width | 列数，`1..1,000,000` |
| 16 | 4 | height | 行数，`1..1,000,000` |
| 20 | 1 | cell_encoding | `0` = 无符号 LEB128（uvarint32） |
| 21 | 1 | patch_layout | `0`=无换色段（v1 式帧）；`1`=行后接换色记录段（见 2.4） |
| 22 | 2 | reserved | 0 |
| 24 | 4 | reserved | 0 |
| 28 | 8 | reserved | 0 |
| 36 | 4 | declared_rows | 必须等于 height（自报行数一致性检查） |
| 40 | 12 | reserved | 0 |
| 52 | 4 | header_crc32 | 对字节 `[0,52)` 的 CRC-32 IEEE |

帧头 CRC 失败时无法信任尺寸，诊断段为 `image-header`，错误码 `header-crc`。

### 2.3 底图行段

帧头之后恰好有 `height` 个**行块**，每行独立成块：

```
u32 row_payload_len L      # 本行格子编码字节数，1 <= L <= MaxRowBytes
byte[L] payload            # 恰好 width 个 uvarint 彩砖编号，顺序为从左到右
u32 row_crc32              # CRC-32 IEEE( u32LE(L) || payload )
```

读取器把 payload 解码出**恰好 width 个**编号，并且要求 payload 被精确消费：

- uvarint 中途结束/续字节非法 → `base-row:<n>` / `bad-encoding`；
- 解出的格子数与 width 矛盾或有剩余字节 → `base-row:<n>` / `size-mismatch`；
- 行 CRC 不符 → `base-row:<n>` / `row-crc`；
- `L` 超过上限 → `base-row:<n>` / `declared-limit`，且不按 L 分配缓冲。

### 2.4 局部换色段（仅 `patch_layout=1`）

所有行块之后是若干换色记录，每条记录自描述并自带 CRC：

```
u32 rec_len R              # 载荷字节数，9 <= R <= 64
byte[R] payload:
    u32 x                  # 0-based 列
    u32 y                  # 0-based 行
    uvarint color          # 目标彩砖编号（0 表示改成透明）
u32 rec_crc32               # CRC-32 IEEE( u32LE(R) || payload )
... 重复 ...
u32 0                       # 段结束标记（terminator）
```

记录数上限 `MaxPatchRecords = 2,000,000`（流式计数，不按声明预分配）。

语义规则：

- 记录按出现顺序施加；同一 `(x,y)` 多次覆盖时，后一条覆盖前一条，回读终值 = **最后一条合法记录**。
- 坐标超出 `width/height` 的记录结构仍合法（CRC 可过），但属于**无效变化**：扫描产生 `warning`（段 `patch-record:<k>`），施加时跳过；其后的合法记录照常生效。
- 记录长度/CRC/编码损坏 → `patch-record:<k>` / `patch-record-crc`、`bad-patch` 或 `bad-encoding`，该帧判坏并触发重同步。

### 2.5 帧尾

```
u32 frame_crc32             # CRC-32 IEEE( 从帧 sync 到换色段结束标记/最后行块 的全部字节 )
```

帧尾 CRC 是整帧的最终闸门（`frame-trailer` / `frame-crc`）。行/记录级 CRC 通常已把损坏定位到具体段；帧 CRC 用于捕获其余位置的位损坏。

### 2.6 损坏恢复与诊断模型

`ScanPath` 顺序走包，维护 1-based 图像序号：

1. 包头损坏/魔数错/版本不支持/包头截断 → 包级错误（`image=0, segment=package-header`），无法继续。
2. 某帧头或帧体出错 → 在报告中记录 `FrameIndex{Ordinal, Offset, Err}`，随后从当前流位置做**滑动魔数扫描**，对候选 `MSIG` 读取并校验 56 字节帧头（长度、版本、上限、表头 CRC）；通过即把它作为下一幅继续解析。候选表头 CRC 不过则视为噪声/坏头继续扫描。
   - 若在**已知帧边界**（包头之后或上一帧完整帧尾之后）读到的 4 字节不是 `MSIG`，说明该物理槽位的同步魔数损坏/缺失：先按当前序号记一条 `bad-magic / image-header` 损坏帧（占用一个真实幅号），再重同步到下一有效帧；重同步到的帧使用连续的下一幅号。因此翻转第 2 幅魔数不会把物理第 3 幅误编号为第 2 幅，`extract -i 2` 会得到定位诊断，`-i 3` 仍取到正确的第 3 幅。
   - 帧体解析中途失败时流位于坏帧内部，此时只做魔数扫描恢复，不再虚构新槽位（坏帧本身已按其有效帧头的幅号记录）。
3. 截断发生在文件末尾时，已成功的前序帧全部保留；截断帧给出所在幅与段（如 `第2幅 [base-row:6] ... truncated @byte=1010`）。
4. 每次调用都是全新的解析器与缓冲，无包级/全局可变状态；同一进程连续处理多个包互不影响（`mosaic batch` 与测试 `TestPackageIndependenceAcrossFiles` 验证）。

结构化错误 `mosaic.Error` 字段：`Code`（稳定机器码）、`Image`（1-based 幅号，0=包级）、`Segment`（`package-header` / `image-header` / `base-row:<n>` / `patch-record:<n>` / `frame-trailer` 等）、`Offset`（绝对字节偏移，未知为 -1）、`Message`、`Err`。CLI 以中文打印并以退出码 3 表示包内容问题。

## 3. 文本方言（MOSAIC-TEXT/1 与旧生产写法）

UTF-8 文本，LF 换行；`#` 之后为注释；空行忽略。

### 3.1 图像头（必须出现，用于分幅）

规范形式：

```
@image index=1 width=6 height=4
```

兼容旧写法与别名（大小写不敏感，中文关键字也接受）：

- `@image 6 4`（前两个裸数字依次为宽、高；裸名称 token 可夹杂）
- `IMAGE 6 4`、`PATTERN 4 2`、`@img ...`、`@图案 6 4`、`图案 6 4`
- 键值：`width=`/`w=`/`宽=`，`height=`/`h=`/`高=`；`index/id/no/序号` 与 `name/名称` 忽略（幅序按文档顺序）。

### 3.2 编号行

图像头之后、下一个图像头之前的每一行（非关键字行）都是一行彩砖编号，空格分隔，**token 数必须恰好等于宽度**；十进制 uint32；`0` 为透明，`. ` / `T` / `透明` 也接受为 0。行号用于错误定位（`text-row:<行号>`）。单行上限 64 MiB。

### 3.3 换色行（后来版本）

位置形式：

```
@patch 2 1 3            # x=2 y=1 color=3
PATCH 1 1 8
@换色 0 0 9
```

键值形式（三字段必须齐全）：

```
@patch x=0 y=0 color=7
@recolor x=1 y=1 color=8
```

换色行属于当前图像；同一坐标多次出现按最后一次有效行回读。导入器按行流式读取、把换色记录按出现顺序暂存到该图像，在全部编号行之后写入二进制换色段，因此换色行即使夹在编号行之间或出现在首行之前，也会被规范化为合法包且覆盖顺序不变。单行字段数超过 `MaxDimension+64` 直接按 `declared-limit` 拒绝，避免超长行的分词放大。

### 3.4 规范导出

`mosaic export --mode final` 输出每个图像“施加全部换色后的终格”纯编号行；`--mode source` 输出原始底图行 + 顺序 `@patch` 行，可无损回导。导出文件第一行为 `# MOSAIC-TEXT/1 canonical export`。

## 4. 命令行契约

| 命令 | 作用 | 关键输出/退出码 |
|---|---|---|
| `mosaic list -f P [--json] [--strict]` | 枚举所有帧与诊断 | 人类报告或 JSON；`--strict` 时存在坏帧退出 3 |
| `mosaic extract -f P -i N [-x0 X -y0 Y -w W -h H] [-o O] [--format txt\|raw]` | 取第 N 幅/区域 | 数据写 stdout 或 `-o`；raw 大小 = W·H·4；失败退出 3 且删除半成品输出 |
| `mosaic verify -f P [--rewrite Q] [--json]` | 全量 CRC 校验 + 每幅终格 SHA-256；可选流式规范重写并回读比对 | 全部一致退出 0，否则 3 |
| `mosaic import -i T -o P` | 文本方言 → 二进制 v2 | 确定性输出 |
| `mosaic export -f P [-o T] [--mode final\|source]` | 二进制 → 规范文本 | 含坏帧时导出好帧并以 3 退出 |
| `mosaic gen -o P --spec 'WxH[:seed=N][:patches=K],...'` | 确定性合成包 | 供边界/内存验收 |
| `mosaic fixture --out D` | 生成示例与 10 个损坏样本 | 确定性 |
| `mosaic batch -d D` | 单进程逐个检查目录内 `*.mpk` | 坏包不影响后续；有坏包退出 3 |

退出码约定：`0` 成功；`1` 参数/用法错误；`3` 包损坏、定位失败或校对不一致。

## 5. 内存与流式实现约束

- 写：`PackageWriter/FrameWriter` 每次只编码一行到复用的 scratch；不缓存整包。
- 读：`bufio.Reader` 64 KiB；行 payload 读入复用缓冲（≤约 5 MiB）；格子解码进复用 `[]uint32`（≤ 4 MiB）。
- 区域提取：先扫描建帧索引并只保留目标幅换色，再用 `io.SectionReader` 定位目标帧做第二遍流式行解析；只对请求行解码输出。
- 完整校对/重写：每帧两遍（第一遍收集稀疏换色并按行分组，第二遍施加换色、算 SHA-256、同步写重写包），随后对重写包再做指纹比对。
- 不使用时间戳、随机数或 map 迭代顺序参与输出，因此同输入重复生成逐字节相同。
