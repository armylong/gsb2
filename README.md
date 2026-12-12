# 开孔补料试片 —— 拉伸刚度查算工具

本地命令行工具，用一个平面应力有限元模型，从台架外圈位移读数反算
「母材 / 补料 A / 补料 B」三块区域的拉伸刚度（杨氏模量），并给出每次
拉伸工况的位移场与夹具反力。读数可以缺测、可以带误差；工具会区分
「读数互相矛盾」和「某些参数这批读数定不下来」两种情况。

纯 C++17，无第三方依赖。`tools/` 下的 Python 脚本只用来生成可复核的
合成记录，不参与求解。

## 构建

```sh
make -C cpp            # 产出 cpp/build/specimen_fit
# 或
c++ -O2 -std=c++17 -o specimen_fit cpp/src/specimen_fit.cpp
```

## 用法

```sh
# 反算刚度、输出每次工况的位移和反力
cpp/build/specimen_fit fit   data/sample.json out/result.json

# 用记录里的复核点自检（退出码 0 = 通过）
cpp/build/specimen_fit check data/sample.json out/check.json

# 诊断：在记录给出的真值模量处评估模型，打印与读数的最大偏差
cpp/build/specimen_fit eval  data/sample.json
```

`fit` 适合日常使用；`check` 是给验收用的，退出码非零表示有指标不达标。

## 输入记录

一个 JSON 文件，字段如下（`data/sample.json` 是完整样例）。

```jsonc
{
  "outline":  [0, 160, 0, 100],          // 试片外形 [xmin,xmax,ymin,ymax]
  "hole":     {"rect":[70,90,40,60]},     // 开孔
  "patches":  [{"rect":[44,64,4,96]},     // 补料 A
               {"rect":[96,116,4,96]}],   // 补料 B
  "thickness": 2.0,                       // 厚度
  "poisson":  [0.33, 0.33, 0.33],         // 各区横向收缩特性（泊松比）
  "mesh_target": 2.0,                     // 求解网格目标尺寸（可选，默认 2.0）
  "initial_modulus":{"base":1000,"patch_a":1000,"patch_b":1000},  // 可选初值
  "true_modulus": {"base":1200,"patch_a":50,"patch_b":2000},      // 仅合成记录有
  "cases": [
    {"id":"x_hi",
     "clamp":{"edge":"left"},                        // 夹持边
     "load": {"edge":"right","force":1000,"direction":[1,0]},  // 拉力
     "component":"ux"}                               // 该工况读哪个位移分量
  ],
  "readings": [
    {"case":"x_hi","point":[2.5,8.0],"component":"ux",
     "value":0.0169,"sigma":0.0002,"use":"estimate"},
    {"case":"x_hi","point":[68.0,40.0],"component":"ux",
     "value":0.0312,"sigma":0.0002,"use":"accept","reference":0.0312}
  ]
}
```

要点：

* **几何**：外形、开孔、两块补料都是轴对齐矩形。网格自动对齐这些边界，
  孔边和补料交界处不会出现台阶。
* **夹持/加载**：`edge` 取 `left|right|bottom|top`，可用
  `"segment":[lo,hi]` 只夹一段。`direction` 是拉力方向（单位向量，
  可省略，默认垂直边向外）。夹持边两个位移分量都固定。
* **读数**：`use:"estimate"` 参与反算；`use:"accept"` 只用于验收，
  工具反算时**完全不读**它。`sigma` 是该读数的标准不确定度（可改用
  `sigma_rel` 给相对值）。缺测就干脆不写这条读数——允许某工况只剩几条，
  也允许某工况一条都没有（这时它不参与反算，但仍可在记录里给验收点）。
* `reference` 是合成记录里该点的参考位移，验收时用来算误差。

## 输出

`fit` 写出的结果包括：

* `fit.modulus`：三区刚度估计；`fit.modulus_interval_lo/hi` 与
  `fit.status`：每区的可定程度。
  * `determined`：读数足以把它定到一个小区间，区间由
    `relative_sigma`（对数空间 1σ）给出。
  * `interval`：只能定出一个区间（信息矩阵在某个方向接近零）。
  * `unidentified`：这批读数对它几乎没有约束，区间会非常宽。
* `fit.residual_p_value`：残差的卡方拟合优度 p 值。接近 1 表示读数与
  模型在给定误差范围内**相容**；接近 0 表示**读数互相不容**（加权残差
  远超其不确定度应有的水平）。配合 `fisher_eigenvalues` 看：p 值很小但
  信息矩阵满秩 = 读数互相矛盾；p 值正常而某个特征值近零 = 是参数定不
  下来，不是数据错了。
* `cases[*].reaction`：夹具反力合力；`residual_force` 是反力与外加拉力
  之和（应接近零）。`cases[*].estimate_readings` 列出参与反算的每条读数
  及其残差；`cases[*].accept_rms` 汇总验收点的均方根误差。
