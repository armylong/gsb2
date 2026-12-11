# 模型口径说明（pumprisk.params/v1）

本文件把 `config/model_params.json` 中“本地给定参数的序列模型”的前向
公式写死到可独立复现的粒度。任何语言按本文件实现都应与 Go 实现
`internal/model/model.go` 在 1e-9 内一致（实测 Python 独立实现最大差
1.11e-16）。

## 语义

- 输入是一条开机记录的**有效采样**序列，按采样序号升序；停采位置
  （读数为 null / 缺字段 / `valid:false` / 序号跳变中缺失的位置）
  不进入序列。
- 模型对每个有效采样 `t` 输出：
  - `probability`：在该采样时刻之后 `horizon_seconds`（默认 30 秒，
    标称采样间隔 `sample_interval_seconds`=1 秒）内发生掉压的概率；
  - `alert`：`probability >= alert_threshold`（默认阈值 0.5；备用参数
    文件用 0.45）。
- 模型是因果的：时刻 `t` 的输出只依赖 `t` 及之前的读数。隐藏状态是
  历史的唯一载体；每条新开机记录从全零隐藏状态开始。相同的当前四项
  读数，若历史不同，隐藏状态不同，概率可以不同（小样中已构造并断言）。

## 归一化

四项读数顺序固定为 `[入口压力 pin, 出口压力 pout, 流量 flow, 转速 rpm]`：

```
x_j = (v_j - normalization.<field>.mean) / normalization.<field>.scale,  j = 0..3
```

默认参数的归一化常量：

| 特征 | mean | scale |
| --- | --- | --- |
| pin 入口压力 | 0.450 | 0.080 |
| pout 出口压力 | 0.850 | 0.120 |
| flow 流量 | 120.0 | 25.0 |
| rpm 转速 | 1450.0 | 150.0 |

## GRU 前向（隐藏维 H=6，拼接维 C=4+H=10）

记上一采样隐藏状态为 `h[0..H-1]`（记录首段为全零），拼接向量

```
cat = [x_0, x_1, x_2, x_3, h_0, ..., h_{H-1}]
```

所有矩阵乘法都是“下标从小到大”的累加（Go 与 Python 参考实现同序）：

```
z_i = sigmoid( b_z[i] + sum_{j=0..C-1} W_z[i][j] * cat[j] )      # 更新门
r_i = sigmoid( b_r[i] + sum_{j=0..C-1} W_r[i][j] * cat[j] )      # 重置门

cand_i = tanh( b_h[i]
              + sum_{j=0..3}   W_h[i][j]     * x[j]
              + sum_{k=0..H-1} W_h[i][4+k]  * (r_k * h[k]) )    # 候选状态

h'_i = (1 - z_i) * h_i + z_i * cand_i                          # 新隐藏状态

logit = b_o + sum_{i=0..H-1} W_o[i] * h'_i
p     = sigmoid(logit)
```

其中

```
sigmoid(a) = 1 / (1 + exp(-a))
```

`tanh` 直接使用语言/库的双曲正切（Go `math.Tanh`、Python `math.tanh`）。
参数 JSON 中 `w_z/w_r/w_h` 均为 H 行 C 列，`b_z/b_r/b_h/w_o` 长度 H，
`b_o` 为标量。加载时 `Params.Validate` 校验维度、有限性、`scale>0`、
阈值在 [0,1]。

## 分段与检查点

把一条记录的有效采样切成连续段时，第 `k` 段以第 `k-1` 段返回的
`EndState`（即该段最后一个采样后的 `h'`）作为 `init_state`。段内公式
与整条一次推断完全相同，因此逐采样结果不变。跨进程/跨批次时状态用
JSON 传递（`{"h":[...]}` 或片段请求里的 `init_state` 数组）；
Go 的 `encoding/json` 对 float64 使用最短可往返十进制，Python 的
`json`/`repr` 同样往返，故检查点不引入可观测误差。

## 参数来源与更换

两套随仓参数都由 `cmd/genparams` 用固定种子 + 固定 Xavier 尺度生成，
生成命令记录在 README“更换模型参数”。参数文件本身就是唯一事实来源：
CLI 的 `single`/`batch`/`segment`/`chaos`/`selftest` 与
`tools/oracle.py` 都只读同一个 JSON，不存在代码内硬编码权重或概率。

更换参数后核对口径不变：

```bash
# Go 测试会对 config/model_params.json 与 config/model_params_alt.json
# 分别用各自的 Python 黄金文件做 1e-12 容差比对
go test ./internal/engine -run TestGoldenAgainstIndependentOracle -v

# 或完整脚本（双参数 × single/batch × oracle × 分段链 × chaos）
bash tools/verify.sh
```

## 独立核对器

`tools/oracle.py` 是上述公式的纯标准库 Python 实现，支持：

```bash
python3 -I tools/oracle.py batch --input testdata/small/batch.jsonl \
  --params config/model_params.json --output /tmp/oracle.jsonl
python3 -I tools/oracle.py one   --input testdata/small/single_record.json \
  --params config/model_params.json --output /tmp/oracle_one.json
python3 -I tools/compare.py <go_result> <oracle_result> --tol 1e-9 --check-order
```

`testdata/small/golden_default.jsonl` 与 `golden_alt.jsonl` 是用该
参考实现产出并提交的黄金结果；Go 测试直接加载它们比对。当前两套参数
下 Go 与 oracle 的最大概率差均为 `1.110e-16`（一个 float64 ulp 量级），
告警位与序号完全一致。
