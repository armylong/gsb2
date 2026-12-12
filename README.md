# 镶嵌画图案包离线读写工具 `mosaic`

工坊旧图案包的离线读写/校对工具：一个包容纳多幅不同大小的图案，支持透明格（编号 `0`）和后来版本的局部换色；能只取一幅或一块指定区域；对截断、局部编码损坏、自报尺寸矛盾给出“**第几幅的哪段**”定位，并保证合法的其他幅与后续包不受影响。全程流式、内存有界，可处理总图面超过 8000 万格的包。

- 语言：Go（仅标准库，无第三方依赖），本机 Go 1.25 构建通过
- 格式：自有二进制容器 **MOSAICPK v1/v2**（分帧 + 头/行/记录/帧四级 CRC + 坏帧重同步），并兼容题述“一行行彩砖编号”的**文本旧方言**（含 `@patch` 局部换色）
- 规范见 [`FORMAT.md`](FORMAT.md)，验收证据见 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)

## 构建

```bash
go build -o bin/mosaic ./cmd/mosaic
# 或 make build
```

无外部依赖、无需联网。`bash scripts/acceptance.sh`（或 `make acceptance`）会跑完全部单测、端到端核对、损坏矩阵和 8100 万格内存预算测试。

## 快速上手（仓库自带示例与坏样本）

```bash
go build -o bin/mosaic ./cmd/mosaic
./bin/mosaic fixture --out examples     # 已提交一份确定性生成物，可跳过

# 看包里有几幅、每幅尺寸/换色数；坏样本会直接打印定位
./bin/mosaic list -f examples/sample.mpk
./bin/mosaic list -f examples/bad-row-crc.mpk

# 只取第 1 幅（换色后的终格，文本）
./bin/mosaic extract -f examples/sample.mpk -i 1

# 只取第 1 幅里 [x=1,y=0)+3x3 的小块，raw 为小端 uint32，恰好 36 字节
./bin/mosaic extract -f examples/sample.mpk -i 1 \
    -x0 1 -y0 0 -w 3 -h 3 --format raw -o region.raw

# 全量校验 + 流式规范重写 + 回读指纹比对
./bin/mosaic verify -f examples/sample.mpk --rewrite out.mpk --json

# 旧文本生产文件 -> 二进制包；二进制 -> 规范文本
./bin/mosaic import -i examples/sample.legacy.txt -o sample.mpk
./bin/mosaic export -f examples/sample.mpk -o final.txt --mode final

# 生成 8100 万格的合成大包做压测/内存核对
./bin/mosaic gen -o big.mpk \
  --spec '20000x2000:seed=1:patches=2000,10000x4100:seed=2:patches=3000'

# 一个进程批量检查目录里的所有包，坏包不影响后续包
./bin/mosaic batch -d examples/cases
```

`examples/` 下的坏样本覆盖：`bad-truncated`（半幅截断）、`bad-row-crc`、`bad-patch-crc`、`bad-header-crc`、`bad-size`（自报尺寸矛盾）、`bad-encoding`（变长编码损坏）、`bad-oversize`/`bad-rowlen`（超限声明）、`bad-magic`、`bad-pkg-trunc`，以及旧版二进制 `cases/old-v1.mpk`。

## 子命令与退出码

| 命令 | 用途 |
|---|---|
| `list -f P [--json] [--strict]` | 枚举每幅图与损坏定位；`--strict` 遇坏帧退出 3 |
| `extract -f P -i N [-x0 X -y0 Y -w W -h H] [-o O] [--format txt\|raw]` | 取一幅或一个区域；raw 大小严格等于 `W·H·4` |
| `verify -f P [--rewrite Q] [--json]` | 四级 CRC 全量校验、每幅终格 SHA-256、重写回读比对 |
| `import -i T -o P` | 旧文本方言（含换色行）→ MOSAICPK v2 |
| `export -f P [-o T] [--mode final\|source]` | 导出终格文本或“底图+换色记录”规范文本 |
| `gen -o P --spec ...` | 确定性合成包（边界/内存验收） |
| `fixture --out D` | 生成示例与全套损坏样本 |
| `batch -d D` | 单进程逐包检查目录内 `*.mpk` |

