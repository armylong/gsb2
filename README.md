# ns2d — 二维不可压缩 Navier–Stokes 高精度求解器

纯 C++17 实现，**不依赖任何第三方线性代数/数学库**，使用 MAC 交错网格、
二阶增量投影法与自研几何多重网格压力求解器，用于不可压缩粘性流动的
高精度数值模拟与验证。

## 数值方法

| 模块 | 方法 |
|------|------|
| 网格 | MAC 交错网格（u/v 定义在单元面，压力在单元中心），天然抑制压力奇偶失联 |
| 空间导数 | 二阶中心差分；对流项保守形式，面速度/输运量分别做面平均，无额外人工耗散 |
| 时间推进 | 增量式压力修正投影法 + Adams–Bashforth 2 阶（首步一致一阶启动） |
| 压力求解 | 自研几何多重网格：红黑 Gauss–Seidel 光滑 + 全加权限制 + 双线性延拓，V 循环 |
| 边界条件 | 双周期；四壁无滑移（顶盖速度用虚单元镜像施加） |
| 对照基准 | 内置加权 Jacobi 求解器，用于对比朴素迭代的网格依赖恶化 |

压力泊松方程采用五点算子，与 MAC 面梯度严格满足恒等式 `D G = L5`，
因此投影后离散散度稳定在机器精度（~1e-14）。

## 构建

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
```

可选内存/未定义行为检测构建（ASan + UBSan，macOS Clang 含 LeakSanitizer）：

```bash
cmake --build build --target sanitize
./build/san/ns2d selftest
```

## 命令

```bash
./build/ns2d selftest                 # 内置自动化测试（精度/散度/涡/扩展性）
./build/ns2d poisson                 # 泊松 MG 二阶精度 + 网格无关迭代数
./build/ns2d tgv      [--T 0.2] [--nu 1.0]   # Taylor–Green 涡衰减收敛验证
./build/ns2d cavity   [--N 128] [--Re 1000]  # 顶盖驱动方腔流（对照 Ghia 1982）
./build/ns2d scale     [--steps 5]           # MG vs Jacobi 扩展性基准
```

## 验证工况

### 1. Taylor–Green 涡衰减（双周期，含解析解）

解析解 `u=-cos x sin y e^{-2νt}`、`v=sin x cos y e^{-2νt}`、
`p=-¼(cos2x+cos2y)e^{-4νt}`。时间步随网格按 h² 缩放，速度与压力的
L2 误差均达到二阶收敛，全场离散散度 ~1e-15。

### 2. 顶盖驱动方腔流（无滑移固壁）

主涡中心、左下角/右下角/左上角涡位置与 Ghia, Ghia & Shin (1982) 基准吻合，
中心线 u/v 剖面导出 CSV 供定量对照，全场散度 ~1e-8 量级。

### 3. 压力求解扩展性

几何多重网格 V 循环次数基本与网格规模无关（周期 ~10 次、Neumann 数十次），
单步压力求解近似 O(N)；朴素 Jacobi 迭代数随网格加密快速恶化，加速比随
网格规模显著放大。

## 代码结构

```
include/ns2d/
  field.hpp       MAC 交错/中心场数据结构与边界虚单元
  multigrid.hpp   五点 Galerkin/重离散几何多重网格 + Jacobi 对照
  solver.hpp      增量投影 + AB2 时间推进的流体求解器
  cases.hpp       Taylor–Green 解析解、方腔流工具与误差/涡诊断
  ghia.hpp        Ghia 1982 基准数据
src/main.cpp      命令行驱动与全部验证/基准子命令
```

所有动态内存由 `std::vector` / `std::unique_ptr` 管理，无裸 `new/delete`，
可通过 ASan/UBSan 验证无内存泄漏与越界。
