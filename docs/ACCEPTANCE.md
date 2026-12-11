# 需求对照与实测证据

实测环境：Apple M4（Mac16,10，10 核）、16 GB 内存、macOS 27.2.1
（Darwin 27.2）、Go go1.25.0 darwin/arm64、Python 3.12.14（仅标准库）。
所有命令均在仓库根目录执行。以下数字来自 2026-12-11 的真实运行；
`bash tools/verify.sh` 与 `bash tools/scale_check.sh` 可随时复现。

## 一键复现

```bash
go test ./... -count=1          # 全部单元/集成测试（含 race 可选：go test -race ./...）
bash tools/verify.sh            # 小样 + 双参数 + 独立 oracle + 分段链 + chaos + 篡改
bash tools/scale_check.sh       # 60000 记录 / 300 万采样 + 内存 + 字节一致性 + oracle 子集
```

最近一次 `go test -race ./...` 全部包通过，无数据竞争。

## 要求 1：序列模型与 30 秒掉压概率

- 模型为带更新/重置门的小型 GRU（H=6）+ logistic 头，参数全部在
  `config/model_params.json`；公式见 [MODEL.md](MODEL.md)。
- 每个有效采样输出 `probability` 与 `alert`；`horizon_seconds=30`、
  `sample_interval_seconds=1` 是参数的一部分并随结果回显。
- 历史通过隐藏状态影响当前概率；新开机记录从全零状态开始
  （`model.Infer(..., model.State{})`），状态不跨记录/泵号。
- 测试：`internal/model/model_test.go`
  `TestSameCurrentReadingsDifferentHistory`、
  `TestCausalEarlierRisksFrozen`、`TestSegmentChainEqualsWhole`。

小样中刻意构造的配对（默认参数）：

| 采样 | 当前四项读数 | 历史 | probability | alert |
| --- | --- | --- | --- | --- |
| `R-PAIR-STABLE` seq=24 | `(0.360, 0.780, 108.0, 1420.0)` | 前 24 点长期平稳 | 0.484923760933 | false |
| `R-PAIR-DECLINE` seq=14 | `(0.360, 0.780, 108.0, 1420.0)` | 前 14 点连续掉压 | 0.551450822617 | true |

当前四项完全相同，概率差约 `6.65e-02`，告警位也不同——历史不同风险不同。

因果冻结：把 `R-CAUSAL-DEMO` 中 seq≥7 的读数篡改为剧烈掉压后，
seq 0..6 的概率**逐位不变（差 0）**，而 seq≥7 的 7 个风险全部变化；
其余 7 条记录结果语义不变（`tools/mutate_check.py`，已接入 verify）。

## 要求 2：单条/批量同参数、可独立核对、换参数同口径

- 两个入口都只调用 `model.Load` + `model.Infer`，参数文件唯一。
- 独立参考实现 `tools/oracle.py`（Python，逐公式重写，不读 Go 代码）
  产出黄金文件 `testdata/small/golden_default.jsonl`、
  `golden_alt.jsonl`；Go 测试 `TestGoldenAgainstIndependentOracle`
  以 1e-12 容差比对。
- `tools/verify.sh` 对 `model_params.json` 与 `model_params_alt.json`
  各跑一遍：Go single vs Python one、Go batch vs Python batch
  （`--tol 1e-9 --check-order`）、single vs 批量中同记录、
  不同分段 vs 基线。
- 实测 Go vs Python 最大概率差 **1.110e-16**（两套参数均然），
  告警 0 处不一致，记录顺序一致。
- 更换参数后输出确实变化（默认参数小样 30 条告警；备用参数
  seed=99/threshold=0.45 为 24 条告警，概率分布不同），
  但两种入口与 oracle 的核对口径完全相同。

## 要求 3：混合批次、空/单采样/缺口、顺序与归属

固定小样 `testdata/small/batch.jsonl` 共 8 条记录、151 个有效采样：

- `R-EMPTY-01`：空 `samples` → 输出保留编号，`risks: []`；
- `R-ONE-01`：仅 1 个采样 → 1 条风险；
- `R-GAPS-01`：含全 null 行、单项 null 行、seq 5→10 跳变 →
  恰好 5 条风险，seq 为 `[0,1,5,10,13]`；
