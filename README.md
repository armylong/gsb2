# pumprisk — 冷却泵巡检记录掉压风险批推断工具（Go）

夜里集中跑冷却泵开机巡检记录，对每个有效采样输出“未来 30 秒掉压概率”
和告警位。工具用一份**本地给定参数的序列模型**（小型 GRU + logistic
风险头，参数在 `config/model_params.json`）做因果序列推断，提供单条、
批量、跨批次片段续算、故障重算去重等入口，并对数值对齐、顺序、并发、
内存预算做了可复现的自动化核对。

纯 Go 标准库，无第三方依赖、无网络、无服务。Go 1.25（`go.mod` 声明
`go 1.25`，本机实测 go1.25.0 darwin/arm64）。

## 六条要求的落地位置

| 题目要求 | 实现与证据 |
| --- | --- |
| 1. 每条记录含泵号/记录编号/四项读数，按采样序号；本地参数序列模型逐有效采样输出未来 30 秒概率与告警；历史影响后续概率；新开机记录从首条读数起算 | `internal/model`（GRU 前向 + 固定运算顺序）；状态只在一条记录的段链内传递，新记录/新泵号一律全零状态。`docs/MODEL.md` 给出完整公式 |
| 2. 单条与批量共用同一份参数；固定参数小样可独立核对（同当前读数、不同历史风险不同；改后面读数、前面风险不变）；换参数后两入口同口径 | `config/model_params.json` 与 `config/model_params_alt.json`；独立 Python 参考实现 `tools/oracle.py`；夹具 `testdata/small/`（8 条记录/151 有效采样，含配对快照）；`bash tools/verify.sh` 双参数全量核对；`go test ./...` 中 `TestGoldenAgainstIndependentOracle`、`TestSameCurrentReadingsDifferentHistory`、`TestCausalEarlierRisksFrozen` |
| 3. 空记录保留编号且风险明细为空；单采样/整班长记录混批；停采位置不产生风险；同泵号多记录分别交付；按原始记录顺序与采样序号排列 | `internal/record`（null/缺字段/`valid:false`/序号跳变）、`internal/engine`（登记与顺序交付）；`TestMixedShapesOrderAndCounts`、`TestCLIBatch...`；规模 `tools/check_scale.py` 逐 seq 对齐 60000 记录/300 万采样 |
| 4. 一条记录拆段跨批次，后段与整条直推一致；完成先后不打乱结果与归属；段中途失败后重算与迟到旧结果并存时每采样只出现一次、记录能算完 | 段计划 `engine.BuildPlan`、状态检查点 `model.State` JSON 往返、`Registry.Accept` 段级+样本级幂等去重、按序交付；`pumprisk segment` 跨进程片段命令；`pumprisk chaos` 故障注入；`tools/segment_chain.py` 真实多进程分段链；`TestSegmentFailureRetryWithLateDuplicate`、`TestRegistryOutOfOrderAndDuplicate`、CLI `TestCLIChaosRetryAndLateDuplicate` |
| 5. 单条/批量/不同并发/片段重算后告警一致、概率绝对差 ≤ 1e-9 | 同一 `model.Infer` 唯一计算路径，浮点运算顺序固定；Go 各模式间实测**逐位相等（差 0）**；与 Python 独立实现最大差 **1.11e-16**；规模三种模式输出 `cmp` 字节一致。测试阈值 1e-12，核对脚本容差 1e-9 |
| 6. 一轮 6 万记录/300 万有效采样（含空记录与 >10 万长记录）、8 路并发，读数据到最后交付峰值内存 ≤ 128 MB | 流式 JSONL 读取、记录级解码即用即放、按采样数计量的有界重排窗口背压、段结果装配后释放；`bash tools/scale_check.sh` 多轮实测峰值 RSS 约 **46–63 MiB**（共享机器有并行负载波动）、全程约 4 秒 |

详细的逐条复现命令与实测数字见 [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md)，
模型公式与独立核对口径见 [`docs/MODEL.md`](docs/MODEL.md)。

## 快速开始

```bash
# 运行全部 Go 测试（含与 Python 黄金文件的比对，不需要网络）
go test ./... -count=1

# 小样端到端核对：go vet + go test + 两套参数 + Python 独立 oracle
# + 不同并发/分段字节一致 + 跨进程分段链 + chaos 去重 + 因果篡改
bash tools/verify.sh

# 规模验收：生成 60000/3000000 数据集并跑内存、一致性、oracle 子集核对
bash tools/scale_check.sh

# 或用 Makefile
make test
make verify
make scale
```

`verify.sh` 与 `scale_check.sh` 只依赖仓库内代码和本机 `python3`（仅标准库）。
产物全部写入 `tmp/`（已被 `.gitignore` 忽略）。

## 输入格式

批量输入推荐 **JSONL**（每行一条记录，适合流式与大规模），也接受一个
JSON 数组。单条入口接受一个记录 JSON 对象。

```json
{
  "record_id": "R-PAIR-DECLINE",
  "pump_id": "P-07",
  "samples": [
    [0, 0.452, 0.862, 120.5, 1451.0],
    [6, 0.448, 0.858, 119.0, 1448.0],
    [14, 0.3600, 0.7800, 108.0, 1420.0],
    [4, null, null, null, null]
  ]
}
```

- 采样行规范写法为数组 `[seq, 入口压力, 出口压力, 流量, 转速]`；
  也支持对象写法 `{"seq":0,"pin":0.42,"pout":0.85,"flow":120,"rpm":1450}`。