* `per_direction`：分别只用 x 向、y 向读数重做的反算，用来展示
  「一个方向分不开、另一个方向能分开」。

### 哪些读数参与了估计

输入记录的每条读数都有 `use` 字段：`estimate` 参与反算，`accept` 只做
验收。结果文件里可以逐条核对：

* `fit.active_readings`：实际参与反算的读数条数，应等于记录里
  `use:"estimate"` 的条数。
* `cases[*].estimate_readings`：每条估计读数的模型值、实测值和残差
  （`residual`）。这些是反算用到的读数。
* `cases[*].accept_points` / `accept_rms` / `accept_peak`：留出点只给出
  个数和误差汇总，不把每个点都写进结果（10 万点时结果文件仍然很小）。
  这些点的原始数值和参考值仍在输入记录里，可以拿结果里的刚度单独重算。

`check` 另外写出 `check.pass`，并逐条给出：

* `accept_rms_over_peak`：孔边/补料交界附近留出测点的位移均方根误差
  ÷ 该工况参考位移峰值（要求 ≤ 2%）。
* `reaction_imbalance_over_force`：夹具反力与外力的剩余合力 ÷ 外力
  （要求 ≤ 0.1%）。
* `max_relative_modulus_error`：无噪声记录下各刚度的相对误差
  （要求 ≤ 2%）。

## 合成样例

`data/sample.json` 由 `tools/make_sample.py` 生成，真值
`base=1200, patch_a=50, patch_b=2000`（最大/最小相差 40 倍）。

补料是开孔两侧的两条全高竖条。沿 x 拉时两条补料沿传力路线**串联**，
外圈读数主要反映两者合起来的柔度，单独靠 x 向数据分不开它们（最弱
最弱参数的一倍标准差相对不确定度在 x 向约 10%，y 向约 1%）；沿 y
拉时两条补料**并联**，外圈能把它们分开。两个方向合起来，三个刚度都
能定到 1% 以内，实测相对误差 0.48%。工具输出的 `per_direction` 块就是
分方向重算的结果，可以直接对比。

```sh
python3 -I tools/make_sample.py --target 1.25 --estimator-target 2.0 \
    --model-sigma 5e-3 --out data/sample.json
```

样例用比求解网格更细的网格生成（10648 节点对约 4000 节点），且**生成
网格与求解网格不同**，所以 `check` 的位移验收是在独立网格上做的，不是
自证。每条读数带一个与本工况峰值成正比的不确定度，用来代表网格离散化带来的
模型偏差；这也就是读数里给出的误差范围。样例用 `--model-sigma 5e-3`
（峰值的 0.5%），恰好覆盖生成网格与求解网格之间的离散差异。

`data/sample_large.json` 是同一试片、4 组读数的放大版，带约 10 万个
复核坐标（`--accept-grid 317`），用来验证内存占用。

### 用未参与估计的工况验收

`check` 默认把同一批工况里标成 `accept` 的点拿来验收，这些点从不参与
反算。还可以整组换向验收：只拿 x 向读数反算，把 y 向工况整体留出。

```sh
python3 -I tools/accept.py data/sample.json --cross-check
```

它会把一个方向的工况全部改成 `accept`，用另一个方向反算，再核对留出
方向的位移与反力。样例实测：x 向反算、y 向验收，刚度误差 0.67%，
留出方向位移 RMS/峰值 0.10%，剩余合力/外力 8e-14。

## 验收指标与实测

| 指标 | 要求 | 样例实测 |
| --- | --- | --- |
| 无噪声时刚度相对误差 | ≤ 2% | 0.48% |
| 留出测点位移 RMS / 峰值 | ≤ 2% | 0.09% |
| 剩余合力 / 外力 | ≤ 0.1% | ~1e-13 |
| 10 万复核点峰值内存 | ≤ 192 MB | 179 MB |

## 目录

```
cpp/src/fem.hpp             平面应力 Q4 有限元（几何、单元、边界、荷载）
cpp/src/linalg.hpp          带状 Cholesky、3×3 求解、对称特征分解
cpp/src/estimator.hpp       有界最小二乘反算、可辨识性判定
cpp/src/json.hpp            精简 JSON 读写
cpp/src/readings_stream.hpp 大记录的低内存流式读取
cpp/src/specimen_fit.cpp    命令行入口
cpp/tests/                  自检程序
tools/make_sample.py        合成记录生成器（独立的 numpy 实现）
tools/accept.py             端到端验收（可 --cross-check 换向验收）
cpp/Makefile                构建 / 自检 / 验收 / 重新生成样例
data/                       样例记录
```

`tools/make_sample.py` 的有限元实现与 C++ 版本相互独立（不同作者路径、
不同线性求解器），`eval` 子命令就是拿两边的结果对表用的。
