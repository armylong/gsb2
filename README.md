# rpack —— 离线实验报告附件包（C++17）

给离线实验报告用的附件归档/导出工具。解决的核心麻烦：同一张说明图在多个报告版本里
反复出现，按“文件名”或“内容覆盖”的老办法归档，换了新紫外图之后批量导出会把旧版
附件悄悄带回来。`rpack` 把**逻辑版本目录**和**物理内容**分开：每条“报告 / 版本 /
附件名 / 说明”都是独立逻辑记录，只引用按 SHA-256 去重的物理 Blob；同名、同内容、
空附件都按各自版本独立导出，任意次读写、改名、重写后字节归属不变。

零第三方依赖，标准 C++17 + POSIX，macOS（Apple Clang）与 Linux（clang/gcc）均可构建。

## 五条要求怎么落地

1. **附件名、版本、内容、可选说明；全包读写与指定版本读取**
   - 清单 `manifest.json` 描述报告 → 版本 → 附件（名称、文件、说明）；
     `rpack pack` 全包写入；`rpack list/info/verify` 读全包目录；
     `rpack export -r <报告id> -v <版本id>` 只读指定报告版本，流式落盘。
2. **同内容 / 同名 / 空附件分别按版本导出；任意读写次数字节归属一致**
   - 去重键只有内容 SHA-256，逻辑键 `(报告id, 版本id, 附件名)` 与去重无关；
     空内容是合法 Blob（SHA-256 of empty）。重写采用“Blob 帧逐字节拷贝 +
     索引重序列化”，并经 12 轮改名循环 + 372 条断言、2 GiB 随机抽样比对验证。
3. **损坏一个附件只影响依赖它的报告，并指出受影响范围**
   - 每个 Blob 独立成帧，带 SHA-256 + CRC32 与帧边界；`rpack verify --json`
     输出损坏 Blob 及其引用的全部 `报告/版本/附件`；导出遇到坏附件时好附件照常
     写出、坏件记失败并给出同一作用域，退出码 2；不引用该 Blob 的报告正常导出。
4. **旧版看不懂的说明在只改报告名后保留；索引不完整明确失败**
   - 说明按原始字节 + 编码标签保存（`0=UTF-8`，`1=旧版编码如 GBK`，`255=不透明`），
     无法识别的旧字段以 `extra` 扩展块原样透传；`rpack rename` 原子重写整包时
     不转码、不丢弃。索引带 CRC32、位于包尾且头部记录偏移/长度；截断、CRC 错、
     魔数/版本错分别返回 `index_truncated / index_crc / bad_magic / ...` 与退出码 3。
5. **2 GiB 参考数据：约八成同内容；包 ≤ 原总量四成；指定包读取内存 ≤ 96 MiB**
   - 验收脚本构造 400 报告 × 20 版本、32004 条记录（24 个共享说明图池被约 1000
     个版本引用、8000 个唯一测量件、4 个 64 MiB 紫外大图），逻辑总量正好
     2.000 GiB、同内容字节占比 80.0%；实测包约 414 MiB（比例 0.202），
     `info/verify/大图导出` 峰值 RSS 均约 10 MiB 量级（`/usr/bin/time -l` 独立复测）。
     完整数字见 `records/acceptance-report.md` 与 `records/acceptance-full.json`。

## 目录

```
include/rpack/rpack.hpp   公共库 API（Catalog / PackageReader / writePackage / verify）
src/rpack.cpp             包格式 v1 编解码、去重写入、原子重写、损坏诊断
src/checksum.hpp          SHA-256 + CRC32（零依赖实现，含已知向量测试）
src/codec.hpp             小端/长度前缀二进制原语（全边界检查）
src/minijson.hpp          清单用极简 JSON 解析器
src/cli_main.cpp          rpack 命令行
tests/test_main.cpp       7 组用例 / 372 断言（含 200 次随机变异对抗）
scripts/acceptance.py     端到端 + 2GiB 规模/体积/内存验收，产出 records/ 证据
docs/format.md            二进制格式规范与设计取舍
Makefile / CMakeLists.txt 两种构建方式
records/                  验收 JSON 与 Markdown 报告（运行验收后生成/更新）
```