- `seq` 是采样序号，用于排序与对齐；省略时按数组位置补序号。
- 四个读数中任一为 `null`、字段缺失，或对象显式 `"valid": false`，
  该位置视为**停采期间没有真实采样**：不进入模型、不产生风险，
  但序号跳变（如 `5` 之后直接 `10`）会原样保留在输出 `seq` 中。
- 空记录为 `"samples": []`（或省略），输出保留 `record_id` 与
  `"risks": []`。
- `pump_id` 可以在多条记录中重复；状态严格按 `record_id` 的一次开机
  生命周期隔离，绝不按泵号复用。

## 输出格式

批量 JSONL 每行一条结果，**按原始记录顺序**交付：

```json
{"record_id":"R-PAIR-DECLINE","pump_id":"P-07","horizon_seconds":30,
 "alert_threshold":0.5,"risks":[{"seq":14,"probability":0.551450822617401,
 "alert":true}]}
```

`risks` 只含有效采样，按 `seq` 升序；`alert = probability >= alert_threshold`
（阈值来自参数文件）。`--format json` 时输出同样顺序的 JSON 数组（仍流式写入）。

## 命令

```bash
# 单条推断（结果 schema 与批量中的一条完全相同）
pumprisk single --input record.json --params config/model_params.json --output out.json

# 批量推断：8 路并发、每 4096 有效采样一段、256k 采样重排窗口
pumprisk batch --input batch.jsonl --params config/model_params.json \
  --concurrency 8 --segment-samples 4096 --output out.jsonl \
  --stats-file stats.json

# 跨批次片段：输入一段采样与段起点状态，输出风险与段末状态检查点
pumprisk segment --input segment.json --params config/model_params.json

# 故障演练：指定某记录的某段在首次尝试失败且迟到旧结果也到达
pumprisk chaos --input batch.jsonl --fail-record R-MIX-LONG --fail-segment 1 \
  --segment-samples 20 --report chaos.json --output chaos.jsonl

# 内置属性自检（同读数不同历史 / 因果冻结 / 分段一致 / 确定性）
pumprisk selftest --params config/model_params.json

# 生成规模数据集
go run ./cmd/genscale --out tmp/scale/batch.jsonl \
  --records 60000 --valid 3000000 --long-samples 120000
```

可用环境变量 `PUMPRISK_PARAMS` 指定默认参数路径；`--params` 显式传入优先。

## 更换模型参数

参数是纯 JSON（维度、归一化均值/尺度、GRU 三组门控权重、头权重、
30 秒窗口与告警阈值）。用固定种子的生成器可复现两套随仓参数：

```bash
go run ./cmd/genparams -out config/model_params.json \
  -seed 20261211 -bo -0.35 -threshold 0.5
go run ./cmd/genparams -out config/model_params_alt.json \
  -seed 99 -bo -0.45 -threshold 0.45
```

更换/手写参数后，单条与批量仍走同一个 `model.Load` + `model.Infer`；
`tools/verify.sh` 会对参数文件逐个跑 Go 双入口与 Python 同公式核对。
新增参数只需保证维度与有限性（加载时 `Validate` 会拒绝非法参数）。

## 确定性与数值对齐

- 每个采样的前向是固定的 float64 运算序列：矩阵乘按下标升序累加，
  不做并行归约、不使用 FMA/随机数；并发只发生在记录（或段链）之间，
  单条记录内严格顺序推进。
- 分段不改变计算：后段携带的隐藏状态就是前段末状态；状态经
  `encoding/json`（float64 最短往返表示）跨进程传递后逐位不变。
- 因此同一输入在 `single`、`batch`（任意 `--concurrency`）、不同
  `--segment-samples`、chaos 重算后，Go 侧概率逐位相同、告警完全一致；
  与 `tools/oracle.py` 的独立实现差异仅来自 libm/舍入（实测 ≤ 1.2e-16），
  远小于题目要求的 1e-9。

## 内存与并发设计

- 输入按行/按 JSON 元素流式解码，一条记录处理完即可回收；不持有全量
  6 万记录或 300 万采样。
- 8 个 worker 处理记录链；每条记录的段在同一 worker 内顺序链接状态，
  不同记录并发。
- 顺序交付由单一协程按原始序号写出；乱序完成的记录进入装配表，
  并用**按有效采样数计量的有界窗口信号量**做背压（默认 262144 采样，
  对应风险切片约 6 MB），避免“开头一条超长记录、后面大量短记录先算完”
  时在重排区堆积全部结果。超长单记录超过窗口额度时直接放行，由单记录
  自身内存上界兜底。
- 段结果在整条记录装配后即释放；输出流式写盘。

## 仓库结构

```
cmd/pumprisk/      CLI（single/batch/segment/chaos/selftest/version）+ 进程内测试
cmd/genparams/     固定种子参数生成器
cmd/genscale/      6 万/300 万规模数据集生成器
internal/model/    参数结构、校验、GRU 序列前向、状态检查点
internal/record/   记录/采样/结果类型、流式 JSONL+JSON 数组读取、输出 sink
internal/engine/   分段计划、装配去重、顺序交付、窗口背压、worker 池、故障注入
internal/testsupport/ 测试辅助
config/            两份本地模型参数（默认 + 换参对照）
testdata/small/    固定核对小样 + Python 独立 oracle 产出的黄金结果
tools/             oracle.py / compare.py / check_scale.py / segment_chain.py /
                   mutate_check.py / run_mem.py / verify.sh / scale_check.sh /
                   make_small_sample.py
docs/              MODEL.md（公式口径）、ACCEPTANCE.md（需求-证据-实测）
```