- `R-MIX-LONG`（80 采样）后紧跟同泵号 `P-07` 的 `R-MIX-SHORT`
  （3 采样）→ 短记录恰好 3 条风险，没有从长记录/填充借来的尾部条目；
- 同一泵号 `P-07` 在 `R-PAIR-STABLE`、`R-PAIR-DECLINE`、
  `R-MIX-LONG`、`R-MIX-SHORT` 四条不同开机记录中重复出现，
  每条都等于各自从零状态的独立推断
  （`TestSamePumpDifferentRecordsUseIndependentState` 用反射逐位比对）。

规模集（`tools/scale_check.sh` + `tools/check_scale.py`）：

```
input_records=60000 output_records=60000 expected_valid=3000000 output_risks=3000000
OK: 记录顺序、编号归属、每采样 seq 对齐与总数全部正确
```

数据集中含 240 条空记录、2400 条单采样记录、1 条 120000 采样长记录
`R-000000`（位于原始序号 0）、2680 条含停采缺口的记录；
输入文件 100,724,333 字节（约 96 MiB），生成耗时 1.8 秒。

## 要求 4：分段跨批次、乱序无关、失败重算与迟到旧结果去重

- 分段只切有效采样序列，段间用隐藏状态检查点链接；
  `pumprisk segment` 是独立进程命令，输入 `init_state`、输出 `end_state`。
- `tools/segment_chain.py` 把 `R-PAIR-DECLINE`（20 采样）按每 5 采样
  切成 4 段，逐段启动 `pumprisk segment` 子进程、用 JSON 检查点串联，
  拼出的结果与 `pumprisk single` **最大概率差 0.000e+00（逐位）**。
- 乱序装配：`TestRegistryOutOfOrderAndDuplicate` 先入账段 2、0、1
  并重复到达段 0，交付仍按段/seq 顺序且去重计数正确；
  引擎在 1/2/3/4/8 并发下完成顺序天然不确定，
  `TestConcurrencyAndSegmentModesIdentical` 用 `reflect.DeepEqual`
  比对 7 种并发×分段组合，全部逐位相同。
- 失败+迟到场景（`pumprisk chaos --fail-record R-MIX-LONG
  --fail-segment 1 --segment-samples 20`，该记录 80 采样切 4 段）：
  第 1 段首次尝试注入失败且“旧结果已算完但迟到”，重算结果随后到达。
  报告计数：`late_result_arrivals=1, segment_retries=1,
  duplicate_segment_arrivals=1, duplicate_sample_hits=20,
  risks_unique=80`（CLI 跑全批时 `risks_unique=151`、
  `duplicate_sample_hits=20`）；最终 `R-MIX-LONG` 80 条风险与无故障
  基线 `reflect.DeepEqual` 一致，每个 seq 仅出现一次且严格递增，
  整条记录正常交付。

## 要求 5：跨入口/并发/重算的数值一致

Go 侧所有模式共用同一前向实现与运算顺序，实测矩阵：

| 对比 | 最大概率绝对差 | 告警 |
| --- | --- | --- |
| `single` vs `batch`（同记录） | 0（DeepEqual） | 全一致 |
| batch c=1/seg=4096 vs c=8/seg=4096（小样） | 0，`cmp` 字节一致 | 全一致 |
| batch 7 种 c∈{1,2,3,4,8} × seg∈{1,3,7,13,4096} | 0（DeepEqual） | 全一致 |
| 跨进程 4 段链（seg=5，JSON 状态往返）vs single | 0 | 全一致 |
| chaos 重算+迟到去重 vs 无故障基线 | 0（DeepEqual） | 全一致 |
| Go vs Python oracle（小样 151 风险，两套参数） | 1.11e-16 | 0 处不一致 |
| 规模 c=1 vs c=8（各 300 万风险输出） | **`cmp` 字节一致** | 全一致 |
| 规模 4096 分段 vs 整条一段（c=8） | **`cmp` 字节一致** | 全一致 |
| 规模前 300 记录子集（134201 风险，含 12 万长记录）Go vs oracle | 1.11e-16 | 0 处不一致 |

满足“概率绝对差不超过十亿分之一（1e-9）”，且 Go 模式间为逐位一致。

## 要求 6：6 万记录 / 300 万采样 / 8 路 / 128 MB

`tools/scale_check.sh` 在最终代码上的多轮实测（M4 / 16GB；该机同时
运行多个并行任务会话，RSS 有波动）：