## 构建

```bash
make                 # 生成 build/rpack 与 build/rpack_tests
make test            # 运行 C++ 测试
make asan            # ASan+UBSan 构建并运行同一套测试

# 或 CMake
cmake -S . -B build-cmake && cmake --build build-cmake -j
./build-cmake/rpack_tests
```

## 清单格式

`manifest.json` 放在素材根目录时，附件 `file` 相对于清单所在目录解析；
省略 `file`（或为空）表示 0 字节空附件。

```json
{
  "reports": [
    {
      "id": "R-2024-001",
      "name": "首批电池循环实验",
      "versions": [
        {
          "id": "v1",
          "attachments": [
            { "name": "紫外光谱.png", "file": "uv/uv_v1.png",
              "description": "换图前的旧紫外图" },
            { "name": "说明图.svg", "file": "shared/diagram.svg" },
            { "name": "空白记录.txt" }
          ]
        },
        {
          "id": "v2",
          "attachments": [
            { "name": "紫外光谱.png", "file": "uv/uv_v2.png",
              "description": "换了一张新紫外图" },
            { "name": "说明图.svg", "file": "shared/diagram.svg" }
          ]
        }
      ]
    },
    {
      "id": "R-LEGACY",
      "name": "旧系统导出的报告",
      "versions": [
        { "id": "v1", "attachments": [
          { "name": "旧说明.bin", "file": "data/a.bin",
            "description": { "raw_hex": "d7xcfxcd..." , "encoding": 1 } }
        ] }
      ]
    }
  ]
}
```

`description` 可以是 UTF-8 字符串，也可以是对象：`{"raw_hex": "<十六进制原始字节>",
"encoding": <标签>}`，用于旧版编码或看不懂的说明字节——工具不转码，改名重写后
逐字节保留。

## 命令

```bash
rpack pack manifest.json -o report.rpack
rpack list   report.rpack [--json]
rpack info   report.rpack [--json]      # 体积/去重比例/Blob 表/峰值 RSS
rpack verify report.rpack [--json]       # 逐 Blob 校验 + 损坏作用域
rpack export report.rpack -r R-2024-001 -v v2 -o out/R001-v2 [--json]
rpack export-all report.rpack -o out-all [--json]
rpack rename report.rpack R-2024-001 "新的报告名称"
```

导出目录内每个版本有 `_version.json`，记录每个附件的实际文件名、大小、
SHA-256、说明编码与成败；`export-all` 根目录另有 `catalog.json`。
附件名中的 `/ \ :` 与控制字符会被转义，空名回退为 `attachment-N`，
导出路径不可能越出目标目录。

退出码：`0` 成功；`1` IO/未知错误；`2` 附件损坏（结果含受影响范围）；
`3` 包/索引格式错误或不完整；`4` 参数/清单错误；`5` 报告或版本不存在。
带 `--json` 时错误也输出为 `{"ok":false,"error":{...}}`，错误码为稳定字符串
（`bad_magic / index_truncated / index_crc / blob_hash / blob_crc / not_found ...`），
便于脚本与外部验收断言。

## 自测与规模验收

```bash
make test                         # 372 个断言：向量/往返/12 轮改名/隔离/截断/200 次变异
make asan                         # 同一套用例在 ASan+UBSan 下干净通过
python3 scripts/acceptance.py --quick   # 秒级端到端（含损坏、截断、GBK 说明、5 轮改名）
python3 scripts/acceptance.py --full    # 2 GiB 规模门禁，产出 records/acceptance-full.json
```

`scripts/acceptance.py` 会自动构建 `build/rpack`，在 `tmp/acceptance/`
（gitignore）构造数据，测量包体积比、`getrusage` 与 `/usr/bin/time -l`
双重峰值内存、损坏作用域精确计数，并把人读汇总写到
`records/acceptance-report.md`、机器结果写到 `records/acceptance-quick.json`
与 `records/acceptance-full.json`。

## 格式与设计

完整二进制布局、错误码、重写一致性与内存边界见 [`docs/format.md`](docs/format.md)。
