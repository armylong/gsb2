# 验证报告与复现指导

本文件记录对题目五条要求的实际验证方式与结果。所有命令均在仓库根目录执行；环境为 macOS（Darwin 27.2.0, arm64）、Go 1.25.0，**无第三方依赖、无网络/外部服务**。

## 一键复现

```bash
bash scripts/acceptance.sh     # 约 1 分钟：gofmt/vet、全部单测、端到端核对、
                               # 10 类损坏样本定位、8100 万格内存预算、time -l 旁证
# 或分步：
go test ./... -count=1                      # 常规套件（约 9~11s，含百万格边界）
make bigtest                                # 8100 万格内存预算（自动构建 bin/mosaic）
```

验收脚本退出码 0 即全部通过；它会刷新 `docs/big-memory-test.txt` 与 `docs/memory-evidence.txt`。运行期大包写在系统临时目录与 `tmp/mem-evidence/`（脚本结束清理；`tmp/`、`bin/` 已在 `.gitignore`），仓库内只保留约 76 KiB 的确定性示例。

## 自动化测试清单（`go test ./...`）

| 测试 | 覆盖要求 |
|---|---|
| `TestRoundTripDeterminismAndPatchOrder` | 1、2：三幅不同尺寸、透明格、4 条换色（含同格两次覆盖与越界记录）；两次生成字节相同；回读底图/记录不变；再生成与首次字节一致；越界仅告警 |
| `TestExtractRegionOnlyRequestedSurface` | 2：整幅 raw 恰 60 字节；`[1,0)+3x2` raw 恰 24 字节且换色正确；文本单行；越界区域报 `bad-region` |
| `TestPatchesDoNotLeakBetweenImages` | 2：第 1 幅换色不串到无换色的第 2 幅；换色为透明（0）生效 |
| `TestLegacyTextDialectImportExportStable` | 1：样例文本导入统计、重复导入字节一致、终格期望值、导出 final 再回导终格一致、最旧 `IMAGE/PATTERN` 纯行方言 |
| `TestTextDialectErrorLocations` | 3：行数不符/换色在头前/缺宽高/坏编号的文本段定位；中文 `@换色` 关键字 |
| `TestAdversarialCorruptionMatrix` | 3：10 个损坏样本逐个断言幅号、错误码、段前缀、字节偏移；坏包中第 3 幅仍可独立提取且 raw 尺寸正确 |
| `TestPackageIndependenceAcrossFiles` | 3：同一进程连续 3 轮“坏包→好包”，好包扫描/取图不受影响 |
| `TestVerifyPartialPackageAndSalvageRewrite` | 3：部分损坏时 verify 报告 `OK=false` 且逐幅状态正确；重写只含两个好帧且指纹与原合法帧一致 |
| `TestMutationFuzzNoPanic` | 3：对好包做数百次截断（步长 97）与单字节翻转（步长 131），解析器只返回结构化错误或成功，不 panic |
| `TestShippedExamplesAreValid` | 1：随仓库提交的 `sample.mpk`、`cases/good-three.mpk`、`cases/old-v1.mpk` 全部 verify 通过 |
| `TestLongRowAtWidthCap` | 4：宽 1,000,000、高 1 的完整行，末端格与边缘 10 格读回正确 |
| `TestTallImageAtHeightCap` | 4：宽 1、高 1,000,000 的百万行，扫描行数与末行读回正确（约 8s） |
| `TestShortestRowMaxTileID` | 4：1×1 且编号 `4294967295`（5 字节 uvarint）往返一致 |
| `TestGrossDeclarationsRejectedBeforeMemory` | 4：`0xFFFFFFFE` 宽、`0xFFFFFFFF` 高、规格 `2000000x1` 均在分配前报 `declared-limit` |
| `TestOldBinaryV1Readback` | 1：手工构造的格式 v1（无换色段）两幅图精确读值；`verify --rewrite` 升 v2 后指纹一致 |
| `TestBigPackageMemoryBudget`（默认 skip，`MOSAIC_RUN_BIG=1` 启用） | 5：81,000,000 格包的正确性 + 每个 CLI 子进程 RSS ≤ 80 MiB + 同进程反复取图 |

最近一次完整结果：`ok mosaic/internal/mosaic 8.945s`（常规套件）；大测试 `PASS ... 14.44s`。

## 内存预算实测（要求 5）

测试构造两图：`20000×2000`（40,000,000 格，2000 条换色）+ `10000×4100`（41,000,000 格，3000 条换色）= **81,000,000 格**；包文件 77.4 MiB（小编号 uvarint 单字节为主）。每个 CLI 子进程用 `syscall.Wait4` + `Rusage.Maxrss`（Darwin 单位字节）单独计量，阈值 `80 MiB = 83,886,080` 字节。最近一次 `docs/big-memory-test.txt`：

