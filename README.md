# membrane-solver — 矩形拼片薄膜稳态谐响应 C++ 求解器

一排薄窗受同一只扬声器激励时，相邻窗通过小连片耦合，扫频会出现两个很近的响应峰；
总振幅看着差不多，但边缘感应器在峰前/峰后的复相位可能相反。本工具用 C++17
离线计算**薄膜小振幅稳态（频域）响应**，直接给出任意测点的**复位移**（实部/虚部、
幅值、相位）、窗间相对运动读数、逐频点求解状态与进程峰值内存，并用自带的
解析参考、独立细网格参考、互易/相位不变量和 800 测点批次做了核对。

- 无网络依赖：Eigen 3.4.0 头文件已 vendor 到 `third_party/eigen/`，CMake 离线构建。
- 生产求解器：共形结构化矩形网格 + Q4 双线性单元 + 复稀疏 LU（`Eigen::SparseLU`），
  多载荷工况一次分解、多个右端项同时求解。
- 独立参考程序 `membrane-ref`：均匀细网格上的**有限体积/五点差分**离散
  （调和平均界面系数、控制体质量、独立装配与求解路径）。
- 内置 `selftest`（22 项检查）与 `tests/validate.py`（端到端验收，含 0.5% 偏差闸门）。

## 1. 构建与自检