退出码：`0` 成功；`1` 参数错误；`3` 包损坏/定位失败/校对不一致（诊断为中文 `第N幅 [段] ... (错误码) @byte=偏移`）。

## 五条要求如何落实

1. **多幅/透明/换色与稳定回读**：包头+独立帧容器，格编号 uint32（`0` 透明），换色为有序记录；写出无时间戳/随机/map 顺序，同输入逐字节相同；读取器同时接受二进制 v1/v2 与旧文本方言，重写后逐格指纹一致。测试：`TestRoundTripDeterminismAndPatchOrder`、`TestLegacyTextDialectImportExportStable`、`TestOldBinaryV1Readback`。
2. **单幅/区域与覆盖语义**：`extract` 走帧索引 + `SectionReader` 流式只输出请求面；换色按记录顺序覆盖，同格最后一次**有效**记录生效，越界记录告警跳过；帧间无共享状态。测试：`TestExtractRegionOnlyRequestedSurface`、`TestPatchesDoNotLeakBetweenImages`、验收脚本中的 `cell(2,1)==3` 断言。
3. **坏文件定位与独立性**：每段长度前缀 + CRC；坏帧记录“第几幅的哪段+错误码+偏移”，随后魔数重同步到下一合法帧；截断时前序帧仍可读；跨包无全局状态。测试：`TestAdversarialCorruptionMatrix`（10 类样本）、`TestPackageIndependenceAcrossFiles`、`TestVerifyPartialPackageAndSalvageRewrite`、`TestMutationFuzzNoPanic`（数百次截断/翻转不 panic）。
4. **极短/极长行与上限**：宽高硬上限 `1,000,000`，行缓冲按上限有界；`1×1` 最大编号、`1,000,000` 格长行、`1,000,000` 行高窄图均完整读回；`0xFFFFFFFE` 等超限声明在分配前拒绝。测试：`TestLongRowAtWidthCap`、`TestTallImageAtHeightCap`、`TestShortestRowMaxTileID`、`TestGrossDeclarationsRejectedBeforeMemory`。
5. **8000 万格 / 80 MiB**：全程按行流式，不物化栅格； gated 测试 `TestBigPackageMemoryBudget` 生成 **81,000,000 格**（两图 20000×2000 + 10000×4100），对 gen/list/16 次区域提取/verify+rewrite/export/batch 每个 CLI 子进程用 `wait4` 的 rusage 实测峰值 RSS 并断言 ≤ 80 MiB，另含同进程 10 次反复取图检查。实测 CLI 峰值约 **5–10 MiB**（`/usr/bin/time -l` 旁证最大 10.6 MB），见 [`docs/memory-evidence.txt`](docs/memory-evidence.txt) 与 [`docs/big-memory-test.txt`](docs/big-memory-test.txt)。

## 代码布局

```
cmd/mosaic/main.go            CLI 子命令与退出码
internal/mosaic/
  format.go                   常量/上限/错误模型/数据类型/区域归一化
  write.go                    流式 PackageWriter/FrameWriter（行块、记录、CRC）
  read.go                     包头/帧头/行/记录/帧尾解析、扫描与坏帧重同步
  model.go                    内存模型与确定性 WritePackage/ReadPackage
  region.go                   单幅/区域流式提取（txt/raw）
  verify.go                   全量校验、终格 SHA-256、规范重写与回读比对
  textfmt.go                  旧文本方言导入与规范导出
  gen.go                      确定性合成包规格与图案公式
  fixtures.go                 示例与对抗样本构造
  *_test.go                   全部测试（big_mem_test.go 需 MOSAIC_RUN_BIG=1）
scripts/acceptance.sh         一键验收
FORMAT.md                     二进制/文本格式完整规范
```

## 运行测试

```bash
go test ./... -count=1                 # 常规套件（约 10s，含百万格边界）
make bigtest                            # 8100 万格内存预算（需先 make build）
bash scripts/acceptance.sh              # 完整验收并刷新 docs/ 证据
```
