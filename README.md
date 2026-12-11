# 薄片染料扩散计算器 (thin-sheet dye diffusion)

C++17 本地可执行库：一张二维薄片在平面内随时间转动、拉伸、剪切（保持完整、不折叠），
染料在薄片上按 Fick 定律扩散；边缘可封住，也可按通量或浓度浴送入/带走染料。可查询任意
采样时刻的浓度场、总量、材料点探头与固定台面探头的读数。

## 构建与运行

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure     # 自检
./build/dye_demo                               # 全部演示场景
./build/dye_demo sealed                        # 单个场景
./build/dye_demo list
```

依赖只有 C++17 标准库，无第三方库。

## 模型与关键设计

**参考坐标 vs 实际面积。** 薄片用固定材料坐标 `X` 的矩形网格描述，运动由变形映射
`phi(X,t)` 给出，其 Jacobian `F = dphi/dX` 描述局部的转动、拉伸与剪切。

* 染料存量存成**每单位参考面积的量** `rho`。一个材料单元的存量不会因为单元被拉长而改变。
* 查到的浓度按**当时的实际面积**算：`c = rho / det(F)`。所以拉伸处变淡、压缩处变浓，
  而总量不变——这正是"中途看最伸展处像凭空多出染料"的根源：把按参考面积计的存量
  误当成按实际面积计的浓度。
* `Sample::totalDye` 是守恒存量（对参考域积分），`Sample::totalByCurrentArea` 是
  用报告浓度乘以当前单元面积再积分。二者在一致度量下相等，可以对照排查读数错误。

**扩散离散。** 在当前坐标下用 Fick 定律，有限元（双线性 Q1 单元、2×2 Gauss 积分、
质量集中）离散：

```
d(rho)/dt = -K c,     c = rho / det(F)
```

刚度矩阵按**当前单元形状**组装（等参变换），因此：

* `K` 的每行行和恒为零 ⇒ 封闭边界下离散总量精确守恒（到浮点舍入）；
* 均匀浓度在任何转动/拉伸/剪切下梯度为零 ⇒ 不产生"转动条纹"；
* 用当前坐标度量 ⇒ 参考系整体转动后结果不变（旋转协变性）。

时间推进为显式 SSP-RK2，步长按组装算子的谱半径自动取到满足正性（`dt * rate <= cfl`），
与采样时刻无关。

**边缘交换。** 每条边界单元按**当前边长**计率，通量型或浓度浴型，时间上梯形加权。
实际跨过边界的量被累计到 `cumulativeInput` / `cumulativeOutput`，所以任意采样时刻都有

```
totalDye - initialDye == cumulativeInput - cumulativeOutput
```

到舍入级。抽取量按边界节点当前存量封顶，不产生负值。

**采样与可复现性。** 积分的时间步只依赖 `t0, tEnd, dt, cfl` 与变形本身，不依赖请求的
采样时刻。中途采样点落在步内时按步首尾线性插值（边界累计量同样插值），因此"只查终点"
和"中途多查几个时刻"在重合时刻给出逐位相同的结果。

## 代码结构

| 文件 | 内容 |
| --- | --- |
| `include/dye/math.hpp` | `Vec2`、`Mat2` |
| `include/dye/sheet.hpp` | 公共 API：`Deformation`、`Simulation`、`Options`、`Sample` |
| `src/dye_sheet.cpp` | 有限元组装、显式时间推进、边缘交换、探头与采样 |
| `apps/dye_demo.cpp` | 七个演示场景，每个都带断言 |
| `tests/test_dye_sheet.cpp` | 自检（见下） |

## 用法示例

```cpp
using namespace dye;

Options opt;                      // 默认 64x64，参考域 [0,1]^2
opt.diffusivity = 0.05;
opt.dt = 0.01;                    // 采样/输出时间栅格；内部自动细化

auto def = std::make_shared<AffineDeformation>(
    Vec2(0.5, 0.5),
    [](double t) {
      double s = 1.0 + 0.3 * std::sin(2 * M_PI * t);      // 伸缩
      double g = 0.25 * std::sin(3 * t);                   // 剪切
      return rotation(0.8 * t) * Mat2(s, g, 0.0, 1.0 / s); // 整体转动
    });

Simulation sim(opt, def);
sim.setInitialConcentration([](Vec2 X) { return 1.0 + 0.5 * std::cos(2 * M_PI * X.x); });
sim.setEdgeCondition(Edge::Left, EdgeCondition::influx(0.5));           // 持续送入
sim.setEdgeCondition(Edge::Right, EdgeCondition::bathExchange(0.0, 0.2)); // 洗出
sim.addMaterialProbe(Vec2(0.3, 0.7));   // 跟着材料点走
sim.addTableProbe(Vec2(0.4, 0.4));      // 固定在台面上

RunResult r = sim.run(2.0, {0.5, 1.0, 2.0});   // 请求三个采样时刻
for (const Sample& s : r.samples) {
  // s.t, s.totalDye, s.totalByCurrentArea, s.massBalanceError()
  // s.cellConcentration[i + n*s.j], s.materialProbeConcentration, s.tableProbeConcentration
}
```

任意解析变形可用 `AnalyticDeformation`（Jacobian 用中心差分），或直接继承 `Deformation`
提供精确的 `map` / `gradient`。变形若折叠（`det F <= 0`）求解器会抛异常而不是继续算。

边缘条件：

* `EdgeCondition::sealed()`：封住；
* `EdgeCondition::influx(rate)`：每单位当前边长、每单位时间的染料量，正为送入、负为取出；
* `EdgeCondition::bathExchange(c_bath, transfer)`：通量 `transfer * (c_bath - c_inside)`。

## 自检覆盖的要求

`tests/test_dye_sheet.cpp`：

1. 初始总量等于场积分，报告浓度就是初始浓度（不是每参考面积存量）；
2. 均匀浓度 + 转动/拉伸/剪切 ⇒ 浓度无条纹（极差 0）；
3. 封闭薄片 20 个周期、200 个采样时刻，总量相对误差 `< 1e-5`（实测 ~1e-15）；
4. 边缘有进出时，任意采样时刻 `storageChange == netBoundaryInput`（实测 ~1e-14），
   且确实同时发生了送入和取出；
5. 只查终点 vs 中途 50 次采样，末态逐位相同；
6. 参考坐标整体转 45° 后材料点读数一致（实测 ~1e-10）；
7. 同一材料点/台面点的两种探头一致，台面点在薄片外时返回 NaN；
8. 非均匀拉伸：拉伸侧更淡、压缩侧更浓，总量不变；
9. 非负初始浓度 + 封闭边缘 ⇒ 无负浓度；
10. 与独立解析解（Lagrangian/谱方法推导，见测试注释）对照，空间与时间同时细化两次，
    终态最大误差每次降到约 1/4（要求 ≥ 3 倍，即误差 ≤ 1/3）。

## 已知边界

* 显式时间推进：极强扩散/极短时间尺度时步数会很多；`cfl` 已留安全余量。
* 变形必须保持定向（`det F > 0`）；折叠会报错。
* 台面探头用 Newton 迭代反解 `phi`，薄片高度弯曲时对初值做了多起点回退；仍失败时返回 NaN
  而不是给出错误读数。
