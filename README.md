# SIF —— 无损位图 / 多通道科学栅格图像二进制编解码器

一个**纯 C++17 标准库**实现、面向**不可信输入**的无损图像格式编解码器，无任何外部
图像编解码库依赖。核心目标：在保证编解码正确性与速度的同时，经得起任意畸形文件轰炸——
所有外部字节都按不可信数据处理，配合地址/未定义行为检测器做到零内存错误、零崩溃。

## 1. 特性总览

| 能力 | 说明 |
| --- | --- |
| 颜色类型 | 灰度（1..16 通道科学栅格）、真彩色 RGB、调色板索引 |
| 色深 | 每采样 1 / 2 / 4 / 8 / 16 位；亚字节高位在前打包 |
| 行预测滤波 | `None` / `Sub` / `Up` / `Paeth` 四种字节域无损可逆滤波，支持逐行自适应选择 |
| 压缩 | 原始存储 或 包式游程编码（RLE），严格按扫描行定界 |
| 分块校验 | 每个分块独立 CRC32（IEEE 802.3，与 PNG 相同），逐块验证 |
| 元信息 | `META` 键值扩展块 + `EXTC` 可递归嵌套容器 |
| 安全 | 全读取边界检查、整数溢出检查、像素/字节/分块/嵌套/时间五类熔断 |
| 加速 | CRC32 自动使用 ARMv8 / x86 SSE4.2 硬件指令，运行时检测、软件回退、结果逐位等价 |

## 2. 文件格式

```
+---------+   魔数 9 字节: 'S','I','F','I','M','G','0','1','\n'
|  Magic  |
+---------+
| Chunk * |   若干类型化分块，最后以 IEND 结束
+---------+
```

每个分块：

```
u32 BE length | 4 字节类型(FOURCC) | length 字节载荷 | u32 BE CRC32
```

CRC32 覆盖**类型字节 + 载荷**（不含 length 字段本身）。分块首字母大写为关键分块，
小写为辅助分块；遇到未知关键分块报错，未知辅助分块在通过 CRC 校验后安全跳过。

### 分块类型

| 类型 | 关键 | 载荷 |
| --- | --- | --- |
| `IHDR` | 是 | 16 字节：u32 宽、u32 高、u8 色深、u8 通道、u8 颜色类型、u8 压缩、u8 滤波、u8 保留(=0)、u16 每块行数 |
| `PLTE` | 是（调色板图） | u32 条目数、u8 每条目字节(3/4)、u8 保留、紧凑调色板字节 |
| `META` | 否 | u16 键长、u32 值长、键字节、值字节（值可为二进制、可空） |
| `EXTC` | 否 | u32 内部长度 + 一串完整子分块（可再含 EXTC，递归嵌套） |
| `IDAT` | 是 | 像素数据块，见下 |
| `IEND` | 是 | 空载荷，必须为最后一个分块 |

### IDAT 像素块

每个 `IDAT` 承载若干完整扫描行，载荷为：

```
u32 LE rowsInBlock
对每行:
  u8 filterType          (0..3，未知值即 BadFilterType)
  u32 LE payloadLen
  payloadLen 字节:
    - 压缩=None: 恰好一行滤波后字节
    - 压缩=RLE : 该行的 RLE 包流
```

RLE 包（控制字节 `c`）：

- `c < 128`：字面包，随后 `c+1` 个原始字节；
- `c > 128`：重复包，随后 1 字节，复制 `257-c` 次（1..128）；
- `c == 128`：保留，出现即报错。

RLE 解码以**固定行缓冲**为界：输出超出行末 → `RleOverrun`；行未填满数据耗尽 →
`RleUnderrun`。任何包都不可能写出扫描行边界。

## 3. 解码器安全防线

所有畸形输入都通过 `Status` 错误码返回，不抛异常逃逸、不崩溃、不挂死。

1. **整数溢出**：`width*height`、`stride*height`、所有长度加法均经编译器内建
   溢出检查（`__builtin_mul_overflow` 等，含可移植回退）。
2. **边界读取**：`Reader` 游标每个整数/字节读取都校验剩余长度，越界即
   `TruncatedChunk`，不存在裸指针算术越界。
3. **通道/色深/颜色类型**：在 `validateHeader` 集中校验非法组合
   （如 RGB 非 3 通道、通道数 0 或 >16、非法色深等）。
4. **调色板索引**：解码完成后按位深（1/2/4/8/16）逐采样提取索引核对，越界即
   `PaletteIndexOOB`；缺 `PLTE` 直接拒绝。