| 轮次 | 8 路峰值 RSS（子进程 rusage） | 墙钟 | c=1 / 整条一段峰值 |
| --- | --- | --- | --- |
| 装配去重加固后 | 46.50 MiB（原始 48,758,784 字节） | 4.35 s | 42.4 / 58.1 MiB |
| 错误路径加固（F1/F2 修复）后 | 62.77 MiB（原始 65,814,528 字节） | 4.48 s | 53.8 / 65.0 MiB |

两轮均满足：60,000 记录 / 3,000,000 有效采样（空 240、单采样 2400、
长记录 120000、缺口记录 2680）全部交付；`check_scale.py` 顺序、编号
归属、seq 对齐、总数全部 OK；c1↔c8、4096 分段↔整条一段三份输出
`cmp` 字节一致；前 300 记录子集（134201 风险，含 12 万长记录）
Go vs Python oracle 最大差 1.11e-16；告警 924。峰值内存最高约为预算
的 51%。内存有界性来自：流式解码（不读全文件）、记录处理完即释放、
按采样数计量的重排窗口背压（默认 256k 采样）、样本级去重表装配后
释放分段切片、输出流式写盘；详见 README“内存与并发设计”。

## 对抗审查发现的边界问题与修复

交付前另跑了一次独立对抗代码审查（只读、逐行复核并发与错误路径），
发现并已修复/验证：

- **F1（中，错误路径活性）**：sink 写失败（如输出盘 ENOSPC）或
  自定义 Runner 持续失败时，顺序交付协程退出且不再 `Release` 窗口
  额度，而 `sync.Cond` 不会因 context 取消自动广播，读取协程可能
  永久阻塞在窗口等待、`Run` 挂死。修复：`weightedSem.Cancel()`
  置取消标志并 `Broadcast`；`Run` 的 `sendErr` 与 `runCtx.Done()`
  看门狗都会调用它；收尾时优先返回 `errCh` 中的第一个根因错误
  （而非 `context.Canceled`）。新增回归
  `TestRunFailingSinkWithSaturatedWindowReturns`（失败 sink +
  WindowSamples=2 饱和，10s 看门狗）、
  `TestRunPersistentRunnerFailureUnblocksWindow`、
  `TestWeightedSemCancelWakesWaiter`，修复前会超时挂死、修复后
  均 0.0x 秒通过；`go test -race ./...` 全绿。
- **F2（低，解析口径）**：行数组首字段 `"seq": null` 时旧逻辑把
  序号留在 0 且标记为显式，可能造成同记录 seq 撞键，与 Python
  oracle/check_scale 的“null 序号按数组位置补号”不一致。已改为
  显式识别 null 并回退 `Normalize` 位置补号，新增
  `TestSampleNullSeqFallsBackToIndex`（含 JSONL 端到端）。
- **F3（低，CLI 契约）**：默认 `--params` 只认 cwd 相对路径。
  已增加相对可执行文件的仓库布局回退（`<root>/tmp/pumprisk` →
  `<root>/config/model_params.json`）；从 `/tmp` 直接运行二进制
  不传 `--params` 已验证可加载参数并通过 selftest。
- **F4（低，CLI 契约）**：子命令 `--help` 旧版返回 1 并打印
  `flag: help requested`；已让 `flag.ErrHelp` 映射为退出码 0，
  实测 `pumprisk batch -h` 退出码 0。

正常验收脚本（`verify.sh`/`scale_check.sh`）覆盖的输入与路径不受
上述问题影响；修复后两套脚本与 `-race` 全部重跑通过。

## 质检可自行复跑的探针

1. `go test ./... -count=1 -v`：查看每个性质用例；
   `go test -race ./...`：并发安全。
2. `bash tools/verify.sh`：端到端全量核对，日志在终端与
   `tmp/verify_run.log`（若重定向）。
3. 换任意参数文件：`./tmp/pumprisk single --params <your.json> ...`
   与 `python3 -I tools/oracle.py ... --params <your.json>` 后
   `python3 -I tools/compare.py ... --tol 1e-9`。
4. 手工 chaos：见 README 命令；报告 JSON 含去重计数。
5. 规模与内存：`bash tools/scale_check.sh`；也可用
   `python3 -I tools/run_mem.py --limit-mib 128 -- <pumprisk> batch ...`
   独立测峰值。
