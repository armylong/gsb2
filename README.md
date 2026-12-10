# TileStore — 地质切片本地瓦片文件读写器（C++17）

单文件、多层级、带容错与新旧版本互操作的瓦片容器（磁盘格式名 **GTIL**）。
仅依赖 POSIX 与 C++ 标准库，无第三方依赖。

- 格式规范：[`docs/FORMAT.md`](docs/FORMAT.md)
- 公开 API：[`include/tilestore/tilestore.h`](include/tilestore/tilestore.h)

## 构建

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build            # 单元测试 + 50 万瓦片验收
```

产物：

| 目标 | 说明 |
|---|---|
| `libtilestore_lib.a` | 读写器静态库 |
| `tilestore` | CLI：`info` / `verify` / `get` |
| `tilestore_tests` | 26 个单元/容错测试 |
| `tilestore_bench` | 50 万瓦片规模与内存验收 |

## 快速上手

```cpp
#include "tilestore/tilestore.h"
using namespace tilestore;

// 写
auto w = TileWriter::create("slice.gtil");
w->defineLevel(/*level*/0, /*gridW*/512, /*gridH*/512, PixelFormat::Gray8);
Tile t{ {0, x, y}, PixelFormat::Gray8, 16, 16, pixelBytes };
w->putTile(t);
w->finalize();                       // 生成目录、双根，原子改名

// 读
auto r = TileReader::open("slice.gtil");
auto one = r->readTile(0, x, y);     // 缺块返回 NotFound，损坏返回带坐标的错误
r->forEachLevelTile(0, [](const Tile& t){ /* 流式，一次只驻留一块 */ });

// 旧版转存新版文件：不识别的说明块逐字节保留
resaveFile("new.gtil", "copy.gtil");
```

CLI：

```sh
./tilestore info   slice.gtil
./tilestore verify slice.gtil
./tilestore get    slice.gtil <level> <x> <y> out.bin
```

## 需求与实现对照

1. **按层级/坐标读单块或连片，往返像素与缺块位置一致**
   - `readTile` / `readRegion` / `forEachTile`；瓦片按不透明字节保存。
   - 测试：`test_roundtrip.cpp`（像素逐字节、缺块坐标、区域与单读一致）。

2. **旧版读新版共有图层，转存保留不识别的说明**
   - 所有 chunk 自带 `type/length/crc` 信封，未知类型可跳过；根目录登记未知块，
     `resaveFile` 逐字节搬运，类型号与载荷不变。
   - 测试：`test_compat.cpp`（未知块保留、幂等转存、损坏文件转存跳过坏块）。

3. **内容不完整/目录项缺失时精确报告坐标，其余部分仍可读**
   - 每个瓦片与目录项带 CRC；错误信息内嵌 `(level,x,y)`；单点失败不中断整区读取。
   - 索引信封损坏时降级为逐项 `entryCrc` 隔离；根目录双备份 + 全文件 salvage。
   - 测试：`test_corruption.cpp`（坏载荷、截断、坏目录项、verify 不中断、salvage）。

4. **边界、单格、缺中间层时随机读与整层读结果一致**
   - 层级编号可稀疏；区域自动裁到格网边界；目录按 `(x,y)` 二分查找。
   - 测试：`test_boundaries.cpp`（单格层、层号跳变、越界裁剪、逐格一致性）。

5. **50 万瓦片验收，少量读取不加载整层，额外内存 ≤ 96 MiB**
   - `tilestore_bench`：500,200 块（164 MiB 文件）。
   - 实测取 14 块仅读 4.2 KiB 瓦片数据；打开+14 读峰值 RSS ≈ 29 MiB，
     整层流式（26 万块）峰值 ≈ 19 MiB，均远低于 96 MiB 上限。
   - 层级目录惰性加载，整层读取走流式回调、复用单块缓冲。

## 针对历史事故的专门防护

“文件尾高层损坏后，低层图被当成高层结果发出”在本格式中不可能静默发生：

- 每个 TILE chunk 内嵌 `(level,x,y)`，读取时与目录项**逐字段比对**，不符即报损坏；
- 每个 LEVEL_INDEX 内嵌所属 `level`，根目录再校验层级归属；
- 每个 chunk 独立 CRC，高层损坏只会让该层报错，绝不回退到其他层的像素。

回归测试：`high_level_corruption_never_returns_low_level_pixels`、
`embedded_coordinate_mismatch_is_rejected`。

## 容错恢复顺序

1. 校验文件头 magic 与 headerCrc；
2. 主 ROOT 失效 → 备份 ROOT 接管（透明，不计 salvage）；
3. 双根皆失 → 从偏移 64 全文件扫描（sync 定位 + CRC 确认）重建层级表，标记 `salvaged`；
4. 层级目录信封损坏 → 按长度读载荷，逐项 `entryCrc` 隔离坏项、保留好项；
5. 单瓦片损坏 → 返回带坐标的错误，同层/同区其余瓦片照常读取。