| 进程动作 | 峰值 RSS |
|---|---:|
| `gen` 生成 81M 格 | 4.83 MiB |
| `list --json` | 5.20 MiB |
| 16 次 `extract`（角点/中心/512×256/整宽 20000×100 条带，两轮） | 5.62–6.02 MiB |
| `verify --rewrite` 完整读写校对 | 9.47 MiB |
| `export --mode final -o /dev/null` | 10.34 MiB |
| `batch -d` 含大包目录 | 5.45 MiB |
| 测试库进程内 10 次反复提取后自身峰值（含 Go 测试框架基线） | 47.33 MiB |

独立旁证（`/usr/bin/time -l`，见 `docs/memory-evidence.txt`）：verify+rewrite `maximum resident set size = 9,617,408` 字节（≈9.17 MiB）；512×256 区域提取 `6,356,992`（≈6.06 MiB），raw 输出 `524,288 = 512×256×4` 字节；export `/dev/null` `10,633,216`（≈10.14 MiB）。均远低于 80 MiB。输出文件写盘不计入进程 RSS；局部 raw 结果字节数恒等于请求图面。

## 损坏定位实测（要求 3，仓库 `examples/` 可直接复现）

| 文件 | `mosaic list` 给出的定位（实际输出摘要） | 其他幅 |
|---|---|---|
| `bad-truncated.mpk` | `第2幅 [base-row:6] 数据在该段中途截断 (truncated) @byte=1010` | 第1幅 OK 可提取 |
| `bad-row-crc.mpk` | `第2幅 [base-row:1] 行 CRC32 不匹配 (row-crc) @byte=810` | 第3幅 OK，`extract -i 3` 得 576 字节 raw |
| `bad-header-crc.mpk` | `第2幅 [image-header] 图像头 CRC32 校验失败 (header-crc) @byte=710` | 第3幅重同步可读 |
| `bad-patch-crc.mpk` | `第2幅 [patch-record:1] 换色记录 CRC32 不匹配 (patch-record-crc) @byte=3659` | 第3幅 OK |
| `bad-size.mpk` | `第1幅 [base-row:2] 行字节长度与按宽度解码出的格子数矛盾 (size-mismatch)` | — |
| `bad-encoding.mpk` | `第1幅 [base-row:1] 变长编码不完整 (bad-encoding)` | — |
| `bad-oversize.mpk` | `第1幅 [image-header] 尺寸 5000000x1 超过允许上限 1000000x1000000，拒绝按声明分配内存 (declared-limit)` | — |
| `bad-rowlen.mpk` | `第1幅 [base-row:1] 行块声明长度 4294967280 超出允许上限 (declared-limit)` | — |
| `bad-magic.mpk` | 包级 `[package-header] 不是 MOSAICPK 包（魔数不匹配） (bad-magic) @byte=0`，退出 3 | — |
| `bad-pkg-trunc.mpk` | 包级 `[package-header] 包头不足 32 字节，文件已截断 (truncated)` | — |

对损坏幅执行 `extract -i 2` 返回同一结构化诊断且退出码 3、不留下半成品输出文件；`extract -i 9`（不存在）报 `image-not-found` 并列出实际帧序号。

## 稳定性实测（要求 1）

- `import sample.legacy.txt` 两次产物 `cmp` 一致；`fixture` 连续两次整树 `diff -r` 一致（无时间戳/随机量）。
- `verify --rewrite` 两次重写包 `cmp` 一致；样例包与重写包的 `export --mode final` 文本 `cmp` 一致。
- 随仓 `examples/cases/old-v1.mpk`（格式 v1、无换色段）经 `verify --rewrite` 升为 v2，两图终格 SHA-256 前后相同，`extract` 文本逐行一致。
- 样例第 1 幅关键格：底图 `(2,1)=9` 经 `@patch 2 1 9` 再 `@patch 2 1 3` 后回读为 `3`；`(0,0)` 经键值换色为 `7`；透明格 `(2,0)=0` 保持。

## 清理与初始化

- 构建产物：`bin/`（`.gitignore` 已忽略）；临时大包：系统临时目录与 `tmp/`（已忽略）。`make clean` 删除 `bin tmp`。
- 重新生成示例：`make fixtures`（输出到 `examples/`，确定性）。
- 仓库为独立 git 分支 `71336`，初始快照为提交 `6f4ef766 init`；本次交付为其之上的新增提交。

## 已知边界（设计内）

- 内存型便捷 API `ReadPackage` 对单图超过 3200 万格的物化请求会拒绝并提示改用流式命令；8000 万格场景全部走 `list/extract/verify/export/batch` 流式路径。
- `extract` 的 `-h` 是区域高度参数（与 `-w` 配对）；子命令帮助用 `--help`（顶层 `mosaic help` 为完整用法）。
- 超限但结构完整的换色坐标按“无效变化”告警并跳过，不使整帧失败；结构损坏（CRC/截断/编码）才判坏帧并定位。