要求 CMake ≥ 3.16、支持 C++17 的编译器（已在 macOS Apple Clang 21 / arm64 验证；
同样兼容 Linux g++/clang）。

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/membrane-solver selftest
```

一键完整验收（构建 + 自检 + Python 验收，约 3–5 分钟，其中细网格参考约 90 s）：

```bash
./scripts/validate.sh
# 或已构建后直接：
python3 -I tests/validate.py
```

验收结果写入 `reports/validation_report.json` 与 `reports/validation_summary.md`，
原始日志在 `reports/logs/`，各工况输出在 `reports/artifacts/`。
`python3 -I` 只用标准库；不需要 numpy/scipy。

## 2. 命令行

```
membrane-solver solve <config.json> [--out DIR] [--strict]
membrane-solver selftest
membrane-solver eigen <config.json> [--modes K]
membrane-solver version
```

- `solve`：跑完整扫频批次。`--out` 覆盖 JSON 里的 `output.directory`；
  都没有时写到 `./membrane_output/<配置名>/`。
- 每个频点独立求解：某个频点失败（奇异/分解失败/非有限解/异常）只在
  `summary.json` 里把该频点标成非 `ok` 并继续后面的频点；进程默认仍返回 0，
  加 `--strict` 时只要有频点失败就返回退出码 3。配置本身非法（JSON/schema/
  测点在膜外等）返回 1，参数错误返回 2。
- `eigen`：用子空间迭代求夹紧形状的最低若干阶固有频率，方便扫频前定位近峰。
- `selftest`：JSON 解析、Navier 解析对照、互易、相位/幅值缩放、奇异频点标记与
  批次隔离，全部通过打印 `SELFTEST PASS`（当前 22/22）。

## 3. 输入 JSON 格式（schema `membrane-solver/v1`）

所有长度单位 m，频率 Hz，力 N，压强 Pa。谐波约定统一为

\[
w(x,y,t)=\Re\{W(x,y)\,e^{-i\omega t}\},\qquad
\mu\,\ddot w-\nabla\!\cdot(T\nabla w)+c\,\dot w=q .
\]

损耗因子 \(\eta\) 以复张力 \(T_{\rm eff}=T(1-i\eta)\) 进入刚度；
黏性阻尼系数 \(c\) 以 \(-i\omega c\) 进入。该约定下共振峰处位移相对力滞后约 90°，
相位随扫频连续转过约 180°。

### 3.1 顶层字段

| 字段 | 说明 |
|---|---|
| `name` | 工况名，仅用于报告 |
| `patches` | **矩形拼片数组（必填，非空）**。每个拼片是一块矩形膜片区，见 3.2 |
| `boundary` | 边界条件，见 3.3；缺省为 `{"default":"outer_clamped"}`（固定拼合形状的全部外缘） |
| `mesh.target_size` | 目标单元边长（m），默认 0.01；每个拼片按此等分，所有矩形边与约束端点都会成为网格线 |
| `sweep` | 扫频与加载，见 3.4（两种写法二选一） |
| `probe_points` / `probes` / `sensors` | 指定复位移测点数组，见 3.5；与 `pair_readings` 至少有一个 |
| `pair_readings` / `pairs` / `relative_readings` | 窗间相对运动读数，见 3.6 |
| `output.directory` 或顶层 `out_dir` | 输出目录（CLI `--out` 优先） |
| `solver.max_relative_residual` | 相对残差超过该值把频点判失败，默认 1e-7 |
| `strict` | 同 CLI `--strict` |

### 3.2 `patches[]`：矩形片区与分区参数

```json
{
  "id": "W1",
  "rect": [0.0, 0.0, 0.50, 0.36],
  "tension": 1000.0,
  "tension_x": 1000.0, "tension_y": 1000.0,
  "mass": 0.80,
  "loss_factor": 0.03,
  "viscous_damping": 0.0
}
```

- `rect` 为 `[x0, y0, x1, y1]`（自动校正反向；零尺寸报错）。也支持
  `{"x0":..,"y0":..,"x1":..,"y1":..}` 或 `{"rect":[...]}` / `bounds`。
- 张力可各向同性给 `tension`，或分别给 `tension_x`/`tension_y`（N/m）。
- `mass`（别名 `mass_density`/`area_mass`/`surface_mass`）是面密度 μ（kg/m²）。
- `loss_factor`（别名 `loss`/`eta`/`damping_factor`）是无量纲损耗因子 η；
  `viscous_damping`（别名 `damping_coefficient`/`c`）是面黏性系数。
- 材料字段既可直接写在拼片上，也可放在 `"material": { ... }` 对象里。
- **拼片共边即共享节点、自然传力**：相邻窗之间的连接片用与窗矩形共边的小矩形
  表示即可（连接区有单元、空隙处没有拼片）。连接片也可以伸入窗面形成搭接
  （重叠区单元归列表中靠后的拼片材料，节点仍共享），用于模拟粘贴连片。
- 不同拼片的张力/面密度/损耗可以完全不同；单元装配按所在网格单元的拼片取参数。

### 3.3 `boundary`：固定外缘与分段约束

```json
"boundary": {
  "default": "outer_clamped",
  "clamp_segments": [
    {"axis": "x", "at": 0.0, "from": 0.10, "to": 0.22}
  ],
  "clamp_rects": [ {"rect": [0.0, 0.34, 0.05, 0.36]} ]
}
```

- `default`：`outer_clamped`（默认，固定拼合并集的所有外露边界）或 `none`（不夹）。
- `clamp_segments`：额外/局部夹紧直线段。`axis:"x"` 表示竖直线 `x=at`、
  y∈[from,to]；`axis:"y"` 表示水平线 `y=at`、x∈[from,to]。
  也接受 `orientation:"vertical"/"horizontal"`、`x/y/start/end` 等别名，
  以及紧凑数组 `[axisCode, at, from, to]`（axisCode 0=竖直，1=水平）。
  **段端点与 `at` 坐标会被加入网格线**，所以很短的夹具段也不会落在节点之间丢失。
- `clamp_rects`：矩形区域内的所有网格节点夹紧（矩形边同样进网格线）。
- 所有约束都是齐次位移 `w=0`；被夹节点不进入自由度。

### 3.4 `sweep`：频点、加载位置与相位

**写法 A：统一频点表 + 命名加载工况（六窗批次使用）**

```json
"sweep": {
  "frequencies_hz": [45.0, 46.44, "... 共 60 个 ..."],
  "load_cases": [
    {"id": "drive_left_W1", "loads": [
      {"kind": "point", "x": 0.21, "y": 0.17, "force": 1.0, "phase_deg": 0.0}
    ]},
    {"id": "drive_right_W6", "loads": [
      {"kind": "point", "x": 2.56, "y": 0.17, "amplitude": 1.0, "phase_deg": 0.0}
    ]}
  ],
  "phase_deg_by_frequency": {
    "drive_left_W1": [0.0, 1.2, "... 与 frequencies_hz 等长 ..."]
  }
}
```

每个频点对每个 `load_case` 求解一次（同一频点矩阵只分解一次，多右端项）。
`phase_deg_by_frequency`（或 `phase_by_frequency`）给指定工况在每个频点叠加相位，
因此**相位可按频点给定**。

**写法 B：逐频点条目（位置和相位都可随频点变化，验收互易/相位用的就是这种）**

```json
"sweep": {
  "entries": [
    {"f_hz": 47.0, "load_cases": [
      {"id": "A", "loads": [
        {"kind": "point", "x": 0.13, "y": 0.09, "amplitude": 1.0, "phase_deg": 37.0}
      ]}
    ]},
    {"f_hz": 52.5, "load_cases": [ ... 不同位置/相位 ... ]}
  ]
}
```

`f_hz` 也可写 `f`/`frequency_hz`；频点必须是有限非负数。

载荷项 `loads[]`：

- 集中力：`{"kind":"point","x":..,"y":..,"amplitude":1.0}`，
  `amplitude` 别名 `force`/`F`（N）。点力按 Q4 双线性形函数**一致分配**到周围节点；
  任意坐标（不必在网格节点上）都支持。
- 矩形均布载荷：`{"kind":"rect"|"uniform"|"patch","rect":[x0,y0,x1,y1],
  "pressure":1000.0,"phase_deg":0.0}`（`pressure` 别名 `p`/`amplitude`，Pa）。
  载荷矩形与每个单元的重叠面积上，对四个形函数做**精确解析积分**得到一致节点载荷，
  载荷区不必与网格对齐。
- 相位：`phase_deg`（度，别名 `phase`）或 `phase_rad`；复载荷系数为
  `amplitude·e^{iφ}`。整体相位旋转会让全部测点复位移精确乘 `e^{iφ}`。
- 一个工况可含多个载荷项（位置/相位/类型任意组合，矢量叠加）。

### 3.5 `probe_points[]`：指定位置复位移

```json
{"id": "edge_sensor_1", "x": 0.46, "y": 0.12}
```

也接受 `[x, y]` 简写；缺 id 时自动命名 `p0,p1,...`。测点用所在 Q4 单元的
双线性形函数插值，支持非网格点、振幅很小的位置和反相两侧。**测点必须落在膜上**
（含拼片边界，容差内），否则整批在开始前报错。注意：二维膜在**集中力作用点**
本身有对数奇性、点值随网格变化，做 0.5% 点值核对时测点应避开施力点
（`examples/two_peak.json` 即是如此；互易测试在同一离散内交换力/观测点不受影响）。

### 3.6 `pair_readings[]`：可比较的窗间相对运动

```json
{"id": "rel_g1", "points": [[0.40, 0.11], [0.49, 0.11]]}
```

或 `{"id":..,"a":{"x":..,"y":..},"b":{"x":..,"y":..}}`。
输出两个点各自的复位移以及差值 `W_a-W_b` 的实/虚部、幅值、相位和幅值比，
直接给出相邻窗（或边缘感应器之间）的相对运动读数。

## 4. 输出文件（`--out` 目录）

- `results.csv`：每个 `(频点, 工况, 测点)` 一行：
  `freq_hz,case_id,probe_id,x,y,re,im,amp,phase_deg`
  （`phase_deg` 为 `atan2(im,re)`，范围 (−180,180]）。求解失败的频点不写测点行。
- `field_max.csv`：每个 `(频点, 工况)` 全部自由自由度上的最大 |W|，
  作为“同频点参考最大位移”的误差尺度。
- `pair_motion.csv`：每个 `(频点, 工况, 配对)` 一行，含两点复位移、
  相对位移 `d=W1-W2` 的 re/im/amp/phase 与 `amp_ratio_p1_over_p2`。
- `summary.json`：配置名、约定、网格统计（`n_dof/n_active_cells/n_clamped_nodes/
  h_min/h_max`）、每频点 `status`（`ok`/`factorization_failed`/
  `nonfinite_solution`/`residual_too_large`/`exception`）、相对残差、行数、
  最大位移，以及批次的 `n_ok/n_failed/result_rows/pair_rows/elapsed_sec/
  peak_rss_mib/rss_units`。

## 5. 自带核对（需求 → 证据）

`python3 -I tests/validate.py` 实际执行并断言：

1. **C++ selftest 22/22**：JSON 解析；均匀夹紧窗均布载荷对 Navier 双正弦级数
   的归一化偏差（本机 h≈0.008 网格最坏约 0.11%）；互易相对差约 6e-16；
   相位 +37° 与 2 倍幅值缩放误差 < 1e-10；零材料奇异矩阵被标记且批次继续。
2. **Navier 解析基准（CLI 全链路）**：`examples/navier_uniform.json`
   （0.6×0.4 m 均匀窗、100 Pa 均布载荷、η=0.02，6 个频点、5 个测点），
   Python 独立级数（m,n 奇项到 81）对照，所有测点按同频解析最大位移归一，
   闸门 0.5%。
3. **互易与相位（需求 4）**：均匀单窗上交换施力点 p=(0.13,0.09) 与观测点
   q=(0.47,0.31)，`H(p→q)` 与 `H(q→p)` 复响应相对差 < 1e-8（实测 ~1e-15）；
   力相位 0°→37° 时测点复位移与 `W0·e^{i37°}` 误差 < 1e-9，实测相位差 37°；
   幅值 ×2 线性误差 < 1e-9。这些用 `sweep.entries` 逐频点写法生成。
4. **两个邻近峰 + 低谷 + 两个加载方向（需求 3）**：`examples/two_peak.json`
   是两扇 0.50×0.36 m 窗（张力 1000、μ=0.8、η=0.045），中间一块宽连接片
   （T=1500、η=0.06，跨 0.03 m 间隙并各搭接 0.16 m），12 个频点覆盖
   **57.3 Hz 峰、60.0 Hz 低谷、62.7 Hz 峰**；两个镜像加载工况
   （左窗/右窗各一个 0.05×0.05 m、1000 Pa 均布力）、24 个测点（含边缘连接
   感应器、近零角点、反相两侧、4 个非格点插值点）和 4 组窗间配对读数。
   - 生产网格 `target_size=0.002`（约 9.1 万自由度）；验收自动生成
     `reports/generated/two_peak_fine.json`（`target_size=0.001`，约 37 万自由度）
     作为细网格参考。576 个复位移值按
     `|W_coarse − W_fine| / max_DOF|W_fine|(同频同工况)` 度量，
     **实测最坏约 0.29%（闸门 0.5%）**。
   - 驱动侧测点 s1 的峰/谷幅值比约 2:1；边缘感应器 ce2 在两峰间相位反转约 146°，
     对窗测点 s2 约 169°；低谷处两窗测点相位分离 >90°。
   - 两个镜像加载方向的镜像测点复响应相对差约 8e-13。
   - 另有独立 FD 参考 `membrane-ref`（五点有限体积、h=0.0025）跨方法旁证；
     在同材料对照上与 Q4/Navier 一致到 ~0.2%，在变材料+锐峰样本上的差异
     作为软检查记录在报告中。
5. **六扇相连窗完整批次（需求 5）**：`examples/six_windows_batch.json`
   （6 扇 0.42×0.34 m 窗、每相邻窗 2 个小连片、60 个频点 45–130 Hz、
   每频点 2 个加载工况且带逐频相位表、**恰好 800 个测点**、5 组配对）。
   实测：60/60 频点成功，`results.csv` **96000 行**（60×2×800，键唯一）、
   `pair_motion.csv` 600 行；进程峰值 RSS 约 **44–52 MiB**
   （验收脚本运行自报 44.4 MiB、`/usr/bin/time -l` 外部 43.8 MiB；
   单独直跑同配置时自报 52.1 MiB、外部 ~52.2 MiB），
   远低于 512 MiB；Release 下约 2.4–5.3 s（M 系列 Mac，视并发负载）。
6. **失败频点标记与续跑（需求 5）**：`examples/resilience_demo.json`
   （零刚度/零质量退化片区，矩阵奇异）3 个频点全部标 `factorization_failed`、
   进程退出 0、`summary.json` 完整列出；`--strict` 返回 3。另生成
   `reports/generated/resilience_mixed.json`（3 个逐频点条目，中间一个的施力点
   在膜外），状态序列为 `["ok","exception","ok"]`，只写两个好频点的行，
   证明单个频点失败不会拖掉后续频点。

最近一次完整验收的机器可读结果见 `reports/validation_report.json`，
人类可读摘要见 `reports/validation_summary.md`（若刚运行过 `validate.py`）。

## 6. 数值方法与工程说明

- 单元：轴对齐结构化网格上的四节点双线性 Q4；刚度用 2×2 Gauss 积分
  （对双线性被积函数精确），一致质量矩阵 \(\int N_aN_b\,\mu\,dA\)；
  各向异性张力 `tx/ty` 分别积分。
- 连接：矩形拼片共边/共节点即力传递；空隙处无单元。边界由“活动单元邻接”
  自动识别拼合并集外缘，再叠加显式分段/矩形约束。
- 求解：每频点装配复矩阵 \(A=K-i\eta K-\omega^2M-i\omega C\)，
  `Eigen::SparseLU` 部分主元分解；同一频点多个工况组成 \(N\times n_{\rm case}\)
  右端矩阵一次求解；相对残差与有限性检查。
- 内存：矩阵与 LU 由 Eigen 管理，CSV 流式写出，不缓存全部频点解；
  六窗批次（1.28 万 DOF）峰值约 44–52 MiB。细网格对照（约 37 万 DOF）是验收脚本
  单独启动的参考进程，约 1.8 GiB / 90 s，不受 512 MiB 批次约束。
- 精度：Q4 位移为 O(h²) 收敛；锐共振处固定频点的误差对网格固有频移敏感，
  因此 0.5% 核对选用了损耗适中（η≈0.045）、双峰分裂足够（~5 Hz）的样本，
  并以 h=0.002 生产网格对 h=0.001 参考网格。实际项目可按
  `membrane-solver eigen` 找峰、用 `mesh.target_size` 做加密收敛确认。
- 局限：当前模型是线性小振幅、横向单自由度（薄膜无弯曲刚度）；
  不支持非线性、气动耦合、板弯曲；载荷为节点集中力与轴对齐矩形均布力。

## 7. 目录结构

```
CMakeLists.txt            # 构建 membrane-solver 与 membrane-ref，注册 ctest
src/json.hpp              # 零依赖 JSON 解析/序列化
src/config.{hpp,cpp}      # JSON schema 与配置结构、校验
src/mesh.{hpp,cpp}        # 矩形拼片 -> 共形结构化网格、边界/DOF、Q4 插值
src/fem.{hpp,cpp}         # Q4 单元矩阵、复频装配、一致载荷、SparseLU、Navier 级数
src/batch.{hpp,cpp}       # 批次编排、CSV/JSON 输出、RSS 统计
src/eigen.{hpp,cpp}       # eigen 子命令（子空间迭代）
src/selftest.{hpp,cpp}    # 内置 22 项检查
src/main.cpp              # CLI
ref/fine_ref.cpp          # 独立细网格有限体积/五点差分参考程序
tests/validate.py         # 端到端验收（标准库）
scripts/validate.sh       # 构建 + selftest + validate.py
tools/make_examples.py    # 重新生成 examples/*.json（确定性）
tools/explore_coupling.py# 调连片参数的探查脚本（开发辅助）
examples/*.json          # 四个正式样例
third_party/eigen/        # vendored Eigen 3.4.0
reports/                  # 验收产物（报告/日志/CSV）
```

## 8. 复现实验（新临时目录，不污染仓库数据）

```bash
case_dir="$(mktemp -d)"
python3 tools/make_examples.py           # 可选：重新生成 examples
./build/membrane-solver solve examples/two_peak.json --out "$case_dir/tp"
python3 -I tests/validate.py              # 完整闸门
# 只看六窗批次内存：
/usr/bin/time -l ./build/membrane-solver solve \
  examples/six_windows_batch.json --out "$case_dir/six"
```
