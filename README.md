# 复合面板静态挠曲计算工具

一个无 Python 运行时依赖的 C++17 命令行求解器，用于矩形复合薄板的线性静态弯曲分析。核心单元是按 Kirchhoff 薄板理论构造的 **DKT 三节点三角形单元**（9 个自由度：`w, θx, θy`），支持斜接缝共形网格、分段边缘约束、局部均布/集中/三角函数载荷、变厚度与变刚度/变主方向层合板，并直接输出 50 万个板面位置的挠度和斜率、支座反力/反力矩、总应变能及平衡校核。

第三方头文件库已放在 `third_party/`：

- Eigen 3.4.0（稀疏矩阵与 Cholesky 求解）
- nlohmann/json 3.11.3（输入/输出 JSON）

构建不需要联网下载依赖。

## 1. 构建与自检

要求 CMake ≥ 3.16 和支持 C++17 的编译器（已在 macOS Apple Clang 21 上验证）。

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/plate-solver selftest
```

一键端到端验证（会重新构建并运行 `tests/validate.py`，包括 50 万点应力工况）：

```bash
./scripts/validate.sh
# 或跳过较慢的 50 万点工况：
python3 -I tests/validate.py --skip-stress
```

只运行数值单元自检：

```bash
./build/plate-solver selftest
```

## 2. 命令

### 求解一个输入文件

```bash
./build/plate-solver solve examples/mixed_seam.json --out /tmp/plate-out
```

未传 `--out` 时，使用 JSON 中 `output.directory`；仍为空则写入 `plate_output/<输入名>/`。

### 互换加力区和读数区

```bash
./build/plate-solver reciprocity examples/reciprocity.json --out /tmp/recip-out
```

该命令读取 `reciprocity` 段，在两块等大区域上分别施加总力相同的均匀载荷，以另一区域的面积平均挠度作为读数，并写入 `reciprocity.json`。相对差超过 `tolerance`（合同值为 `1e-3`）时进程返回非零。

## 3. 输入 JSON 格式

### 3.1 几何与网格

```json
{
  "name": "example",
  "geometry": { "width": 2.0, "height": 1.0, "origin": [0.0, 0.0] },
  "mesh": { "nx": 80, "ny": 40 }
}
```

`nx/ny` 是笛卡尔背景网格的**单元数**。网格生成器会把斜接缝与背景网格线的交点加入节点，并沿接缝把穿过的四边形单元剖成共形三角形；接缝两侧共享同一批节点和自由度。

### 3.2 材料

材料刚度矩阵使用薄板弯曲向量约定：

\[
\boldsymbol{\kappa}=[\kappa_x,\kappa_y,2\kappa_{xy}]^T,\qquad
\mathbf M=\mathbf D\boldsymbol{\kappa}.
\]

各向同性均质板可直接写：

```json
"materials": {
  "steel": { "E": 2.1e11, "nu": 0.3, "h": 0.01, "angle_deg": 0.0 }
}
```

正交各向异性材料：

```json
"composite": {
  "E1": 2.0e11, "E2": 8.0e10, "G12": 4.0e10,
  "nu12": 0.25, "h": 0.01, "angle_deg": 18.0
}
```

`angle_deg` 是材料主方向 1 轴相对全局 x 轴的逆时针夹角。

也可以直接给弯曲刚度矩阵，顺序为 `[D11,D12,D22,D16,D26,D66]`：

```json
"soft": { "D": [91.575, 27.4725, 91.575, 0.0, 0.0, 32.0513], "angle_deg": 0.0 }
```

对称层合板支持两种写法。完整铺层从板底到板顶列出：

```json
"laminate": {
  "plies": [
    { "thickness": 0.001, "E1": 1e11, "E2": 1e10, "G12": 5e9, "nu12": 0.3, "angle_deg": 0 },
    { "thickness": 0.001, "E1": 1e11, "E2": 1e10, "G12": 5e9, "nu12": 0.3, "angle_deg": 45 }
  ]
}
```

若铺层关于中面成对，可只写从中面外侧的一对半铺层，并设置 `"symmetric_pairs": true`；程序自动镜像到中面另一侧并按经典层合板弯曲刚度积分：

```json
"symmetric_pairs_material": {
  "symmetric_pairs": true,
  "symmetric_layup": [
    { "thickness": 0.001, "E1": 1e11, "E2": 1e10, "G12": 5e9, "nu12": 0.3, "angle_deg": 0 },
    { "thickness": 0.001, "E1": 1e11, "E2": 1e10, "G12": 5e9, "nu12": 0.3, "angle_deg": 30 }
  ]
}
```

还可用 `material_regions` 按矩形/多边形覆盖材料；未命中区域时由 `seam` 两侧材料决定，再否则使用第一个材料：

```json
"material_regions": [
  { "shape": "rectangle", "material": "stiff", "x0": 1.0, "y0": 0.0, "x1": 2.0, "y1": 1.0 }
]
```

### 3.3 斜接缝

```json
"seam": {
  "points": [[0.70, 0.0], [1.30, 1.0]],
  "material_left": "soft_composite",
  "material_right": "stiff_angled_composite"
}
```

`points[0] -> points[1]` 方向的左侧（叉积为正）使用 `material_left`，右侧使用 `material_right`。接缝是网格边，不使用弹簧或罚函数，因此两侧挠度、节点转角和沿缝倾角由共享自由度与 DKT 边插值保持一致。

### 3.4 分段边缘约束

每条边的参数 `u` 定义为：

- `bottom` / `top`：`u=(x-ox)/width`，从左到右；
- `left` / `right`：`u=(y-oy)/height`，从下到上。

```json
"boundary": [
  { "edge": "left",   "u0": 0.00, "u1": 1.00, "type": "clamped" },
  { "edge": "bottom", "u0": 0.00, "u1": 0.65, "type": "simple" },
  { "edge": "bottom", "u0": 0.65, "u1": 1.00, "type": "free" },
  { "edge": "right",  "u0": 0.00, "u1": 0.70, "type": "clamped" },
  { "edge": "right",  "u0": 0.70, "u1": 1.00, "type": "free" },
  { "edge": "top",    "u0": 0.10, "u1": 0.90, "type": "simple" }
]
```

`type` 支持：

- `clamped` / `fixed` / `press`：压紧不转，约束 `w=θx=θy=0`，输出竖向反力和两个反力矩；
- `simple` / `support` / `pin` / `touch`：托住但可转，只约束 `w=0`，旋转自由度自由；
- `free`：显式自由段；未出现在任何约束段中的边界节点同样为自由。

只有真正被约束的自由度会写入 `reactions.csv`；自由边不会产生反力行。

### 3.5 载荷区域与载荷

矩形区域：

```json
{ "shape": "rectangle", "x0": 0.2, "y0": 0.2, "x1": 0.55, "y1": 0.45 }
```

多边形区域使用：

```json
{ "shape": "polygon", "points": [[0,0], [1,0], [1,1], [0,1]] }
```

载荷类型：

```json
{ "id": "patch", "type": "uniform", "pressure": 5000.0, "region": { ... } }
```

```json
{ "id": "point", "type": "point", "x": 0.3, "y": 0.7, "force": 200.0 }
```

```json
{ "id": "smooth", "type": "sinusoidal", "amplitude": 1.0, "wave_x": 1.0, "wave_y": 1.0 }
```

正弦载荷为

\[
q=A\sin\left(w_x\frac{\pi(x-o_x)}{L_x}\right)
  \sin\left(w_y\frac{\pi(y-o_y)}{L_y}\right).
\]

另有 `cosine_x`：

\[
q=A\cos\left(w\frac{\pi(x-o_x)}{L_x}\right).
\]

所有载荷和挠度采用同一坐标方向 `+w`；压力/力带符号，正载荷产生正挠度。物理单位必须一致（例如长度 m、弹性模量 Pa、厚度 m、载荷 N/m² 或 N）。

### 3.6 输出网格

```json
"output": {
  "directory": "output/example",
  "grid": { "nx": 1000, "ny": 500 },
  "deflection_csv": "deflection_500k.csv",
  "reactions_csv": "reactions.csv",
  "interface_probes_csv": "interface_probes.csv",
  "summary_json": "summary.json",
  "write_slopes": true,
  "interface_check": true
}
```

`grid.nx * grid.ny` 是包含边界在内的输出位置总数；50 万点工况使用 `1000 × 500`。也可用 `"points": [[x,y], ...]` 显式指定输出点，此时忽略规则网格。CSV 流式写入，不缓存全部输出行。

## 4. 输出文件

### `deflection.csv`

表头：

```text
x,y,w,slope_x,slope_y
```

其中 `slope_x=∂w/∂x`、`slope_y=∂w/∂y`，由与一致载荷相同的三次边界重构场求导得到。

### `reactions.csv`

表头：

```text
node_id,x,y,dof,component,bc_type,reaction_value
```

`component` 为 `w`、`theta_x` 或 `theta_y`。符号与求解坐标一致：向下（`+w`）载荷为正时，竖向支承反力通常为负。

力矩汇总按以下公式映射：

\[
M_x^{r}=\sum yR_w+\sum R_{\theta_x},\qquad
M_y^{r}=-\sum xR_w+\sum R_{\theta_y}.
\]

### `interface_probes.csv`

沿每条共形接缝边采样，分别从接缝两侧相邻单元计算挠度和 DKT 倾角，并给出差值。`summary.json` 的 `interface` 段汇总最大相对差和是否通过。

### `summary.json`

包含：

- 网格节点/单元/自由度/约束数；
- 外载荷合力、合力矩和绝对载荷量总和；
- 支承反力合力、反力矩；
- 力/力矩残差及相对力平衡误差；
- 总应变能；
- 输出行数、最大挠度、中心挠度；
- 接缝连续性误差；
- 求解耗时和进程峰值 RSS；
- 所有输出文件路径。

四边完全自由且载荷不满足合力/合力矩平衡时，程序写 `summary.json` 后以退出码 `3` 报告 `NO_STATIC_SOLUTION`，不给出伪静态解。平衡载荷会自动选择三个刚体模态规约束（通常固定原点节点的 `w,θx,θy`），只选择刚体基准，不改变应变能和相对挠曲。

## 5. 自带完整示例与验证结果

| 文件 | 对应要求 | 已实测结果 |
|---|---|---|
| `examples/navier_ss.json` | 四边简支均质方板、平滑单峰正弦载荷、独立 Navier 参考 | 32×32 单元中心挠度误差约 **0.107%**（要求 ≤1%） |
| `examples/reciprocity.json` | 两块等大区域互换加力/读数 | 相对差约 **1.4e-15**（要求 ≤1e-3） |
| `examples/mixed_seam.json` | 斜接缝、两种材料/主方向、夹紧/托住/自由分段、完整力与力矩核对 | 力相对残差约 **1.4e-11**；力矩残差约 3e-8 N·m；接缝相对误差约 1e-18 |
| `examples/free_free_balanced.json` | 四边自由、自平衡载荷、刚体基准、正应变能 | 求解成功，3 个刚体规约束，应变能 > 0，反力表只有表头 |
| `examples/free_free_unbalanced.json` | 未平衡载荷明确报错 | 退出码 **3**，写入 `no_static_solution` |
| `examples/stress_contrast_500k.json` | 缝两侧刚度比 1000、500000 输出点、平衡与内存 | 500000 行；力相对误差 **9.7e-10**；峰值 RSS 约 **208 MB**（限 384 MB） |

复现全部检查：

```bash
./scripts/validate.sh
```

验证脚本会独立读取示例 JSON 和 `reactions.csv`，重新计算外载荷合力/合力矩，并逐行确认反力只出现在允许的支承/夹紧边段上。

## 6. 数值方法与可靠性说明

- DKT 单元使用论文中的显式 `Hx/Hy` 导数矩阵和三点积分；内置 `selftest` 检查平移和两个线性倾斜刚体模态的刚度残差（当前约 `1e-22`）及三次重构场对刚体位移的复现。
- 全局矩阵对称；约束后使用对角缩放和 Eigen `SimplicialLDLT` 稀疏直接求解，避免迭代容差影响 Maxwell–Betti 互换和反力核对。
- 均匀区域载荷通过多边形裁剪和七阶三角形求积积分一致载荷向量；区域平均读数使用同一重构场和同一积分器，因此互换系数在代数上对称。
- 斜接缝采用共形网格和共享自由度，不引入界面弹簧或非协调耦合。
- 输出网格逐点定位到背景网格单元及其三角形，CSV 流式写出；50 万点工况不需要保存全部输出行。
- 本工具求解小变形线弹性 Kirchhoff 薄板；未包含横向剪切、几何非线性、接触/摩擦和动力学。材料矩阵必须正定。