5. **RLE 定界**：见上，overrun / underrun / 截断分别独立报错。
6. **压缩块截断**：块声明行数与图像高度核对、行载荷长度与行跨距核对、块尾不得有
   多余字节，全部不匹配即 `BlockTruncated`。
7. **五类资源熔断**（`DecodeLimits`，均有保守默认值）：
   - `maxPixels` / `maxDecodedBytes`：**在一次性定长分配前**检查，超阈值零分配拒绝；
   - `maxChunks`：全部分块（含 EXTC 嵌套内部）共享计数预算；
   - `maxExtChunks` / `maxNestingDepth`：扩展块数量与递归深度；
   - `maxMetadataBytes` / `maxPaletteBytes`：元信息与调色板字节预算；
   - `timeBudgetMs`：steady_clock 墙钟预算，逐块/逐行检查，超时返回 `Timeout`。
8. **异常屏障**：`encode`/`decode` 最外层捕获 `bad_alloc` 与所有异常，转换为错误码。

## 4. 目录结构

```
include/sif/sif.hpp     公共 API、数据结构、状态码、熔断阈值
include/sif/crc32.hpp   CRC32 接口（含软件单步，供测试交叉验证）
src/sif.cpp             编解码核心（滤波、RLE、分块状态机、安全检查）
src/crc32.cpp           软件 CRC 表 + ARM/x86 硬件加速 + 运行时检测
tests/test_util.hpp     测试框架、确定性 PRNG、手工分块构造器
tests/test_correctness.cpp  合法图像往返/调色板/元信息/嵌套/CRC/性能
tests/test_fuzz.cpp     定向畸形样本 + 变异模糊器 + 尺寸头轰炸
Makefile                常规与 ASan/UBSan 构建目标
```

## 5. 构建与测试

```bash
make            # 构建两个测试二进制（-O2，开启严格告警）
make test       # 正常图像正确性测试
make fuzz       # 模糊对抗测试，默认 4000 轮
make fuzz ROUNDS=20000

# 题目硬性要求：地址检测 + 未定义行为检测下跑全部测试
make san ROUNDS=12000
```

### 性能（Apple Silicon, `-O2`）

2048×2048 RGB8（12 MiB 像素）完整编码+解码往返约 **28~30 ms**（自适应滤波 + RLE），
逐字节还原。其中：

- CRC32 硬件加速吞吐约 10 GB/s（软件表驱动约 0.5 GB/s）；
- 滤波热循环采用"前导段 + 无分支主循环"；
- 输出缓冲按最坏大小一次性预留，RLE/块缓冲跨扫描行复用，无逐行堆分配。

> ASan/UBSan 构建下因插桩会慢约 6 倍（同图约 170 ms），属检测器开销，非算法性能。

## 6. 公共 API 速览

```cpp
#include "sif/sif.hpp"
sif::Image img;                 // 填 width/height/bitDepth/channels/colorType/pixels...
sif::EncodeOptions opts;        // filter / compression / rowsPerBlock / adaptiveFilter
std::vector<uint8_t> blob;
sif::Result er = sif::encode(img, opts, blob);

sif::Image dec;
sif::DecodeLimits lim;          // 可选，默认即带保守熔断
sif::Result dr = sif::decode(blob, dec, lim);
if (!dr.ok()) { /* dr.status / dr.detail，绝无崩溃 */ }

sif::Image rgb;
sif::expandPalette(dec, rgb);   // 调色板索引图展开为真彩
```

## 7. 模糊测试覆盖

- **定向畸形**：错魔数、错校验和、非法滤波类型、像素流截断（块中截断/缺 IEND/行数
  撒谎）、溢出与超大尺寸头、非法通道/颜色类型/保留字段、调色板索引越界（含 CRC 合法
  的独立用例）与缺 PLTE、RLE overrun/underrun/保留控制字、分块长度撒谎/重复/乱序/
  IEND 尾随、EXTC 深度炸弹与重复 META 轰炸、innerLength 撒谎、收紧熔断。
- **变异模糊**：对合法语料施加翻转/清零/置 FF/截断/插入/删除/重复/长度扰乱/魔数
  破坏/追加垃圾等 10 类算子，并用纯随机字节流（约 70% 带正确魔数以深入解析器）轰炸；
  每个样本同时用宽松与收紧两套熔断各解码一次。
- **不变量**：解码要么成功且几何自洽，要么返回明确错误码；不允许崩溃、挂死或超预算分配。
